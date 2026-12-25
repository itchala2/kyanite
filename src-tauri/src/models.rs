//! The model files on this computer. Nothing here knows any model by name: a model is any
//! `.gguf` file in the chosen folders, and it can see pictures if an `mmproj` file sits beside it.
//! Models as their makers put them out (safetensors) are found too, only to say what they need: the
//! engine cannot read them. Add-ons for models (LoRAs) are `.gguf` files too, and are told apart by what the file says of itself.

use serde::Serialize;
use std::{collections::HashMap, fs, io::{self, BufReader, Read, Seek, SeekFrom}, path::{Path, PathBuf}, sync::Mutex, time::SystemTime};

#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Model {
    /// The file it is started from.
    pub id: String,
    pub name: String,
    pub size: u64,
    /// The file that lets it see pictures.
    pub eyes: Option<PathBuf>,
    /// The family it is of, as its file says. Empty when it does not.
    pub family: String,
}

/// An add-on that changes how a model writes. It only fits models of its own family and size.
#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Lora {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub family: String,
    /// The model it was made for, when its file says.
    pub base: String,
}

/// A chat model in the safetensors format: a folder with its files and a `config.json`. It cannot be
/// loaded, so it is kept apart from the models that can.
#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Raw {
    /// Its folder.
    pub id: String,
    pub name: String,
    pub size: u64,
    pub files: usize,
    pub family: String,
    /// How many tokens it was made to take, when it says.
    pub context: Option<u64>,
    pub sees: bool,
}

/// What is needed out of the start of a model file.
#[derive(Clone, Default, Debug, PartialEq)]
struct Said {
    family: String,
    adapter: bool,
    base: String,
}

fn number<const N: usize>(from: &mut impl Read) -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    from.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn text(from: &mut impl Read) -> io::Result<String> {
    let length = u64::from_le_bytes(number(from)?);
    if length > 1 << 20 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = vec![0; length as usize];
    from.read_exact(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// How long a value of a kind is. None for text and lists, which say so themselves.
fn length(kind: u32) -> Option<i64> {
    Some(match kind {
        0 | 1 | 7 => 1,
        2 | 3 => 2,
        4..=6 => 4,
        10..=12 => 8,
        _ => return None,
    })
}

/// Reads the facts at the start of a `.gguf` file, only as far as they are of use.
fn facts(path: &Path) -> io::Result<Said> {
    let mut file = BufReader::new(fs::File::open(path)?);
    if &number::<4>(&mut file)? != b"GGUF" {
        return Err(io::ErrorKind::InvalidData.into());
    }
    file.seek(SeekFrom::Current(12))?; // its version, and how many tensors
    let count = u64::from_le_bytes(number(&mut file)?);
    let mut said = Said::default();
    for _ in 0..count.min(4096) {
        let name = text(&mut file)?;
        // The general facts come first. After them there may be megabytes of words.
        if !said.family.is_empty() && !said.adapter && !name.starts_with("general.") {
            break;
        }
        match u32::from_le_bytes(number(&mut file)?) {
            8 => {
                let value = text(&mut file)?;
                match name.as_str() {
                    "general.architecture" => said.family = value,
                    "general.type" => said.adapter = value == "adapter",
                    "adapter.type" => said.adapter = true,
                    "general.base_model.0.name" => said.base = value,
                    _ => {}
                }
            }
            9 => {
                let kind = u32::from_le_bytes(number(&mut file)?);
                let many = u64::from_le_bytes(number(&mut file)?);
                match length(kind) {
                    Some(size) => {
                        file.seek_relative(size * many.min(1 << 32) as i64)?;
                    }
                    None if kind == 8 => {
                        for _ in 0..many {
                            text(&mut file)?;
                        }
                    }
                    None => return Err(io::ErrorKind::InvalidData.into()),
                }
            }
            kind => file.seek_relative(length(kind).ok_or(io::ErrorKind::InvalidData)?)?,
        }
    }
    Ok(said)
}

/// The same, read once for each file and kept until it changes.
fn known(path: &Path) -> Said {
    type Seen = HashMap<PathBuf, (Option<SystemTime>, Said)>;
    static SEEN: Mutex<Option<Seen>> = Mutex::new(None);
    let changed = fs::metadata(path).and_then(|m| m.modified()).ok();
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let seen = seen.get_or_insert_default();
    if let Some((_, said)) = seen.get(path).filter(|(when, _)| *when == changed) {
        return said.clone();
    }
    let said = facts(path).unwrap_or_default();
    seen.insert(path.into(), (changed, said.clone()));
    said
}

/// `name-00001-of-00003` → (`name`, 1, 3).
pub fn part(stem: &str) -> Option<(&str, u32, u32)> {
    let (front, total) = stem.rsplit_once("-of-")?;
    let (name, number) = front.rsplit_once('-')?;
    let digits = |s: &str| if s.len() == 5 && s.bytes().all(|b| b.is_ascii_digit()) { s.parse().ok() } else { None };
    Some((name, digits(number)?, digits(total)?))
}

#[derive(Default)]
pub struct Found {
    pub models: Vec<Model>,
    pub loras: Vec<Lora>,
    pub raw: Vec<Raw>,
}

/// Families made the same way that do not chat: they listen, or read the words for picture models.
const NO_CHAT: [&str; 4] = ["whisper", "t5", "mt5", "umt5"];

/// The model a folder with safetensors files in it holds, if it is one to chat with. Loose files,
/// picture models and add-ons have no such `config.json`.
fn raw(folder: &Path, files: usize, size: u64) -> Option<Raw> {
    let config: serde_json::Value = serde_json::from_slice(&fs::read(folder.join("config.json")).ok()?).ok()?;
    let family = config["model_type"].as_str().unwrap_or_default().to_owned();
    let writes = |a: &serde_json::Value| a.as_str().is_some_and(|a| a.contains("ForCausalLM") || a.contains("ForConditionalGeneration"));
    if NO_CHAT.contains(&family.as_str()) || !config["architectures"].as_array()?.iter().any(writes) {
        return None;
    }
    // Hugging Face's own tools keep a model as `models--maker--name/snapshots/<numbers>`.
    let called = |p: &Path| p.file_name().map(|n| n.to_string_lossy().into_owned());
    let name = match folder.parent().filter(|p| p.ends_with("snapshots")).and_then(Path::parent).and_then(called) {
        Some(kept) => kept.rsplit("--").next().unwrap_or_default().to_owned(),
        None => called(folder)?,
    };
    let context = config["text_config"]["max_position_embeddings"].as_u64().or(config["max_position_embeddings"].as_u64());
    Some(Raw { id: folder.to_string_lossy().into_owned(), name, size, files, family, context, sees: config["vision_config"].is_object() })
}

fn look(folder: &Path, depth: u8, out: &mut Found) {
    let Ok(entries) = fs::read_dir(folder) else { return };
    let mut files = vec![];
    let (mut parts, mut weight) = (0, 0);
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth > 0 {
                look(&path, depth - 1, out);
            }
        } else if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("gguf")) {
            let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            files.push((path, stem, size));
        } else if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("safetensors")) {
            parts += 1;
            weight += fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        }
    }
    if parts > 0 {
        out.raw.extend(raw(folder, parts, weight));
    }
    files.sort();
    let is_eyes = |stem: &str| stem.to_lowercase().contains("mmproj");
    let eyes = files.iter().find(|(_, stem, _)| is_eyes(stem)).map(|(path, ..)| path.clone());
    for (path, stem, size) in &files {
        if is_eyes(stem) {
            continue;
        }
        let (name, size) = match part(stem) {
            // The first part stands for the whole model; the engine finds the others itself.
            Some((name, 1, _)) => (name, files.iter().filter(|(_, s, _)| part(s).is_some_and(|(n, ..)| n == name)).map(|f| f.2).sum()),
            Some(_) => continue,
            None => (stem.as_str(), *size),
        };
        let said = known(path);
        let (path, name) = (path.to_string_lossy().into_owned(), name.to_owned());
        if said.adapter {
            out.loras.push(Lora { path, name, size, family: said.family, base: said.base });
        } else {
            out.models.push(Model { id: path, name, size, eyes: eyes.clone(), family: said.family });
        }
    }
}

pub fn find(folders: &[String]) -> Found {
    let mut out = Found::default();
    for folder in folders {
        look(Path::new(folder), 4, &mut out);
    }
    out.models.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    out.models.dedup_by(|a, b| a.id == b.id);
    out.loras.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.path.cmp(&b.path)));
    out.loras.dedup_by(|a, b| a.path == b.path);
    out.raw.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    out.raw.dedup_by(|a, b| a.id == b.id);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_are_one_model_and_eyes_are_not_a_model() {
        let dir = std::env::temp_dir().join(format!("kyanite-core-models-{}", std::process::id()));
        let deep = dir.join("maker/big");
        fs::create_dir_all(&deep).unwrap();
        for (name, size) in [("big-Q4-00001-of-00002.gguf", 10), ("big-Q4-00002-of-00002.gguf", 5), ("mmproj-F16.gguf", 1), ("notes.txt", 9)] {
            fs::write(deep.join(name), vec![0; size]).unwrap();
        }
        fs::write(dir.join("small.gguf"), [0; 3]).unwrap();
        let folder = dir.to_string_lossy().into_owned();
        let found = find(&[folder.clone(), folder]).models;
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found.iter().map(|m| (m.name.as_str(), m.size, m.eyes.is_some())).collect::<Vec<_>>(), [("big-Q4", 15, true), ("small", 3, false)]);
    }

    #[test]
    fn safetensors_to_chat_with_are_found_and_kept_apart() {
        let dir = std::env::temp_dir().join(format!("kyanite-core-raw-{}", std::process::id()));
        let make = |at: &str, config: &str, files: &[&str]| {
            fs::create_dir_all(dir.join(at)).unwrap();
            if !config.is_empty() {
                fs::write(dir.join(at).join("config.json"), config).unwrap();
            }
            files.iter().for_each(|f| fs::write(dir.join(at).join(f), [0; 4]).unwrap());
        };
        make("Big-1", r#"{"architectures":["BigForConditionalGeneration"],"model_type":"big","text_config":{"max_position_embeddings":1048576},"vision_config":{}}"#, &["model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors"]);
        make("models--maker--Small-2B/snapshots/0a1b", r#"{"architectures":["SmallForCausalLM"],"model_type":"small","max_position_embeddings":4096}"#, &["model.safetensors"]);
        make("words", r#"{"architectures":["T5ForConditionalGeneration"],"model_type":"t5"}"#, &["model.safetensors"]);
        make("pictures", "", &["dream.safetensors"]);
        make("unread", "not json", &["model.safetensors"]);
        make("empty", r#"{"architectures":["SmallForCausalLM"]}"#, &[]);
        let folder = dir.to_string_lossy().into_owned();
        let found = find(&[folder.clone(), folder]);
        fs::remove_dir_all(&dir).unwrap();
        assert!(found.models.is_empty() && found.loras.is_empty());
        let seen: Vec<_> = found.raw.iter().map(|r| (r.name.as_str(), r.size, r.files, r.context, r.sees)).collect();
        assert_eq!(seen, [("Big-1", 8, 2, Some(1048576), true), ("Small-2B", 4, 1, Some(4096), false)]);
    }

    #[test]
    fn an_add_on_is_told_from_a_model() {
        let text = |s: &str| [&(s.len() as u64).to_le_bytes()[..], s.as_bytes()].concat();
        let fact = |name: &str, value: &str| [text(name), 8u32.to_le_bytes().into(), text(value)].concat();
        let head = |count: u64| [&b"GGUF"[..], &3u32.to_le_bytes(), &0u64.to_le_bytes(), &count.to_le_bytes()].concat();
        let list = [text("general.tags"), 9u32.to_le_bytes().into(), 8u32.to_le_bytes().into(), 2u64.to_le_bytes().into(), text("a"), text("b")].concat();
        let dir = std::env::temp_dir().join(format!("kyanite-core-loras-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("style.gguf"), [head(4), fact("general.architecture", "qwen3"), list, fact("general.type", "adapter"), fact("general.base_model.0.name", "Qwen3 8B")].concat()).unwrap();
        fs::write(dir.join("talker.gguf"), [head(2), fact("general.architecture", "llama"), fact("llama.other", "x")].concat()).unwrap();
        let found = find(&[dir.to_string_lossy().into_owned()]);
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!((found.loras.len(), found.loras[0].family.as_str(), found.loras[0].base.as_str()), (1, "qwen3", "Qwen3 8B"));
        assert_eq!((found.models.len(), found.models[0].family.as_str()), (1, "llama"));
    }
}
