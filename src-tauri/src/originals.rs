//! The files you put in chats, whole, in `~/.kyanite-core/files`. A chat itself only keeps what a
//! model can take: the words of a document, a smaller copy of a picture. Here they are named by
//! what is in them, so the same file in two chats is kept once.

use crate::store;
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, path::{Path, PathBuf}, time::Duration};

const CHATS: &str = "chats";
const FILES: &str = "files";

fn is_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn path(id: &str) -> Option<PathBuf> {
    is_id(id).then(|| store::root().join(FILES).join(id)).filter(|p| p.is_file())
}

/// Keeps a file and says by what id.
pub fn keep(bytes: &[u8]) -> Result<String, String> {
    keep_in(&store::root().join(FILES), bytes).map_err(|e| format!("The file could not be kept: {e}"))
}

fn keep_in(folder: &Path, bytes: &[u8]) -> std::io::Result<String> {
    let id: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    let path = folder.join(&id);
    if !path.exists() {
        fs::create_dir_all(folder)?;
        // Whole or not at all.
        let draft = folder.join(format!("{id}.{}.new", crate::engine::secret()));
        fs::write(&draft, bytes)?;
        fs::rename(draft, path)?;
    }
    Ok(id)
}

/// Lets go of the files no chat has any more. Ones kept only just now may be in a message still being
/// written, so those are left, unless they are `known` to be of a chat that is gone.
pub fn sweep(known: &[String]) {
    let _ = sweep_in(&store::root(), known, Duration::from_secs(24 * 60 * 60));
}

/// The files a chat has.
pub fn of(chat: &str) -> Vec<String> {
    let found: HashSet<String> = chat.split('"').filter(|word| is_id(word)).map(str::to_owned).collect();
    found.into_iter().collect()
}

fn sweep_in(root: &Path, known: &[String], young: Duration) -> std::io::Result<()> {
    let Ok(kept) = fs::read_dir(root.join(FILES)) else { return Ok(()) };
    let mut unused: Vec<PathBuf> = kept
        .flatten()
        .filter(|file| {
            let old = file.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age >= young);
            old || known.iter().any(|id| file.file_name() == id.as_str())
        })
        .map(|file| file.path())
        .collect();
    if unused.is_empty() {
        return Ok(());
    }
    if let Ok(chats) = fs::read_dir(root.join(CHATS)) {
        for chat in chats {
            // If one chat cannot be read, there is no knowing what it has: nothing goes.
            let words = String::from_utf8_lossy(&fs::read(chat?.path())?).into_owned();
            let has = of(&words);
            unused.retain(|file| !has.iter().any(|id| file.file_name().is_some_and(|n| n == id.as_str())));
        }
    }
    unused.iter().try_for_each(fs::remove_file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_go_with_the_last_chat_that_has_them() {
        let root = std::env::temp_dir().join(format!("kyanite-originals-{}", std::process::id()));
        fs::create_dir_all(root.join(CHATS)).unwrap();
        let folder = root.join(FILES);
        let [shared, own, loose] = [b"shared", b"own---", b"loose-"].map(|b| keep_in(&folder, b).unwrap());
        assert_eq!(keep_in(&folder, b"shared").unwrap(), shared);
        let gone = format!(r#"{{"a":"{shared}","b":"{own}"}}"#);
        fs::write(root.join(CHATS).join("other.json"), format!(r#"{{"original": {{"id": "{shared}"}}}}"#)).unwrap();
        let day = Duration::from_secs(60);
        sweep_in(&root, &of(&gone), day).unwrap();
        let there = |id: &str| folder.join(id).exists();
        assert!(there(&shared) && !there(&own) && there(&loose));
        // An old one that no chat has goes too.
        sweep_in(&root, &[], Duration::ZERO).unwrap();
        assert!(there(&shared) && !there(&loose));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_id_is_never_a_path() {
        for bad in ["", "../settings.json", &"g".repeat(64), &"A".repeat(64)] {
            assert!(!is_id(bad), "{bad}");
        }
    }
}
