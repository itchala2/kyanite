//! Runs llama.cpp's `llama-server` for one model at a time, on a port and with a key only this app knows.

use crate::{models::Model, store::{self, Settings}};
use serde::Serialize;
use serde_json::Value;
use std::{collections::VecDeque, path::{Path, PathBuf}, process::Stdio, sync::{atomic::{AtomicUsize, Ordering::SeqCst}, Arc, Mutex}, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncRead, BufReader}, process::Command, sync::{oneshot, watch}};

/// What the engine says about the model it has loaded.
#[derive(Clone, Default, Serialize, PartialEq, Debug)]
pub struct Info {
    /// How many tokens it remembers, as it was really started.
    pub context: u64,
    pub sees: bool,
    pub hears: bool,
    /// Whether it can think before it answers.
    pub thinks: bool,
    /// Whether it was made to use tools. Without it the engine makes do, less reliably.
    pub tools: bool,
    /// The levels of effort it was itself made with, lowest first. Often none.
    pub efforts: Vec<String>,
}

fn about(props: &Value) -> Info {
    let template = props["chat_template"].as_str().unwrap_or_default();
    let efforts: Vec<String> = props["chat_template_caps"]["reasoning_effort_levels"]
        .as_array()
        .map(|levels| levels.iter().filter_map(|l| l.as_str()).filter(|l| !["none", "off"].contains(l)).map(String::from).collect())
        .unwrap_or_default();
    Info {
        context: props["default_generation_settings"]["n_ctx"].as_u64().unwrap_or(0),
        sees: props["modalities"]["vision"] == true,
        hears: props["modalities"]["audio"] == true,
        // The engine does not say it outright; a model that thinks has it in how its chats are written down.
        thinks: !efforts.is_empty() || ["enable_thinking", "<think", "reasoning_content", "thinking"].iter().any(|mark| template.contains(mark)),
        tools: props["chat_template_caps"]["supports_tools"] == true || props["chat_template_caps"]["supports_tool_calls"] == true,
        efforts,
    }
}

#[derive(Clone, Copy, Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Idle,
    Loading,
    Ready,
    Failed,
}

#[derive(Clone, Serialize, Debug)]
pub struct Status {
    pub stage: Stage,
    /// The model it is about, by id.
    pub model: Option<String>,
    pub problem: Option<String>,
    pub info: Option<Info>,
    /// The folder of the llama.cpp it runs on, which is its version. A newer one is only used from the next load on.
    pub version: Option<String>,
    #[serde(skip)]
    pub port: u16,
    #[serde(skip)]
    pub key: String,
    #[serde(skip)]
    pub pid: Option<u32>,
    /// How it was started, to tell when a setting has changed since.
    #[serde(skip)]
    how: Vec<String>,
    /// Counts starts, so news from an engine since replaced is ignored.
    #[serde(skip)]
    run: u64,
}

pub struct Engine {
    status: watch::Sender<Status>,
    /// Dropped or sent to, it ends the running engine.
    halt: Mutex<Option<oneshot::Sender<()>>>,
    log: Arc<Mutex<VecDeque<String>>>,
    /// How many replies are being written.
    answering: Arc<AtomicUsize>,
    #[cfg(windows)]
    job: Option<win32job::Job>,
}

/// Held for as long as a reply is being written.
pub struct Answering(Arc<AtomicUsize>);

impl Drop for Answering {
    fn drop(&mut self) {
        self.0.fetch_sub(1, SeqCst);
    }
}

const SERVER: &str = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };

/// The number of a llama.cpp version, out of a name like `b13727`. 0 for anything else.
pub fn number(name: &str) -> u64 {
    name.strip_prefix('b').and_then(|n| n.parse().ok()).unwrap_or(0)
}

/// The folder every engine Kyanite got is in, each in one named after its version.
pub fn shelf() -> PathBuf {
    store::root().join("engine")
}

/// The versions that are here, oldest first.
pub fn versions(shelf: &Path) -> Vec<String> {
    let mut all: Vec<String> = std::fs::read_dir(shelf).into_iter().flatten().flatten().filter(|dir| dir.path().join(SERVER).is_file()).map(|dir| dir.file_name().to_string_lossy().into_owned()).collect();
    all.sort_by_key(|name| number(name));
    all
}

/// Versions somebody went back from, or did not want. They are not used, and never got again by themselves.
pub fn refused(shelf: &Path) -> Vec<String> {
    std::fs::read(shelf.join("refused.json")).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default()
}

pub fn refuse(shelf: &Path, name: &str, no: bool) -> std::io::Result<()> {
    let mut all = refused(shelf);
    all.retain(|other| other != name);
    if no {
        all.push(name.to_owned());
    }
    std::fs::create_dir_all(shelf)?;
    std::fs::write(shelf.join("refused.json"), serde_json::to_vec(&all)?)
}

/// The version in use: the newest that is here and not refused.
pub fn current(shelf: &Path) -> Option<String> {
    let (all, no) = (versions(shelf), refused(shelf));
    all.iter().rfind(|name| !no.contains(name)).or(all.last()).cloned()
}

/// The engine to run models with: the one chosen in Settings, or the version in use.
pub fn find() -> Option<PathBuf> {
    let chosen = store::settings().engine_path;
    if !chosen.is_empty() {
        return Some(PathBuf::from(chosen)).filter(|path| path.is_file());
    }
    current(&shelf()).map(|name| shelf().join(name).join(SERVER))
}

/// What went wrong, in words, from the engine's own last lines.
fn explain(log: &VecDeque<String>) -> String {
    let all = log.iter().map(|line| line.to_lowercase()).collect::<Vec<_>>().join("\n");
    let has = |words: &[&str]| words.iter().any(|word| all.contains(word));
    if has(&["unknown model architecture", "unknown pre-tokenizer"]) {
        "This model needs a newer llama.cpp. Settings, under Engine, can look for one.".into()
    } else if has(&["has invalid number of dimensions"]) {
        "This model is not for chatting. It is most likely one that makes pictures or video.".into()
    } else if has(&["lora adapter", "apply lora", "load lora", "lora tensor"]) {
        "An add-on (LoRA) chosen for this model does not fit it. Take it off in Settings, under My models.".into()
    } else if has(&["out of memory", "failed to allocate", "unable to allocate", "bad allocation", "erroroutofdevicememory"]) {
        "There is not enough memory for this model. Try a smaller context for it in Settings, or a smaller version of the model.".into()
    } else if has(&["invalid magic", "failed to read magic", "corrupted", "not within the file bounds"]) {
        "This model file is damaged or incomplete. Downloading it again should fix it.".into()
    } else if has(&["error: invalid argument", "error while handling argument"]) {
        "The engine did not accept the extra options set for this model in Settings.".into()
    } else {
        let last = log.iter().rev().find(|line| line.to_lowercase().contains("error")).or(log.back());
        format!("The engine stopped. {}", last.map(|line| format!("Its last word was: {line}")).unwrap_or_default())
    }
}

/// Splits extra options as typed, keeping what is in double quotes together. Backslashes are left alone: they are in every Windows path.
fn words(text: &str) -> Vec<String> {
    let (mut out, mut word, mut quoted, mut any) = (vec![], String::new(), false, false);
    for c in text.chars() {
        match c {
            '"' => (quoted, any) = (!quoted, true),
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut word));
                }
                any = false;
            }
            c => {
                word.push(c);
                any = true;
            }
        }
    }
    if any {
        out.push(word);
    }
    out
}

/// Everything but the port, which is a new one each time.
fn arguments(model: &Model, settings: &Settings) -> Vec<String> {
    let tuning = settings.tuning.get(&model.id).cloned().unwrap_or_default();
    let mut args: Vec<String> = ["--model", &model.id, "--host", "127.0.0.1"].map(String::from).into();
    // What programs that use it from outside are told its name is, in place of its whole path.
    args.extend(["--alias".into(), model.name.replace(',', " ")]);
    args.extend(["--ctx-size".into(), tuning.context.unwrap_or(settings.context).to_string()]);
    if tuning.small_memory {
        args.extend(["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"].map(String::from));
    }
    if settings.sleep_minutes > 0 {
        args.extend(["--sleep-idle-seconds".into(), (settings.sleep_minutes * 60).to_string()]);
    }
    // One chat at a time gets the whole context. Offline: the engine itself never reaches for the internet.
    args.extend(["--parallel", "1", "--offline", "--no-ui", "--cors-origins", "localhost"].map(String::from));
    if let Some(eyes) = &model.eyes {
        args.extend(["--mmproj".into(), eyes.to_string_lossy().into_owned()]);
    }
    // Left out, the engine measures the graphics card and puts on it what fits.
    if let Some(layers) = tuning.gpu_layers {
        args.extend(["--n-gpu-layers".into(), layers.to_string()]);
    }
    // How strongly each works is said with every message instead, so changing that loads nothing again.
    for lora in &tuning.loras {
        args.extend(["--lora".into(), if lora.path.contains(',') { format!("\"{}\"", lora.path) } else { lora.path.clone() }]);
    }
    args.extend(words(&tuning.extra));
    args
}

/// Says how strongly each add-on of a model should work, in the order it was given them.
pub fn strengths(body: &mut Value, model: &str) {
    let loras = store::settings().tuning.get(model).map(|t| t.loras.clone()).unwrap_or_default();
    if !loras.is_empty() {
        body["lora"] = loras.iter().enumerate().map(|(id, l)| serde_json::json!({ "id": id, "scale": l.strength })).collect();
    }
}

pub fn secret() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("Windows always has random numbers");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub async fn keep(log: Arc<Mutex<VecDeque<String>>>, from: impl AsyncRead + Unpin) {
    let mut lines = BufReader::new(from).split(b'\n');
    while let Ok(Some(line)) = lines.next_segment().await {
        let mut log = log.lock().unwrap();
        if log.len() >= 200 {
            log.pop_front();
        }
        log.push_back(String::from_utf8_lossy(&line).trim_end().to_owned());
    }
}

/// Ends a program and everything it started when what this gives back is dropped, or the app is gone.
#[cfg(windows)]
pub fn job_for(child: &tokio::process::Child) -> Option<win32job::Job> {
    let mut limits = win32job::ExtendedLimitInfo::new();
    limits.limit_kill_on_job_close();
    let job = win32job::Job::create_with_limit_info(&limits).ok()?;
    job.assign_process(child.raw_handle()? as isize).ok()?;
    Some(job)
}

impl Engine {
    pub fn new() -> Self {
        let idle = Status { stage: Stage::Idle, model: None, problem: None, info: None, version: None, port: 0, key: String::new(), pid: None, how: vec![], run: 0 };
        Engine {
            status: watch::channel(idle).0,
            halt: Mutex::new(None),
            log: Arc::default(),
            answering: Arc::default(),
            // Windows ends everything in this job when the app is gone, however it went, so no model is left holding the graphics card.
            #[cfg(windows)]
            job: {
                let mut limits = win32job::ExtendedLimitInfo::new();
                limits.limit_kill_on_job_close();
                win32job::Job::create_with_limit_info(&limits).ok()
            },
        }
    }

    pub fn status(&self) -> Status {
        self.status.borrow().clone()
    }

    /// Hears of every change of it.
    pub fn watch(&self) -> watch::Receiver<Status> {
        self.status.subscribe()
    }

    pub fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().iter().cloned().collect()
    }

    /// Says that a reply is being written, until what it gives back is dropped.
    pub fn answering(&self) -> Answering {
        self.answering.fetch_add(1, SeqCst);
        Answering(self.answering.clone())
    }

    /// Whether starting `model` would cut off a reply another one is writing.
    pub fn taken(&self, model: &Model) -> bool {
        let now = self.status();
        self.answering.load(SeqCst) > 0 && matches!(now.stage, Stage::Loading | Stage::Ready) && now.model.as_ref() != Some(&model.id)
    }

    pub fn stop(&self) {
        let halt = self.halt.lock().unwrap().take();
        self.status.send_modify(|s| *s = Status { stage: Stage::Idle, model: None, problem: None, info: None, version: None, pid: None, run: s.run + 1, ..s.clone() });
        drop(halt);
    }

    /// Starts `model`, unless it is already up (or on its way) with the same settings.
    pub fn start(self: &Arc<Self>, model: &Model) {
        let how = arguments(model, &store::settings());
        // Held throughout, so two starts at once cannot both launch.
        let mut halt = self.halt.lock().unwrap();
        let now = self.status();
        if now.model.as_ref() == Some(&model.id) && now.how == how && matches!(now.stage, Stage::Loading | Stage::Ready) {
            return;
        }
        let (stop, stopped) = oneshot::channel();
        let before = halt.replace(stop);
        let run = now.run + 1;
        let next = Status { stage: Stage::Loading, model: Some(model.id.clone()), problem: None, info: None, version: None, port: 0, key: secret(), pid: None, how, run };
        self.status.send_replace(next.clone());
        drop(before);
        let engine = self.clone();
        tokio::spawn(async move {
            if let Err(problem) = engine.clone().live(next, stopped).await {
                engine.change(run, |s| (s.stage, s.problem) = (Stage::Failed, Some(problem)));
            }
        });
    }

    fn change(&self, run: u64, with: impl FnOnce(&mut Status)) {
        self.status.send_if_modified(|s| s.run == run && { with(s); true });
    }

    /// One engine's whole life. An error is why it ended when nobody asked it to.
    async fn live(self: Arc<Self>, mine: Status, mut stopped: oneshot::Receiver<()>) -> Result<(), String> {
        let exe = find().ok_or("The engine that runs models is not here yet. Settings, under Engine, gets it with one press.")?;
        // The model before this one needs a moment to give its memory back.
        tokio::time::sleep(Duration::from_millis(400)).await;
        let port = std::net::TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map_err(|e| e.to_string())?.port();
        let version = exe.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
        self.change(mine.run, |s| (s.port, s.version) = (port, version));
        self.log.lock().unwrap().clear();

        let mut command = Command::new(&exe);
        command.args(&mine.how).args(["--port", &port.to_string()]).env("LLAMA_API_KEY", &mine.key);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // no console window
        if stopped.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
            return Ok(());
        }
        let mut child = command.spawn().map_err(|e| format!("The engine could not be started: {e}"))?;
        self.change(mine.run, |s| s.pid = child.id());
        #[cfg(windows)]
        if let (Some(job), Some(handle)) = (&self.job, child.raw_handle()) {
            let _ = job.assign_process(handle as isize);
        }
        let out = tokio::spawn(keep(self.log.clone(), child.stdout.take().unwrap()));
        let err = tokio::spawn(keep(self.log.clone(), child.stderr.take().unwrap()));

        let up = async {
            let http = reqwest::Client::new();
            loop {
                tokio::time::sleep(Duration::from_millis(250)).await;
                let answer = http.get(format!("http://127.0.0.1:{port}/health")).timeout(Duration::from_secs(2)).send().await;
                if answer.is_ok_and(|r| r.status().is_success()) {
                    let props = http.get(format!("http://127.0.0.1:{port}/props")).bearer_auth(&mine.key).timeout(Duration::from_secs(5)).send().await;
                    let info = match props {
                        Ok(said) => said.json::<Value>().await.map(|props| about(&props)).ok(),
                        Err(_) => None,
                    };
                    break self.change(mine.run, |s| (s.stage, s.info) = (Stage::Ready, info));
                }
            }
            std::future::pending::<()>().await
        };
        tokio::select! {
            _ = &mut stopped => {
                let _ = child.kill().await;
                Ok(())
            }
            _ = child.wait() => {
                // Its last lines may still be on their way.
                let _ = tokio::time::timeout(Duration::from_secs(1), async { let _ = tokio::join!(out, err); }).await;
                Err(explain(&self.log.lock().unwrap()))
            }
            _ = up => Ok(()),
        }
    }

    /// Starts `model` if need be and waits until it can answer.
    pub async fn ready(self: &Arc<Self>, model: &Model) -> Result<Status, String> {
        self.start(model);
        let mut news = self.status.subscribe();
        loop {
            let now = news.borrow_and_update().clone();
            if now.model.as_ref() != Some(&model.id) {
                return Err("The model was stopped before it had loaded.".into());
            }
            match now.stage {
                Stage::Ready => return Ok(now),
                Stage::Failed => return Err(now.problem.unwrap_or_default()),
                _ => {}
            }
            news.changed().await.map_err(|e| e.to_string())?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_options_split_like_a_command_line() {
        assert_eq!(words(r#" --a 1  --file "C:\My Models\x.gguf" "" "#), ["--a", "1", "--file", r"C:\My Models\x.gguf", ""]);
        assert!(words("  ").is_empty());
    }

    #[test]
    fn known_problems_are_told_in_words() {
        let log = |line: &str| VecDeque::from([line.to_owned()]);
        assert!(explain(&log("ggml_cuda: CUDA out of memory")).contains("not enough memory"));
        assert!(explain(&log("error: unknown model architecture: 'x'")).contains("newer"));
        assert!(explain(&log("error: something else")).contains("something else"));
    }

    #[test]
    fn what_is_not_chosen_is_left_to_the_engine() {
        let model = Model { id: "m.gguf".into(), name: "m".into(), size: 1, eyes: None, family: String::new() };
        let mut settings: Settings = serde_json::from_str("{}").unwrap();
        let plain = arguments(&model, &settings);
        assert!(!plain.iter().any(|a| a == "--n-gpu-layers" || a == "--mmproj"));
        assert!(plain.windows(2).any(|w| w == ["--ctx-size", "16384"]));
        settings.tuning.insert(model.id.clone(), crate::store::Tuning { gpu_layers: Some(7), context: Some(2048), ..Default::default() });
        let tuned = arguments(&model, &settings);
        assert!(tuned.windows(2).any(|w| w == ["--n-gpu-layers", "7"]) && tuned.windows(2).any(|w| w == ["--ctx-size", "2048"]));
    }

    #[test]
    fn a_model_is_known_by_what_the_engine_says() {
        let info = about(&serde_json::json!({ "default_generation_settings": { "n_ctx": 4096 }, "modalities": { "vision": true }, "chat_template": "{{ x }}", "chat_template_caps": { "reasoning_effort_levels": ["none", "low", "high"] } }));
        assert_eq!(info, Info { context: 4096, sees: true, hears: false, thinks: true, tools: false, efforts: vec!["low".into(), "high".into()] });
        assert!(!about(&serde_json::json!({ "chat_template": "{{ x }}" })).thinks);
    }
}
