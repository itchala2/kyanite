//! Lets other programs use the models here, in the OpenAI and Anthropic formats. Off unless switched on.
//!
//! It is a door of its own and not the window's endpoint: nothing but models can be reached through
//! it, always with the key. The engine itself speaks both formats, so what is asked is passed on as it is.

use crate::{engine::{self, Engine, Stage}, models::{self, Model}, store::{self, Share}};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Request},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::{collections::VecDeque, fs, io::Write, net::UdpSocket, sync::{Arc, Mutex}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
use tokio::sync::oneshot;

/// What the engine may be asked through here.
const ASKS: [&str; 7] = ["/v1/chat/completions", "/v1/completions", "/v1/responses", "/v1/messages", "/v1/messages/count_tokens", "/v1/embeddings", "/v1/chat/completions/input_tokens"];
/// This much of what was said goes in a detailed log.
const TOLD: usize = 20_000;

#[derive(Default)]
struct Open {
    /// Where it is open: the port, and whether to the network.
    at: Option<(u16, bool)>,
    problem: Option<String>,
    /// Dropped, it closes.
    _close: Option<oneshot::Sender<()>>,
    /// Counts openings, so news of one since replaced is ignored.
    run: u64,
}

pub struct Door {
    engine: Arc<Engine>,
    http: reqwest::Client,
    open: Mutex<Open>,
    log: Mutex<VecDeque<Value>>,
}

fn refuse(status: StatusCode, why: impl Into<String>) -> Response {
    (status, Json(json!({ "error": { "message": why.into(), "type": "invalid_request_error", "code": status.as_u16() } }))).into_response()
}

/// In the same time however much of it is right.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |all, (a, b)| all | (a ^ b)) == 0
}

fn has_key(headers: &HeaderMap, key: &str) -> bool {
    let head = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let given = head("authorization").and_then(|v| v.strip_prefix("Bearer ")).or(head("x-api-key")).unwrap_or_default().trim();
    !key.is_empty() && same(given, key)
}

/// The website asking, if it is one, and whether it may.
fn site(headers: &HeaderMap, share: &Share) -> Result<Option<HeaderValue>, ()> {
    let Some(origin) = headers.get(header::ORIGIN) else { return Ok(None) };
    let name = origin.to_str().unwrap_or_default().trim_end_matches('/');
    let may = share.sites.iter().any(|s| s == "*" || s.trim().trim_end_matches('/').eq_ignore_ascii_case(name));
    if may { Ok(Some(origin.clone())) } else { Err(()) }
}

/// Which model is meant: by its name, or its file.
fn meant(models: &[Model], asked: &str) -> Option<Model> {
    models.iter().find(|m| m.id == asked || m.name.eq_ignore_ascii_case(asked)).cloned()
}

/// A request with the words taken out, for a log that should not have them.
fn wordless(body: &Value) -> Value {
    let mut body = body.clone();
    for name in ["messages", "prompt", "input", "system", "instructions", "tools"] {
        if !body[name].is_null() {
            body[name] = json!(format!("[{} letters]", body[name].to_string().len()));
        }
    }
    body
}

fn cut(text: &str) -> String {
    text.chars().take(TOLD).collect()
}

struct Note {
    door: Arc<Door>,
    began: Instant,
    method: String,
    path: String,
    model: String,
    status: u16,
    asked: Option<String>,
    /// None: the answer is not to be kept.
    answer: Option<Vec<u8>>,
    sent: usize,
}

impl Drop for Note {
    /// Written when the answer has been given, or its reader has left.
    fn drop(&mut self) {
        let mut line = json!({
            "at": SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64),
            "method": self.method, "path": self.path, "model": self.model, "status": self.status,
            "ms": self.began.elapsed().as_millis() as u64, "sent": self.sent,
        });
        if let Some(asked) = &self.asked {
            line["asked"] = json!(asked);
        }
        if let Some(answer) = &self.answer {
            line["answer"] = json!(String::from_utf8_lossy(answer));
        }
        self.door.write(line);
    }
}

impl Door {
    pub fn new(engine: Arc<Engine>, http: reqwest::Client) -> Self {
        Door { engine, http, open: Mutex::default(), log: Mutex::default() }
    }

    fn write(&self, line: Value) {
        let folder = store::root().join("logs");
        let path = folder.join("api.log");
        let _ = fs::create_dir_all(&folder);
        if fs::metadata(&path).is_ok_and(|m| m.len() > 5_000_000) {
            let _ = fs::rename(&path, folder.join("api.old.log"));
        }
        if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{line}");
        }
        let mut log = self.log.lock().unwrap();
        if log.len() >= 100 {
            log.pop_front();
        }
        log.push_back(line);
    }

    pub fn clear(&self) {
        self.log.lock().unwrap().clear();
        for name in ["api.log", "api.old.log"] {
            let _ = fs::remove_file(store::root().join("logs").join(name));
        }
    }

    pub fn stands(&self) -> Value {
        let open = self.open.lock().unwrap();
        // Nothing is sent: this only asks Windows which of its addresses it would use.
        let network = || UdpSocket::bind("0.0.0.0:0").and_then(|s| s.connect("10.255.255.255:1").and_then(|_| s.local_addr())).ok().map(|a| a.ip().to_string());
        json!({
            "address": open.at.map(|(port, _)| format!("http://127.0.0.1:{port}/v1")),
            "network": open.at.filter(|(_, wide)| *wide).and_then(|(port, _)| network().map(|ip| format!("http://{ip}:{port}/v1"))),
            "problem": open.problem,
            "log": *self.log.lock().unwrap(),
        })
    }

    /// Opens, closes or moves to where the settings say.
    pub fn sync(self: &Arc<Self>) {
        let share = store::settings().share;
        let wanted = share.on.then_some((share.port, share.network));
        let mut open = self.open.lock().unwrap();
        if open.at == wanted && open.problem.is_none() {
            return;
        }
        let run = open.run + 1;
        let Some((port, wide)) = wanted else {
            *open = Open { run, ..Default::default() };
            return;
        };
        let (close, closed) = oneshot::channel();
        // Setting it closes the one before.
        *open = Open { at: None, problem: None, _close: Some(close), run };
        drop(open);
        let door = self.clone();
        tokio::spawn(async move {
            let ip = if wide { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
            let mut tries = 0;
            let listener = loop {
                match tokio::net::TcpListener::bind((std::net::Ipv4Addr::from(ip), port)).await {
                    Ok(listener) => break listener,
                    // The one before may take a moment to let go.
                    Err(_) if tries < 8 => tries += 1,
                    Err(why) => {
                        let why = if why.kind() == std::io::ErrorKind::AddrInUse { format!("Port {port} is used by another program. Choose another one under Advanced.") } else { format!("It could not be opened: {why}") };
                        let mut open = door.open.lock().unwrap();
                        if open.run == run {
                            open.problem = Some(why);
                        }
                        return;
                    }
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            };
            {
                let mut open = door.open.lock().unwrap();
                if open.run != run {
                    return;
                }
                open.at = Some((port, wide));
            }
            let app = Router::new().fallback({ let door = door.clone(); move |request: Request| answer(door.clone(), request) }).layer(DefaultBodyLimit::max(64 * 1024 * 1024));
            // Replies on their way are cut off too: closed is closed.
            tokio::select! {
                _ = async { axum::serve(listener, app).await } => {}
                _ = closed => {}
            }
        });
    }
}

async fn answer(door: Arc<Door>, request: Request) -> Response {
    let share = store::settings().share;
    let Ok(site) = site(request.headers(), &share) else { return refuse(StatusCode::FORBIDDEN, "This website may not use the models here. It can be allowed in Kyanite Core, under Local model API.") };
    let mut response = if request.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else if !share.on {
        // Closing does not end lines that are already open.
        refuse(StatusCode::SERVICE_UNAVAILABLE, "The local model API is switched off.")
    } else if !has_key(request.headers(), &share.key) {
        refuse(StatusCode::UNAUTHORIZED, "The key is missing or wrong. It is in Kyanite Core's settings, under Local model API.")
    } else {
        given(door, request, &share).await
    };
    if let Some(site) = site {
        let head = response.headers_mut();
        head.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, site);
        head.insert(header::VARY, HeaderValue::from_static("Origin"));
        head.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST, OPTIONS"));
        head.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("authorization, content-type, x-api-key, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access"));
    }
    response
}

async fn given(door: Arc<Door>, request: Request, share: &Share) -> Response {
    let (head, body) = request.into_parts();
    let path = head.uri.path().trim_end_matches('/').to_owned();
    let mut note = Note { door: door.clone(), began: Instant::now(), method: head.method.to_string(), path: path.clone(), model: String::new(), status: 200, asked: None, answer: share.detailed.then(Vec::new).filter(|_| !share.hide), sent: 0 };
    let no = |note: &mut Note, status: StatusCode, why: String| {
        note.status = status.as_u16();
        note.asked = Some(why.clone());
        refuse(status, why)
    };
    let found = models::find(&store::settings().model_folders).models;
    if head.method == Method::GET && path == "/v1/models" {
        let list: Vec<Value> = found.iter().map(|m| json!({ "id": m.name, "object": "model", "owned_by": "local", "created": 0 })).collect();
        return Json(json!({ "object": "list", "data": list })).into_response();
    }
    if head.method != Method::POST || !ASKS.contains(&path.as_str()) {
        return no(&mut note, StatusCode::NOT_FOUND, format!("There is no {path} here. There are /v1/models and {}.", ASKS.join(", ")));
    }
    let Ok(bytes) = axum::body::to_bytes(body, 64 * 1024 * 1024).await else { return no(&mut note, StatusCode::PAYLOAD_TOO_LARGE, "That is more than 64 MB.".into()) };
    let Ok(mut body @ Value::Object(_)) = serde_json::from_slice::<Value>(&bytes) else { return no(&mut note, StatusCode::BAD_REQUEST, "What was sent is not a JSON object.".into()) };
    if share.detailed {
        note.asked = Some(cut(&if share.hide { wordless(&body) } else { body.clone() }.to_string()));
    }

    let now = door.engine.status();
    let loaded = matches!(now.stage, Stage::Ready | Stage::Loading).then(|| found.iter().find(|m| Some(&m.id) == now.model.as_ref()).cloned()).flatten();
    let asked = body["model"].as_str().unwrap_or_default().to_owned();
    // Many programs insist on naming a model of their own. Then it is the one that is loaded.
    let wanted = if share.load { meant(&found, &asked).or(loaded.clone()) } else { loaded.clone() };
    let Some(model) = wanted else {
        let names = found.iter().map(|m| m.name.as_str()).collect::<Vec<_>>().join(", ");
        let why = if share.load { format!("There is no model called \"{asked}\" here. There are: {names}.") } else { "No model is loaded. Load one in Kyanite Core first, or let programs load them under Local model API.".into() };
        return no(&mut note, if share.load { StatusCode::NOT_FOUND } else { StatusCode::SERVICE_UNAVAILABLE }, why);
    };
    note.model = model.name.clone();
    if door.engine.taken(&model) {
        return no(&mut note, StatusCode::SERVICE_UNAVAILABLE, "Another model is in the middle of a reply. Try again in a moment.".into());
    }
    let answering = door.engine.answering();
    let engine = match door.engine.ready(&model).await {
        Ok(engine) => engine,
        Err(why) => return no(&mut note, StatusCode::SERVICE_UNAVAILABLE, why),
    };
    engine::strengths(&mut body, &model.id);
    let query = head.uri.query().map(|q| format!("?{q}")).unwrap_or_default();
    let sent = door.http.post(format!("http://127.0.0.1:{}{path}{query}", engine.port)).bearer_auth(engine.key).json(&body).send().await;
    let reply = match sent {
        Ok(reply) => reply,
        Err(why) => return no(&mut note, StatusCode::BAD_GATEWAY, format!("The model stopped: {}", why.without_url())),
    };
    note.status = reply.status().as_u16();
    let mut response = Response::builder().status(note.status);
    if let Some(kind) = reply.headers().get(header::CONTENT_TYPE) {
        response = response.header(header::CONTENT_TYPE, kind);
    }
    let through = reply.bytes_stream().map(move |piece: Result<Bytes, _>| {
        // Kept until the last of it has gone by.
        let _still = &answering;
        if let Ok(piece) = &piece {
            note.sent += piece.len();
            if let Some(kept) = &mut note.answer {
                kept.extend(&piece[..piece.len().min(TOLD.saturating_sub(kept.len()))]);
            }
        }
        piece
    });
    response.body(Body::from_stream(through)).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heads(all: &[(&'static str, &str)]) -> HeaderMap {
        all.iter().map(|(n, v)| (header::HeaderName::from_static(n), v.parse().unwrap())).collect()
    }

    #[test]
    fn only_the_right_key_opens_it() {
        assert!(has_key(&heads(&[("authorization", "Bearer abc")]), "abc") && has_key(&heads(&[("x-api-key", "abc")]), "abc"));
        assert!(!has_key(&heads(&[("authorization", "Bearer abd")]), "abc") && !has_key(&heads(&[]), "abc"));
        // No key made yet must not mean that none is needed.
        assert!(!has_key(&heads(&[]), "") && !has_key(&heads(&[("x-api-key", "")]), ""));
    }

    #[test]
    fn websites_have_to_be_let_in() {
        let from = |origin: &str, sites: &[&str]| site(&heads(&[("origin", origin)]), &Share { sites: sites.iter().map(|s| s.to_string()).collect(), ..Default::default() }).is_ok();
        assert!(!from("https://a.com", &[]) && from("https://a.com", &["https://a.com/"]) && from("https://b.com", &["*"]));
        assert!(!from("https://a.com.evil.net", &["https://a.com"]));
        assert!(site(&heads(&[]), &Share::default()).is_ok());
    }

    #[test]
    fn a_log_can_be_kept_without_the_words() {
        let kept = wordless(&json!({ "model": "m", "messages": [{ "content": "secret" }], "temperature": 1 })).to_string();
        assert!(!kept.contains("secret") && kept.contains("temperature"));
    }
}
