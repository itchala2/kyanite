//! The model files on this computer. Nothing here knows any model by name: a model is any
//! `.gguf` file in the chosen folders, and it can see pictures if an `mmproj` file sits beside it.

use serde::Serialize;
use std::{fs, path::{Path, PathBuf}};

#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Model {
    /// The file it is started from.
    pub id: String,
    pub name: String,
    pub size: u64,
    /// The file that lets it see pictures.
    pub eyes: Option<PathBuf>,
}

/// `name-00001-of-00003` → (`name`, 1).
fn shard(stem: &str) -> Option<(&str, u32)> {
    let (front, total) = stem.rsplit_once("-of-")?;
    let (name, number) = front.rsplit_once('-')?;
    let digits = |s: &str| s.len() == 5 && s.bytes().all(|b| b.is_ascii_digit());
    (digits(total) && digits(number)).then(|| (name, number.parse().unwrap_or(0)))
}

fn look(folder: &Path, depth: u8, out: &mut Vec<Model>) {
    let Ok(entries) = fs::read_dir(folder) else { return };
    let mut files = vec![];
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
        }
    }
    files.sort();
    let is_eyes = |stem: &str| stem.to_lowercase().contains("mmproj");
    let eyes = files.iter().find(|(_, stem, _)| is_eyes(stem)).map(|(path, ..)| path.clone());
    for (path, stem, size) in &files {
        if is_eyes(stem) {
            continue;
        }
        let (name, size) = match shard(stem) {
            // The first part stands for the whole model; the engine finds the others itself.
            Some((name, 1)) => (name, files.iter().filter(|(_, s, _)| shard(s).is_some_and(|(n, _)| n == name)).map(|f| f.2).sum()),
            Some(_) => continue,
            None => (stem.as_str(), *size),
        };
        out.push(Model { id: path.to_string_lossy().into_owned(), name: name.to_owned(), size, eyes: eyes.clone() });
    }
}

pub fn find(folders: &[String]) -> Vec<Model> {
    let mut out = vec![];
    for folder in folders {
        look(Path::new(folder), 4, &mut out);
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    out.dedup_by(|a, b| a.id == b.id);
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
        let found = find(&[folder.clone(), folder]);
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found.iter().map(|m| (m.name.as_str(), m.size, m.eyes.is_some())).collect::<Vec<_>>(), [("big-Q4", 15, true), ("small", 3, false)]);
    }
}
