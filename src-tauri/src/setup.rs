//! Gets the llama.cpp engine that fits this PC, the first time or when another kind is wanted.
//!
//! The files come from llama.cpp's own releases on GitHub. Which files, and exactly what is in
//! them, is written here: anything that differs by a single byte is thrown away and never run.
//! To move to a newer llama.cpp, change `BUILD` and the numbers GitHub shows for the new files.

use crate::{engine::Engine, store};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, io::{self, Read, Write}, path::{Path, PathBuf}, sync::{Arc, Mutex, OnceLock}, time::Duration};
use tokio::sync::oneshot;

const BUILD: &str = "b13683";
const FROM: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b13683";
/// What the engine needs from Microsoft and not every PC has. The installer puts them beside the app.
const RUNTIME: [&str; 3] = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"];

struct File {
    name: &'static str,
    size: u64,
    sum: &'static str,
}

struct Kind {
    id: &'static str,
    files: &'static [File],
}

const KINDS: [Kind; 3] = [
    Kind {
        id: "cuda",
        files: &[
            File { name: "llama-b13683-bin-win-cuda-12.4-x64.zip", size: 392_397_595, sum: "cf8523590bd9cb51484c53a0714bdc5668eb5eac8e7a8efaee29373991a11237" },
            File { name: "cudart-llama-bin-win-cuda-12.4-x64.zip", size: 391_443_627, sum: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6" },
        ],
    },
    Kind { id: "vulkan", files: &[File { name: "llama-b13683-bin-win-vulkan-x64.zip", size: 31_161_518, sum: "1ead5466700663b7229ec90b5634e68352a88eb206726462352778610ce95f3a" }] },
    Kind { id: "cpu", files: &[File { name: "llama-b13683-bin-win-cpu-x64.zip", size: 27_768_909, sum: "ccda6033fdd95d62093ff3239e4ffc5edaf4eb08691e7457c2bc840f85c8e545" }] },
];

#[derive(Clone, Default, Serialize)]
pub struct Status {
    /// The kind being fetched, or null.
    kind: Option<String>,
    done: u64,
    total: u64,
    /// The files are here and being put in place.
    unpacking: bool,
    problem: Option<String>,
}

#[derive(Default)]
pub struct Setup {
    status: Mutex<Status>,
    halt: Mutex<Option<oneshot::Sender<()>>>,
}

/// Whether there is an NVIDIA card with a driver new enough for the engine made for them.
fn nvidia() -> bool {
    #[cfg(windows)]
    // SAFETY: NVIDIA's own driver library, from the system folder alone, and functions as its header has them.
    unsafe {
        use libloading::os::windows::{Library, LOAD_LIBRARY_SEARCH_SYSTEM32};
        let Ok(driver) = Library::load_with_flags("nvcuda.dll", LOAD_LIBRARY_SEARCH_SYSTEM32) else { return false };
        let (Ok(init), Ok(version), Ok(count)) = (
            driver.get::<unsafe extern "system" fn(u32) -> i32>(b"cuInit"),
            driver.get::<unsafe extern "system" fn(*mut i32) -> i32>(b"cuDriverGetVersion"),
            driver.get::<unsafe extern "system" fn(*mut i32) -> i32>(b"cuDeviceGetCount"),
        ) else {
            return false;
        };
        let (mut newest, mut cards) = (0, 0);
        let fits = init(0) == 0 && version(&mut newest) == 0 && newest >= 12_000 && count(&mut cards) == 0 && cards > 0;
        // Never unloaded: the driver starts threads of its own.
        std::mem::forget(driver);
        fits
    }
    #[cfg(not(windows))]
    false
}

/// The kinds there are, how big each is, and the one that fits this PC.
pub fn choices() -> serde_json::Value {
    static FITS: OnceLock<&str> = OnceLock::new();
    let fits = FITS.get_or_init(|| if nvidia() { "cuda" } else { "vulkan" });
    // One put there by hand says nothing about itself.
    let now = fs::read_to_string(home().join("kind.txt")).ok().or_else(|| home().join("ggml-cuda.dll").is_file().then(|| "cuda".into()));
    let kinds: Vec<_> = KINDS.iter().map(|k| serde_json::json!({ "id": k.id, "size": k.files.iter().map(|f| f.size).sum::<u64>() })).collect();
    serde_json::json!({ "available": cfg!(all(windows, target_arch = "x86_64")), "fits": fits, "kinds": kinds, "now": now })
}

fn home() -> PathBuf {
    store::root().join("engine").join(BUILD)
}

fn parts() -> PathBuf {
    store::root().join("engine-new")
}

impl Setup {
    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    pub fn stop(&self) {
        drop(self.halt.lock().unwrap().take());
    }

    pub fn start(self: &Arc<Self>, id: &str, engine: Arc<Engine>) -> Result<(), String> {
        let kind = KINDS.iter().find(|k| k.id == id).ok_or("There is no such engine.")?;
        let mut now = self.status.lock().unwrap();
        if now.kind.is_some() {
            return Ok(());
        }
        *now = Status { kind: Some(id.into()), total: kind.files.iter().map(|f| f.size).sum(), ..Status::default() };
        let (halt, halted) = oneshot::channel();
        *self.halt.lock().unwrap() = Some(halt);
        let setup = self.clone();
        tokio::spawn(async move {
            let into = parts();
            let ended = tokio::select! {
                ended = setup.fetch(FROM, kind.files, &into) => ended.map(|_| true),
                _ = halted => Ok(false),
            };
            let ended = match ended {
                Ok(true) => {
                    setup.status.lock().unwrap().unpacking = true;
                    tokio::task::spawn_blocking(move || place(kind.id, kind.files, &parts(), &home(), || engine.stop())).await.unwrap_or_else(|e| Err(e.to_string()))
                }
                Ok(false) => Ok(()),
                Err(why) => Err(why),
            };
            *setup.status.lock().unwrap() = Status { problem: ended.err(), ..Status::default() };
        });
        Ok(())
    }

    /// Brings in every file, going on where an earlier try stopped, and checks what is in each.
    async fn fetch(&self, from: &str, files: &[File], into: &Path) -> Result<(), String> {
        fs::create_dir_all(into).map_err(|e| e.to_string())?;
        let http = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).read_timeout(Duration::from_secs(30)).user_agent("Kyanite").build().map_err(|e| e.to_string())?;
        let mut before = 0;
        for file in files {
            let path = into.join(file.name);
            let mut tries = 0;
            while let Err(why) = self.bring(&http, from, file, &path, before).await {
                tries += 1;
                if tries == 4 {
                    return Err(format!("The download stopped: {why}. Trying again goes on from where it was."));
                }
                tokio::time::sleep(Duration::from_secs(tries)).await;
            }
            let (checked, sum) = (path.clone(), file.sum);
            let same = tokio::task::spawn_blocking(move || digest(&checked).is_ok_and(|d| d == sum)).await.unwrap_or(false);
            if !same {
                let _ = fs::remove_file(&path);
                return Err("What was downloaded is not the file it should be, so it was thrown away. Try again.".into());
            }
            before += file.size;
        }
        Ok(())
    }

    async fn bring(&self, http: &reqwest::Client, from: &str, file: &File, path: &Path, before: u64) -> Result<(), String> {
        let mut have = fs::metadata(path).map_or(0, |m| m.len());
        if have > file.size {
            have = 0;
        }
        if have == file.size {
            self.status.lock().unwrap().done = before + have;
            return Ok(());
        }
        let mut ask = http.get(format!("{from}/{}", file.name));
        if have > 0 {
            ask = ask.header("range", format!("bytes={have}-"));
        }
        let answer = ask.send().await.and_then(|a| a.error_for_status()).map_err(|e| if e.is_connect() { "the internet could not be reached".to_owned() } else { e.without_url().to_string() })?;
        if answer.status() != 206 {
            have = 0;
        }
        let mut out = fs::OpenOptions::new().create(true).write(true).append(have > 0).truncate(have == 0).open(path).map_err(|e| e.to_string())?;
        let mut stream = answer.bytes_stream();
        while let Some(bytes) = stream.next().await {
            let bytes = bytes.map_err(|_| "the connection was lost".to_owned())?;
            out.write_all(&bytes).map_err(|e| e.to_string())?;
            have += bytes.len() as u64;
            if have > file.size {
                break; // Not the file it should be; its check says so.
            }
            self.status.lock().unwrap().done = before + have;
        }
        if have < file.size { Err("the connection was lost".into()) } else { Ok(()) }
    }
}

fn digest(path: &Path) -> io::Result<String> {
    let (mut file, mut sum, mut some) = (fs::File::open(path)?, Sha256::new(), vec![0; 1 << 20]);
    loop {
        match file.read(&mut some)? {
            0 => break,
            n => sum.update(&some[..n]),
        }
    }
    Ok(sum.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Unpacks beside the engine there is, and only then takes its place.
fn place(kind: &str, files: &[File], from: &Path, home: &Path, stop: impl FnOnce()) -> Result<(), String> {
    let fresh = from.join("engine");
    let old = from.join("old");
    let all = || -> io::Result<()> {
        for left in [&fresh, &old] {
            if left.exists() {
                fs::remove_dir_all(left)?;
            }
        }
        for file in files {
            zip::ZipArchive::new(io::BufReader::new(fs::File::open(from.join(file.name))?))?.extract(&fresh)?;
        }
        if let Some(beside) = std::env::current_exe()?.parent().map(|p| p.join("runtime")) {
            for name in RUNTIME.iter().filter(|name| beside.join(name).is_file()) {
                fs::copy(beside.join(name), fresh.join(name))?;
            }
        }
        fs::write(fresh.join("kind.txt"), kind)?;
        fs::create_dir_all(home.parent().unwrap_or(home))?;
        stop();
        // An engine that was running needs a moment to let go of its files.
        let mut tries = 0;
        while home.exists() {
            match fs::rename(home, &old) {
                Ok(()) => break,
                Err(e) if tries == 20 => return Err(e),
                Err(_) => tries += 1,
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        fs::rename(&fresh, home).inspect_err(|_| drop(fs::rename(&old, home)))
    };
    all().map_err(|e| format!("The engine could not be put in place: {e}"))?;
    let _ = fs::remove_dir_all(from);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packed(name: &str) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(io::Cursor::new(vec![]));
        zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(&[7; 300_000]).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[tokio::test]
    async fn goes_on_after_a_break_and_refuses_what_differs() {
        use axum::{extract::Path as At, http::HeaderMap, routing::get, Router};
        let good: &'static [u8] = Box::leak(packed("llama-server.exe").into_boxed_slice());
        let room = std::env::temp_dir().join(format!("kyanite-setup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&room);
        fs::create_dir_all(room.join("new")).unwrap();
        let sum: &'static str = Box::leak(Sha256::digest(good).iter().map(|b| format!("{b:02x}")).collect::<String>().into_boxed_str());
        let app = Router::new().route("/{name}", get(move |At(name): At<String>, head: HeaderMap| async move {
            let from = head.get("range").map_or(0, |r| r.to_str().unwrap()[6..].trim_end_matches('-').parse::<usize>().unwrap());
            let status = if from > 0 { axum::http::StatusCode::PARTIAL_CONTENT } else { axum::http::StatusCode::OK };
            let mut body = good[from..].to_vec();
            if name == "bad.zip" {
                body[40] ^= 1;
            }
            (status, body)
        }));
        let door = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", door.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(door, app).await.unwrap() });

        let setup = Setup::default();
        let size = good.len() as u64;
        // Half of it was there already.
        fs::write(room.join("new/a.zip"), &good[..good.len() / 2]).unwrap();
        let files = [File { name: "a.zip", size, sum }];
        setup.fetch(&url, &files, &room.join("new")).await.unwrap();
        assert_eq!(setup.status().done, size);
        assert!(setup.fetch(&url, &[File { name: "bad.zip", size, sum }], &room.join("new")).await.is_err());
        assert!(!room.join("new/bad.zip").exists());

        let home = room.join("engine/b1");
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join("old.dll"), "old").unwrap();
        place("cpu", &files, &room.join("new"), &home, || ()).unwrap();
        assert!(home.join("llama-server.exe").is_file() && !home.join("old.dll").exists() && !room.join("new").exists());
        assert_eq!(fs::read_to_string(home.join("kind.txt")).unwrap(), "cpu");
        fs::remove_dir_all(room).unwrap();
    }
}
