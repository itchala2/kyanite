//! Lets a model work in a folder on this computer: read, change and look through files, and run
//! commands. The window asks you first where that is called for (`work.ts`).
//!
//! File tools stay inside the folder. A command is a real one and can do whatever you can.
//! What every change replaced is kept in `~/.kyanite-core/undo/<chat>`, so it can be put back.

use crate::{engine, skills, store};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{io::{AsyncRead, AsyncReadExt}, process::{Child, Command}};

/// Folders full of what can be made or fetched again. Not looked through for what a command changed.
const BULK: [&str; 15] = [".git", "node_modules", "target", ".next", ".nuxt", ".venv", "venv", "__pycache__", ".gradle", ".godot", ".cache", "Library", "Temp", ".vs", "obj"];
/// A command can change anything, so the folder is copied before the first one. This much of it.
const LARGEST: u64 = 5_000_000;
const MOST_FILES: usize = 20_000;
const MOST: u64 = 300_000_000;

// ── Where it may go ─────────────────────────────────────

pub fn root(folder: &str) -> Result<PathBuf, String> {
    skills::dunce(Path::new(folder)).filter(|p| p.is_dir()).ok_or_else(|| "The folder this chat works in is not there any more.".into())
}

/// The real place a path leads to, links and all, whether or not there is anything there yet.
fn real(path: &Path) -> Option<PathBuf> {
    let mut flat = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                flat.pop();
            }
            Component::CurDir => {}
            // No name has one. `\??\UNC\…` leads to another computer, wherever in a path it is.
            Component::Normal(name) if cfg!(windows) && name.to_string_lossy().contains('?') => return None,
            other => flat.push(other),
        }
    }
    let mut missing = vec![];
    let mut at = flat.as_path();
    loop {
        if let Some(found) = skills::dunce(at) {
            return Some(missing.iter().rev().fold(found, |p, name| p.join(name)));
        }
        // A link to nowhere looks like it is not there, and would be followed all the same.
        if fs::symlink_metadata(at).is_ok() {
            return None;
        }
        missing.push(at.file_name()?.to_owned());
        at = at.parent()?;
    }
}

/// Whether a path is on another computer, or a device. Only looking whether it is there would already reach out to it.
fn elsewhere(root: &Path, path: &str) -> bool {
    let flat = |p: &str| p.replace('/', "\\").to_lowercase();
    let path = flat(path.trim());
    cfg!(windows) && path.starts_with("\\\\") && !path.starts_with(&(flat(&root.to_string_lossy()) + "\\"))
}

fn inside(root: &Path, path: &str) -> Result<PathBuf, String> {
    let path = path.trim();
    if elsewhere(root, path) {
        return Err("That is on another computer. Only paths in the folder you work in can be used.".into());
    }
    let full = real(&root.join(if path.is_empty() { "." } else { path })).ok_or("That path cannot be used.")?;
    if full.starts_with(root) {
        // `file.txt:other` is a hidden second file on Windows, not a file of that name.
        let odd = cfg!(windows) && full.strip_prefix(root).is_ok_and(|p| p.to_string_lossy().contains(':'));
        return if odd { Err("That path cannot be used.".into()) } else { Ok(full) };
    }
    Err(format!("That is outside the folder you work in, which is {}. Only paths in it can be used.", root.display()))
}

/// Skills may be read too, wherever they are.
fn readable(root: &Path, path: &str) -> Result<PathBuf, String> {
    inside(root, path).or_else(|why| if elsewhere(root, path) { Err(why) } else { real(Path::new(path.trim())).filter(|p| skills::holds(p)).ok_or(why) })
}

/// Files that make other programs do something by themselves: changing one is as good as running a command.
const STARTERS: [&str; 10] = [".git", ".githooks", ".husky", ".vscode", ".idea", ".claude", ".codex", ".cursor", "windowspowershell", "powershell"];

/// Whether a change is to such a file, by where its path really leads.
pub fn touchy(folder: &str, args: &Value) -> Result<bool, String> {
    let root = root(folder)?;
    let own = real(&store::root());
    Ok(["path", "from", "to"].iter().filter_map(|name| inside(&root, args[name].as_str()?).ok()).any(|path| {
        let named = path.strip_prefix(&root).unwrap_or(&path).components().any(|part| {
            // Windows leaves dots and spaces at the end of a name out.
            let part = part.as_os_str().to_string_lossy().to_lowercase();
            STARTERS.contains(&part.trim_end_matches(['.', ' ']))
        });
        named || own.as_ref().is_some_and(|own| path.starts_with(own)) || path.to_string_lossy().to_lowercase().replace('\\', "/").contains("/start menu/")
    }))
}

fn short(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

// ── What was there before ───────────────────────────────

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Changed {
    /// From the folder.
    pub path: String,
    /// What was in it, by the name it is kept under. None: there was no such file.
    pub before: Option<String>,
    pub after: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Change {
    pub call: String,
    pub folder: String,
    pub at: u64,
    pub files: Vec<Changed>,
    /// Changed by a command, but too big or too many for what was there to have been kept.
    #[serde(default)]
    pub missed: Vec<String>,
    #[serde(default)]
    pub undone: bool,
}

struct Shelf(PathBuf);

impl Shelf {
    fn of(chat: &str) -> Result<Shelf, String> {
        if !store::plain(chat) {
            return Err("There is no such chat.".into());
        }
        Ok(Shelf(store::root().join("undo").join(chat)))
    }

    fn keep(&self, bytes: &[u8]) -> Result<String, String> {
        let name: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        let path = self.0.join("kept").join(&name);
        if !path.exists() {
            fs::create_dir_all(path.parent().unwrap()).and_then(|_| fs::write(&path, bytes)).map_err(|e| format!("What was there before could not be kept, so nothing was changed: {e}"))?;
        }
        Ok(name)
    }

    fn kept(&self, name: &str) -> Result<Vec<u8>, String> {
        if name.len() != 64 || !name.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("What was kept cannot be found.".into());
        }
        fs::read(self.0.join("kept").join(name)).map_err(|_| "What was there before is no longer kept.".into())
    }

    fn at(&self, call: &str) -> PathBuf {
        // Other places make up names for their calls that may not do as the name of a file.
        let name: String = Sha256::digest(call.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
        self.0.join("changes").join(format!("{name}.json"))
    }

    fn write(&self, change: &Change) -> Result<(), String> {
        let path = self.at(&change.call);
        fs::create_dir_all(path.parent().unwrap()).and_then(|_| fs::write(path, serde_json::to_vec(change)?)).map_err(|e| e.to_string())
    }

    fn change(&self, call: &str) -> Result<Change, String> {
        serde_json::from_slice(&fs::read(self.at(call)).map_err(|_| "What was there before is no longer kept.")?).map_err(|e| e.to_string())
    }
}

/// One file as it is about to become.
struct Step {
    path: PathBuf,
    before: Option<Vec<u8>>,
    after: Option<Vec<u8>>,
}

fn now(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{} could not be read: {e}", path.display())),
    }
}

fn put(path: &Path, bytes: Option<&[u8]>) -> Result<(), String> {
    let done = match bytes {
        Some(bytes) => path.parent().map_or(Ok(()), fs::create_dir_all).and_then(|_| fs::write(path, bytes)),
        None => fs::remove_file(path).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }),
    };
    done.map_err(|e| format!("{} could not be changed: {e}", path.display()))
}

fn seconds() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Puts a change back as it was, or does it again. Says which files have changed since, and then
/// leaves everything alone unless told not to mind.
pub fn undo(chat: &str, call: &str, back: bool, anyway: bool) -> Result<Value, String> {
    let shelf = Shelf::of(chat)?;
    let mut change = shelf.change(call)?;
    let root = root(&change.folder)?;
    let mut steps = vec![];
    let mut since = vec![];
    for file in &mut change.files {
        let path = inside(&root, &file.path)?;
        let (from, to) = if back { (&mut file.after, &file.before) } else { (&mut file.before, &file.after) };
        let there = now(&path)?;
        let name = there.as_deref().map(|b| Sha256::digest(b).iter().map(|b| format!("{b:02x}")).collect::<String>());
        if name == *to {
            continue;
        }
        if name != *from {
            since.push(file.path.clone());
            // What is there now takes the place of what was, so doing it the other way round brings it back.
            if anyway {
                *from = there.as_deref().map(|b| shelf.keep(b)).transpose()?;
            }
        }
        steps.push((path, to.as_deref().map(|name| shelf.kept(name)).transpose()?));
    }
    if !since.is_empty() && !anyway {
        return Ok(json!({ "done": false, "since": since }));
    }
    shelf.write(&change)?;
    for (path, bytes) in &steps {
        put(path, bytes.as_deref())?;
    }
    // Folders with nothing left in them were made for the files that are gone.
    for (path, _) in steps.iter().filter(|(_, bytes)| bytes.is_none()) {
        for folder in path.ancestors().skip(1).take_while(|f| *f != root && f.starts_with(&root)) {
            if fs::remove_dir(folder).is_err() {
                break;
            }
        }
    }
    change.undone = back;
    shelf.write(&change)?;
    Ok(json!({ "done": true }))
}

fn words(bytes: Option<&[u8]>) -> Value {
    match bytes {
        None => Value::Null,
        Some(b) if b.len() > 2_000_000 => json!({ "bytes": b.len(), "big": true }),
        // Words with a zero among them are still words, and shown: they may be there to hide the rest.
        Some(b) if b.contains(&0) && std::str::from_utf8(b).is_err() => json!({ "bytes": b.len() }),
        Some(b) => json!({ "text": String::from_utf8_lossy(b) }),
    }
}

/// A change with what was and is in each file, to be shown side by side.
pub fn shown(chat: &str, call: &str) -> Result<Value, String> {
    let shelf = Shelf::of(chat)?;
    let change = shelf.change(call)?;
    let get = |name: &Option<String>| words(name.as_deref().and_then(|n| shelf.kept(n).ok()).as_deref());
    let files: Vec<Value> = change.files.iter().take(60).map(|f| json!({ "path": f.path, "before": get(&f.before), "after": get(&f.after) })).collect();
    Ok(json!({ "files": files, "more": change.files.len().saturating_sub(60), "missed": change.missed, "undone": change.undone }))
}

pub fn forget(chat: &str) {
    if let Ok(shelf) = Shelf::of(chat) {
        let _ = fs::remove_dir_all(shelf.0);
    }
}

// ── What a command changes ──────────────────────────────

#[derive(Clone, PartialEq)]
struct Mark {
    size: u64,
    changed: Option<SystemTime>,
    /// None: seen, but not kept.
    kept: Option<String>,
}

/// How a folder stood, by chat and folder. Kept between commands, so only what is new is read again.
type Marks = HashMap<String, Mark>;

fn survey(root: &Path, shelf: &Shelf, before: &Marks) -> Marks {
    let mut marks = Marks::new();
    let mut total = 0;
    let mut folders = vec![root.to_owned()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            if marks.len() >= MOST_FILES {
                return marks;
            }
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            if kind.is_dir() {
                if !BULK.iter().any(|b| entry.file_name() == *b) {
                    folders.push(path);
                }
            } else if kind.is_file() {
                let Ok(about) = entry.metadata() else { continue };
                let (name, size, changed) = (short(root, &path), about.len(), about.modified().ok());
                let same = before.get(&name).filter(|m| m.size == size && m.changed == changed && m.kept.is_some());
                let kept = match same {
                    Some(mark) => mark.kept.clone(),
                    None if size <= LARGEST && total + size <= MOST => fs::read(&path).ok().and_then(|bytes| shelf.keep(&bytes).ok()),
                    None => None,
                };
                total += if kept.is_some() { size } else { 0 };
                marks.insert(name, Mark { size, changed, kept });
            }
        }
    }
    marks
}

fn compare(before: &Marks, after: &Marks) -> (Vec<Changed>, Vec<String>) {
    let (mut files, mut missed) = (vec![], vec![]);
    let mut names: Vec<&String> = before.keys().chain(after.keys().filter(|n| !before.contains_key(*n))).collect();
    names.sort();
    // With more files than are looked at, one that is missing may only not have been reached.
    let all = before.len() < MOST_FILES && after.len() < MOST_FILES;
    for name in names {
        let (was, is) = (before.get(name), after.get(name));
        if was == is || (!all && (was.is_none() || is.is_none())) {
            continue;
        }
        let lost = |m: Option<&Mark>| m.is_some_and(|m| m.kept.is_none());
        if lost(was) || lost(is) {
            if was.map(|m| (m.size, m.changed)) != is.map(|m| (m.size, m.changed)) {
                missed.push(name.clone());
            }
            continue;
        }
        let change = Changed { path: name.clone(), before: was.and_then(|m| m.kept.clone()), after: is.and_then(|m| m.kept.clone()) };
        // Only touched, not changed.
        if change.before != change.after {
            files.push(change);
        }
    }
    (files, missed)
}

// ── The tools ───────────────────────────────────────────

fn arg<'a>(args: &'a Value, name: &str) -> &'a str {
    args[name].as_str().unwrap_or_default()
}

fn needed<'a>(args: &'a Value, name: &str) -> Result<&'a str, String> {
    args[name].as_str().ok_or_else(|| format!("\"{name}\" is missing. It should be text."))
}

fn whole(args: &Value, name: &str) -> Option<usize> {
    args[name].as_u64().or_else(|| args[name].as_str()?.trim().parse().ok()).map(|n| n as usize)
}

fn as_text(path: &str, bytes: Vec<u8>) -> Result<String, String> {
    if bytes.contains(&0) {
        return Err(format!("{path} is not a text file."));
    }
    String::from_utf8(bytes).map_err(|_| format!("{path} is not in a form of text this can change (UTF-8)."))
}

/// What a tool that changes files is about to do, with nothing done yet.
fn plan(root: &Path, tool: &str, args: &Value) -> Result<(Vec<Step>, String), String> {
    let named = needed(args, if tool == "move_file" { "from" } else { "path" })?;
    let path = inside(root, named)?;
    if path == root || path.is_dir() {
        return Err(format!("{named} is a folder, not a file."));
    }
    let before = now(&path)?;
    let missing = || format!("There is no file {named}. Use list_files to see what there is.");
    Ok(match tool {
        "write_file" => {
            let mut text = needed(args, "text")?.to_owned();
            if before.as_ref().is_some_and(|b| windows_ends(&String::from_utf8_lossy(b))) {
                text = text.replace("\r\n", "\n").replace('\n', "\r\n");
            }
            let said = format!("{} {named}, {} lines.", if before.is_some() { "Wrote over" } else { "Made" }, text.lines().count());
            (vec![Step { path, before, after: Some(text.into()) }], said)
        }
        "edit_file" => {
            let text = as_text(named, before.clone().ok_or_else(missing)?)?;
            let (mut old, mut new) = (needed(args, "old")?.to_owned(), needed(args, "new")?.to_owned());
            if old.is_empty() {
                return Err("\"old\" is empty. Give the exact text to replace, or use write_file.".into());
            }
            if old == new {
                return Err("\"old\" and \"new\" are the same, so there is nothing to change.".into());
            }
            // Models write plain line ends. The file keeps the ones it has.
            if windows_ends(&text) || text.contains("\r\n") && !text.contains(&old) {
                (old, new) = (old.replace("\r\n", "\n").replace('\n', "\r\n"), new.replace("\r\n", "\n").replace('\n', "\r\n"));
            }
            let many = text.matches(&old).count();
            let all = args["all"] == true;
            if many == 0 {
                return Err(format!("That text is not in {named}, so nothing was changed. It has to match exactly, spaces and all.{}", closest(&text, &old)));
            }
            if many > 1 && !all {
                return Err(format!("That text is in {named} {many} times, so nothing was changed. Give more of the lines around it, or set \"all\" to true."));
            }
            let after = if all { text.replace(&old, &new) } else { text.replacen(&old, &new, 1) };
            (vec![Step { path, before, after: Some(after.into()) }], format!("Changed {named}{}.", if many > 1 { format!(" in {many} places") } else { String::new() }))
        }
        "delete_file" => {
            before.as_ref().ok_or_else(missing)?;
            (vec![Step { path, before, after: None }], format!("Deleted {named}."))
        }
        "move_file" => {
            let bytes = before.clone().ok_or_else(missing)?;
            let to = needed(args, "to")?;
            let there = inside(root, to)?;
            if there.exists() {
                return Err(format!("There already is something at {to}."));
            }
            (vec![Step { path, before, after: None }, Step { path: there, before: None, after: Some(bytes) }], format!("Moved {named} to {to}."))
        }
        _ => return Err(format!("There is no tool called {tool}.")),
    })
}

/// Whether every line ends the way Windows does it.
fn windows_ends(text: &str) -> bool {
    let ends = text.matches("\r\n").count();
    ends > 0 && ends == text.matches('\n').count()
}

/// The part of a file that looks most like what was asked for, so a near miss can be put right.
fn closest(text: &str, old: &str) -> String {
    let Some(first) = old.lines().map(str::trim).find(|l| l.len() > 3) else { return String::new() };
    let lines: Vec<&str> = text.lines().collect();
    let Some(at) = lines.iter().position(|l| l.trim() == first).or_else(|| lines.iter().position(|l| l.contains(first))) else {
        return " Read the file again to see what is in it now.".into();
    };
    let end = (at + old.lines().count() + 2).min(lines.len()).min(at + 30);
    format!(" The closest part of the file, from line {}, is:\n{}", at + 1, lines[at..end].join("\n"))
}

/// What a change would do, for you to look at before it is done.
pub fn preview(folder: &str, tool: &str, args: &Value) -> Result<Value, String> {
    let root = root(folder)?;
    let (steps, _) = plan(&root, tool, args)?;
    let files: Vec<Value> = steps.iter().map(|s| json!({ "path": short(&root, &s.path), "before": words(s.before.as_deref()), "after": words(s.after.as_deref()) })).collect();
    Ok(json!({ "files": files, "more": 0, "missed": [], "undone": false }))
}

/// As much of a text as there is room for, up to the end of a line.
fn fit(text: &str, room: usize) -> &str {
    if text.len() <= room {
        return text;
    }
    let mut end = room;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].rfind('\n').map_or(&text[..end], |at| &text[..at])
}

fn read_file(root: &Path, args: &Value, room: usize) -> Result<Value, String> {
    let named = needed(args, "path")?;
    let path = readable(root, named)?;
    if path.is_dir() {
        return Err(format!("{named} is a folder. Use list_files to see what is in it."));
    }
    let bytes = now(&path)?.ok_or_else(|| format!("There is no file {named}. Use list_files to see what there is."))?;
    let kind = match path.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "",
    };
    if !kind.is_empty() {
        if bytes.len() > 8_000_000 {
            return Err("That picture is over 8 MB, which is too big to look at.".into());
        }
        return Ok(json!({ "text": format!("The picture {named}."), "images": [format!("data:{kind};base64,{}", base64(&bytes))] }));
    }
    if bytes.contains(&0) {
        return Err(format!("{named} is not a text file ({} bytes).", bytes.len()));
    }
    let text = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return Ok(json!({ "text": "The file is empty." }));
    }
    let from = whole(args, "from").unwrap_or(1).clamp(1, lines.len());
    let want = lines[from - 1..(from - 1).saturating_add(whole(args, "lines").unwrap_or(2000).max(1)).min(lines.len())].join("\n");
    let part = fit(&want, room.saturating_sub(120));
    let to = from + part.lines().count().max(1) - 1;
    let note = if from > 1 || to < lines.len() { format!("[Lines {from} to {to} of {}.{}]\n", lines.len(), if to < lines.len() { format!(" Go on with \"from\": {}.", to + 1) } else { String::new() }) } else { String::new() };
    Ok(json!({ "text": note + part }))
}

fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for part in bytes.chunks(3) {
        let n = part.iter().fold(0u32, |n, b| n << 8 | *b as u32) << (8 * (3 - part.len()));
        for i in 0..4 {
            out.push(if i <= part.len() { LETTERS[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

/// Through a folder the way a developer means it: without what the project itself says to ignore.
fn walk(at: &Path, depth: Option<usize>) -> impl Iterator<Item = ignore::DirEntry> {
    let mut walk = ignore::WalkBuilder::new(at);
    walk.hidden(false).require_git(false).max_depth(depth).sort_by_file_name(|a, b| a.cmp(b));
    walk.filter_entry(|e| e.depth() == 0 || !BULK.iter().any(|b| e.file_name() == *b));
    walk.build().flatten().filter(|e| e.depth() > 0)
}

fn list_files(root: &Path, args: &Value, room: usize) -> Result<Value, String> {
    let at = readable(root, arg(args, "path"))?;
    if !at.is_dir() {
        return Err(format!("There is no folder {}.", arg(args, "path")));
    }
    let (mut out, mut left) = (String::new(), 0);
    for entry in walk(&at, Some(whole(args, "depth").unwrap_or(2).clamp(1, 12))) {
        let folder = entry.file_type().is_some_and(|t| t.is_dir());
        let line = if folder { format!("{}/\n", short(root, entry.path())) } else { format!("{} ({})\n", short(root, entry.path()), size(entry.metadata().map_or(0, |m| m.len()))) };
        if out.len() + line.len() > room.saturating_sub(120) || left > 0 {
            left += 1;
        } else {
            out += &line;
        }
    }
    if left > 0 {
        out += &format!("[{left} more. Look in one folder at a time, or use a smaller \"depth\".]");
    }
    Ok(json!({ "text": if out.is_empty() { "The folder is empty.".into() } else { out } }))
}

fn size(bytes: u64) -> String {
    match bytes {
        0..1000 => format!("{bytes} bytes"),
        1000..1_000_000 => format!("{} KB", bytes / 1000),
        _ => format!("{:.1} MB", bytes as f64 / 1e6),
    }
}

fn search_files(root: &Path, args: &Value, room: usize) -> Result<Value, String> {
    let wanted = needed(args, "text")?;
    if wanted.is_empty() {
        return Err("\"text\" is empty.".into());
    }
    let build = |p: &str| regex::RegexBuilder::new(p).case_insensitive(true).size_limit(2_000_000).build();
    // Something like `foo(` is meant as it stands.
    let pattern = build(wanted).or_else(|_| build(&regex::escape(wanted))).map_err(|e| e.to_string())?;
    let at = readable(root, arg(args, "path"))?;
    let ending = arg(args, "ending").trim_start_matches('*');
    let (mut out, mut found, mut left) = (String::new(), 0, 0);
    let all: Box<dyn Iterator<Item = PathBuf>> = if at.is_file() { Box::new(std::iter::once(at)) } else { Box::new(walk(&at, None).filter(|e| e.file_type().is_some_and(|t| t.is_file())).map(|e| e.into_path())) };
    for path in all {
        let name = short(root, &path);
        if !name.ends_with(ending) || fs::metadata(&path).map_or(true, |m| m.len() > 2_000_000) {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        if bytes.contains(&0) {
            continue;
        }
        for (n, line) in String::from_utf8_lossy(&bytes).lines().enumerate().filter(|(_, l)| pattern.is_match(l)) {
            found += 1;
            let line = format!("{name}:{}: {}\n", n + 1, line.trim().chars().take(200).collect::<String>());
            if left > 0 || found > 200 || out.len() + line.len() > room.saturating_sub(80) {
                left += 1;
            } else {
                out += &line;
            }
        }
    }
    if left > 0 {
        out += &format!("[{left} more lines have it. Search for something narrower.]");
    }
    Ok(json!({ "text": if out.is_empty() { "Nothing has that.".into() } else { out } }))
}

// ── Commands ────────────────────────────────────────────

#[derive(Default)]
struct Said {
    /// The start of what it said, and then only the newest of the rest.
    first: Vec<u8>,
    last: VecDeque<u8>,
    left_out: usize,
}

impl Said {
    fn hear(&mut self, bytes: &[u8]) {
        let room = 40_000usize.saturating_sub(self.first.len()).min(bytes.len());
        self.first.extend(&bytes[..room]);
        self.last.extend(&bytes[room..]);
        while self.last.len() > 80_000 {
            self.last.pop_front();
            self.left_out += 1;
        }
    }

    /// Fits it in `room`, keeping the start and the end: what went wrong is usually last.
    fn text(&self, room: usize) -> String {
        let last: Vec<u8> = self.last.iter().copied().collect();
        let gap = if self.left_out > 0 { format!("\n[{} bytes left out]\n", self.left_out) } else { String::new() };
        let all = if gap.is_empty() { String::from_utf8_lossy(&[&self.first[..], &last].concat()).into_owned() } else { format!("{}{gap}{}", String::from_utf8_lossy(&self.first), String::from_utf8_lossy(&last)) };
        let all = all.replace("\r\n", "\n").replace(FINE, "");
        let all = all.trim();
        if all.len() <= room {
            return all.to_owned();
        }
        let mut from = all.len() - room * 2 / 3;
        while !all.is_char_boundary(from) {
            from += 1;
        }
        let start = fit(all, room / 3);
        format!("{start}\n[{} letters left out]\n{}", from - start.len(), &all[from..])
    }
}

type Ear = Arc<Mutex<Said>>;

async fn listen(to: impl AsyncRead + Unpin, ear: Ear) {
    let mut to = to;
    let mut bytes = [0; 8192];
    while let Ok(n @ 1..) = to.read(&mut bytes).await {
        ear.lock().unwrap().hear(&bytes[..n]);
    }
}

/// A command and all it starts, which end when this is dropped.
struct Running {
    chat: String,
    line: String,
    child: Child,
    said: Ear,
    ears: Vec<tokio::task::JoinHandle<()>>,
    #[cfg(windows)]
    _job: Option<win32job::Job>,
}

/// Goes after a command, to know whether the last of it worked. On a line of its own, so a comment before it does no harm.
const FINE: &str = "\n$kcFine=$?";

fn begin(chat: &str, root: &Path, line: &str) -> Result<Running, String> {
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("powershell.exe");
        // Kept apart from what is around it, or that would show in the errors PowerShell prints.
        let script = "$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;$OutputEncoding=[Text.Encoding]::UTF8
$kcRun=[ScriptBlock]::Create($env:KC_COMMAND);Remove-Item env:KC_COMMAND
. $kcRun
if (-not $kcFine) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }
exit 0";
        command.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script]).env("KC_COMMAND", format!("{line}{FINE}"));
        command.creation_flags(0x0800_0000); // no console window
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new("sh");
        command.args(["-c", line]);
        command
    };
    // Many programs print in colour, or hold back what they print, unless told.
    command.env("NO_COLOR", "1").env("PYTHONUTF8", "1").env("PYTHONUNBUFFERED", "1").env("GIT_TERMINAL_PROMPT", "0");
    command.current_dir(root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = command.spawn().map_err(|e| format!("The command could not be started: {e}"))?;
    #[cfg(windows)]
    let job = engine::job_for(&child);
    let said = Ear::default();
    let ears = vec![tokio::spawn(listen(child.stdout.take().unwrap(), said.clone())), tokio::spawn(listen(child.stderr.take().unwrap(), said.clone()))];
    Ok(Running { chat: chat.into(), line: line.into(), child, said, ears, #[cfg(windows)] _job: job })
}

#[derive(Default)]
pub struct Bench {
    /// Commands left running, by the name the model knows each by.
    running: Mutex<HashMap<String, Running>>,
    marks: Mutex<HashMap<(String, PathBuf), Marks>>,
}

impl Bench {
    /// Uses a tool. `call` names this use of it, to undo it by.
    pub async fn call(self: &Arc<Self>, chat: &str, call: &str, folder: &str, tool: &str, args: Value, room: usize) -> Value {
        let done = async {
            let root = root(folder)?;
            let room = room.clamp(1000, 100_000);
            match tool {
                "run_command" => self.run(chat, call, root, args, room).await,
                "command_output" => self.output(chat, &args, room).await,
                "stop_command" => {
                    let id = needed(&args, "id")?;
                    if self.stop(chat, id) { Ok(json!({ "text": format!("{id} was stopped.") })) } else { Err(format!("There is no {id} running.")) }
                }
                _ => {
                    let (chat, call, tool) = (chat.to_owned(), call.to_owned(), tool.to_owned());
                    let work = move || match tool.as_str() {
                        "read_file" => read_file(&root, &args, room),
                        "list_files" => list_files(&root, &args, room),
                        "search_files" => search_files(&root, &args, room),
                        _ => alter(&chat, &call, &root, &tool, &args),
                    };
                    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())?
                }
            }
        };
        match done.await {
            Ok(mut said) => {
                said["failed"] = json!(said["failed"] == true);
                if said["images"].is_null() {
                    said["images"] = json!([]);
                }
                said
            }
            Err(why) => json!({ "text": why, "images": [], "failed": true }),
        }
    }

    async fn run(self: &Arc<Self>, chat: &str, call: &str, root: PathBuf, args: Value, room: usize) -> Result<Value, String> {
        let line = needed(&args, "command")?;
        if line.trim().is_empty() {
            return Err("\"command\" is empty.".into());
        }
        let patience = whole(&args, "seconds").map_or(store::settings().work.patience, |s| s as u64).clamp(1, 1800);
        let shelf = Shelf::of(chat)?;
        let key = (chat.to_owned(), root.clone());
        let look = |known: Marks| {
            let (root, shelf) = (root.clone(), Shelf(shelf.0.clone()));
            tokio::task::spawn_blocking(move || survey(&root, &shelf, &known))
        };
        let known = self.marks.lock().unwrap().remove(&key).unwrap_or_default();
        let before = look(known).await.map_err(|e| e.to_string())?;
        // Dropped on the way (you pressed Stop), the command ends, but what it did by then is still written down.
        let mut wrap = Wrap { bench: self.clone(), key, call: call.into(), shelf: Shelf(shelf.0.clone()), before: Some(before) };
        if args["background"] == true {
            let mut running = begin(chat, &root, line)?;
            // Long enough to see most things that go wrong at the start.
            let _ = tokio::time::timeout(Duration::from_secs(4), running.child.wait()).await;
            let ended = running.child.try_wait().ok().flatten();
            // What it changes from here on is not followed.
            let (count, partial) = wrap.finish().await;
            if let Some(ended) = ended {
                let _ = tokio::time::timeout(Duration::from_secs(1), futures_util::future::join_all(&mut running.ears)).await;
                return Ok(json!({ "text": format!("It ended at once{}.\n{}", code(ended), running.said.lock().unwrap().text(room)), "failed": !ended.success(), "files": count, "partial": partial }));
            }
            let mut all = self.running.lock().unwrap();
            let id = (1..).map(|n| format!("command-{n}")).find(|id| !all.contains_key(id)).unwrap();
            let said = running.said.lock().unwrap().text(room);
            all.insert(id.clone(), running);
            return Ok(json!({ "text": format!("It is running as {id}. Use command_output to see what it says, and stop_command to end it.\n{said}"), "files": count, "partial": partial }));
        }
        let mut running = begin(chat, &root, line)?;
        let ended = tokio::time::timeout(Duration::from_secs(patience), running.child.wait()).await;
        let _ = tokio::time::timeout(Duration::from_secs(1), futures_util::future::join_all(&mut running.ears)).await;
        let said = running.said.lock().unwrap().text(room);
        drop(running);
        let (count, partial) = wrap.finish().await;
        let (head, failed) = match ended {
            Ok(Ok(ended)) => (if ended.success() { String::new() } else { format!("It failed{}.\n", code(ended)) }, !ended.success()),
            Ok(Err(e)) => (format!("It could not be followed: {e}\n"), true),
            Err(_) => (format!("It was still going after {patience} seconds and was ended. Something meant to keep running needs \"background\": true.\n"), true),
        };
        let text = if said.is_empty() && head.is_empty() { "Done. It said nothing.".into() } else { head + &said };
        Ok(json!({ "text": text, "failed": failed, "files": count, "partial": partial }))
    }

    async fn output(&self, chat: &str, args: &Value, room: usize) -> Result<Value, String> {
        let id = needed(args, "id")?;
        let wait = whole(args, "wait").unwrap_or(0).min(60);
        tokio::time::sleep(Duration::from_secs(wait as u64)).await;
        let mut all = self.running.lock().unwrap();
        let Some(running) = all.get_mut(id).filter(|r| r.chat == chat) else { return Err(format!("There is no {id} running.")) };
        let ended = running.child.try_wait().ok().flatten();
        let said = running.said.lock().unwrap().text(room);
        if ended.is_some() {
            all.remove(id);
        }
        Ok(json!({ "text": format!("{}\n{said}", ended.map_or("It is still running.".into(), |e| format!("It has ended{}.", code(e)))) }))
    }

    pub fn stop(&self, chat: &str, id: &str) -> bool {
        let mut all = self.running.lock().unwrap();
        all.get(id).is_some_and(|r| r.chat == chat) && all.remove(id).is_some()
    }

    /// What is left running, for the window.
    pub fn list(&self) -> Value {
        let mut all = self.running.lock().unwrap();
        all.retain(|_, r| !matches!(r.child.try_wait(), Ok(Some(_))) || !r.said.lock().unwrap().first.is_empty());
        json!(all.iter_mut().filter_map(|(id, r)| matches!(r.child.try_wait(), Ok(None)).then(|| json!({ "id": id, "chat": r.chat, "command": r.line }))).collect::<Vec<_>>())
    }

    /// Lets go of everything a chat had: it is gone.
    pub fn forget(&self, chat: &str) {
        self.running.lock().unwrap().retain(|_, r| r.chat != chat);
        self.marks.lock().unwrap().retain(|(c, _), _| c != chat);
        forget(chat);
    }

    /// The copies were cleared, so what they were known by means nothing now.
    pub fn cleared(&self) {
        self.marks.lock().unwrap().clear();
    }

    pub fn end(&self) {
        self.running.lock().unwrap().clear();
    }
}

struct Wrap {
    bench: Arc<Bench>,
    key: (String, PathBuf),
    call: String,
    shelf: Shelf,
    before: Option<Marks>,
}

impl Wrap {
    fn close(&mut self) -> Option<tokio::task::JoinHandle<(usize, bool)>> {
        let before = self.before.take()?;
        let (bench, key, call, shelf) = (self.bench.clone(), self.key.clone(), self.call.clone(), Shelf(self.shelf.0.clone()));
        Some(tokio::task::spawn_blocking(move || {
            let after = survey(&key.1, &shelf, &before);
            let (files, missed) = compare(&before, &after);
            let count = files.len() + missed.len();
            if count > 0 {
                let _ = shelf.write(&Change { call, folder: key.1.to_string_lossy().into_owned(), at: seconds(), files, missed, undone: false });
            }
            let partial = before.len() >= MOST_FILES || after.len() >= MOST_FILES;
            bench.marks.lock().unwrap().insert(key, after);
            (count, partial)
        }))
    }

    async fn finish(&mut self) -> (usize, bool) {
        match self.close() {
            Some(work) => work.await.unwrap_or_default(),
            None => Default::default(),
        }
    }
}

impl Drop for Wrap {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

fn code(ended: std::process::ExitStatus) -> String {
    ended.code().map(|c| format!(" (code {c})")).unwrap_or_default()
}

fn alter(chat: &str, call: &str, root: &Path, tool: &str, args: &Value) -> Result<Value, String> {
    let (steps, said) = plan(root, tool, args)?;
    let shelf = Shelf::of(chat)?;
    let mut files = vec![];
    for step in &steps {
        let keep = |bytes: &Option<Vec<u8>>| bytes.as_deref().map(|b| shelf.keep(b)).transpose();
        files.push(Changed { path: short(root, &step.path), before: keep(&step.before)?, after: keep(&step.after)? });
    }
    if files.iter().all(|f| f.before == f.after) {
        return Ok(json!({ "text": "The file already was just like that.", "files": 0 }));
    }
    // Written down first: a change that stops half way can still be undone.
    shelf.write(&Change { call: call.into(), folder: root.to_string_lossy().into_owned(), at: seconds(), files, missed: vec![], undone: false })?;
    // What is new comes before what goes, so a move that fails has lost nothing.
    for step in steps.iter().rev() {
        put(&step.path, step.after.as_deref())?;
    }
    Ok(json!({ "text": said, "files": steps.len() }))
}

/// What a model should know about a folder before it starts.
pub fn about(folder: &str) -> Result<Value, String> {
    let root = root(folder)?;
    let notes = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"].iter().find_map(|name| {
        let text = fs::read_to_string(inside(&root, name).ok()?).ok()?;
        (!text.trim().is_empty()).then(|| json!({ "file": name, "text": text }))
    });
    let mut top: Vec<String> = walk(&root, Some(1)).map(|e| format!("{}{}", e.file_name().to_string_lossy(), if e.file_type().is_some_and(|t| t.is_dir()) { "/" } else { "" })).take(60).collect();
    top.sort();
    Ok(json!({ "folder": root.to_string_lossy(), "notes": notes, "top": top, "system": std::env::consts::OS }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kyanite-core-work-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        skills::dunce(&dir).unwrap()
    }

    #[test]
    fn paths_stay_in_the_folder() {
        let root = place("paths");
        for good in ["a.txt", "sub/b.txt", "./new/deep/c.txt", "sub/../a.txt", ""] {
            assert!(inside(&root, good).is_ok(), "{good}");
        }
        for bad in ["../x", "sub/../../x", "C:/Windows/win.ini", "/etc/passwd", "a.txt:hidden", r"\\192.0.2.1\share\x", "//192.0.2.1/share/x", r"\\?\C:\Windows\win.ini", r"/\192.0.2.1\share", r"\??\UNC\192.0.2.1\share\x", "/??/UNC/192.0.2.1/share/x", "/./??/UNC/192.0.2.1/share/x", "/a/../??/UNC/192.0.2.1/share/x"] {
            assert!(inside(&root, bad).is_err() && readable(&root, bad).is_err(), "{bad}");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn files_that_start_things_are_known() {
        let root = place("touchy");
        let is = |args: Value| touchy(&root.to_string_lossy(), &args).unwrap();
        assert!(is(json!({ "path": ".git/config" })) && is(json!({ "path": "sub/../.VSCode./tasks.json" })) && is(json!({ "from": "a", "to": "sub/.git/hooks/x" })));
        assert!(!is(json!({ "path": "src/git.rs" })) && !is(json!({ "path": ".gitignore" })));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_edit_has_to_fit_and_keeps_the_line_ends() {
        let root = place("edit");
        fs::write(root.join("a.txt"), "one\r\ntwo\r\ntwo\r\n").unwrap();
        let edit = |old: &str, new: &str, all: bool| plan(&root, "edit_file", &json!({ "path": "a.txt", "old": old, "new": new, "all": all })).map(|(s, _)| String::from_utf8(s[0].after.clone().unwrap()).unwrap());
        assert_eq!(edit("one\ntwo", "1\n2", false).unwrap(), "1\r\n2\r\ntwo\r\n");
        assert_eq!(edit("one", "1\nand", false).unwrap(), "1\r\nand\r\ntwo\r\ntwo\r\n");
        assert!(edit("two", "2", false).unwrap_err().contains("2 times"));
        assert_eq!(edit("two", "2", true).unwrap(), "one\r\n2\r\n2\r\n");
        assert!(edit("three", "3", false).unwrap_err().contains("not in"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_a_command_changed_is_found() {
        let mark = |size, kept: Option<&str>| Mark { size, changed: None, kept: kept.map(String::from) };
        let before = Marks::from([("same".into(), mark(1, Some("a"))), ("gone".into(), mark(1, Some("b"))), ("big".into(), mark(9, None)), ("edited".into(), mark(1, Some("c")))]);
        let after = Marks::from([("same".into(), mark(1, Some("a"))), ("new".into(), mark(1, Some("d"))), ("big".into(), mark(8, None)), ("edited".into(), mark(2, Some("e")))]);
        let (files, missed) = compare(&before, &after);
        assert_eq!(files.iter().map(|f| (f.path.as_str(), f.before.is_some(), f.after.is_some())).collect::<Vec<_>>(), [("edited", true, true), ("gone", true, false), ("new", false, true)]);
        assert_eq!(missed, ["big"]);
    }

    #[test]
    fn pictures_are_written_out_right() {
        assert_eq!((base64(b"Man"), base64(b"Ma"), base64(b"M"), base64(b"")), ("TWFu".into(), "TWE=".into(), "TQ==".into(), "".into()));
    }

    #[test]
    fn long_output_keeps_its_start_and_end() {
        let mut said = Said::default();
        said.hear(format!("start\n{}\nend", "x\n".repeat(100_000)).as_bytes());
        let text = said.text(3000);
        assert!(text.starts_with("start") && text.ends_with("end") && text.contains("left out") && text.len() < 3200);
    }
}
