//! Gets llama.cpp, which runs the models: the first time, when a newer one comes with an update of
//! Kyanite, and when somebody asks for another kind or the newest there is.
//!
//! The files come from llama.cpp's own releases on GitHub. For the version Kyanite was tested with, what
//! is in them is written here; for a newer one GitHub says it. Anything that differs by a single byte is
//! thrown away and never run. A new version goes beside the old one and has to start here before it is
//! used, and the old one stays, to go back to.
//! To move to a newer llama.cpp, change `BUILD` and the numbers GitHub shows for the new files.

use crate::{engine::{self, number, Engine}, fetch, store, usage};
use serde::Serialize;
use serde_json::{json, Value};
use std::{fs, io, path::{Path, PathBuf}, sync::{Arc, Mutex, OnceLock}, time::{Duration, Instant}};
use tokio::sync::oneshot;

/// The version this Kyanite was tested with.
const BUILD: &str = "b13727";
const FROM: &str = "https://github.com/ggml-org/llama.cpp/releases/download";
/// What the engine needs from Microsoft and not every PC has. The installer puts them beside the app.
const RUNTIME: [&str; 3] = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"];

#[derive(Clone, Debug, PartialEq)]
struct File {
    name: String,
    size: u64,
    sum: String,
}

/// One version of llama.cpp, with the files of every kind of it.
#[derive(Clone, Debug, PartialEq)]
struct Release {
    build: String,
    kinds: Vec<(&'static str, Vec<File>)>,
}

fn tested() -> Release {
    let file = |name: &str, size, sum: &str| File { name: name.into(), size, sum: sum.into() };
    Release {
        build: BUILD.into(),
        kinds: vec![
            ("cuda", vec![
                file("llama-b13727-bin-win-cuda-12.4-x64.zip", 392_404_264, "2bdb7a39b5969e9ca6fe7683953f4fbfda5ff22ca21787ede7354db23c74c98b"),
                file("cudart-llama-bin-win-cuda-12.4-x64.zip", 391_443_627, CUDA),
            ]),
            ("vulkan", vec![file("llama-b13727-bin-win-vulkan-x64.zip", 31_192_953, "7c0b32b1b8a233a6e86c4f77746270b923a37d0de0fb4191d4613fc0974f96de")]),
            ("cpu", vec![file("llama-b13727-bin-win-cpu-x64.zip", 27_792_177, "b20022ee0bc8e38e8ec9f1647400c6ee4aaaec523f1573ba922d4dd05d593b9d")]),
        ],
    }
}

/// NVIDIA's own files, half of what has to be fetched for its cards. They are the same in one version after
/// another, so they are taken from the engine that is here: this is that download, and what is in it.
const CUDA: &str = "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6";
const INSIDE: [(&str, u64, &str); 3] = [
    ("cublas64_12.dll", 100_033_536, "e40202fe4223c1cd2d2dce7beec59e1ed61c7801bd827309183be9b50e358f4c"),
    ("cublasLt64_12.dll", 473_551_360, "2a896460bef60ed57ef32b0875812f355a6984e671d638bb632f5e8c1d7a831f"),
    ("cudart64_12.dll", 553_984, "d28e42265da7462162a54da6b7a99ea4fa2caf8139d862bb500db875d0b32dfc"),
];

#[derive(Clone, Default, Serialize)]
pub struct Status {
    /// The kind being fetched, or null.
    kind: Option<String>,
    /// The version it is of.
    build: String,
    /// It came with an update of Kyanite and began by itself.
    auto: bool,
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
    /// The newest llama.cpp there is, and when that was asked.
    newest: tokio::sync::Mutex<Option<(Instant, Release)>>,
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

/// The kind that fits this PC.
fn fits() -> &'static str {
    static FITS: OnceLock<&str> = OnceLock::new();
    FITS.get_or_init(|| if nvidia() { "cuda" } else { "vulkan" })
}

/// Which kind the engine in this folder is. One put there by hand says nothing about itself.
fn kind_of(folder: &Path) -> String {
    let has = |name: &str| folder.join(name).is_file();
    fs::read_to_string(folder.join("kind.txt")).unwrap_or_else(|_| if has("ggml-cuda.dll") { "cuda" } else if has("ggml-vulkan.dll") { "vulkan" } else { "cpu" }.into())
}

fn here(shelf: &Path, build: &str, kind: &str) -> bool {
    engine::versions(shelf).iter().any(|v| v == build) && kind_of(&shelf.join(build)) == kind
}

/// The folder with NVIDIA's files in it, going by their names and sizes alone.
fn lender(shelf: &Path) -> Option<PathBuf> {
    engine::versions(shelf).iter().rev().map(|name| shelf.join(name)).find(|dir| INSIDE.iter().all(|(name, size, _)| fs::metadata(dir.join(name)).is_ok_and(|m| m.len() == *size)))
}

/// What has to be fetched, with what can be taken from an engine here left out.
fn missing(files: &[File], shelf: &Path) -> u64 {
    let lent = lender(shelf).is_some();
    files.iter().filter(|f| !(lent && f.sum == CUDA)).map(|f| f.size).sum()
}

fn sizes(of: &Release) -> Vec<Value> {
    of.kinds.iter().map(|(id, files)| json!({ "id": id, "size": missing(files, &engine::shelf()) })).collect()
}

/// The kinds there are, how big each is, the one that fits this PC, and which versions are here.
pub fn choices() -> Value {
    let shelf = engine::shelf();
    let build = engine::current(&shelf);
    let all = engine::versions(&shelf);
    let at = build.as_ref().and_then(|b| all.iter().position(|v| v == b));
    json!({
        "available": cfg!(all(windows, target_arch = "x86_64")),
        "fits": fits(),
        "kinds": sizes(&tested()),
        "now": build.as_ref().map(|b| kind_of(&shelf.join(b))),
        "build": build,
        "tested": BUILD,
        // The one before it, to go back to, and the one that was gone back from.
        "before": at.and_then(|at| all[..at].last()),
        "after": at.and_then(|at| all[at + 1..].last()),
    })
}

fn parts() -> PathBuf {
    store::root().join("engine-new")
}

/// The files of a release on GitHub, or None when it lacks some, as one does that is still being put there.
fn read(release: &Value) -> Option<Release> {
    let build = release["tag_name"].as_str().filter(|tag| number(tag) > 0)?;
    let files: Vec<File> = release["assets"].as_array()?.iter().filter_map(|a| Some(File { name: a["name"].as_str()?.into(), size: a["size"].as_u64()?, sum: a["digest"].as_str()?.strip_prefix("sha256:")?.into() })).collect();
    let named = |name: &str| files.iter().find(|f| f.name == name).cloned();
    // The older of NVIDIA's two, which older cards can use too. The number after the 12 may change.
    let start = format!("llama-{build}-bin-win-cuda-12.");
    let cuda = files.iter().find(|f| f.name.starts_with(&start) && f.name.ends_with("-x64.zip"))?.clone();
    let with = named(&format!("cudart-llama-bin-win-cuda-12.{}", &cuda.name[start.len()..]))?;
    Some(Release {
        build: build.into(),
        kinds: vec![("cuda", vec![cuda, with]), ("vulkan", vec![named(&format!("llama-{build}-bin-win-vulkan-x64.zip"))?]), ("cpu", vec![named(&format!("llama-{build}-bin-win-cpu-x64.zip"))?])],
    })
}

/// Whether this llama.cpp, going by its own code, knows a kind of model and a way of squeezing.
async fn knows(http: &reqwest::Client, build: &str, family: &str, squeezed: &str) -> Option<bool> {
    let says = |file: &'static str, word: String| async move {
        if word.is_empty() {
            return Some(true);
        }
        let code = http.get(format!("https://raw.githubusercontent.com/ggml-org/llama.cpp/{build}/{file}")).send().await.ok()?.error_for_status().ok()?.text().await.ok()?;
        Some(code.contains(&format!("\"{word}\"")))
    };
    let (family, squeezed) = tokio::join!(says("src/llama-arch.cpp", family.to_owned()), says("ggml/src/ggml.c", squeezed.to_lowercase()));
    Some(family? && squeezed?)
}

impl Setup {
    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// Lets go of what is being fetched. A newer version is then not tried again by itself.
    pub fn stop(&self) {
        let now = self.status();
        if let Some(halt) = self.halt.lock().unwrap().take() {
            if now.auto {
                let _ = engine::refuse(&engine::shelf(), &now.build, true);
            }
            drop(halt);
        }
    }

    async fn latest(&self) -> Result<Release, String> {
        let mut kept = self.newest.lock().await;
        if let Some((_, release)) = kept.as_ref().filter(|(when, _)| when.elapsed() < Duration::from_secs(600)) {
            return Ok(release.clone());
        }
        let ask = async {
            let answer = fetch::client()?.get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10").send().await.and_then(|a| a.error_for_status()).map_err(fetch::plainly)?;
            let all: Vec<Value> = answer.json().await.map_err(fetch::plainly)?;
            // Its makers call every version a "prerelease", so that says nothing.
            all.iter().filter(|r| r["draft"] != true).filter_map(read).max_by_key(|r| number(&r.build)).ok_or("none of its newest versions has the files for Windows".to_owned())
        };
        let release = ask.await.map_err(|why| format!("Could not look for a newer llama.cpp: {why}."))?;
        *kept = Some((Instant::now(), release.clone()));
        Ok(release)
    }

    /// The newest llama.cpp, whether it is newer than the one here, and whether it knows this kind of model.
    pub async fn look(&self, family: &str, squeezed: &str) -> Result<Value, String> {
        let release = self.latest().await?;
        let shelf = engine::shelf();
        let now = engine::current(&shelf);
        let newer = now.as_deref().is_none_or(|b| number(&release.build) > number(b));
        let knows = match family.is_empty() && squeezed.is_empty() {
            true => None,
            false => knows(&fetch::client()?, &release.build, family, squeezed).await,
        };
        let kind = now.map_or(fits().into(), |b| kind_of(&shelf.join(b)));
        let size = release.kinds.iter().find(|(id, _)| *id == kind).map(|(_, files)| missing(files, &shelf)).filter(|_| !here(&shelf, &release.build, &kind));
        Ok(json!({ "build": release.build, "newer": newer, "knows": knows, "kind": kind, "size": size }))
    }

    /// Goes back to the version before the one in use, or with `on` to the one gone back from.
    pub fn turn(&self, on: bool) -> Result<(), String> {
        if self.status().kind.is_some() {
            return Err("Another llama.cpp is still being put in place.".into());
        }
        let shelf = engine::shelf();
        let (all, now) = (engine::versions(&shelf), engine::current(&shelf).unwrap_or_default());
        let at = all.iter().position(|v| *v == now).ok_or("llama.cpp was not found.")?;
        let to = if on { all[at + 1..].last() } else { all[..at].last() }.ok_or("There is no other version here.")?;
        settle_on(&shelf, to).map_err(|e| e.to_string())
    }

    /// Brings the version Kyanite was tested with to somebody who has an older one, once it was updated.
    /// Not one that was refused, and not beside an engine of their own.
    pub fn renew(self: &Arc<Self>, engine: Arc<Engine>) {
        let shelf = engine::shelf();
        let Some(now) = engine::current(&shelf) else { return };
        let older = number(&now) > 0 && number(&now) < number(BUILD);
        if !cfg!(all(windows, target_arch = "x86_64")) || !older || !store::settings().engine_path.is_empty() || engine::refused(&shelf).iter().any(|b| b == BUILD) {
            return;
        }
        let kind = kind_of(&shelf.join(&now));
        let need = tested().kinds.iter().find(|(id, _)| *id == kind).map_or(0, |(_, files)| missing(files, &shelf));
        // Unpacked it is about twice as big. A drive that is nearly full is left alone.
        if usage::room(&shelf).is_some_and(|free| free < need * 4 + 1_000_000_000) {
            return;
        }
        let _ = self.go(tested(), &kind, true, engine);
    }

    pub async fn start(self: &Arc<Self>, id: &str, newest: bool, engine: Arc<Engine>) -> Result<(), String> {
        let release = if newest { self.latest().await? } else { tested() };
        let shelf = engine::shelf();
        // Gone back from, it is still here.
        if newest && here(&shelf, &release.build, id) && self.status().kind.is_none() {
            return settle_on(&shelf, &release.build).map_err(|e| e.to_string());
        }
        self.go(release, id, false, engine)
    }

    fn go(self: &Arc<Self>, release: Release, id: &str, auto: bool, engine: Arc<Engine>) -> Result<(), String> {
        let (kind, files) = release.kinds.into_iter().find(|(kind, _)| *kind == id).ok_or("There is no such engine.")?;
        let build = release.build;
        let mut now = self.status.lock().unwrap();
        if now.kind.is_some() {
            return Ok(());
        }
        let shelf = engine::shelf();
        *now = Status { kind: Some(id.into()), build: build.clone(), auto, total: missing(&files, &shelf), ..Status::default() };
        let (halt, halted) = oneshot::channel();
        *self.halt.lock().unwrap() = Some(halt);
        let setup = self.clone();
        tokio::spawn(async move {
            let into = parts();
            let work = async {
                let lent = files.iter().any(|f| f.sum == CUDA) && borrow(&shelf, &into).await;
                let files: Vec<File> = files.into_iter().filter(|f| !(lent && f.sum == CUDA)).collect();
                setup.status.lock().unwrap().total = files.iter().map(|f| f.size).sum();
                setup.fetch(&format!("{FROM}/{build}"), &files, &into).await.map(|_| files)
            };
            let ended = tokio::select! {
                ended = work => ended.map(Some),
                _ = halted => Ok(None),
            };
            let ended = match ended {
                Ok(Some(files)) => {
                    // From here on there is no stopping it.
                    setup.halt.lock().unwrap().take();
                    setup.status.lock().unwrap().unpacking = true;
                    let (shelf, build) = (shelf.clone(), build.clone());
                    tokio::task::spawn_blocking(move || {
                        let before = engine::current(&shelf);
                        let done = place(kind, &files, &parts(), &shelf.join(&build), |fresh| starts(fresh, kind == "cuda" && nvidia()), || engine.stop());
                        match &done {
                            Ok(()) => {
                                settle_on(&shelf, &build).map_err(|e| e.to_string())?;
                                tidy(&shelf, &[Some(build), before]);
                            }
                            // It would only fail again the next time Kyanite opens.
                            Err(_) if auto => drop(engine::refuse(&shelf, &build, true)),
                            Err(_) => {}
                        }
                        done
                    })
                    .await
                    .unwrap_or_else(|e| Err(e.to_string()))
                }
                Ok(None) => Ok(()),
                Err(why) => Err(why),
            };
            *setup.status.lock().unwrap() = Status { problem: ended.err(), auto, ..Status::default() };
        });
        Ok(())
    }

    /// Puts away what went wrong with one that began by itself.
    pub fn seen(&self) {
        let mut now = self.status.lock().unwrap();
        if now.kind.is_none() {
            now.problem = None;
        }
    }

    /// Brings in every file, going on where an earlier try stopped, and checks what is in each.
    async fn fetch(&self, from: &str, files: &[File], into: &Path) -> Result<(), String> {
        fs::create_dir_all(into).map_err(|e| e.to_string())?;
        let http = fetch::client()?;
        let mut before = 0;
        for file in files {
            let path = into.join(&file.name);
            let mut tries = 0;
            let url = format!("{from}/{}", file.name);
            while let Err(why) = fetch::bring(&http, &url, file.size, &path, |have| self.status.lock().unwrap().done = before + have).await {
                tries += 1;
                if tries == 4 {
                    return Err(format!("The download stopped: {why}. Trying again goes on from where it was."));
                }
                tokio::time::sleep(Duration::from_secs(tries)).await;
            }
            let (checked, sum) = (path.clone(), file.sum.clone());
            let same = tokio::task::spawn_blocking(move || fetch::digest(&checked, |_| ()).is_ok_and(|d| d == sum)).await.unwrap_or(false);
            if !same {
                let _ = fs::remove_file(&path);
                return Err("What was downloaded is not the file it should be, so it was thrown away. Try again.".into());
            }
            before += file.size;
        }
        Ok(())
    }
}

/// Uses this version from now on: newer ones that are here are set aside.
fn settle_on(shelf: &Path, build: &str) -> io::Result<()> {
    for other in engine::versions(shelf).iter().filter(|v| number(v) > number(build)) {
        engine::refuse(shelf, other, true)?;
    }
    engine::refuse(shelf, build, false)
}

/// Takes away versions Kyanite got, but for these. One that still runs a model stays until the next time.
fn tidy(shelf: &Path, keep: &[Option<String>]) {
    for old in engine::versions(shelf) {
        let (dir, bin) = (shelf.join(&old), shelf.with_file_name("engine-old"));
        if number(&old) > 0 && dir.join("kind.txt").is_file() && !keep.iter().flatten().any(|k| *k == old) {
            let _ = fs::remove_dir_all(&bin);
            // Moved first, which cannot be done half: Windows refuses it for one that is running.
            if fs::rename(&dir, &bin).is_ok() {
                let _ = fs::remove_dir_all(&bin);
            }
        }
    }
}

/// Gets NVIDIA's files from the engine that is here, if they are exactly the ones wanted.
async fn borrow(shelf: &Path, into: &Path) -> bool {
    let Some(from) = lender(shelf) else { return false };
    let into = into.join("lent");
    let work = move || -> io::Result<bool> {
        let _ = fs::remove_dir_all(&into);
        fs::create_dir_all(&into)?;
        for (name, _, sum) in INSIDE {
            if fetch::digest(&from.join(name), |_| ())? != sum {
                return Ok(false);
            }
            // The same file under two names, which takes no room. Nothing ever writes in one.
            fs::hard_link(from.join(name), into.join(name)).or_else(|_| fs::copy(from.join(name), into.join(name)).map(drop))?;
        }
        Ok(true)
    };
    tokio::task::spawn_blocking(work).await.is_ok_and(|done| done.unwrap_or(false))
}

/// Whether the engine in this folder runs on this PC, and finds the NVIDIA card when there is one.
fn starts(folder: &Path, card: bool) -> Result<(), String> {
    let mut command = std::process::Command::new(folder.join(if cfg!(windows) { "llama-server.exe" } else { "llama-server" }));
    command.arg("--list-devices").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // no console window
    }
    let no = "The new llama.cpp does not start on this PC";
    let mut child = command.spawn().map_err(|e| format!("{no}: {e}"))?;
    // A first start can be slow, with a virus scanner reading along.
    let until = Instant::now() + Duration::from_secs(120);
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if Instant::now() > until {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{no}: it gave no answer."));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let said = child.wait_with_output().map_err(|e| e.to_string())?;
    if !said.status.success() {
        return Err(format!("{no}."));
    }
    if card && !String::from_utf8_lossy(&said.stdout).contains("CUDA") {
        return Err("The new llama.cpp does not find your graphics card. A newer NVIDIA driver may help.".into());
    }
    Ok(())
}

/// Unpacks beside what is there, tries it, and only then puts it in its place.
fn place(kind: &str, files: &[File], from: &Path, home: &Path, works: impl FnOnce(&Path) -> Result<(), String>, stop: impl FnOnce()) -> Result<(), String> {
    let (fresh, old, lent) = (from.join("engine"), from.join("old"), from.join("lent"));
    let unpack = || -> io::Result<()> {
        for left in [&fresh, &old] {
            if left.exists() {
                fs::remove_dir_all(left)?;
            }
        }
        for file in files {
            zip::ZipArchive::new(io::BufReader::new(fs::File::open(from.join(&file.name))?))?.extract(&fresh)?;
        }
        if kind == "cuda" && lent.is_dir() {
            for (name, ..) in INSIDE.iter().filter(|(name, ..)| lent.join(name).is_file()) {
                fs::rename(lent.join(name), fresh.join(name))?;
            }
        }
        if let Some(beside) = std::env::current_exe()?.parent().map(|p| p.join("runtime")) {
            for name in RUNTIME.iter().filter(|name| beside.join(name).is_file()) {
                fs::copy(beside.join(name), fresh.join(name))?;
            }
        }
        fs::write(fresh.join("kind.txt"), kind)
    };
    let swap = || -> io::Result<()> {
        fs::create_dir_all(home.parent().unwrap_or(home))?;
        // Only the same version again takes the place of one that may be running.
        if home.exists() {
            stop();
        }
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
    let why = |e: io::Error| format!("The engine could not be put in place: {e}");
    unpack().map_err(why)?;
    let done = works(&fresh).and_then(|_| swap().map_err(why));
    if done.is_ok() {
        let _ = fs::remove_dir_all(from);
    } else {
        let _ = fs::remove_dir_all(&fresh);
    }
    done
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::Write;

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
        let sum: String = Sha256::digest(good).iter().map(|b| format!("{b:02x}")).collect();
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
        let files = [File { name: "a.zip".into(), size, sum: sum.clone() }];
        setup.fetch(&url, &files, &room.join("new")).await.unwrap();
        assert_eq!(setup.status().done, size);
        assert!(setup.fetch(&url, &[File { name: "bad.zip".into(), size, sum }], &room.join("new")).await.is_err());
        assert!(!room.join("new/bad.zip").exists());

        let home = room.join("engine/b1");
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join("old.dll"), "old").unwrap();
        // One that does not start leaves what was there alone, and what was fetched.
        assert!(place("cpu", &files, &room.join("new"), &home, |_| Err("no".into()), || panic!("nothing to stop")).is_err());
        assert!(home.join("old.dll").exists() && room.join("new/a.zip").exists());
        place("cpu", &files, &room.join("new"), &home, |_| Ok(()), || ()).unwrap();
        assert!(home.join("llama-server.exe").is_file() && !home.join("old.dll").exists() && !room.join("new").exists());
        assert_eq!(fs::read_to_string(home.join("kind.txt")).unwrap(), "cpu");
        fs::remove_dir_all(room).unwrap();
    }

    #[test]
    fn goes_back_and_forth_between_versions() {
        let shelf = std::env::temp_dir().join(format!("kyanite-shelf-{}", std::process::id()));
        let _ = fs::remove_dir_all(&shelf);
        let add = |build: &str| {
            fs::create_dir_all(shelf.join(build)).unwrap();
            fs::write(shelf.join(build).join(if cfg!(windows) { "llama-server.exe" } else { "llama-server" }), "").unwrap();
            fs::write(shelf.join(build).join("kind.txt"), "cpu").unwrap();
        };
        let now = || engine::current(&shelf).unwrap();
        // Counted, not spelled: 9 comes before 10.
        for build in ["b9999", "b10001", "b10000"] {
            add(build);
        }
        assert_eq!(now(), "b10001");
        settle_on(&shelf, "b9999").unwrap();
        assert_eq!((now(), engine::refused(&shelf).len()), ("b9999".into(), 2));
        settle_on(&shelf, "b10000").unwrap();
        assert_eq!((now(), engine::refused(&shelf)), ("b10000".into(), vec!["b10001".into()]));
        tidy(&shelf, &[Some("b10000".into()), Some("b9999".into())]);
        assert_eq!(engine::versions(&shelf), ["b9999", "b10000"]);
        // With nothing else here, even one that was refused is better than none.
        engine::refuse(&shelf, "b9999", true).unwrap();
        fs::remove_dir_all(shelf.join("b10000")).unwrap();
        assert_eq!(now(), "b9999");
        fs::remove_dir_all(shelf).unwrap();
    }

    #[test]
    fn a_release_is_only_used_with_all_its_files() {
        let asset = |name: &str| json!({ "name": name, "size": 5, "digest": "sha256:ab" });
        let mut names = vec!["llama-b7-bin-win-cuda-13.5-x64.zip", "llama-b7-bin-win-cuda-12.8-x64.zip", "cudart-llama-bin-win-cuda-12.8-x64.zip", "llama-b7-bin-win-vulkan-x64.zip", "llama-b7-bin-win-cpu-x64.zip"];
        let release = |names: &[&str]| read(&json!({ "tag_name": "b7", "assets": names.iter().map(|n| asset(n)).collect::<Vec<_>>() }));
        let whole = release(&names).unwrap();
        assert_eq!(whole.kinds[0].1.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), &names[1..3]);
        names.pop();
        assert!(release(&names).is_none());
        // What is written in the code names its files the way GitHub does.
        assert!(tested().kinds.iter().all(|(_, files)| files[0].name.contains(BUILD) && files.iter().all(|f| f.sum.len() == 64)));
    }
}
