//! The model files on this computer. Nothing here knows any model by name: a model is any
//! `.gguf` file in the chosen folders, and it can see pictures if an `mmproj` file sits beside it.
//! Models as their makers put them out (safetensors) are found too, only to say what they need: the
//! engine cannot read them. Add-ons for models (LoRAs) are `.gguf` files too, and are told apart by what the file says of itself.

use serde::Serialize;
use std::{collections::HashMap, fs, io::{self, BufReader, Read}, path::{Path, PathBuf}, sync::Mutex, time::SystemTime};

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
    /// It is made of experts, of which it uses a few at a time.
    pub experts: bool,
    /// What can guess ahead for it is part of the model itself.
    pub guesses: bool,
    /// A small file that guesses ahead for it.
    pub guesser: Option<PathBuf>,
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
    experts: bool,
    guesses: bool,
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

/// Reads the facts at the start of a `.gguf` file, only as far as they are of use. What was read before
/// something went wrong still counts.
fn facts(path: &Path) -> Said {
    let mut said = Said::default();
    let _ = read(path, &mut said);
    said
}

fn read(path: &Path, said: &mut Said) -> io::Result<()> {
    let mut file = BufReader::new(fs::File::open(path)?);
    if &number::<4>(&mut file)? != b"GGUF" {
        return Err(io::ErrorKind::InvalidData.into());
    }
    file.seek_relative(4)?; // its version
    let tensors = u64::from_le_bytes(number(&mut file)?);
    let count = u64::from_le_bytes(number(&mut file)?);
    // Its last layers may be there to guess ahead. Not every file that says so still has them.
    let mut may_guess = false;
    for _ in 0..count.min(65_536) {
        let name = text(&mut file)?;
        // After the facts there may be megabytes of words.
        if !said.family.is_empty() && !said.adapter && !may_guess && name.starts_with("tokenizer.") {
            return Ok(());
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
            4 => {
                let value = u32::from_le_bytes(number(&mut file)?);
                if name.ends_with(".expert_count") {
                    said.experts = value > 0;
                } else if name.ends_with(".nextn_predict_layers") {
                    may_guess = value > 0;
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
    // A later part of a model says no family.
    if may_guess || said.family.is_empty() {
        for _ in 0..tensors.min(1 << 20) {
            if text(&mut file)?.contains(".nextn.") {
                said.guesses = true;
                break;
            }
            let sides = u32::from_le_bytes(number(&mut file)?).min(8);
            file.seek_relative(sides as i64 * 8 + 12)?;
        }
    }
    Ok(())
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
    let said = facts(path);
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

/// What a helper file guesses for, out of its name: `mtp-Big-7B-Q8_0` → `big-7b`. None for a file that is no such helper.
pub fn guesses_for(stem: &str) -> Option<String> {
    let low = stem.to_lowercase();
    let rest = GUESSERS.iter().find_map(|start| low.strip_prefix(start)?.strip_prefix(['-', '_', '.']))?;
    let kind = crate::hub::squeezed(rest).0.to_lowercase();
    Some(if kind.is_empty() { rest } else { rest.strip_suffix(&kind).unwrap_or(rest) }.trim_end_matches(['-', '_', '.']).to_owned())
}

/// Whether a model called `name` is the one `of` names, whatever comes after it. Both in small letters.
pub fn is_of(name: &str, of: &str) -> bool {
    !of.is_empty() && name.strip_prefix(of).is_some_and(|rest| !rest.starts_with(|c: char| c.is_alphanumeric()))
}

/// How the names of helper files start, the best kind first.
pub const GUESSERS: [&str; 6] = ["mtp", "dflash2", "dflash", "dspark", "eagle3", "draft"];

/// What the engine calls the way a helper file guesses, told by its name and by what it says it is.
pub fn way(file: &Path) -> &'static str {
    let said = known(file);
    way_of(&file.file_stem().unwrap_or_default().to_string_lossy(), &said)
}

fn way_of(name: &str, said: &Said) -> &'static str {
    let told = format!("{name} {}", said.family).to_lowercase();
    let is = |words: &[&str]| words.iter().any(|w| told.contains(w));
    if is(&["dflash", "dspark", "lilicorr"]) {
        // This one runs the whole family.
        "draft-dflash"
    } else if is(&["eagle"]) {
        "draft-eagle3"
    } else if is(&["mtp", "assistant"]) || said.guesses {
        "draft-mtp"
    } else {
        // A small model like any other.
        "draft-simple"
    }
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
    let guessers: Vec<_> = files.iter().filter_map(|(path, stem, _)| Some((guesses_for(stem)?, path))).collect();
    for (path, stem, size) in &files {
        if is_eyes(stem) || guessers.iter().any(|(_, of)| *of == path) {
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
            // Any version of the model it was made for, whatever comes after its name.
            let low = name.to_lowercase();
            let guesser = guessers.iter().find(|(of, _)| is_of(&low, of)).map(|(_, path)| (*path).clone());
            let guesses = said.guesses || files.iter().any(|(path, s, _)| part(s).is_some_and(|(n, number, _)| n == name && number > 1) && known(path).guesses);
            out.models.push(Model { id: path, name, size, eyes: eyes.clone(), family: said.family, experts: said.experts, guesses, guesser });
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
    fn what_guesses_ahead_is_found() {
        for (name, of) in [("mtp-gemma-4-E2B-it", Some("gemma-4-e2b-it")), ("mtp-Qwen4-35B-A3B-Q8_0", Some("qwen4-35b-a3b")), ("dflash-Big-7B-UD-Q4_K_M", Some("big-7b")), ("draftsman-7B", None), ("Big-7B-Q4_0", None)] {
            assert_eq!(guesses_for(name).as_deref(), of, "{name}");
        }
        let said = |family: &str, guesses| Said { family: family.into(), guesses, ..Default::default() };
        for (name, family, guesses, is) in [("my-pick", "gemma4-assistant", false, "draft-mtp"), ("Qwen3-4B-DFlash", "qwen3", false, "draft-dflash"), ("Tiny-1B-Q8_0", "qwen3", false, "draft-simple"), ("x", "qwen4exp", true, "draft-mtp"), ("Qwen3-eagle3", "llama", false, "draft-eagle3")] {
            assert_eq!(way_of(name, &said(family, guesses)), is, "{name}");
        }
        assert_eq!(guesses_for("dflash2-Big-7B-Q8_0").as_deref(), Some("big-7b"));
        let word = |s: &str| [&(s.len() as u64).to_le_bytes()[..], s.as_bytes()].concat();
        let number = |name: &str, n: u32| [word(name), 4u32.to_le_bytes().to_vec(), n.to_le_bytes().to_vec()].concat();
        let tensor = |name: &str| [word(name), 1u32.to_le_bytes().to_vec(), vec![0; 20]].concat();
        let file = |tensors: &[&str]| {
            let facts = [[word("general.architecture"), 8u32.to_le_bytes().to_vec(), word("big")].concat(), number("big.expert_count", 8), number("big.nextn_predict_layers", 1), number("tokenizer.x", 1)];
            [b"GGUF\x03\0\0\0".to_vec(), (tensors.len() as u64).to_le_bytes().to_vec(), 4u64.to_le_bytes().to_vec(), facts.concat(), tensors.iter().map(|t| tensor(t)).collect::<Vec<_>>().concat()].concat()
        };
        let dir = std::env::temp_dir().join(format!("kyanite-core-guess-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Big-7B-Q4_0.gguf"), file(&["blk.0.x", "blk.1.nextn.y"])).unwrap();
        fs::write(dir.join("Other-7B-Q4_0.gguf"), file(&["blk.0.x"])).unwrap();
        fs::write(dir.join("mtp-Other-7B-Q8_0.gguf"), file(&["blk.0.x"])).unwrap();
        let found = find(&[dir.to_string_lossy().into_owned()]).models;
        fs::remove_dir_all(&dir).unwrap();
        let seen: Vec<_> = found.iter().map(|m| (m.name.as_str(), m.experts, m.guesses, m.guesser.is_some())).collect();
        assert_eq!(seen, [("Big-7B-Q4_0", true, true, false), ("Other-7B-Q4_0", true, false, true)]);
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
