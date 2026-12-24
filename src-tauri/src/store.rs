//! Everything Kyanite Core keeps, as plain files anyone can open: `~/.kyanite-core/settings.json`
//! and one JSON file per chat in `~/.kyanite-core/chats`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, HashMap}, fs, io, path::{Path, PathBuf}};

/// Somewhere other than this computer's own engine that runs models and speaks the OpenAI format.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Place {
    pub id: String,
    pub label: String,
    /// With or without a trailing `/v1`.
    pub base_url: String,
    /// The name of the environment variable that holds its key. The key itself is never kept here.
    #[serde(default)]
    pub api_key_env: String,
}

/// How one model is started. What is left out is worked out by the engine.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Tuning {
    pub context: Option<u32>,
    pub gpu_layers: Option<u32>,
    /// Keeps the chat memory at half the size, for a little less exactness.
    pub small_memory: bool,
    /// More llama-server flags, as typed.
    pub extra: String,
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
    pub defaults: Defaults,
    pub prompts: Vec<Prompt>,
    pub servers: Vec<Server>,
    /// Keeps the speech model loaded for as long as the app is open.
    pub speech_keep: bool,
    /// Shows the chats in the Kyanite app while that is open.
    pub kyanite: bool,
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
            defaults: Defaults::default(),
            prompts: vec![],
            servers: vec![],
            speech_keep: false,
            kyanite: true,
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
fn write(path: &Path, value: &Value) -> io::Result<()> {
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
    let path = root().join("settings.json");
    let Ok(text) = fs::read_to_string(&path) else { return Settings::default() };
    serde_json::from_str(&text).unwrap_or_else(|_| {
        // Unreadable, perhaps from being edited by hand: keep it to be looked at, never overwrite it.
        let _ = fs::copy(&path, path.with_extension("json.broken"));
        Settings::default()
    })
}

pub fn save_settings(settings: &Settings) -> io::Result<()> {
    write(&root().join("settings.json"), &json!(settings))
}

fn chat_path(id: &str) -> Option<PathBuf> {
    let plain = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    plain.then(|| root().join("chats").join(format!("{id}.json")))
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
        .filter_map(|file| serde_json::from_slice::<Value>(&fs::read(file.path()).ok()?).ok())
        .filter(|chat| words.is_empty() || mentions(chat, &words))
        .map(|chat| json!({ "id": chat["id"], "title": chat["title"], "updated": chat["updated"], "pinned": chat["pinned"] == true }))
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
    fn old_settings_still_open() {
        let kept: Settings = serde_json::from_str(r#"{"tuning":{"m":{"context":8192}}}"#).unwrap();
        assert_eq!(kept.tuning["m"].context, Some(8192));
        assert_eq!(kept.model_folders.len(), 1);
    }
}
