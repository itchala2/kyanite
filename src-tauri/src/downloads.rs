//! Brings models in from Hugging Face, one at a time. What is still being fetched is kept as `.part`,
//! which is no model yet, and only gets its real name once every file of it is here and checked.

use crate::{engine, fetch, hub::{Piece, Version}, store, usage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::sync::oneshot;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    /// Another one goes first.
    Waiting,
    Fetching,
    /// It is all here and being looked over.
    Checking,
    Paused,
    Failed,
    Done,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Download {
    pub id: String,
    /// `maker/name` on Hugging Face.
    model: String,
    rev: String,
    /// The version of it that is wanted.
    name: String,
    folder: PathBuf,
    pieces: Vec<Piece>,
    /// Those that are here and right, by their place in `pieces`.
    #[serde(default)]
    good: Vec<usize>,
    pub stage: Stage,
    #[serde(skip)]
    done: u64,
    /// Bytes a second, of late.
    #[serde(skip)]
    speed: u64,
    problem: Option<String>,
}

impl Download {
    fn total(&self) -> u64 {
        self.pieces.iter().map(|p| p.size).sum()
    }

    fn place(&self, piece: &Piece) -> PathBuf {
        self.folder.join(piece.name())
    }

    fn part(&self, piece: &Piece) -> PathBuf {
        self.folder.join(format!("{}.part", piece.name()))
    }

    /// How much of it is on the drive already.
    fn here(&self) -> u64 {
        let size = |path: PathBuf| fs::metadata(path).map_or(0, |m| m.len());
        self.pieces.iter().map(|p| size(self.part(p)).max(size(self.place(p))).min(p.size)).sum()
    }

    fn told(&self) -> Value {
        json!({
            "id": self.id, "model": self.model, "name": self.name, "stage": self.stage, "done": self.done, "total": self.total(), "speed": self.speed, "problem": self.problem,
            // The file it is loaded from, as `models.rs` names it.
            "file": self.pieces.first().map(|p| self.place(p)),
            // It only helps a model along, and is none itself.
            "helper": self.pieces.first().is_some_and(|p| crate::models::guesses_for(p.name().trim_end_matches(".gguf")).is_some()),
        })
    }
}

pub struct Downloads {
    /// Where the models are.
    from: String,
    /// Where the list is kept, so closing the app stops nothing for good.
    kept: PathBuf,
    list: Mutex<Vec<Download>>,
    /// Ends the one being fetched.
    halt: Mutex<Option<(String, oneshot::Sender<()>)>>,
    /// Held by whichever is touching files, so one that was just stopped has let go before the next begins.
    turn: tokio::sync::Mutex<()>,
}

impl Downloads {
    pub fn new(from: String, kept: PathBuf) -> Self {
        let mut list: Vec<Download> = fs::read(&kept).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        list.retain(|d| d.stage != Stage::Done);
        for d in &mut list {
            d.done = d.here();
            if matches!(d.stage, Stage::Fetching | Stage::Checking) {
                d.stage = Stage::Waiting;
            }
        }
        Downloads { from, kept, list: Mutex::new(list), halt: Mutex::default(), turn: Default::default() }
    }

    pub fn list(&self) -> Vec<Value> {
        self.list.lock().unwrap().iter().map(Download::told).collect()
    }

    fn keep(&self) {
        let list = json!(*self.list.lock().unwrap());
        let _ = store::write(&self.kept, &list);
    }

    fn change<T>(&self, id: &str, with: impl FnOnce(&mut Download) -> T) -> Option<T> {
        self.list.lock().unwrap().iter_mut().find(|d| d.id == id).map(with)
    }

    pub fn start(self: &Arc<Self>, model: &str, rev: &str, version: Version, eyes: bool, into: &Path) -> Result<(), String> {
        let folder = into.join(model.replace('/', std::path::MAIN_SEPARATOR_STR));
        let mut pieces = version.pieces;
        pieces.extend(version.eyes.filter(|_| eyes));
        let mut new = Download { id: engine::secret()[..12].into(), model: model.into(), rev: rev.into(), name: version.name, folder, pieces, good: vec![], stage: Stage::Waiting, done: 0, speed: 0, problem: None };
        new.done = new.here();
        if let Some(free) = usage::room(&new.folder).filter(|free| *free < new.total() - new.done) {
            return Err(format!("There is not enough room on that drive: it has {:.1} GB left and this needs {:.1} GB.", free as f64 / 1e9, (new.total() - new.done) as f64 / 1e9));
        }
        {
            let mut list = self.list.lock().unwrap();
            // Asked for twice, the first one simply goes on.
            let same = list.iter().find(|d| (&d.model, &d.name, &d.folder) == (&new.model, &new.name, &new.folder) && d.stage != Stage::Done).map(|d| d.id.clone());
            match same {
                Some(id) => {
                    drop(list);
                    self.resume(&id);
                    return Ok(());
                }
                None => {
                    list.retain(|d| !(d.stage == Stage::Done && (&d.model, &d.name) == (&new.model, &new.name)));
                    list.push(new);
                }
            }
        }
        self.go_on();
        Ok(())
    }

    pub fn pause(self: &Arc<Self>, id: &str) {
        self.change(id, |d| {
            if matches!(d.stage, Stage::Waiting | Stage::Fetching | Stage::Checking) {
                (d.stage, d.speed) = (Stage::Paused, 0);
            }
        });
        self.end(id);
        self.go_on();
    }

    pub fn resume(self: &Arc<Self>, id: &str) {
        self.change(id, |d| {
            if matches!(d.stage, Stage::Paused | Stage::Failed) {
                (d.stage, d.problem) = (Stage::Waiting, None);
            }
        });
        self.go_on();
    }

    /// Takes it off the list, with what was fetched of it so far. A model that is whole stays.
    pub fn remove(self: &Arc<Self>, id: &str) {
        let gone = {
            let mut list = self.list.lock().unwrap();
            list.iter().position(|d| d.id == id).map(|n| list.remove(n))
        };
        self.end(id);
        let Some(gone) = gone else { return };
        let all = self.clone();
        tokio::spawn(async move {
            let turn = all.turn.lock().await;
            // Another version may still be waiting for the same file.
            let wanted: Vec<PathBuf> = all.list.lock().unwrap().iter().flat_map(|d| d.pieces.iter().map(|p| d.part(p))).collect();
            for part in gone.pieces.iter().map(|p| gone.part(p)).filter(|p| !wanted.contains(p)) {
                let _ = fs::remove_file(part);
            }
            // Only goes when it is empty.
            let _ = fs::remove_dir(&gone.folder);
            drop(turn);
        });
        self.go_on();
    }

    fn end(&self, id: &str) {
        let mut halt = self.halt.lock().unwrap();
        if halt.as_ref().is_some_and(|(of, _)| of == id) {
            *halt = None;
        }
    }

    /// Starts on the next one, unless one is being fetched.
    pub fn go_on(self: &Arc<Self>) {
        let next = {
            let mut list = self.list.lock().unwrap();
            let busy = list.iter().any(|d| matches!(d.stage, Stage::Fetching | Stage::Checking));
            list.iter_mut().find(|d| d.stage == Stage::Waiting).filter(|_| !busy).map(|d| {
                d.stage = Stage::Fetching;
                d.clone()
            })
        };
        self.keep();
        let Some(next) = next else { return };
        let (halt, halted) = oneshot::channel();
        *self.halt.lock().unwrap() = Some((next.id.clone(), halt));
        let all = self.clone();
        tokio::spawn(async move {
            let ended = {
                let _turn = all.turn.lock().await;
                tokio::select! {
                    ended = all.fetch(&next) => Some(ended),
                    _ = halted => None,
                }
            };
            // Stopped by hand, whoever stopped it has said how it stands.
            if let Some(ended) = ended {
                all.change(&next.id, |d| {
                    // Paused at the very last moment, it stays paused unless it is whole already.
                    if d.stage != Stage::Paused || ended.is_ok() {
                        d.stage = if ended.is_ok() { Stage::Done } else { Stage::Failed };
                    }
                    (d.problem, d.speed) = (ended.err(), 0);
                });
                all.go_on();
            }
        });
    }

    async fn fetch(&self, d: &Download) -> Result<(), String> {
        fs::create_dir_all(&d.folder).map_err(|e| format!("The folder {} could not be used: {e}", d.folder.display()))?;
        let http = fetch::client()?;
        let mut good = d.good.clone();
        let mut before = 0;
        for (n, piece) in d.pieces.iter().enumerate() {
            let (place, part) = (d.place(piece), d.part(piece));
            // There already, whole: from an earlier version of the same model, or before a restart.
            let whole = |path: &Path| fs::metadata(path).is_ok_and(|m| m.len() == piece.size);
            let ready = whole(&place);
            if !(good.contains(&n) && (ready || whole(&part))) {
                if !ready {
                    self.bring(&http, d, piece, &part, before).await?;
                }
                let of = if ready { &place } else { &part };
                if self.check(&d.id, of, before).await? != piece.sum {
                    if ready {
                        return Err(format!("There is already another file called {} in {}. Move or delete that one, then try again.", piece.name(), d.folder.display()));
                    }
                    let _ = fs::remove_file(&part);
                    return Err("What was downloaded is not the file it should be, so it was thrown away. Try again.".into());
                }
                good.push(n);
                self.change(&d.id, |d| {
                    d.good.push(n);
                    d.stage = Stage::Fetching;
                });
                self.keep();
            }
            before += piece.size;
            self.change(&d.id, |d| d.done = before);
        }
        for piece in &d.pieces {
            if d.part(piece).exists() {
                fs::rename(d.part(piece), d.place(piece)).map_err(|e| format!("{} could not be put in place: {e}", piece.name()))?;
            }
        }
        Ok(())
    }

    /// Fetches one file, trying again for as long as it gets any further.
    async fn bring(&self, http: &reqwest::Client, d: &Download, piece: &Piece, part: &Path, before: u64) -> Result<(), String> {
        let mut url = reqwest::Url::parse(&self.from).map_err(|e| e.to_string())?;
        url.path_segments_mut().map_err(|_| "That is no address.")?.extend(d.model.split('/')).extend(["resolve", &d.rev]).extend(piece.path.split('/'));
        let here = || fs::metadata(part).map_or(0, |m| m.len());
        let clock = Mutex::new((Instant::now(), None::<u64>));
        let told = |have: u64| {
            let mut clock = clock.lock().unwrap();
            let (since, from) = *clock;
            let went = since.elapsed();
            let speed = match from {
                None => {
                    *clock = (Instant::now(), Some(have));
                    None
                }
                Some(from) if went >= Duration::from_secs(1) => {
                    *clock = (Instant::now(), Some(have));
                    Some((have.saturating_sub(from) as f64 / went.as_secs_f64()) as u64)
                }
                Some(_) => None,
            };
            self.change(&d.id, |d| {
                d.done = before + have;
                if let Some(speed) = speed {
                    d.speed = if d.speed == 0 { speed } else { (d.speed * 3 + speed) / 4 };
                }
            });
        };
        let mut tries = 0;
        loop {
            let had = here();
            let Err(why) = fetch::bring(http, url.as_str(), piece.size, part, &told).await else { return Ok(()) };
            tries = if here() > had { 1 } else { tries + 1 };
            self.change(&d.id, |d| d.speed = 0);
            if tries == 5 || why == "the drive is full" {
                return Err(format!("The download stopped: {why}. Trying again goes on from where it was."));
            }
            tokio::time::sleep(Duration::from_secs(1 << tries)).await;
        }
    }

    async fn check(&self, id: &str, path: &Path, before: u64) -> Result<String, String> {
        self.change(id, |d| {
            // A pause that came just now is not to be undone.
            if d.stage == Stage::Fetching {
                (d.stage, d.speed, d.done) = (Stage::Checking, 0, before);
            }
        });
        let path = path.to_owned();
        let far = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let seen = far.clone();
        let mut work = tokio::task::spawn_blocking(move || fetch::digest(&path, |n| seen.store(n, std::sync::atomic::Ordering::Relaxed)));
        loop {
            tokio::select! {
                sum = &mut work => return sum.map_err(|e| e.to_string())?.map_err(|e| format!("It could not be checked: {e}")),
                _ = tokio::time::sleep(Duration::from_millis(400)) => {
                    let far = far.load(std::sync::atomic::Ordering::Relaxed);
                    self.change(id, |d| d.done = before + far);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::Path as At, http::{HeaderMap, StatusCode}, routing::get, Router};
    use sha2::{Digest, Sha256};
    use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

    fn bytes(n: usize, salt: u8) -> Vec<u8> {
        (0..n).map(|i| (i as u8).wrapping_mul(31) ^ salt).collect()
    }

    fn piece(path: &str, of: &[u8]) -> Piece {
        Piece { path: path.into(), size: of.len() as u64, sum: Sha256::digest(of).iter().map(|b| format!("{b:02x}")).collect() }
    }

    fn version(name: &str, pieces: Vec<Piece>, eyes: Option<Piece>) -> Version {
        Version { name: name.into(), kind: String::new(), bits: 4, size: 0, pieces, eyes }
    }

    async fn until(all: &Downloads, what: impl Fn(&[Download]) -> bool) {
        for _ in 0..400 {
            if what(&all.list.lock().unwrap()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("it never came to that: {:?}", all.list.lock().unwrap());
    }

    /// Answers slowly, a bit at a time, and breaks off in the middle once for each file with "breaks" in its name.
    async fn hub(files: Vec<(&'static str, Vec<u8>)>) -> (String, Arc<Mutex<Vec<String>>>) {
        let asked = Arc::new(Mutex::new(vec![]));
        let (seen, broke) = (asked.clone(), Arc::new(AtomicUsize::new(0)));
        let app = Router::new().route("/{maker}/{name}/resolve/{rev}/{*path}", get(move |At((_, _, _, path)): At<(String, String, String, String)>, head: HeaderMap| async move {
            let from = head.get("range").map_or(0, |r| r.to_str().unwrap()[6..].trim_end_matches('-').parse::<usize>().unwrap());
            seen.lock().unwrap().push(format!("{path}@{from}"));
            let Some((_, whole)) = files.iter().find(|(name, _)| *name == path) else { return Err(StatusCode::NOT_FOUND) };
            let breaks = path.contains("breaks") && broke.fetch_add(1, Relaxed) == 0;
            let rest = whole[from..].to_vec();
            let chunks: Vec<Vec<u8>> = rest.chunks(20_000).map(<[u8]>::to_vec).collect();
            let half = chunks.len() / 2;
            let body = futures_util::stream::unfold(0, move |n| {
                let next = if breaks && n == half { Some(Err(std::io::Error::other("gone"))) } else { chunks.get(n).cloned().map(Ok) };
                async move {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                    next.map(|c| (c, n + 1))
                }
            });
            Ok((if from > 0 { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK }, axum::body::Body::from_stream(body)))
        }));
        let door = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", door.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(door, app).await.unwrap() });
        (url, asked)
    }

    fn room(name: &str) -> PathBuf {
        let room = std::env::temp_dir().join(format!("kyanite-downloads-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&room);
        fs::create_dir_all(&room).unwrap();
        room
    }

    #[tokio::test]
    async fn goes_on_after_a_pause_a_restart_and_a_break() {
        let room = room("on");
        let (one, two, eyes) = (bytes(1_500_000, 1), bytes(900_000, 2), bytes(100_000, 3));
        let (url, asked) = hub(vec![("Q4/m-00001-of-00002.gguf", one.clone()), ("Q4/m-breaks-00002-of-00002.gguf", two.clone()), ("mmproj.gguf", eyes.clone())]).await;
        let kept = room.join("downloads.json");
        let all = Arc::new(Downloads::new(url.clone(), kept.clone()));
        let wanted = version("m", vec![piece("Q4/m-00001-of-00002.gguf", &one), piece("Q4/m-breaks-00002-of-00002.gguf", &two)], Some(piece("mmproj.gguf", &eyes)));
        all.start("maker/m", "r", wanted, true, &room).unwrap();
        until(&all, |l| l[0].done > 300_000).await;
        let id = all.list.lock().unwrap()[0].id.clone();
        all.pause(&id);
        let folder = room.join("maker").join("m");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let far = fs::metadata(folder.join("m-00001-of-00002.gguf.part")).unwrap().len();
        assert!(far > 0 && far < one.len() as u64);
        // Nothing that looks like a model until it is one.
        assert!(crate::models::find(&[room.to_string_lossy().into_owned()]).models.is_empty());
        drop(all);

        let all = Arc::new(Downloads::new(url, kept));
        all.go_on();
        let again = all.list.lock().unwrap()[0].clone();
        assert_eq!((again.stage, again.done), (Stage::Paused, far));
        all.resume(&id);
        until(&all, |l| l[0].stage == Stage::Done).await;
        assert_eq!(fs::read(folder.join("m-00001-of-00002.gguf")).unwrap(), one);
        assert_eq!(fs::read(folder.join("m-breaks-00002-of-00002.gguf")).unwrap(), two);
        assert_eq!(fs::read(folder.join("mmproj.gguf")).unwrap(), eyes);
        let asked = asked.lock().unwrap();
        assert!(asked.contains(&format!("Q4/m-00001-of-00002.gguf@{far}")), "{asked:?}");
        assert!(asked.iter().any(|a| a.starts_with("Q4/m-breaks") && !a.ends_with("@0")), "{asked:?}");
        fs::remove_dir_all(room).unwrap();
    }

    #[tokio::test]
    async fn refuses_what_differs_and_removes_only_what_is_not_whole() {
        let room = room("bad");
        let (good, other) = (bytes(400_000, 1), bytes(400_000, 2));
        let (url, _) = hub(vec![("bad.gguf", other.clone()), ("good.gguf", good.clone()), ("slow.gguf", bytes(3_000_000, 5))]).await;
        let all = Arc::new(Downloads::new(url, room.join("downloads.json")));
        all.start("a/b", "r", version("bad", vec![piece("bad.gguf", &good)], None), false, &room).unwrap();
        all.start("a/b", "r", version("good", vec![piece("good.gguf", &good)], None), false, &room).unwrap();
        all.start("a/b", "r", version("slow", vec![piece("slow.gguf", &bytes(3_000_000, 5))], None), false, &room).unwrap();
        assert_eq!(all.list.lock().unwrap()[1].stage, Stage::Waiting);
        until(&all, |l| l[0].stage == Stage::Failed && l[1].stage == Stage::Done && l[2].done > 0).await;
        let folder = room.join("a").join("b");
        assert!(!folder.join("bad.gguf").exists() && !folder.join("bad.gguf.part").exists());
        let ids: Vec<String> = all.list.lock().unwrap().iter().map(|d| d.id.clone()).collect();
        ids.iter().for_each(|id| all.remove(id));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(folder.join("good.gguf").exists() && !folder.join("slow.gguf.part").exists() && all.list().is_empty());
        fs::remove_dir_all(room).unwrap();
    }
}
