//! Tells the separate Kyanite app what goes on in the chats here, while it is open on this
//! computer: it shows them as agents and in its feed. Closed, nothing is sent and nothing waits for it.
//!
//! It takes the same events Claude Code's hooks send, at an address of its own.

use crate::{store, tools::Hub};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{atomic::{AtomicBool, Ordering::Relaxed}, Arc, Mutex}, time::{Duration, Instant}};

const PORT: u16 = 47600;
/// How often it is looked for.
const LOOK: Duration = Duration::from_secs(4);
/// A chat with nothing said in it for this long is no longer shown there as open.
const QUIET: Duration = Duration::from_secs(10 * 60);

/// Whether an address is Kyanite's. The window has the same question in `tools.ts`.
pub fn is_it(url: &str) -> bool {
    ["127.0.0.1", "localhost", "[::1]"].iter().any(|host| {
        url.strip_prefix(&format!("http://{host}:{PORT}")).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

struct Open {
    last: Instant,
    answering: bool,
}

pub struct Link {
    http: reqwest::Client,
    near: AtomicBool,
    /// The chats it has been told are open.
    open: Mutex<HashMap<String, Open>>,
    /// One event at a time, so they arrive in the order they happened.
    line: tokio::sync::Mutex<()>,
}

impl Link {
    pub fn new(http: reqwest::Client) -> Self {
        Link { http, near: AtomicBool::new(false), open: Mutex::default(), line: Default::default() }
    }

    pub fn near(&self) -> bool {
        self.near.load(Relaxed)
    }

    fn at(path: &str) -> String {
        format!("http://127.0.0.1:{PORT}{path}")
    }

    /// Something else may have its port, and that must not be sent anyone's chats.
    async fn answers(&self) -> bool {
        let ask = self.http.get(Self::at("/v1/health")).timeout(Duration::from_secs(3)).send();
        let said: Option<Value> = async { ask.await.ok()?.json().await.ok() }.await;
        said.is_some_and(|v| v["name"] == "kyanite")
    }

    /// Keeps an eye on whether Kyanite is open, for as long as this app is.
    pub async fn watch(self: Arc<Self>, hub: Arc<Hub>) {
        let mut missed = 0;
        loop {
            if self.answers().await {
                missed = 0;
                if !self.near.swap(true, Relaxed) {
                    hub.kyanite_is(true);
                }
            } else {
                missed += 1;
                // Once may only be a busy moment.
                if !self.near() || missed > 1 {
                    if self.near.swap(false, Relaxed) || missed == 1 {
                        hub.kyanite_is(false);
                    }
                    self.open.lock().unwrap().clear();
                }
            }
            let quiet: Vec<String> = self.open.lock().unwrap().iter().filter(|(_, o)| !o.answering && o.last.elapsed() > QUIET).map(|(id, _)| id.clone()).collect();
            for id in quiet {
                self.ended(&id).await;
            }
            tokio::time::sleep(LOOK).await;
        }
    }

    async fn post(&self, event: &Value) -> Option<Value> {
        self.http.post(Self::at("/v1/hooks/kyanite-core")).timeout(Duration::from_secs(5)).json(event).send().await.ok()?.json().await.ok()
    }

    /// Passes on one event of a chat. Gives back what Kyanite wants the model to know, if anything.
    pub async fn tell(&self, mut event: Value) -> Option<String> {
        if !self.near() || !store::settings().kyanite {
            return None;
        }
        let chat = event["session_id"].as_str()?.to_owned();
        let _turn = self.line.lock().await;
        let new = {
            let mut open = self.open.lock().unwrap();
            let new = !open.contains_key(&chat);
            open.insert(chat.clone(), Open { last: Instant::now(), answering: event["hook_event_name"] != "Stop" });
            new
        };
        if new {
            self.post(&json!({ "hook_event_name": "SessionStart", "session_id": chat, "model": event["model"], "cwd": event["cwd"] })).await;
        }
        let said = self.post(&event.take()).await?;
        said["hookSpecificOutput"]["additionalContext"].as_str().map(str::to_owned)
    }

    /// A chat was closed, deleted or left alone.
    pub async fn ended(&self, chat: &str) {
        let _turn = self.line.lock().await;
        if self.open.lock().unwrap().remove(chat).is_some() {
            self.post(&json!({ "hook_event_name": "SessionEnd", "session_id": chat })).await;
        }
    }

    pub async fn all_ended(&self) {
        let all: Vec<String> = self.open.lock().unwrap().keys().cloned().collect();
        for chat in all {
            self.ended(&chat).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_it;

    #[test]
    fn kyanite_is_told_from_other_addresses() {
        assert!(is_it("http://127.0.0.1:47600/mcp") && is_it("http://localhost:47600"));
        assert!(!is_it("http://127.0.0.1:476001/mcp") && !is_it("http://127.0.0.1:47811/mcp") && !is_it("https://example.com/127.0.0.1:47600"));
    }
}
