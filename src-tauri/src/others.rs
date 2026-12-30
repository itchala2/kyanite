//! Engines somebody added themself: anything that speaks the OpenAI format. Kyanite starts one with the words
//! typed for it, and never with anything else, when one of its models is wanted, and ends it when the
//! graphics card is needed for another. One runs at a time, and not beside a model of our own engine.

use crate::{engine::{self, Answering, Engine, Stage}, store::{self, Place}};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::{HashMap, VecDeque}, path::PathBuf, process::Stdio, sync::{atomic::{AtomicU64, Ordering::SeqCst}, Arc, Mutex}, time::{Duration, Instant}};
use tokio::{process::Command, sync::{oneshot, watch}};

/// A big model can take many minutes from a slow drive.
const PATIENCE: Duration = Duration::from_secs(30 * 60);
/// How long one that starts something in the background and ends itself has until that answers.
const BEHIND: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Serialize, Debug)]
pub struct Status {
    /// The place it is about, by id.
    pub id: Option<String>,
    pub stage: Stage,
    pub problem: Option<String>,
    /// Where it answers.
    pub address: String,
    /// What it was started with: the command, and the address if one was given.
    #[serde(skip)]
    with: (String, String),
    #[serde(skip)]
    run: u64,
}

pub struct Others {
    engine: Arc<Engine>,
    http: reqwest::Client,
    status: watch::Sender<Status>,
    halt: Mutex<Option<oneshot::Sender<()>>>,
    log: Arc<Mutex<VecDeque<String>>>,
    /// Seconds since `began` when it was last used.
    used: AtomicU64,
    began: Instant,
}

/// The models it says it has.
pub async fn models(http: &reqwest::Client, place: &Place) -> Option<Vec<String>> {
    ask_models(http, place, 4).await.ok()
}

/// The same, with why there are none.
pub async fn ask_models(http: &reqwest::Client, place: &Place, seconds: u64) -> Result<Vec<String>, String> {
    let answer = place.with_key(http.get(place.address("models"))).timeout(Duration::from_secs(seconds)).send().await.map_err(|_| "It does not answer. Check the address.")?;
    match answer.status().as_u16() {
        200..=299 => {}
        401 | 403 if place.key || !place.api_key_env.is_empty() => return Err("It did not accept the key.".into()),
        401 | 403 => return Err("It needs a key.".into()),
        code => return Err(format!("It answers, but gives no list of models ({code}). Check the address.")),
    }
    let said: Value = answer.json().await.map_err(|_| "It answers, but not in the OpenAI format. Check the address.")?;
    let list = said["data"].as_array().ok_or("It answers, but not in the OpenAI format. Check the address.")?;
    Ok(list.iter().filter_map(|m| m["id"].as_str()).map(str::to_owned).collect())
}

/// What was last seen of each engine, by id: where it answered and the models it had, to choose from while it does not run.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Seen {
    pub address: String,
    pub models: Vec<String>,
}

pub fn seen() -> HashMap<String, Seen> {
    std::fs::read(store::root().join("engines.json")).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default()
}

fn remember(id: &str, now: Seen) {
    let mut all = seen();
    let places = store::settings().places;
    all.retain(|id, _| places.iter().any(|p| p.id == *id));
    all.insert(id.to_owned(), now);
    let _ = store::write(&store::root().join("engines.json"), &serde_json::json!(all));
}

/// Whether it can be talked to. Some list their models while those are still loading, and say so at `/health`.
async fn up(http: &reqwest::Client, place: &Place) -> bool {
    if models(http, place).await.is_none() {
        return false;
    }
    let health = place.address("models").replace("/v1/models", "/health");
    let said = place.with_key(http.get(health)).timeout(Duration::from_secs(3)).send().await;
    !said.is_ok_and(|a| a.status() == 503)
}

/// Addresses on this PC in what an engine says, or in how it is started.
fn addresses(text: &str) -> Vec<String> {
    static SAID: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)(?:https?://)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b|--port[= ]+(\d{2,5})\b").unwrap());
    let mut all: Vec<String> = SAID.captures_iter(text).filter_map(|c| c.get(1).or(c.get(2))).filter(|p| p.as_str().parse::<u16>().is_ok_and(|p| p > 0)).map(|p| format!("http://127.0.0.1:{}", p.as_str())).collect();
    all.dedup();
    all
}

fn last_words(log: &VecDeque<String>) -> String {
    let last: Vec<_> = log.iter().rev().filter(|l| !l.trim().is_empty()).take(3).cloned().collect();
    if last.is_empty() { "It said nothing.".into() } else { format!("Its last words were:\n{}", last.into_iter().rev().collect::<Vec<_>>().join("\n")) }
}

impl Others {
    pub fn new(engine: Arc<Engine>, http: reqwest::Client) -> Self {
        let idle = Status { id: None, stage: Stage::Idle, problem: None, address: String::new(), with: Default::default(), run: 0 };
        Others { engine, http, status: watch::channel(idle).0, halt: Mutex::default(), log: Arc::default(), used: AtomicU64::new(0), began: Instant::now() }
    }

    pub fn status(&self) -> Status {
        self.status.borrow().clone()
    }

    /// Hears of every change of it.
    pub fn watch(&self) -> watch::Receiver<Status> {
        self.status.subscribe()
    }

    /// What the one that is running, or on its way, is called.
    pub fn name(&self) -> Option<String> {
        let now = self.status();
        let id = now.id.filter(|_| matches!(now.stage, Stage::Loading | Stage::Ready))?;
        store::settings().places.into_iter().find(|p| p.id == id).map(|p| p.label)
    }

    pub fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().iter().cloned().collect()
    }

    /// Makes way for a model of our own engine, and ends an engine that has had nothing to do for as long as Settings say.
    pub async fn mind(self: Arc<Self>) {
        let mut news = self.engine.watch();
        loop {
            tokio::select! {
                changed = news.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    if news.borrow_and_update().stage == Stage::Loading {
                        self.stop();
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(20)) => {
                    let minutes = store::settings().sleep_minutes as u64;
                    let idle = self.began.elapsed().as_secs().saturating_sub(self.used.load(SeqCst));
                    if minutes > 0 && idle > minutes * 60 && self.status().stage == Stage::Ready && !self.engine.busy() {
                        self.stop();
                    }
                }
            }
        }
    }

    fn touch(&self) {
        self.used.store(self.began.elapsed().as_secs(), SeqCst);
    }

    /// Says a reply is being written there, until what it gives back is dropped.
    pub fn answering(&self) -> Answering {
        self.touch();
        self.engine.answering()
    }

    /// Whether starting this one would cut off a reply another is writing.
    pub fn taken(&self, place: &Place) -> bool {
        let now = self.status();
        self.engine.busy() && !(now.id.as_ref() == Some(&place.id) && matches!(now.stage, Stage::Loading | Stage::Ready))
    }

    pub fn stop(&self) {
        let halt = self.halt.lock().unwrap().take();
        self.status.send_if_modified(|s| {
            let was = s.id.is_some();
            *s = Status { id: None, stage: Stage::Idle, problem: None, address: String::new(), with: Default::default(), run: s.run + 1 };
            was
        });
        drop(halt);
    }

    fn change(&self, run: u64, with: impl FnOnce(&mut Status)) {
        self.status.send_if_modified(|s| s.run == run && { with(s); true });
    }

    pub fn start(self: &Arc<Self>, place: &Place) {
        let mut halt = self.halt.lock().unwrap();
        let now = self.status();
        let with = (place.command.clone(), place.base_url.clone());
        if now.id.as_ref() == Some(&place.id) && now.with == with && matches!(now.stage, Stage::Loading | Stage::Ready) {
            return;
        }
        let (stop, stopped) = oneshot::channel();
        let before = halt.replace(stop);
        let run = now.run + 1;
        self.status.send_replace(Status { id: Some(place.id.clone()), stage: Stage::Loading, problem: None, address: place.base_url.clone(), with, run });
        drop(before);
        drop(halt);
        // Both would not fit on the graphics card.
        self.engine.stop();
        self.touch();
        let (all, place) = (self.clone(), place.clone());
        tokio::spawn(async move {
            if let Err(problem) = all.live(run, place, stopped).await {
                all.change(run, |s| (s.stage, s.problem) = (Stage::Failed, Some(problem)));
            }
        });
    }

    async fn live(&self, run: u64, place: Place, mut stopped: oneshot::Receiver<()>) -> Result<(), String> {
        self.log.lock().unwrap().clear();
        // Somebody may have started it already. Then it is theirs to end.
        if !place.base_url.is_empty() && up(&self.http, &place).await {
            self.greet(run, &place).await;
            tokio::select! {
                _ = stopped => return Ok(()),
                _ = self.gone(&place) => return Err("It does not answer any more.".into()),
            }
        }
        if place.command.is_empty() {
            return Err(format!("Nothing answered at {}. Start it yourself first, or give the command that starts it.", place.base_url));
        }
        let mut words = engine::words(&place.command).into_iter();
        let program = words.next().ok_or("There is no command to start it with.")?;
        // Finds npx.cmd and the like, which Windows does not do by itself.
        let path = which::which(&program).map_err(|_| format!("The program \"{program}\" was not found on this PC."))?;
        // Many expect to be started in their own folder.
        let home = PathBuf::from(&program).parent().filter(|p| p.is_absolute()).map(PathBuf::from).unwrap_or_else(store::root);
        tokio::time::sleep(Duration::from_millis(400)).await;
        if stopped.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
            return Ok(());
        }
        let mut command = Command::new(path);
        command.args(words).current_dir(home).env("NO_COLOR", "1").env("PYTHONUNBUFFERED", "1").env("PYTHONUTF8", "1");
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // no console window
        let mut child = command.spawn().map_err(|e| format!("It could not be started: {e}"))?;
        // All it starts ends with it, also what goes on in the background.
        #[cfg(windows)]
        let _job = engine::job_for(&child);
        let out = tokio::spawn(engine::keep(self.log.clone(), child.stdout.take().unwrap()));
        let err = tokio::spawn(engine::keep(self.log.clone(), child.stderr.take().unwrap()));

        let ready = async {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let mut tries = vec![place.base_url.clone()];
                if place.base_url.is_empty() {
                    let said = self.log().join("\n");
                    tries = addresses(&format!("{}\n{said}", place.command));
                }
                for base_url in tries {
                    if up(&self.http, &Place { base_url: base_url.clone(), ..place.clone() }).await {
                        return base_url;
                    }
                }
            }
        };
        let mut ended = None;
        let began = Instant::now();
        let address = {
            tokio::pin!(ready);
            loop {
                let left = match ended {
                    Some(when) => BEHIND.saturating_sub(Instant::duration_since(&Instant::now(), when)),
                    None => PATIENCE.saturating_sub(began.elapsed()),
                };
                tokio::select! {
                    address = &mut ready => break address,
                    _ = &mut stopped => return Ok(()),
                    how = child.wait(), if ended.is_none() => {
                        if how.is_ok_and(|how| how.success()) {
                            // It may have left the real one running in the background.
                            ended = Some(Instant::now());
                            continue;
                        }
                        // Its last lines may still be on their way.
                        let _ = tokio::time::timeout(Duration::from_secs(1), async { let _ = tokio::join!(out, err); }).await;
                        return Err(format!("It stopped by itself. {}", last_words(&self.log.lock().unwrap())));
                    }
                    _ = tokio::time::sleep(left) => {
                        let at = if place.base_url.is_empty() { "No address was found where it answers. Fill in the address it uses.".into() } else { format!("Nothing answered at {}.", place.base_url) };
                        return Err(format!("{at} {}", last_words(&self.log.lock().unwrap())));
                    }
                }
            }
        };
        let there = Place { base_url: address, ..place };
        self.greet(run, &there).await;
        let over = async {
            // What was started may only be what starts the real one, and end once that is up.
            if ended.is_some() || (child.wait().await.is_ok_and(|how| how.success()) && models(&self.http, &there).await.is_some()) {
                self.gone(&there).await;
            }
        };
        tokio::select! {
            _ = &mut stopped => Ok(()),
            _ = over => {
                let _ = tokio::time::timeout(Duration::from_secs(1), async { let _ = tokio::join!(out, err); }).await;
                Err(format!("It stopped by itself. {}", last_words(&self.log.lock().unwrap())))
            }
        }
    }

    /// It answers: says so, and keeps what it has.
    async fn greet(&self, run: u64, place: &Place) {
        let models = models(&self.http, place).await.unwrap_or_default();
        remember(&place.id, Seen { address: place.base_url.clone(), models });
        self.touch();
        self.change(run, |s| (s.stage, s.address) = (Stage::Ready, place.base_url.clone()));
    }

    /// Ends once it has stopped answering. One that is busy may be slow to, so it is asked a few times.
    async fn gone(&self, place: &Place) {
        let mut missed = 0;
        while missed < 4 {
            tokio::time::sleep(Duration::from_secs(5)).await;
            missed = if self.engine.busy() || models(&self.http, place).await.is_some() { 0 } else { missed + 1 };
        }
    }

    /// Starts it if need be, waits until it answers, and says where.
    pub async fn ready(self: &Arc<Self>, place: &Place) -> Result<Place, String> {
        self.start(place);
        let mut news = self.status.subscribe();
        loop {
            let now = news.borrow_and_update().clone();
            if now.id.as_ref() != Some(&place.id) {
                return Err(format!("{} was stopped before it was ready.", place.label));
            }
            match now.stage {
                Stage::Ready => return Ok(Place { base_url: now.address, ..place.clone() }),
                Stage::Failed => return Err(format!("{} did not start. {}", place.label, now.problem.unwrap_or_default())),
                _ => {}
            }
            news.changed().await.map_err(|e| e.to_string())?;
        }
    }
}

impl Others {
    /// Starts it, and has one of its models say something, so it is sure to work. Ends it again unless it was running.
    pub async fn test(self: &Arc<Self>, place: &Place) -> Result<Value, String> {
        let was = self.status();
        let mine = !(was.id.as_ref() == Some(&place.id) && was.stage == Stage::Ready);
        let _busy = self.answering();
        let found = self.try_out(place).await;
        // One that failed keeps its words, to be looked at.
        if mine && self.status().id.as_ref() == Some(&place.id) && self.status().stage != Stage::Failed {
            self.stop();
        }
        found
    }

    async fn try_out(self: &Arc<Self>, place: &Place) -> Result<Value, String> {
        let there = self.ready(place).await?;
        let models = models(&self.http, &there).await.unwrap_or_default();
        let first = models.first().ok_or("It answers, but says it has no models.")?;
        let body = serde_json::json!({ "model": first, "messages": [{ "role": "user", "content": "Hi" }], "max_tokens": 1, "stream": false });
        let answer = there.with_key(self.http.post(there.address("chat/completions"))).timeout(PATIENCE).json(&body).send().await.map_err(|e| format!("It stopped answering when it was asked something: {}", e.without_url()))?;
        let status = answer.status();
        if !status.is_success() {
            let text = answer.text().await.unwrap_or_default();
            let said: Value = serde_json::from_str(&text).unwrap_or_default();
            let why = said["error"]["message"].as_str().or(said["error"].as_str()).map(str::to_owned).unwrap_or_else(|| text.chars().take(200).collect());
            return Err(format!("It starts, but {first} did not answer ({}): {why}", status.as_u16()));
        }
        let said: Value = answer.json().await.unwrap_or_default();
        if said["choices"].as_array().is_none_or(|c| c.is_empty()) {
            return Err("It starts, but its answer is not in the OpenAI format.".into());
        }
        Ok(serde_json::json!({ "models": models, "address": there.base_url }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn where_it_answers_is_read_from_its_words() {
        assert_eq!(addresses("Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C)"), ["http://127.0.0.1:8000"]);
        assert_eq!(addresses("serve --port=9001 x"), ["http://127.0.0.1:9001"]);
        assert_eq!(addresses("listening on localhost:1234/v1"), ["http://127.0.0.1:1234"]);
        assert!(addresses("loaded in 12:30, see https://example.com:443/x, port 99999: 127.0.0.1:99999").is_empty());
    }
}
