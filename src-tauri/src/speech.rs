//! Turns what is said into text, on the processor, so the graphics card is left to the models.
//!
//! What runs the model (`runner`) and the model that comes with the app (`model`) are beside the
//! app, where the installer puts them, or in `~/.kyanite-core/speech`. Settings can name a folder
//! with another model, in the form sherpa-onnx uses. Two sorts work: those that listen along
//! (streaming), and those that are given a whole recording, Whisper among them.
//!
//! The speech model runs in a process of its own (this same program, started with `--listen`):
//! its memory is given back in full when it ends, and nothing it does can take the app down.
//! `Ear` is the app's side of it, `listen` the other. Between them: sound goes in as frames, a
//! count of samples and then the samples, with `FINISH` for a count at the end of one recording;
//! lines of JSON come out, each with everything heard so far in the recording it numbers.

use crate::store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::{c_char, c_void, CStr, CString},
    io::{Read, Seek, SeekFrom, Write},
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
/// The longest piece a model that wants a whole recording is given: Whisper hears no more than 30 seconds at once.
const PIECE: usize = 28 * RATE as usize;

/// Everything the helper needs to know, given to it as JSON.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Plan {
    library: PathBuf,
    encoder: PathBuf,
    decoder: PathBuf,
    joiner: Option<PathBuf>,
    tokens: PathBuf,
    /// Writes along while someone speaks.
    live: bool,
    /// NVIDIA's NeMo models have to be named as such when they are not live.
    nemo: bool,
}

/// Where the parts that come with the app can be.
fn places() -> Vec<PathBuf> {
    let beside = std::env::current_exe().ok().and_then(|exe| Some(exe.parent()?.join("speech")));
    std::iter::once(store::root().join("speech")).chain(beside).collect()
}

/// Which files in a folder are the model, or in the one folder inside it.
fn within(folder: &Path, library: &Path) -> Option<Plan> {
    let entries: Vec<PathBuf> = std::fs::read_dir(folder).ok()?.flatten().map(|e| e.path()).collect();
    let name = |path: &Path| path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    // Of two the smaller-numbered ("int8") is the quicker one on a processor.
    let part = |what: &str| {
        let mut all: Vec<&PathBuf> = entries.iter().filter(|p| name(p).contains(what) && name(p).ends_with(".onnx")).collect();
        all.sort_by_key(|p| (!name(p).contains("int8"), name(p)));
        all.first().map(|p| p.to_path_buf())
    };
    let tokens = entries.iter().find(|p| name(p).ends_with("tokens.txt")).cloned();
    let (Some(encoder), Some(decoder), Some(tokens)) = (part("encoder"), part("decoder"), tokens) else {
        let mut inner = entries.iter().filter(|p| p.is_dir()).filter_map(|p| within(p, library));
        return inner.next();
    };
    let joiner = part("joiner");
    let (along, nemo) = about(&encoder);
    let live = joiner.is_some() && along;
    Some(Plan { library: library.into(), encoder, decoder, tokens, live, nemo: !live && nemo, joiner })
}

/// Whether a model writes along, and whether it is one of NeMo's. Looked up again only when the file has changed.
fn about(encoder: &Path) -> (bool, bool) {
    type Known = (PathBuf, Option<std::time::SystemTime>, (bool, bool));
    static KNOWN: Mutex<Option<Known>> = Mutex::new(None);
    let changed = encoder.metadata().and_then(|m| m.modified()).ok();
    let mut known = KNOWN.lock().unwrap();
    if let Some((path, when, is)) = &*known {
        if path == encoder && *when == changed {
            return *is;
        }
    }
    let end = tail(encoder);
    let says = |words: &[&str]| words.iter().any(|w| end.windows(w.len()).any(|part| part == w.as_bytes()));
    let is = (says(&["decode_chunk_len", "chunk_shift", "left_context", "rnn_hidden_size"]), says(&["EncDecRNNT"]));
    *known = Some((encoder.into(), changed, is));
    is
}

/// What a model says about itself is at the end of its file.
fn tail(path: &Path) -> Vec<u8> {
    let read = || -> std::io::Result<Vec<u8>> {
        let mut file = std::fs::File::open(path)?;
        let size = file.metadata()?.len();
        file.seek(SeekFrom::Start(size.saturating_sub(1 << 18)))?;
        let mut end = vec![];
        file.read_to_end(&mut end)?;
        Ok(end)
    };
    read().unwrap_or_default()
}

/// What to listen with, or why nothing can.
fn plan() -> Result<Plan, String> {
    let library = places().iter().map(|p| p.join("runner").join(LIBRARY)).find(|p| p.is_file()).ok_or("The part that listens is missing. Running Kyanite's installer again puts it back.")?;
    let chosen = store::settings().speech_model;
    if chosen.is_empty() {
        return places().iter().find_map(|p| within(&p.join("model"), &library)).ok_or("There is no speech model here. Run Kyanite's installer again with its speech-to-text box ticked, or choose a model of your own.".into());
    }
    within(Path::new(&chosen), &library).ok_or("There is no speech model Kyanite can use in the folder you chose. It needs an encoder, a decoder and a tokens.txt, as sherpa-onnx has them.".into())
}

pub fn installed() -> bool {
    plan().is_ok()
}

/// For the window: whether it can listen, and if not, why.
pub fn stands() -> Value {
    let plan = plan();
    json!({ "installed": plan.is_ok(), "problem": plan.as_ref().err(), "live": plan.as_ref().is_ok_and(|p| p.live) })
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

    /// Lets go of the model that is loaded, because another was chosen.
    pub fn change(&self) {
        let mut line = self.line.lock().unwrap();
        line.to = None;
        line.open = false;
        line.run += 1;
    }

    /// Begins a recording, in place of any other, and gives its number.
    pub fn begin(self: &Arc<Self>) -> Result<u64, String> {
        plan()?;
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
        // One that waits for the whole recording may have a while to go, on a slow PC.
        let last = tokio::time::timeout(Duration::from_secs(180), last).await.map_err(|_| "The speech model did not finish in time.")?.map_err(|e| e.to_string())?;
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
        command.arg(FLAG).arg(json!(plan()?).to_string()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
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
            _ = follow => Err("The speech model stopped working. If it happens again, its files may be damaged, or it is of a kind Kyanite cannot use.".into()),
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

/// `SherpaOnnxOfflineRecognizerConfig`, in the same way. What lies between the parts used is kept as empty room.
#[repr(C)]
struct Whole {
    sample_rate: i32,
    feature_dim: i32,
    encoder: *const c_char,
    decoder: *const c_char,
    joiner: *const c_char,
    paraformer: *const c_char,
    nemo_ctc: *const c_char,
    whisper_encoder: *const c_char,
    whisper_decoder: *const c_char,
    whisper_language: *const c_char,
    whisper_task: *const c_char,
    whisper_tail: i32,
    whisper_token_times: i32,
    whisper_piece_times: i32,
    tdnn: *const c_char,
    tokens: *const c_char,
    threads: i32,
    debug: i32,
    provider: *const c_char,
    model_type: *const c_char,
    modeling_unit: *const c_char,
    bpe_vocab: *const c_char,
    telespeech: *const c_char,
    sense_voice: [*const c_char; 2],
    sense_voice_itn: i32,
    moonshine: [*const c_char; 5],
    fire_red: [*const c_char; 2],
    dolphin: *const c_char,
    zipformer_ctc: *const c_char,
    canary: [*const c_char; 4],
    canary_pnc: i32,
    wenet: *const c_char,
    omnilingual: *const c_char,
    medasr: *const c_char,
    funasr: Funasr,
    fire_red_ctc: *const c_char,
    qwen3: Qwen3,
    cohere: [*const c_char; 3],
    cohere_flags: [i32; 2],
    w2v_bert: *const c_char,
    kaldi: *const c_char,
    lm: *const c_char,
    lm_scale: f32,
    decoding_method: *const c_char,
    max_active_paths: i32,
    hotwords_file: *const c_char,
    hotwords_score: f32,
    rule_fsts: *const c_char,
    rule_fars: *const c_char,
    blank_penalty: f32,
    homophones: [*const c_char; 3],
    fst_graph: *const c_char,
    fst_max_active: i32,
}

#[repr(C)]
struct Funasr {
    paths: [*const c_char; 6],
    tokens: i32,
    temperature: f32,
    top_p: f32,
    seed: i32,
    language: *const c_char,
    itn: i32,
    hotwords: *const c_char,
}

#[repr(C)]
struct Qwen3 {
    paths: [*const c_char; 4],
    total: i32,
    tokens: i32,
    temperature: f32,
    top_p: f32,
    seed: i32,
    hotwords: *const c_char,
}

type Handle = *const c_void;

/// More gains little, and leaves less for a model that runs partly on the processor.
fn threads() -> i32 {
    std::thread::available_parallelism().map_or(2, |n| (n.get() as i32 / 2).clamp(1, 4))
}

/// What comes in next: some sound, or nothing at the end of a recording. An error when there is no more.
fn next(input: &mut impl Read) -> std::io::Result<Option<Vec<f32>>> {
    let mut count = [0; 4];
    input.read_exact(&mut count)?;
    let count = u32::from_le_bytes(count);
    if count == FINISH {
        return Ok(None);
    }
    let mut bytes = vec![0; count as usize * 4];
    input.read_exact(&mut bytes)?;
    Ok(Some(bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()))
}

/// Where to cut a long recording: in the quietest moment of its second half.
fn pause(sound: &[f32]) -> usize {
    let step = RATE as usize / 5;
    let loud = |n: &usize| sound[*n..*n + step].iter().map(|s| (s * s) as f64).sum::<f64>();
    (sound.len() / 2..sound.len() - step).step_by(step / 2).min_by(|a, b| loud(a).total_cmp(&loud(b))).map_or(sound.len(), |n| n + step / 2)
}

fn say(recording: u64, text: &str, done: bool) -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{}", json!({ "recording": recording, "text": text, "done": done }))?;
    out.flush()
}

/// The helper process, from start to end: reads sound until there is no more.
pub fn listen(plan: &str) -> Result<(), Box<dyn std::error::Error>> {
    let plan: Plan = serde_json::from_str(plan)?;
    if plan.live { along(&plan) } else { after(&plan) }
}

fn words(path: &Path) -> Result<CString, Box<dyn std::error::Error>> {
    Ok(CString::new(path.to_string_lossy().into_owned())?)
}

/// # Safety
/// The library has to be the one this was written against.
unsafe fn load(library: &Path) -> Result<libloading::Library, libloading::Error> {
    // Its own folder first: Windows has an older onnxruntime.dll in its system folder.
    #[cfg(windows)]
    return Ok(libloading::os::windows::Library::load_with_flags(library, libloading::os::windows::LOAD_WITH_ALTERED_SEARCH_PATH)?.into());
    #[cfg(not(windows))]
    libloading::Library::new(library)
}

/// For models that are given a whole recording. Long ones go in pieces, so words do appear on the way.
fn after(plan: &Plan) -> Result<(), Box<dyn std::error::Error>> {
    // SAFETY: as in `along`.
    unsafe {
        let library = load(&plan.library)?;
        let create = library.get::<unsafe extern "C" fn(*const Whole) -> Handle>(b"SherpaOnnxCreateOfflineRecognizer")?;
        let open = library.get::<unsafe extern "C" fn(Handle) -> Handle>(b"SherpaOnnxCreateOfflineStream")?;
        let close = library.get::<unsafe extern "C" fn(Handle)>(b"SherpaOnnxDestroyOfflineStream")?;
        let accept = library.get::<unsafe extern "C" fn(Handle, i32, *const f32, i32)>(b"SherpaOnnxAcceptWaveformOffline")?;
        let decode = library.get::<unsafe extern "C" fn(Handle, Handle)>(b"SherpaOnnxDecodeOfflineStream")?;
        let result = library.get::<unsafe extern "C" fn(Handle) -> *const c_char>(b"SherpaOnnxGetOfflineStreamResultAsJson")?;
        let free = library.get::<unsafe extern "C" fn(*const c_char)>(b"SherpaOnnxDestroyOfflineStreamResultJson")?;

        let (encoder, decoder, tokens) = (words(&plan.encoder)?, words(&plan.decoder)?, words(&plan.tokens)?);
        let joiner = plan.joiner.as_deref().map(words).transpose()?;
        let mut config = Whole {
            sample_rate: RATE,
            feature_dim: 80,
            tokens: tokens.as_ptr(),
            threads: threads(),
            provider: c"cpu".as_ptr(),
            decoding_method: c"greedy_search".as_ptr(),
            ..std::mem::zeroed()
        };
        if let Some(joiner) = &joiner {
            (config.encoder, config.decoder, config.joiner) = (encoder.as_ptr(), decoder.as_ptr(), joiner.as_ptr());
            if plan.nemo {
                config.model_type = c"nemo_transducer".as_ptr();
            }
        } else {
            (config.whisper_encoder, config.whisper_decoder, config.whisper_task) = (encoder.as_ptr(), decoder.as_ptr(), c"transcribe".as_ptr());
        }
        let model = create(&config);
        if model.is_null() {
            return Err("the speech model could not be loaded".into());
        }
        let hear = |sound: &[f32]| {
            // Given silence, these make words up.
            if sound.len() < RATE as usize / 5 || sound.iter().all(|s| s.abs() < 0.003) {
                return String::new();
            }
            let stream = open(model);
            accept(stream, RATE, sound.as_ptr(), sound.len() as i32);
            decode(model, stream);
            let heard = result(stream);
            let news: Value = serde_json::from_slice(CStr::from_ptr(heard).to_bytes()).unwrap_or_default();
            free(heard);
            close(stream);
            news["text"].as_str().unwrap_or_default().trim().to_owned()
        };

        let mut input = std::io::stdin().lock();
        for recording in 0.. {
            let (mut sound, mut text) = (vec![], String::new());
            let add = |text: &mut String, more: String| {
                if !text.is_empty() && !more.is_empty() {
                    text.push(' ');
                }
                text.push_str(&more);
            };
            loop {
                let Ok(some) = next(&mut input) else { return Ok(()) };
                let done = some.is_none();
                sound.extend(some.unwrap_or_default());
                while sound.len() >= PIECE {
                    let rest = sound.split_off(pause(&sound[..PIECE]));
                    add(&mut text, hear(&sound));
                    sound = rest;
                    say(recording, &text, false)?;
                }
                if done {
                    add(&mut text, hear(&sound));
                    say(recording, &text, true)?;
                    break;
                }
            }
        }
    }
    Ok(())
}

/// For models that write along while someone speaks.
fn along(plan: &Plan) -> Result<(), Box<dyn std::error::Error>> {
    // SAFETY: the library is the one this was written against, and each function is given the
    // types its header has. Everything stays on this one thread.
    unsafe {
        let library = load(&plan.library)?;
        let create = library.get::<unsafe extern "C" fn(*const Config) -> Handle>(b"SherpaOnnxCreateOnlineRecognizer")?;
        let open = library.get::<unsafe extern "C" fn(Handle) -> Handle>(b"SherpaOnnxCreateOnlineStream")?;
        let close = library.get::<unsafe extern "C" fn(Handle)>(b"SherpaOnnxDestroyOnlineStream")?;
        let accept = library.get::<unsafe extern "C" fn(Handle, i32, *const f32, i32)>(b"SherpaOnnxOnlineStreamAcceptWaveform")?;
        let finished = library.get::<unsafe extern "C" fn(Handle)>(b"SherpaOnnxOnlineStreamInputFinished")?;
        let is_ready = library.get::<unsafe extern "C" fn(Handle, Handle) -> i32>(b"SherpaOnnxIsOnlineStreamReady")?;
        let decode = library.get::<unsafe extern "C" fn(Handle, Handle)>(b"SherpaOnnxDecodeOnlineStream")?;
        let result = library.get::<unsafe extern "C" fn(Handle, Handle) -> *const c_char>(b"SherpaOnnxGetOnlineStreamResultAsJson")?;
        let free = library.get::<unsafe extern "C" fn(*const c_char)>(b"SherpaOnnxDestroyOnlineStreamResultJson")?;

        let (encoder, decoder, tokens) = (words(&plan.encoder)?, words(&plan.decoder)?, words(&plan.tokens)?);
        let joiner = words(plan.joiner.as_deref().ok_or("a live model has a joiner")?)?;
        let config = Config {
            sample_rate: RATE,
            feature_dim: 80,
            encoder: encoder.as_ptr(),
            decoder: decoder.as_ptr(),
            joiner: joiner.as_ptr(),
            tokens: tokens.as_ptr(),
            threads: threads(),
            provider: c"cpu".as_ptr(),
            decoding_method: c"greedy_search".as_ptr(),
            ..std::mem::zeroed()
        };
        let model = create(&config);
        if model.is_null() {
            return Err("the speech model could not be loaded".into());
        }

        let mut input = std::io::stdin().lock();
        for recording in 0.. {
            let stream = open(model);
            let mut before = String::new();
            loop {
                let Ok(some) = next(&mut input) else { return Ok(()) };
                let done = some.is_none();
                if let Some(sound) = some {
                    accept(stream, RATE, sound.as_ptr(), sound.len() as i32);
                } else {
                    // It looks a little ahead, so the last word needs some quiet after it.
                    accept(stream, RATE, [0f32; RATE as usize].as_ptr(), RATE);
                    finished(stream);
                }
                while is_ready(model, stream) != 0 {
                    decode(model, stream);
                }
                let heard = result(model, stream);
                let news: Value = serde_json::from_slice(CStr::from_ptr(heard).to_bytes()).unwrap_or_default();
                free(heard);
                let text = news["text"].as_str().unwrap_or_default().trim();
                if done {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_the_sorts_of_model_apart() {
        let room = std::env::temp_dir().join(format!("kyanite-speech-{}", std::process::id()));
        let make = |files: &[(&str, &str)]| {
            let _ = std::fs::remove_dir_all(&room);
            std::fs::create_dir_all(room.join("inner")).unwrap();
            for (name, text) in files {
                std::fs::write(room.join("inner").join(name), text).unwrap();
            }
            within(&room, Path::new("lib"))
        };
        let live = make(&[("encoder.int8.onnx", "..chunk_shift.."), ("encoder.onnx", ""), ("decoder.onnx", ""), ("joiner.onnx", ""), ("tokens.txt", "")]).unwrap();
        assert!(live.live && live.encoder.ends_with("encoder.int8.onnx"));
        let whisper = make(&[("tiny-encoder.onnx", "left_context"), ("tiny-decoder.onnx", ""), ("tiny-tokens.txt", "")]).unwrap();
        assert!(!whisper.live && whisper.joiner.is_none());
        assert!(make(&[("encoder.onnx", ""), ("tokens.txt", "")]).is_none());
        std::fs::remove_dir_all(room).unwrap();
    }

    #[test]
    fn long_recordings_are_cut_where_it_is_quiet() {
        let mut sound = vec![0.5; 100_000];
        sound[80_000..84_000].fill(0.0);
        assert!((80_000..84_000).contains(&pause(&sound)));
    }
}
