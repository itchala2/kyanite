//! Turns what is said into text, on the processor, so the graphics card is left to the models.
//!
//! The speech model runs in a process of its own (this same program, started with `--listen`):
//! its memory is given back in full when it ends, and nothing it does can take the app down.
//! `Ear` is the app's side of it, `listen` the other. Between them: sound goes in as frames, a
//! count of samples and then the samples, with `FINISH` for a count at the end of one recording;
//! lines of JSON come out, each with everything heard so far in the recording it numbers.

use crate::store;
use serde_json::{json, Value};
use std::{
    ffi::{c_char, c_void, CStr, CString},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::Command, sync::{mpsc, watch}};

pub const FLAG: &str = "--listen";
const RATE: i32 = 16_000;
const FINISH: u32 = u32::MAX;
/// How long it stays loaded after the last word, unless it is to be kept.
const IDLE: Duration = Duration::from_secs(5 * 60);
const LIBRARY: &str = if cfg!(windows) { "sherpa-onnx-c-api.dll" } else if cfg!(target_os = "macos") { "libsherpa-onnx-c-api.dylib" } else { "libsherpa-onnx-c-api.so" };
const MODEL: [&str; 4] = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"];

pub fn folder() -> PathBuf {
    store::root().join("speech")
}

pub fn installed() -> bool {
    folder().join("runner").join(LIBRARY).is_file() && MODEL.iter().all(|file| folder().join("model").join(file).is_file())
}

/// What has been heard in the newest recording.
#[derive(Clone, Default)]
struct Heard {
    /// Counts recordings.
    recording: u64,
    text: String,
    done: bool,
    problem: Option<String>,
}

#[derive(Default)]
struct Line {
    /// To the running helper, if there is one.
    to: Option<mpsc::UnboundedSender<Vec<u8>>>,
    /// Counts helpers, so that news from one since replaced is ignored.
    run: u64,
    /// The recording the running helper was started for. It counts its own from 0.
    first: u64,
    open: bool,
}

pub struct Ear {
    heard: watch::Sender<Heard>,
    line: Mutex<Line>,
    #[cfg(windows)]
    job: Option<win32job::Job>,
}

impl Ear {
    pub fn new() -> Self {
        Ear {
            heard: watch::channel(Heard::default()).0,
            line: Mutex::default(),
            #[cfg(windows)]
            job: {
                let mut limits = win32job::ExtendedLimitInfo::new();
                limits.limit_kill_on_job_close();
                win32job::Job::create_with_limit_info(&limits).ok()
            },
        }
    }

    /// Has the model loaded before it is needed, when Settings asks for that.
    pub fn warm(self: &Arc<Self>) {
        if store::settings().speech_keep && installed() {
            let mut line = self.line.lock().unwrap();
            if line.to.is_none() {
                line.first = self.heard.borrow().recording + 1;
                self.launch(&mut line);
            }
        }
    }

    /// Begins a recording, in place of any other, and gives its number.
    pub fn begin(self: &Arc<Self>) -> Result<u64, String> {
        if !installed() {
            return Err("The speech files are not here yet. Settings, under Talking, says which ones to get.".into());
        }
        let mut line = self.line.lock().unwrap();
        if line.open {
            send(&line, FINISH, &[]);
        }
        let recording = self.heard.borrow().recording + 1;
        self.heard.send_replace(Heard { recording, ..Heard::default() });
        line.open = true;
        if line.to.as_ref().is_none_or(|to| to.is_closed()) {
            line.first = recording;
            self.launch(&mut line);
        }
        Ok(recording)
    }

    /// Takes the next bit of sound, as 32-bit floats, and gives what has been heard so far.
    /// At the end it waits until all of it has been.
    pub async fn hear(&self, recording: u64, sound: &[u8], end: bool) -> Result<String, String> {
        {
            let mut line = self.line.lock().unwrap();
            let now = self.heard.borrow();
            if let Some(problem) = &now.problem {
                return Err(problem.clone());
            }
            if now.recording != recording || !line.open {
                return Err("Another recording was started.".into());
            }
            let whole = &sound[..sound.len() / 4 * 4];
            if !whole.is_empty() {
                send(&line, (whole.len() / 4) as u32, whole);
            }
            if end {
                send(&line, FINISH, &[]);
                line.open = false;
            }
        }
        if !end {
            return Ok(self.heard.borrow().text.clone());
        }
        let mut news = self.heard.subscribe();
        let last = news.wait_for(|h| h.recording != recording || h.done || h.problem.is_some());
        let last = tokio::time::timeout(Duration::from_secs(60), last).await.map_err(|_| "The speech model did not finish in time.")?.map_err(|e| e.to_string())?;
        match &last.problem {
            Some(problem) => Err(problem.clone()),
            None => Ok(last.text.clone()),
        }
    }

    fn launch(self: &Arc<Self>, line: &mut Line) {
        let (to, sound) = mpsc::unbounded_channel();
        line.to = Some(to);
        line.run += 1;
        let (run, first, ear) = (line.run, line.first, self.clone());
        tokio::spawn(async move {
            let ended = ear.live(first, sound).await;
            let mut line = ear.line.lock().unwrap();
            if line.run == run {
                line.to = None;
                if let Err(problem) = ended {
                    line.open = false;
                    ear.heard.send_modify(|h| h.problem = Some(problem));
                }
            }
        });
    }

    /// One helper's whole life. An error is why it ended when nobody asked it to.
    async fn live(&self, first: u64, mut sound: mpsc::UnboundedReceiver<Vec<u8>>) -> Result<(), String> {
        let mut command = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
        command.arg(FLAG).arg(folder()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // no console window
        let mut child = command.spawn().map_err(|e| format!("The speech model could not be started: {e}"))?;
        #[cfg(windows)]
        if let (Some(job), Some(handle)) = (&self.job, child.raw_handle()) {
            let _ = job.assign_process(handle as isize);
        }
        let mut into = child.stdin.take().unwrap();
        let mut said = BufReader::new(child.stdout.take().unwrap()).lines();
        let feed = async {
            loop {
                match tokio::time::timeout(IDLE, sound.recv()).await {
                    Ok(Some(bytes)) => {
                        if into.write_all(&bytes).await.is_err() || into.flush().await.is_err() {
                            // It is gone; the other half says so.
                            std::future::pending::<()>().await;
                        }
                    }
                    Ok(None) => return,
                    Err(_) if store::settings().speech_keep => {}
                    Err(_) => return,
                }
            }
        };
        let follow = async {
            while let Ok(Some(text)) = said.next_line().await {
                let Ok(news) = serde_json::from_str::<Value>(&text) else { continue };
                let about = first + news["recording"].as_u64().unwrap_or(0);
                self.heard.send_if_modified(|h| {
                    h.recording == about && {
                        h.text = news["text"].as_str().unwrap_or_default().to_owned();
                        h.done = news["done"] == true;
                        true
                    }
                });
            }
        };
        tokio::select! {
            _ = feed => Ok(()),
            _ = follow => Err("The speech model stopped working. If it happens again, its files may be damaged: downloading them again should fix it.".into()),
        }
    }
}

fn send(line: &Line, count: u32, sound: &[u8]) {
    if let Some(to) = &line.to {
        let _ = to.send([&count.to_le_bytes(), sound].concat());
    }
}

// ── The helper ─

/// How sherpa-onnx's C interface wants to be told what to do, as of 2.0.4. A plain copy of
/// `SherpaOnnxOnlineRecognizerConfig`; everything not set is zero, which it reads as "not used".
#[repr(C)]
struct Config {
    sample_rate: i32,
    feature_dim: i32,
    encoder: *const c_char,
    decoder: *const c_char,
    joiner: *const c_char,
    paraformer: [*const c_char; 2],
    zipformer2_ctc: *const c_char,
    tokens: *const c_char,
    threads: i32,
    provider: *const c_char,
    debug: i32,
    model_type: *const c_char,
    modeling_unit: *const c_char,
    bpe_vocab: *const c_char,
    tokens_buf: *const u8,
    tokens_buf_size: i32,
    nemo_ctc: *const c_char,
    t_one_ctc: *const c_char,
    kaldi: *const c_char,
    decoding_method: *const c_char,
    max_active_paths: i32,
    enable_endpoint: i32,
    endpoint_rules: [f32; 3],
    hotwords_file: *const c_char,
    hotwords_score: f32,
    fst_graph: *const c_char,
    fst_max_active: i32,
    rule_fsts: *const c_char,
    rule_fars: *const c_char,
    blank_penalty: f32,
    hotwords_buf: *const u8,
    hotwords_buf_size: i32,
    homophones: [*const c_char; 3],
}

type Handle = *const c_void;

/// The helper process, from start to end: reads sound until there is no more.
pub fn listen(folder: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let library = folder.join("runner").join(LIBRARY);
    // SAFETY: the library is the one this was written against, and each function is given the
    // types its header has. Everything stays on this one thread.
    unsafe {
        // Its own folder first: Windows has an older onnxruntime.dll in its system folder.
        #[cfg(windows)]
        let library: libloading::Library = libloading::os::windows::Library::load_with_flags(&library, libloading::os::windows::LOAD_WITH_ALTERED_SEARCH_PATH)?.into();
        #[cfg(not(windows))]
        let library = libloading::Library::new(&library)?;
        let create = library.get::<unsafe extern "C" fn(*const Config) -> Handle>(b"SherpaOnnxCreateOnlineRecognizer")?;
        let open = library.get::<unsafe extern "C" fn(Handle) -> Handle>(b"SherpaOnnxCreateOnlineStream")?;
        let close = library.get::<unsafe extern "C" fn(Handle)>(b"SherpaOnnxDestroyOnlineStream")?;
        let accept = library.get::<unsafe extern "C" fn(Handle, i32, *const f32, i32)>(b"SherpaOnnxOnlineStreamAcceptWaveform")?;
        let finished = library.get::<unsafe extern "C" fn(Handle)>(b"SherpaOnnxOnlineStreamInputFinished")?;
        let is_ready = library.get::<unsafe extern "C" fn(Handle, Handle) -> i32>(b"SherpaOnnxIsOnlineStreamReady")?;
        let decode = library.get::<unsafe extern "C" fn(Handle, Handle)>(b"SherpaOnnxDecodeOnlineStream")?;
        let result = library.get::<unsafe extern "C" fn(Handle, Handle) -> *const c_char>(b"SherpaOnnxGetOnlineStreamResultAsJson")?;
        let free = library.get::<unsafe extern "C" fn(*const c_char)>(b"SherpaOnnxDestroyOnlineStreamResultJson")?;

        let at = |name: &str| CString::new(folder.join("model").join(name).to_string_lossy().into_owned());
        let (encoder, decoder, joiner, tokens) = (at(MODEL[0])?, at(MODEL[1])?, at(MODEL[2])?, at(MODEL[3])?);
        let config = Config {
            sample_rate: RATE,
            feature_dim: 80,
            encoder: encoder.as_ptr(),
            decoder: decoder.as_ptr(),
            joiner: joiner.as_ptr(),
            tokens: tokens.as_ptr(),
            // More gains little, and leaves less for a model that runs partly on the processor.
            threads: std::thread::available_parallelism().map_or(2, |n| (n.get() as i32 / 2).clamp(1, 4)),
            provider: c"cpu".as_ptr(),
            decoding_method: c"greedy_search".as_ptr(),
            ..std::mem::zeroed()
        };
        let model = create(&config);
        if model.is_null() {
            return Err("the speech model could not be loaded".into());
        }

        let mut input = std::io::stdin().lock();
        let mut out = std::io::stdout().lock();
        let mut say = |recording: u64, text: &str, done: bool| {
            writeln!(out, "{}", json!({ "recording": recording, "text": text, "done": done })).and_then(|_| out.flush())
        };
        for recording in 0.. {
            let stream = open(model);
            let mut before = String::new();
            loop {
                let mut count = [0; 4];
                if input.read_exact(&mut count).is_err() {
                    return Ok(());
                }
                let count = u32::from_le_bytes(count);
                if count == FINISH {
                    // It looks a little ahead, so the last word needs some quiet after it.
                    accept(stream, RATE, [0f32; RATE as usize].as_ptr(), RATE);
                    finished(stream);
                } else {
                    let mut bytes = vec![0; count as usize * 4];
                    input.read_exact(&mut bytes)?;
                    let sound: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
                    accept(stream, RATE, sound.as_ptr(), sound.len() as i32);
                }
                while is_ready(model, stream) != 0 {
                    decode(model, stream);
                }
                let heard = result(model, stream);
                let news: Value = serde_json::from_slice(CStr::from_ptr(heard).to_bytes()).unwrap_or_default();
                free(heard);
                let text = news["text"].as_str().unwrap_or_default().trim();
                if count == FINISH {
                    say(recording, text, true)?;
                    break;
                }
                if text != before {
                    say(recording, text, false)?;
                    before = text.to_owned();
                }
            }
            close(stream);
        }
    }
    Ok(())
}
