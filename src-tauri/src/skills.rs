//! Skills: folders with a `SKILL.md` that tells a model how to do one kind of job. It is an open
//! format, so the ones other apps keep on this computer work here too. Those are only ever read.

use crate::store;
use serde::Serialize;
use std::{collections::HashSet, fs, path::{Path, PathBuf}};

const FILE: &str = "SKILL.md";

#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Skill {
    /// The folder it is in.
    pub id: String,
    pub name: String,
    pub about: String,
    /// What else is in its folder, for the model to read when it needs it.
    pub files: Vec<String>,
    /// It comes with programs to run.
    pub scripts: bool,
    /// It counts on tools only another app has.
    pub foreign: bool,
    /// It asks to be used only when you pick it.
    pub by_hand: bool,
}

#[derive(Clone, Serialize, Debug)]
pub struct Shelf {
    pub path: String,
    pub label: String,
    /// It belongs to Kyanite, and can be changed here.
    pub own: bool,
    /// You added the folder yourself.
    pub added: bool,
    pub on: bool,
    pub skills: Vec<Skill>,
}

/// The lines at the top of the file, between `---` marks. Only the plain kind of YAML skills use:
/// `name: words`, quoted or not, or going on over the lines below it.
fn head(text: &str) -> (Vec<(String, String)>, &str) {
    let text = text.trim_start_matches('\u{feff}');
    let Some(rest) = text.strip_prefix("---").and_then(|r| r.split_once('\n')).map(|(_, r)| r) else { return (vec![], text) };
    let mut facts: Vec<(String, String)> = vec![];
    let mut at = 0;
    for line in rest.split_inclusive('\n') {
        at += line.len();
        let line = line.trim_end();
        if line == "---" {
            for (_, value) in &mut facts {
                let bare = value.trim();
                let quoted = |q: char| bare.len() > 1 && bare.starts_with(q) && bare.ends_with(q);
                *value = if quoted('"') { bare[1..bare.len() - 1].replace("\\\"", "\"") } else if quoted('\'') { bare[1..bare.len() - 1].replace("''", "'") } else { bare.to_owned() };
            }
            return (facts, &rest[at..]);
        }
        if line.starts_with([' ', '\t']) {
            if let Some((_, value)) = facts.last_mut() {
                value.push(' ');
                value.push_str(line.trim());
            }
        } else if let Some((name, value)) = line.split_once(':') {
            let value = value.trim();
            // `>` and `|` only say that the words are on the lines below.
            let below = value.starts_with(['>', '|']) && value.len() <= 2;
            facts.push((name.trim().to_lowercase(), if below { String::new() } else { value.to_owned() }));
        }
    }
    (vec![], text)
}

/// Everything in a skill's folder but the skill itself, by its path from there.
fn inside(folder: &Path) -> Vec<String> {
    fn walk(at: &Path, from: &Path, depth: u8, out: &mut Vec<String>) {
        for entry in fs::read_dir(at).into_iter().flatten().flatten() {
            let (path, name) = (entry.path(), entry.file_name().to_string_lossy().into_owned());
            if out.len() >= 300 || name.starts_with('.') || ["node_modules", "__pycache__"].contains(&name.as_str()) {
                continue;
            }
            if path.is_dir() {
                if depth > 0 {
                    walk(&path, from, depth - 1, out);
                }
            } else if let Ok(short) = path.strip_prefix(from) {
                out.push(short.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut out = vec![];
    walk(folder, folder, 5, &mut out);
    // A link may lead out of the folder.
    let home = dunce(folder);
    out.retain(|f| f != FILE && home.as_ref().is_some_and(|home| dunce(&folder.join(f)).is_some_and(|real| real.starts_with(home))));
    out.sort();
    out
}

fn read(folder: &Path) -> Option<Skill> {
    let text = fs::read_to_string(folder.join(FILE)).ok()?;
    let (facts, body) = head(&text);
    let fact = |name: &str| facts.iter().find(|(n, _)| n == name).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
    let files = inside(folder);
    let runs = |f: &String| f.starts_with("scripts/") || [".py", ".js", ".mjs", ".ts", ".sh", ".ps1", ".bat", ".cmd"].iter().any(|e| f.ends_with(e));
    Some(Skill {
        id: folder.to_string_lossy().into_owned(),
        name: fact("name").unwrap_or_else(|| folder.file_name().unwrap_or_default().to_string_lossy().into_owned()),
        about: fact("description").unwrap_or_default(),
        scripts: files.iter().any(runs),
        foreign: fact("allowed-tools").is_some_and(|t| t.contains("mcp__")) || ["mcp__", "Task tool", "Agent tool", "subagent", "TodoWrite", "AskUserQuestion"].iter().any(|word| body.contains(word)),
        by_hand: fact("disable-model-invocation").as_deref() == Some("true"),
        files,
    })
}

fn on_shelf(folder: &Path) -> Vec<Skill> {
    fn walk(folder: &Path, depth: u8, out: &mut Vec<Skill>) {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = entry.path();
            if !path.is_dir() || entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            match read(&path) {
                Some(skill) => out.push(skill),
                None if depth > 0 => walk(&path, depth - 1, out),
                None => {}
            }
        }
    }
    let mut out = vec![];
    // The folder of a single skill can be added too.
    out.extend(read(folder));
    if out.is_empty() {
        walk(folder, 4, &mut out);
    }
    out.sort_by_key(|s| (s.name.to_lowercase(), s.id.clone()));
    out
}

fn mine() -> PathBuf {
    store::root().join("skills")
}

/// Where other apps keep theirs.
fn elsewhere() -> Vec<(PathBuf, &'static str)> {
    let home = PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap_or_default());
    [(".claude", "Claude Code"), (".codex", "ChatGPT (Codex)"), (".gemini", "Gemini CLI"), (".agents", "Shared by several apps")].map(|(dir, label)| (home.join(dir).join("skills"), label)).into()
}

/// Every skill on this computer, by where it is kept.
pub fn shelves() -> Vec<Shelf> {
    let chosen = store::settings().skills;
    let linked = |path: &str| chosen.linked.iter().any(|l| l == path);
    let mut all = vec![Shelf { path: mine().to_string_lossy().into_owned(), label: "Yours".into(), own: true, added: false, on: true, skills: on_shelf(&mine()) }];
    for (folder, label) in elsewhere() {
        let path = folder.to_string_lossy().into_owned();
        let skills = on_shelf(&folder);
        if !skills.is_empty() || linked(&path) {
            all.push(Shelf { on: linked(&path), path, label: label.into(), own: false, added: false, skills });
        }
    }
    for path in &chosen.linked {
        if !all.iter().any(|s| s.path == *path) {
            let folder = Path::new(path);
            all.push(Shelf { path: path.clone(), label: folder.file_name().unwrap_or_default().to_string_lossy().into_owned(), own: false, added: true, on: true, skills: on_shelf(folder) });
        }
    }
    all
}

/// The skills that can be used in a chat. Of two with one name, the first: yours before any other.
pub fn usable() -> Vec<Skill> {
    let off = store::settings().skills.off;
    let mut names = HashSet::new();
    shelves().into_iter().filter(|s| s.on).flat_map(|s| s.skills).filter(|s| !off.contains(&s.id) && names.insert(s.name.to_lowercase())).collect()
}

fn found(id: &str) -> Option<(Skill, bool)> {
    shelves().into_iter().find_map(|shelf| shelf.skills.into_iter().find(|s| s.id == id).map(|s| (s, shelf.own)))
}

/// What a skill tells the model. `whole`: with the lines at the top too.
pub fn text(id: &str, whole: bool) -> Result<String, String> {
    found(id).ok_or("That skill is not there any more.")?;
    let text = fs::read_to_string(Path::new(id).join(FILE)).map_err(|e| e.to_string())?;
    Ok(if whole { text } else { head(&text).1.trim().to_owned() })
}

/// A file out of a skill's folder, and nothing from outside it.
pub fn file(id: &str, name: &str) -> Result<String, String> {
    let (skill, _) = found(id).ok_or("That skill is not there any more.")?;
    let name = name.replace('\\', "/");
    let name = name.trim_start_matches("./");
    if name != FILE && !skill.files.iter().any(|f| f == name) {
        return Err(format!("There is no such file in this skill. It has: {}", skill.files.join(", ")));
    }
    fs::read_to_string(Path::new(id).join(name)).map_err(|_| "That file is not text.".into())
}

/// Whether a path is in the folder of a skill that may be used.
pub fn holds(path: &Path) -> bool {
    usable().iter().filter_map(|s| dunce(Path::new(&s.id))).any(|folder| path.starts_with(folder))
}

pub fn dunce(path: &Path) -> Option<PathBuf> {
    let full = fs::canonicalize(path).ok()?;
    // Windows puts `\\?\` before these, which few programs understand.
    let text = full.to_string_lossy();
    Some(match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => full.clone(),
    })
}

/// A folder's name out of a skill's.
fn named(name: &str) -> String {
    let plain: String = name.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '-' }).collect();
    let plain = plain.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    if plain.is_empty() { "skill".into() } else { plain.chars().take(60).collect() }
}

fn free(name: &str) -> PathBuf {
    let name = named(name);
    (1..).map(|n| mine().join(if n == 1 { name.clone() } else { format!("{name}-{n}") })).find(|p| !p.exists()).unwrap()
}

/// Writes one of yours, new or changed. Gives back where it is.
pub fn save(id: Option<&str>, name: &str, about: &str, body: &str) -> Result<String, String> {
    let one_line = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let (name, about) = (one_line(name), one_line(about));
    if name.is_empty() {
        return Err("It needs a name.".into());
    }
    let mut kept = vec![];
    let folder = match id {
        Some(id) => {
            if !found(id).is_some_and(|(_, own)| own) {
                return Err("Only your own skills can be changed here.".into());
            }
            // Lines at the top this app has no use for are another's, and stay.
            let was = fs::read_to_string(Path::new(id).join(FILE)).unwrap_or_default();
            kept = head(&was).0.into_iter().filter(|(n, _)| n != "name" && n != "description").collect();
            PathBuf::from(id)
        }
        None => free(&name),
    };
    let quoted = |text: &str| format!("\"{}\"", text.replace('"', "\\\""));
    let mut top = format!("name: {}\ndescription: {}\n", quoted(&name), quoted(&about));
    for (name, value) in kept {
        top += &format!("{name}: {value}\n");
    }
    fs::create_dir_all(&folder).and_then(|_| fs::write(folder.join(FILE), format!("---\n{top}---\n\n{}\n", body.trim()))).map_err(|e| e.to_string())?;
    Ok(folder.to_string_lossy().into_owned())
}

/// Copies a skill in from wherever it is, so that it is yours to change.
pub fn copy(from: &str) -> Result<usize, String> {
    fn all(from: &Path, to: &Path, left: &mut u64) -> Result<(), String> {
        fs::create_dir_all(to).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
            let (path, name) = (entry.path(), entry.file_name());
            if [".git", "node_modules", "__pycache__"].iter().any(|n| name == *n) {
                continue;
            }
            if path.is_dir() {
                all(&path, &to.join(name), left)?;
            } else {
                let size = path.metadata().map_or(0, |m| m.len());
                *left = left.checked_sub(size).ok_or("It is over 200 MB, which is more than a skill should be.")?;
                fs::copy(&path, to.join(name)).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
    let skills = on_shelf(Path::new(from));
    if skills.is_empty() {
        return Err("There is no skill in that folder. A skill is a folder with a SKILL.md in it.".into());
    }
    for skill in &skills {
        let to = free(&skill.name);
        if let Err(why) = all(Path::new(&skill.id), &to, &mut 200_000_000) {
            let _ = fs::remove_dir_all(&to);
            return Err(why);
        }
    }
    Ok(skills.len())
}

pub fn remove(id: &str) -> Result<(), String> {
    match found(id) {
        Some((_, true)) => fs::remove_dir_all(id).map_err(|e| e.to_string()),
        _ => Err("Only your own skills can be deleted here.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_top_of_a_skill_is_understood() {
        let (facts, body) = head("---\nname: \"cut: \\\"it\\\"\"\ndescription: >\n  Cuts a\n  video.\nmetadata:\n  type: x\n---\n\nDo this.\n---\nand that");
        assert_eq!(facts[0], ("name".into(), "cut: \"it\"".into()));
        assert_eq!(facts[1].1, "Cuts a video.");
        assert_eq!(body.trim(), "Do this.\n---\nand that");
        assert_eq!(head("# No top\nwords").1, "# No top\nwords");
        assert_eq!(head("---\nnever closed").1, "---\nnever closed");
    }

    #[test]
    fn names_make_safe_folders() {
        assert_eq!(named("../My Skill: v2"), "my-skill-v2");
        assert_eq!(named("///"), "skill");
    }
}
