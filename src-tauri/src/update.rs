//! Looks for a newer Kyanite, and puts it in place when asked to.
//!
//! Where it looks and the key every update has to be signed with are in `tauri.conf.json`.
//! Nothing is fetched or put in place by itself: looking only asks which version is the newest.
//! The update itself goes in as the app closes, so chats are saved the way they always are.

use crate::{handover::Helper, store};
use serde::Serialize;
use std::{sync::{Arc, Mutex, OnceLock}, time::Duration};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio::sync::oneshot;

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Stage {
    #[default]
    Idle,
    Looking,
    Fetching,
    /// Here and checked. It goes in when the app closes.
    Ready,
}

#[derive(Default)]
struct Now {
    stage: Stage,
    found: Option<Update>,
    done: u64,
    total: Option<u64>,
    file: Option<Vec<u8>>,
    /// Somebody looked, and this is the newest.
    newest: bool,
    problem: Option<String>,
    halt: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct Updates {
    app: OnceLock<AppHandle>,
    now: Mutex<Now>,
}

/// What went wrong, for somebody who only wants the new version.
fn plainly(why: Error) -> String {
    match why {
        Error::Minisign(_) | Error::SignedVersionMismatch { .. } | Error::SignatureUtf8(_) | Error::Base64(_) => "What came in is not a real Kyanite update, so it was thrown away.".into(),
        Error::ReleaseNotFound | Error::Reqwest(_) | Error::Network(_) => "GitHub could not be reached, or has nothing there right now.".into(),
        other => other.to_string(),
    }
}

impl Updates {
    fn from(&self) -> Option<String> {
        let updater = &self.app.get()?.config().plugins.0.get("updater")?["endpoints"];
        updater[0].as_str().map(String::from)
    }

    pub fn status(&self) -> serde_json::Value {
        let now = self.now.lock().unwrap();
        let from = self.from();
        serde_json::json!({
            "now": env!("CARGO_PKG_VERSION"),
            "found": now.found.as_ref().map(|u| &u.version),
            "stage": now.stage,
            "done": now.done,
            "total": now.total,
            "newest": now.newest,
            "problem": now.problem,
            // Null in a copy that was not told where updates are.
            "page": from.map(|f| f.replace("/latest/download/latest.json", "/latest")),
        })
    }

    /// Looks now and then, for as long as the app is open and it is switched on.
    pub async fn watch(self: Arc<Self>, app: AppHandle) {
        let _ = self.app.set(app);
        if self.from().is_none() {
            return;
        }
        tokio::time::sleep(Duration::from_secs(4)).await;
        loop {
            if store::settings().update_look {
                self.look(false).await;
            }
            tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
        }
    }

    /// `asked`: somebody pressed the button, and wants to know if it went wrong too.
    pub async fn look(&self, asked: bool) {
        {
            let mut now = self.now.lock().unwrap();
            if now.stage != Stage::Idle {
                return;
            }
            now.stage = Stage::Looking;
            now.problem = None;
        }
        let found = match tokio::time::timeout(Duration::from_secs(25), self.ask()).await {
            Ok(found) => found,
            Err(_) => Err("GitHub took too long to answer.".into()),
        };
        let mut now = self.now.lock().unwrap();
        now.stage = Stage::Idle;
        match found {
            Ok(found) => {
                now.newest = found.is_none();
                now.found = found;
            }
            Err(why) if asked => now.problem = Some(format!("Could not look for a new version. {why}")),
            Err(_) => {}
        }
    }

    async fn ask(&self) -> Result<Option<Update>, String> {
        let app = self.app.get().ok_or("Kyanite is still starting.")?;
        let updater = app.updater_builder().configure_client(|c| c.connect_timeout(Duration::from_secs(20)).read_timeout(Duration::from_secs(30))).build();
        updater.map_err(plainly)?.check().await.map_err(plainly)
    }

    pub fn start(self: &Arc<Self>) -> Result<(), String> {
        let mut now = self.now.lock().unwrap();
        if now.stage != Stage::Idle {
            return Ok(());
        }
        let update = now.found.clone().ok_or("There is no update to put in place.")?;
        let (halt, halted) = oneshot::channel();
        *now = Now { stage: Stage::Fetching, found: Some(update.clone()), halt: Some(halt), ..Now::default() };
        let updates = self.clone();
        tokio::spawn(async move {
            let more = |size: usize, total: Option<u64>| {
                let mut now = updates.now.lock().unwrap();
                now.done += size as u64;
                now.total = total;
            };
            let ended = tokio::select! {
                // It is thrown away here if it was not signed with our key, or not for this version.
                file = update.download(more, || {}) => file.map(Some),
                _ = halted => Ok(None),
            };
            let mut now = updates.now.lock().unwrap();
            // Let go of in the moment it finished.
            let wanted = now.halt.take().is_some();
            now.stage = Stage::Idle;
            match ended {
                Ok(Some(file)) if wanted => {
                    now.stage = Stage::Ready;
                    now.file = Some(file);
                }
                Ok(_) => {}
                Err(why) => now.problem = Some(format!("The update could not be fetched. {}", plainly(why))),
            }
        });
        Ok(())
    }

    /// Lets go of an update that was being fetched, or that waits to go in.
    pub fn stop(&self) {
        let mut now = self.now.lock().unwrap();
        now.halt = None;
        if now.stage == Stage::Ready {
            now.stage = Stage::Idle;
            now.file = None;
        }
    }

    /// The very last thing the app does. The animation takes it from here if it is on the screen
    /// already. Otherwise the installer shows how far it is, and opens the new one when it is done.
    pub fn put_in_place(&self, app: &AppHandle) {
        let (update, file) = {
            let mut now = self.now.lock().unwrap();
            match (now.found.take(), now.file.take()) {
                (Some(update), Some(file)) => (update, file),
                _ => return,
            }
        };
        let helper = app.state::<Helper>();
        if helper.is_covering() && helper.take(app, &file, &update.version) {
            return;
        }
        // This only comes back when it did not work. Better the old one than nothing.
        let why = update.install(file);
        eprintln!("Kyanite: the update did not start: {why:?}");
        if let Ok(this) = std::env::current_exe() {
            let _ = std::process::Command::new(this).spawn();
        }
    }
}
