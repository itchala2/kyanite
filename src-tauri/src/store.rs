//! Everything Kyanite keeps, as plain files anyone can open: `~/.kyanite-core/settings.json`
//! and one JSON file per chat in `~/.kyanite-core/chats`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashMap}, fs, io, path::{Path, PathBuf}};

/// Somewhere other than this computer's own engine that runs models and speaks the OpenAI format.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Place {
    pub id: String,
    pub label: String,
    /// With or without a trailing `/v1`. One that names its own version, as `/api/v4`, is taken as it is.
    pub base_url: String,
    /// The name of the environment variable that holds its key. The key itself is never kept here.
    #[serde(default)]
    pub api_key_env: String,
    /// Its key is in Windows' store for passwords, see `keys.rs`.
    #[serde(default)]
    pub key: bool,
    /// An engine somebody added, shown under Engine and not among the other places.
    #[serde(default)]
    pub engine: bool,
    /// What starts it, as typed. Empty: whoever uses it starts it.
    #[serde(default)]
    pub command: String,
}

impl Place {
    pub fn address(&self, path: &str) -> String {
        let base = self.base_url.trim_end_matches('/');
        let versioned = base.split('/').skip(3).any(|part| part.strip_prefix('v').is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit())));
        if versioned { format!("{base}/{path}") } else { format!("{base}/v1/{path}") }
    }

    pub fn with_key(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        let named = (!self.api_key_env.is_empty()).then(|| std::env::var(&self.api_key_env).ok()).flatten();
        match named.or_else(|| self.key.then(|| crate::keys::get(&self.id)).flatten()) {
            Some(key) => request.bearer_auth(key),
            None => request,
        }
    }
}

/// How one model is started. What is left out is worked out by the engine.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Tuning {
    pub context: Option<u32>,
    pub gpu_layers: Option<u32>,
    /// Keeps the chat memory at half the size, for a little less exactness.
    pub small_memory: bool,
    /// Keeps the experts a model uses most on the graphics card, and the rest in ordinary memory.
    pub expert_cache: bool,
    /// Guesses the next words and has the model check them.
    pub guess: bool,
    /// A helper file somebody chose for that. Empty: the one beside the model, if there is one.
    pub helper: String,
    /// More llama-server flags, as typed.
    pub extra: String,
    /// The add-ons (LoRAs) it is loaded with.
    pub loras: Vec<Lora>,
}

/// A small file that changes how a model writes, and how strongly.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Lora {
    pub path: String,
    pub strength: f64,
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Skills {
    /// Folders of other apps, or your own, whose skills are used where they are.
    pub linked: Vec<String>,
    /// Skills switched off, by the folder each is in.
    pub off: Vec<String>,
    /// Lets a model turn to a skill by itself.
    pub auto: bool,
}

/// Lets other programs use the models here (share.rs).
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Share {
    pub on: bool,
    pub port: u16,
    pub key: String,
    /// Loads the model a program asks for. Off, only the one already loaded is used.
    pub load: bool,
    /// Websites that may use it, or "*" for any.
    pub sites: Vec<String>,
    /// Lets other devices on the network reach it.
    pub network: bool,
    /// Keeps what was asked and answered in the log, and not only that it was.
    pub detailed: bool,
    /// Leaves the words out of a detailed log.
    pub hide: bool,
}

impl Default for Share {
    fn default() -> Self {
        Share { on: false, port: 47710, key: String::new(), load: true, sites: vec![], network: false, detailed: false, hide: true }
    }
}

/// How models work in a folder on this PC (work.rs). The window gives `mode` its meaning.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Work {
    /// What a chat starts with when it is given a folder: "ask", "edits" or "all".
    pub mode: String,
    pub recent: Vec<String>,
    /// How many times in a row a model may turn to tools.
    pub turns: u32,
    /// Seconds a command may take unless the model asks for more.
    pub patience: u64,
}

impl Default for Work {
    fn default() -> Self {
        Work { mode: "ask".into(), recent: vec![], turns: 60, patience: 120 }
    }
}

/// What a new chat starts with. The window gives these their meaning.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Defaults {
    pub system: String,
    pub effort: String,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
}

/// Words kept to be used again.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Prompt {
    pub id: String,
    pub name: String,
    pub text: String,
}

/// An MCP server: a program to start, or an address. Text in it may have `${NAME}` for an environment variable.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Server {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// Set for a server that is reached and not started.
    pub url: String,
    pub headers: BTreeMap<String, String>,
    /// Whether new chats start with it.
    pub on: bool,
    /// By tool: "allow", "ask" or "off". The window gives these their meaning, also for one that is not here.
    pub rules: BTreeMap<String, String>,
}

impl Server {
    /// Whether it is reached the same way, whatever else about it changed.
    pub fn same_way(&self, other: &Server) -> bool {
        (&self.command, &self.args, &self.env, &self.url, &self.headers) == (&other.command, &other.args, &other.env, &other.url, &other.headers)
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Settings {
    pub model_folders: Vec<String>,
    pub places: Vec<Place>,
    /// By model id.
    pub tuning: HashMap<String, Tuning>,
    /// A llama-server to use instead of the one in `~/.kyanite-core/engine`.
    pub engine_path: String,
    /// How many tokens a model remembers when nothing is set for it.
    pub context: u32,
    /// Minutes without a word before the graphics card is freed. 0: never.
    pub sleep_minutes: u32,
    /// Has a model sum up the older part of a chat when its memory is nearly full. The window does it.
    pub condense: bool,
    pub defaults: Defaults,
    pub prompts: Vec<Prompt>,
    pub servers: Vec<Server>,
    pub skills: Skills,
    /// Whole setups to switch a chat to. The window gives them their meaning.
    pub presets: Vec<Value>,
    pub share: Share,
    pub work: Work,
    /// Keeps the speech model loaded for as long as the app is open.
    pub speech_keep: bool,
    /// A folder with a speech model to use instead of the one that comes with the app.
    pub speech_model: String,
    /// Shows the chats in Kyanite Prism while that is open. Saved under the name that app had before.
    pub kyanite: bool,
    /// Asks GitHub now and then whether there is a newer Kyanite.
    pub update_look: bool,
    /// Closing the window leaves the app running, with an icon in the system tray.
    pub keep_running: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            model_folders: vec![root().join("models").to_string_lossy().into_owned()],
            places: vec![],
            tuning: HashMap::new(),
            engine_path: String::new(),
            context: 16384,
            sleep_minutes: 0,
            condense: true,
            defaults: Defaults::default(),
            prompts: vec![],
            servers: vec![],
            skills: Skills::default(),
            presets: vec![],
            share: Share::default(),
            work: Work::default(),
            speech_keep: false,
            speech_model: String::new(),
            kyanite: false,
            update_look: true,
            keep_running: false,
        }
    }
}

/// `KYANITE_CORE_HOME` moves it, which is also how a test keeps out of the real one.
pub fn root() -> PathBuf {
    if let Some(home) = std::env::var_os("KYANITE_CORE_HOME") {
        return home.into();
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap_or_default();
    PathBuf::from(home).join(".kyanite-core")
}

/// Written beside the old one and swapped in, so a crash half way never leaves half a file.
pub fn write(path: &Path, value: &Value) -> io::Result<()> {
    // One at a time: two saves of the same chat would trip over each other's draft.
    static TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let draft = path.with_extension("json.new");
    fs::write(&draft, serde_json::to_vec_pretty(value)?)?;
    fs::rename(draft, path)
}

pub fn settings() -> Settings {
    let _ = fs::create_dir_all(root().join("models"));
    read_settings(&root().join("settings.json")).unwrap_or_default()
}

/// Fails only when they are there but cannot be got at now, so nothing is saved over them.
fn read_settings(path: &Path) -> io::Result<Settings> {
    let mut tries = 0;
    let bytes = loop {
        match fs::read(path) {
            Ok(bytes) => break bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Settings::default()),
            // Another program may be busy with it for a moment.
            Err(_) if tries < 5 => tries += 1,
            Err(e) => return Err(e),
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
    };
    let text = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    Ok(serde_json::from_slice(text).unwrap_or_else(|_| {
        // Unreadable, perhaps from being edited by hand: keep it to be looked at, never overwrite it.
        let _ = fs::copy(path, path.with_extension("json.broken"));
        Settings::default()
    }))
}

/// Changes the parts of the settings given and leaves the rest as they are, so two windows do not undo each other.
pub fn merged(part: &Value) -> Result<Settings, String> {
    let mut now = json!(read_settings(&root().join("settings.json")).map_err(|e| format!("The settings could not be read just now, so nothing was changed: {e}"))?);
    for (name, value) in part.as_object().ok_or("Settings should be an object.")? {
        now[name] = value.clone();
    }
    serde_json::from_value(now).map_err(|e| e.to_string())
}

pub fn save_settings(settings: &Settings) -> io::Result<()> {
    write(&root().join("settings.json"), &json!(settings))
}

/// Whether an id can be the name of a file and nothing more.
pub fn plain(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn chat_path(id: &str) -> Option<PathBuf> {
    plain(id).then(|| root().join("chats").join(format!("{id}.json")))
}

/// Whether a chat has these words in its name or in anything said.
fn mentions(chat: &Value, words: &str) -> bool {
    let has = |v: &Value| v.as_str().is_some_and(|s| s.to_lowercase().contains(words));
    has(&chat["title"]) || chat["messages"].as_array().is_some_and(|all| all.iter().any(|m| has(&m["text"])))
}

/// The chats, pinned first and then newest first, without what was said in them. With words to find, only those that have them.
pub fn chats(find: &str) -> Vec<Value> {
    let words = find.trim().to_lowercase();
    let Ok(files) = fs::read_dir(root().join("chats")) else { return vec![] };
    let mut list: Vec<Value> = files
        .flatten()
        .filter(|file| file.path().extension().is_some_and(|e| e == "json"))
        .filter_map(|file| {
            let bytes = fs::read(file.path()).ok()?;
            Some((bytes.len(), serde_json::from_slice::<Value>(&bytes).ok()?))
        })
        .filter(|(_, chat)| words.is_empty() || mentions(chat, &words))
        .map(|(size, chat)| json!({ "id": chat["id"], "title": chat["title"], "updated": chat["updated"], "pinned": chat["pinned"] == true, "archived": chat["archived"] == true, "folder": chat["work"]["folder"], "size": size }))
        .collect();
    list.sort_by_key(|chat| std::cmp::Reverse((chat["pinned"] == true, chat["updated"].as_i64().unwrap_or(0))));
    list
}

pub fn chat(id: &str) -> Option<Value> {
    serde_json::from_slice(&fs::read(chat_path(id)?).ok()?).ok()
}

pub fn save_chat(id: &str, mut chat: Value) -> io::Result<()> {
    let path = chat_path(id).ok_or(io::ErrorKind::InvalidInput)?;
    if !chat.is_object() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    chat["id"] = json!(id);
    write(&path, &chat)
}

pub fn remove_chat(id: &str) -> io::Result<()> {
    fs::remove_file(chat_path(id).ok_or(io::ErrorKind::InvalidInput)?)
}

/// How much a folder and everything in it takes up.
pub fn weight(folder: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(folder) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            // Links are not followed: what they lead to is not ours.
            Ok(kind) if kind.is_dir() => weight(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map_or(0, |m| m.len()),
            _ => 0,
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_id_cannot_leave_the_folder() {
        assert!(chat_path("2026-abc").is_some());
        for bad in ["", "../settings", "a/b", "a\\b", "c:x", "a.b"] {
            assert!(chat_path(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn finding_looks_at_names_and_words() {
        let chat = json!({ "title": "Blue Gems", "messages": [{ "text": "Tell me about Kyanite" }] });
        assert!(mentions(&chat, "gems") && mentions(&chat, "kyanite") && !mentions(&chat, "ruby"));
    }

    #[test]
    fn an_address_gets_a_version_unless_it_has_one() {
        let at = |base: &str| Place { id: "a".into(), label: "A".into(), base_url: base.into(), api_key_env: String::new(), key: false, engine: false, command: String::new() }.address("models");
        assert_eq!(at("http://10.0.0.2:8080"), "http://10.0.0.2:8080/v1/models");
        assert_eq!(at("http://10.0.0.2:8080/v1/"), "http://10.0.0.2:8080/v1/models");
        assert_eq!(at("https://a.example/api"), "https://a.example/api/v1/models");
        assert_eq!(at("https://a.example/api/v4"), "https://a.example/api/v4/models");
        assert_eq!(at("https://a.example/v1beta/openai"), "https://a.example/v1beta/openai/models");
        assert_eq!(at("https://v2.example/vision"), "https://v2.example/vision/v1/models");
    }

    #[test]
    fn old_settings_still_open() {
        let kept: Settings = serde_json::from_str(r#"{"tuning":{"m":{"context":8192}}}"#).unwrap();
        assert_eq!(kept.tuning["m"].context, Some(8192));
        assert_eq!(kept.model_folders.len(), 1);
        assert!(kept.condense);
    }
}
