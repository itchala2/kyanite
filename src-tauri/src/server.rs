//! The local endpoint the window talks to, on this computer only.

use crate::{downloads::Downloads, engine::{self, Engine, Info, Stage}, hub, keys, prism::Link, models::{self, Model}, originals, others::{self, Others}, setup::{self, Setup}, share::Door, skills, speech::{self, Ear}, store::{self, Settings}, tools::Hub, update::Updates, usage, work::{self, Bench}};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, Query, Request},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use futures_util::StreamExt;
use std::{collections::HashMap, sync::{Arc, Mutex}, time::Duration};
use tower_http::cors::CorsLayer;

pub const PORT: u16 = 47700;
/// The window in the built app (Windows, then macOS and Linux), and while developing.
#[cfg(debug_assertions)]
const WINDOWS: [&str; 4] = ["http://tauri.localhost", "tauri://localhost", "http://localhost:1430", "http://127.0.0.1:1430"];
#[cfg(not(debug_assertions))]
const WINDOWS: [&str; 2] = ["http://tauri.localhost", "tauri://localhost"];
/// The header the window says its key in.
const PASS: &str = "x-kyanite";
/// Marks a model that runs on this computer's own engine.
const HERE: &str = "here";

#[derive(Clone)]
pub struct State {
    /// New each time the app starts, and given to our own window alone (`pass` in lib.rs).
    pub pass: Arc<str>,
    pub setup: Arc<Setup>,
    pub updates: Arc<Updates>,
    pub downloads: Arc<Downloads>,
    pub engine: Arc<Engine>,
    pub others: Arc<Others>,
    pub ear: Arc<Ear>,
    http: reqwest::Client,
    pub tools: Arc<Hub>,
    pub prism: Arc<Link>,
    pub door: Arc<Door>,
    pub bench: Arc<Bench>,
    /// What a model was last sent, by chat, to be looked at.
    sent: Arc<Mutex<HashMap<String, Value>>>,
}

impl State {
    pub fn new() -> Self {
        // No proxy: what is said here goes to the address chosen and nowhere in between.
        let http = reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(5)).build().unwrap();
        let engine = Arc::new(Engine::new());
        State { pass: engine::secret().into(), setup: Arc::default(), updates: Arc::default(), downloads: Arc::new(Downloads::new(hub::hub(), store::root().join("downloads.json"))), door: Arc::new(Door::new(engine.clone(), http.clone())), others: Arc::new(Others::new(engine.clone(), http.clone())), engine, bench: Arc::default(), sent: Arc::default(), ear: Arc::new(Ear::new()), prism: Arc::new(Link::new(http.clone())), http, tools: Arc::new(Hub::new()) }
    }
}

type Ctx = axum::extract::State<State>;
type Answer = Result<Json<Value>, Problem>;

pub struct Problem(StatusCode, String);

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

fn wrong(why: impl ToString) -> Problem {
    Problem(StatusCode::BAD_REQUEST, why.to_string())
}

/// Websites, other programs and tools a model uses can reach this address too. Only our own window
/// may use it: what is asked before a command runs is asked there, so whoever gets in here is not asked.
async fn ours(s: Ctx, request: Request, next: Next) -> Response {
    let known = {
        let head = |name| request.headers().get(name).and_then(|v: &HeaderValue| v.to_str().ok());
        let host_ok = head(header::HOST).is_some_and(|h| h == format!("127.0.0.1:{PORT}") || h == format!("localhost:{PORT}"));
        let origin_ok = head(header::ORIGIN).is_none_or(|o| WINDOWS.contains(&o));
        // A browser asks first whether it may ask (OPTIONS), and cannot say the key in that.
        let pass_ok = request.method() == Method::OPTIONS || request.headers().get(PASS).is_some_and(|given| same(given.as_bytes(), s.pass.as_bytes()));
        host_ok && origin_ok && pass_ok
    };
    if known {
        next.run(request).await
    } else {
        Problem(StatusCode::FORBIDDEN, "Only Kyanite's own window may use this.".into()).into_response()
    }
}

/// Whether two keys are the same, in a time that does not tell how much of them is.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |all, (x, y)| all | (x ^ y)) == 0
}

pub async fn serve(state: State) {
    state.door.sync();
    let cors = CorsLayer::new()
        .allow_origin(WINDOWS.map(HeaderValue::from_static))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE])
        .allow_headers([header::CONTENT_TYPE, header::HeaderName::from_static(PASS)])
        .expose_headers([header::HeaderName::from_static("x-pictures-left-out")]);
    let app = Router::new()
        .route("/api/state", get(overview))
        .route("/api/models", get(all_models))
        .route("/api/models/here", get(|| async { Json(local_models(&store::settings())) }))
        .route("/api/log", get(|s: Ctx| async move { Json(json!(s.engine.log())) }))
        .route("/api/settings", get(|| async { Json(json!(store::settings())) }).post(change_settings))
        .route("/api/pick", post(pick))
        .route("/api/loaded", get(|s: Ctx| async move { Json(usage::look(s.engine.status().pid, engine::find().as_deref()).await) }))
        .route("/api/skills", get(|| async { aside(|| Ok(json!(skills::shelves()))).await }))
        .route("/api/skills/{what}", post(skill))
        .route("/api/work/call", post(work_call))
        .route("/api/work/running", get(|s: Ctx| async move { Json(s.bench.list()) }))
        .route("/api/work/{what}", post(work_other))
        .route("/api/share", get(|s: Ctx| async move { Json(s.door.stands()) }))
        .route("/api/share/clear", post(|s: Ctx| async move { s.door.clear(); Json(json!({})) }))
        .route("/api/share/key", post(|| async { Json(json!({ "key": format!("kc-{}", &engine::secret()[..40]) })) }))
        .route("/api/sent/{chat}", get(sent))
        .route("/api/storage", get(storage))
        .route("/api/storage/clear-undo", post(clear_undo))
        .route("/api/load", post(load))
        .route("/api/unload", post(|s: Ctx| async move { s.engine.stop(); Json(json!({})) }))
        .route("/api/other/{what}", post(other))
        .route("/api/helper/{what}", post(helper))
        .route("/api/chat", post(chat))
        .route("/api/places/{what}", post(place))
        .route("/api/answer-now", post(answer_now))
        .route("/api/count", post(count))
        .route("/api/tools", get(|s: Ctx| async move { Json(s.tools.all()) }))
        .route("/api/tools/ready", post(tools_ready))
        .route("/api/tools/restart", post(restart_tools))
        .route("/api/tools/call", post(call_tool))
        .route("/api/prism", post(|s: Ctx, Json(event): Json<Value>| async move { Json(json!({ "context": s.prism.tell(event).await })) }))
        .route("/api/speech/begin", post(|s: Ctx| async move { s.ear.begin().map(|n| Json(json!({ "recording": n }))).map_err(wrong) }))
        .route("/api/speech/{recording}", post(hear))
        .route("/api/setup", get(|| async { aside(|| Ok(setup::choices())).await }))
        .route("/api/setup/start", post(|s: Ctx, Json(ask): Json<Value>| async move { s.setup.start(ask["kind"].as_str().unwrap_or_default(), ask["newest"] == true, s.engine.clone()).await.map(|_| Json(json!({}))).map_err(wrong) }))
        .route("/api/setup/look", post(|s: Ctx, Json(ask): Json<Value>| async move { let of = |name: &str| ask[name].as_str().unwrap_or_default(); s.setup.look(of("family"), of("squeezed")).await.map(Json).map_err(wrong) }))
        .route("/api/setup/turn", post(|s: Ctx, Json(ask): Json<Value>| async move { s.setup.turn(ask["on"] == true).map(|_| Json(json!({}))).map_err(wrong) }))
        .route("/api/setup/seen", post(|s: Ctx| async move { s.setup.seen(); Json(json!({})) }))
        .route("/api/setup/stop", post(|s: Ctx| async move { s.setup.stop(); Json(json!({})) }))
        .route("/api/hub/search", post(|Json(ask): Json<Value>| async move { let of = |name: &str| ask[name].as_str().unwrap_or_default(); hub::search(of("find"), of("sort"), of("next")).await.map(Json).map_err(wrong) }))
        .route("/api/hub/some", post(|Json(ids): Json<Vec<String>>| async move { hub::some(&ids).await.map(Json).map_err(wrong) }))
        .route("/api/hub/model", post(|Json(ask): Json<Value>| async move { hub::model(ask["id"].as_str().unwrap_or_default()).await.map(Json).map_err(wrong) }))
        .route("/api/hub/face/{maker}", get(|Path(maker): Path<String>| async move { hub::face(&maker).await.ok_or(StatusCode::NOT_FOUND) }))
        .route("/api/downloads/room", get(room))
        .route("/api/downloads/{what}", post(download))
        .route("/api/update/look", post(|s: Ctx| async move { s.updates.look(true).await; Json(json!({})) }))
        .route("/api/update/start", post(|s: Ctx| async move { s.updates.start().map(|_| Json(json!({}))).map_err(wrong) }))
        .route("/api/update/stop", post(|s: Ctx| async move { s.updates.stop(); Json(json!({})) }))
        .route("/api/files", post(keep_file).layer(DefaultBodyLimit::max(200_000_000)))
        .route("/api/files/{id}", get(kept_file))
        .route("/api/save", post(save))
        .route("/api/export-many", post(export_many))
        .route("/api/open-folder", post(open_folder))
        .route("/api/open-link", post(open_link))
        .route("/api/chats", get(|Query(ask): Query<HashMap<String, String>>| async move { Json(json!(store::chats(ask.get("find").map_or("", |f| f)))) }))
        .route("/api/chats/{id}", get(read_chat).put(write_chat).delete(remove_chat))
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .layer(cors)
        .layer(middleware::from_fn_with_state(state.clone(), ours))
        .with_state(state);
    // While developing, the app before this one may take a moment to let go of the port.
    for _ in 0..40 {
        if let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", PORT)).await {
            let _ = axum::serve(listener, app).await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    eprintln!("Kyanite: port {PORT} is taken, perhaps by another copy of the app");
}

async fn overview(s: Ctx) -> Json<Value> {
    Json(json!({ "engine": s.engine.status(), "other": s.others.status(), "installed": engine::find(), "home": store::root(), "tools": s.tools.version(), "prism": s.prism.near(), "running": s.bench.list(), "speech": speech::stands(), "setup": s.setup.status(), "update": s.updates.status(), "downloads": s.downloads.list() }))
}

fn local_models(settings: &Settings) -> Value {
    let found = models::find(&settings.model_folders);
    let mut models: Vec<Value> = found.models.into_iter().map(|m| json!({ "place": HERE, "placeLabel": "This PC", "id": m.id, "name": m.name, "size": m.size, "vision": m.eyes.is_some(), "family": m.family, "experts": m.experts, "helper": m.guesser.as_ref().and_then(|g| g.file_name()).map(|n| n.to_string_lossy().into_owned()), "guess": if m.guesser.is_some() { Some("file") } else { m.guesses.then_some("inside") } })).collect();
    // Shown after the rest, and only to look at: nothing that loads a model knows of them.
    models.extend(found.raw.into_iter().map(|r| json!({ "place": HERE, "placeLabel": "This PC", "id": r.id, "name": r.name, "size": r.size, "vision": r.sees, "family": r.family, "raw": { "files": r.files, "context": r.context } })));
    json!({ "models": models, "loras": found.loras, "offline": [] })
}

/// Every model that can be talked to: `place` and `id` together name one. A place that is
/// switched off takes seconds to give up on, so the window asks for the ones here first.
async fn all_models(s: Ctx) -> Json<Value> {
    let settings = store::settings();
    let mut all = local_models(&settings);
    let mut list = vec![];
    let mut asks = vec![];
    let seen = others::seen();
    for place in settings.places {
        // One that Kyanite starts need not run to be chosen from.
        let kept = (!place.command.is_empty()).then(|| seen.get(&place.id).map(|s| s.models.clone()).unwrap_or_default());
        let http = s.http.clone();
        asks.push(tokio::spawn(async move {
            let found = match kept {
                Some(kept) => Some(kept),
                None => others::models(&http, &place).await,
            };
            (place, found)
        }));
    }
    let mut offline = vec![];
    for ask in asks {
        let Ok((place, found)) = ask.await else { continue };
        match found {
            Some(names) => list.extend(names.iter().map(|id| json!({ "place": place.id, "placeLabel": place.label, "id": id, "name": id, "vision": null }))),
            None => offline.push(place.label),
        }
    }
    all["models"].as_array_mut().unwrap().extend(list);
    all["offline"] = json!(offline);
    Json(all)
}

/// What this PC has to run models with, and the room in each folder they can go in.
async fn room() -> Json<Value> {
    let mut all = usage::about(engine::find().as_deref()).await;
    all["folders"] = store::settings().model_folders.iter().map(|f| json!({ "path": f, "free": usage::room(std::path::Path::new(f)) })).collect();
    Json(all)
}

async fn download(s: Ctx, Path(what): Path<String>, Json(ask): Json<Value>) -> Answer {
    let of = |name: &str| ask[name].as_str().unwrap_or_default();
    match what.as_str() {
        "start" => {
            if !store::settings().model_folders.iter().any(|f| f == of("folder")) {
                return Err(wrong("Choose one of your model folders to put it in."));
            }
            let (rev, versions) = hub::files(of("model")).await.map_err(wrong)?;
            let version = versions.into_iter().find(|v| v.name == of("version")).ok_or_else(|| wrong("That version is not there any more. Open the model again."))?;
            s.downloads.start(of("model"), &rev, version, ask["eyes"] == true, of("folder").as_ref()).map_err(wrong)?;
        }
        "pause" => s.downloads.pause(of("id")),
        "resume" => s.downloads.resume(of("id")),
        "remove" => s.downloads.remove(of("id")),
        _ => return Err(wrong("There is nothing by that name.")),
    }
    Ok(Json(json!({})))
}

/// Takes only the parts that changed.
async fn change_settings(s: Ctx, Json(part): Json<Value>) -> Answer {
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _turn = TURN.lock().await;
    let settings = store::merged(&part).map_err(wrong)?;
    if settings.share.port < 1024 || settings.share.port == PORT {
        return Err(wrong("The port should be a number from 1024 to 65535 that no other program uses."));
    }
    if settings.share.on && settings.share.key.len() < 8 {
        return Err(wrong("The key should be at least 8 letters."));
    }
    for place in &settings.places {
        let found_by_itself = place.base_url.is_empty() && !place.command.is_empty();
        if !(found_by_itself || place.base_url.starts_with("http://") || place.base_url.starts_with("https://")) {
            return Err(wrong(format!("The address of {} should start with http:// or https://", place.label)));
        }
        if place.id.is_empty() || place.id == HERE || settings.places.iter().filter(|p| p.id == place.id).count() > 1 {
            return Err(wrong("Two places cannot share a name."));
        }
    }
    for server in &settings.servers {
        if server.id.is_empty() || settings.servers.iter().filter(|other| other.id == server.id).count() > 1 {
            return Err(wrong("Two tool servers cannot share an id."));
        }
        if server.command.is_empty() && !(server.url.starts_with("http://") || server.url.starts_with("https://")) {
            return Err(wrong(format!("{} needs a command to start it, or an address that starts with http:// or https://", server.name)));
        }
    }
    let had = store::settings();
    let before = had.speech_model;
    store::save_settings(&settings).map_err(wrong)?;
    // The key of a place goes with it.
    for gone in had.places.iter().filter(|p| p.key && !settings.places.iter().any(|now| now.id == p.id && now.key)) {
        let _ = keys::forget(&gone.id);
    }
    s.tools.sync();
    s.door.sync();
    let running = s.others.status();
    if running.id.is_some_and(|id| !settings.places.iter().any(|p| p.id == id && p.engine)) {
        s.others.stop();
    }
    if settings.speech_model != before {
        s.ear.change();
    }
    s.ear.warm();
    if !settings.kyanite {
        s.prism.all_ended().await;
    }
    Ok(Json(json!(settings)))
}

/// The next bit of a recording, as raw sound. `end` with the last of it.
async fn hear(s: Ctx, Path(recording): Path<u64>, Query(ask): Query<HashMap<String, String>>, sound: Bytes) -> Answer {
    let text = s.ear.hear(recording, &sound, ask.contains_key("end")).await.map_err(wrong)?;
    Ok(Json(json!({ "text": text })))
}

/// Starts these tool servers and says how all of them stand, once they are up or `wait` seconds have gone by.
async fn tools_ready(s: Ctx, Json(body): Json<Value>) -> Json<Value> {
    let ids: Vec<String> = serde_json::from_value(body["ids"].clone()).unwrap_or_default();
    s.tools.ready(&ids, Duration::from_secs(body["wait"].as_u64().unwrap_or(0).min(60))).await;
    Json(s.tools.all())
}

async fn restart_tools(s: Ctx, Json(body): Json<Value>) -> Json<Value> {
    s.tools.start(body["id"].as_str().unwrap_or_default(), true);
    Json(json!({}))
}

async fn call_tool(s: Ctx, Json(body): Json<Value>) -> Json<Value> {
    let args = body["args"].as_object().cloned().unwrap_or_default();
    Json(s.tools.call(body["server"].as_str().unwrap_or_default(), body["tool"].as_str().unwrap_or_default(), args).await)
}

async fn pick(Json(body): Json<Value>) -> Json<Value> {
    let ask = rfd::AsyncFileDialog::new().set_title(body["title"].as_str().unwrap_or("Choose a folder with models in it"));
    // `kind` is how the names of the files to choose from end. Without it, a folder is chosen.
    let picked = match body["kind"].as_str() {
        Some(kind) => ask.add_filter(kind, &[kind]).pick_file().await,
        None => ask.pick_folder().await,
    };
    Json(json!({ "path": picked.map(|p| p.path().to_string_lossy().into_owned()) }))
}

/// Reading many files is done where it holds nothing else up.
async fn aside(work: impl FnOnce() -> Result<Value, String> + Send + 'static) -> Answer {
    tokio::task::spawn_blocking(work).await.map_err(wrong)?.map(Json).map_err(wrong)
}

async fn skill(Path(what): Path<String>, Json(body): Json<Value>) -> Answer {
    aside(move || {
        let get = |name: &str| body[name].as_str().unwrap_or_default();
        match what.as_str() {
            "text" => skills::text(get("id"), body["whole"] == true).map(|text| json!({ "text": text })),
            "file" => skills::file(get("id"), get("file")).map(|text| json!({ "text": text })),
            "save" => skills::save(body["id"].as_str(), get("name"), get("about"), get("text")).map(|id| json!({ "id": id })),
            "copy" => skills::copy(get("from")).map(|count| json!({ "count": count })),
            "remove" => skills::remove(get("id")).map(|_| json!({})),
            _ => Err("There is nothing by that name.".into()),
        }
    })
    .await
}

async fn work_call(s: Ctx, Json(body): Json<Value>) -> Json<Value> {
    let get = |name: &str| body[name].as_str().unwrap_or_default();
    Json(s.bench.call(get("chat"), get("call"), get("folder"), get("tool"), body["args"].clone(), body["room"].as_u64().unwrap_or(24_000) as usize).await)
}

async fn work_other(s: Ctx, Path(what): Path<String>, Json(body): Json<Value>) -> Answer {
    if what == "stop" {
        return Ok(Json(json!({ "done": s.bench.stop(body["chat"].as_str().unwrap_or_default(), body["id"].as_str().unwrap_or_default()) })));
    }
    aside(move || {
        let get = |name: &str| body[name].as_str().unwrap_or_default();
        match what.as_str() {
            "about" => work::about(get("folder")),
            "touchy" => work::touchy(get("folder"), &body["args"]).map(|is| json!({ "touchy": is })),
            "preview" => work::preview(get("folder"), get("tool"), &body["args"]),
            "change" => work::shown(get("chat"), get("call")),
            "undo" => work::undo(get("chat"), get("call"), body["back"] != false, body["anyway"] == true),
            _ => Err("There is nothing by that name.".into()),
        }
    })
    .await
}

/// What takes up room on this computer.
async fn storage() -> Answer {
    aside(|| {
        let of = |name: &str| store::weight(&store::root().join(name));
        let found = models::find(&store::settings().model_folders);
        let models: u64 = found.models.iter().map(|m| m.size).chain(found.loras.iter().map(|l| l.size)).chain(found.raw.iter().map(|r| r.size)).sum();
        Ok(json!({ "chats": of("chats"), "undo": of("undo"), "engine": of("engine"), "speech": of("speech"), "skills": of("skills"), "files": of("files"), "models": models }))
    })
    .await
}

async fn clear_undo(s: Ctx) -> Answer {
    s.bench.cleared();
    aside(|| {
        let folder = store::root().join("undo");
        if folder.exists() {
            std::fs::remove_dir_all(folder).map_err(|e| e.to_string())?;
        }
        Ok(json!({}))
    })
    .await
}

/// Takes what is not words out of a request, and says what was there.
fn worded(body: &Value) -> Value {
    let mut body = body.clone();
    for part in body["messages"].as_array_mut().into_iter().flatten().filter_map(|m| m["content"].as_array_mut()).flatten() {
        let kind = part["type"].as_str().unwrap_or_default();
        if kind != "text" {
            let size = part.to_string().len() / 1370;
            *part = json!({ "type": "text", "text": format!("[{}, {size} KB]", if kind == "input_audio" { "sound" } else { "picture" }) });
        }
    }
    body
}

/// Exactly what a model was last sent in a chat: as it was asked, and, while it is loaded, as the one long text it reads.
async fn sent(s: Ctx, Path(chat): Path<String>) -> Answer {
    let Some(body) = s.sent.lock().unwrap().get(&chat).cloned() else { return Ok(Json(json!({ "asked": null, "text": null }))) };
    let engine = s.engine.status();
    let mut text = Value::Null;
    if body["place"] == HERE && engine.stage == Stage::Ready && engine.model.as_deref() == body["model"].as_str() {
        let ask = s.http.post(format!("http://127.0.0.1:{}/apply-template", engine.port)).bearer_auth(engine.key).timeout(Duration::from_secs(20)).json(&body).send();
        let said: Option<Value> = async { ask.await.ok()?.error_for_status().ok()?.json().await.ok() }.await;
        text = said.map(|v| v["prompt"].clone()).unwrap_or_default();
    }
    Ok(Json(json!({ "asked": body, "text": text })))
}

fn local(id: &str) -> Result<Model, Problem> {
    models::find(&store::settings().model_folders).models.into_iter().find(|m| m.id == id).ok_or_else(|| wrong("That model is no longer in your model folders."))
}

/// Looks for a small file that guesses ahead for a model here, or fetches it to beside that model.
async fn helper(s: Ctx, Path(what): Path<String>, Json(ask): Json<Value>) -> Answer {
    let model = models::find(&store::settings().model_folders).models.into_iter().find(|m| ask["model"] == json!(m.id)).ok_or_else(|| wrong("That model is not in your model folders any more."))?;
    // Where it came from is told by the folders it is in: maker/name.
    let folder = std::path::Path::new(&model.id).parent().unwrap_or(std::path::Path::new(""));
    let up = folder.parent();
    let (name, maker) = (folder.file_name(), up.and_then(|p| p.file_name()));
    let (Some(name), Some(maker), Some(into)) = (name, maker, up.and_then(|p| p.parent())) else { return Ok(Json(json!({ "helper": null }))) };
    let id = format!("{}/{}", maker.to_string_lossy(), name.to_string_lossy());
    let found = match hub::guesser(&id, &model.name).await {
        Ok(found) => found,
        // It was put there by hand, in folders called something else.
        Err(why) if why == hub::NO_SUCH || hub::named(&id).is_err() => None,
        Err(why) => return Err(wrong(why)),
    };
    if what == "look" {
        return Ok(Json(json!({ "helper": found.map(|(_, p)| json!({ "name": p.name(), "size": p.size })) })));
    }
    let (rev, piece) = found.ok_or_else(|| wrong("There is no helper file for this model."))?;
    let version = hub::Version { name: piece.name().into(), kind: String::new(), bits: 0, size: piece.size, pieces: vec![piece], eyes: None };
    s.downloads.start(&id, &rev, version, false, into).map_err(wrong)?;
    Ok(Json(json!({})))
}

/// Starts or ends an engine somebody added.
async fn other(s: Ctx, Path(what): Path<String>, Json(body): Json<Value>) -> Answer {
    match what.as_str() {
        "start" | "test" => {
            let place = store::settings().places.into_iter().find(|p| body["id"] == p.id.as_str()).ok_or_else(|| wrong("That engine is no longer in Settings."))?;
            if s.others.taken(&place) {
                return Err(Problem(StatusCode::CONFLICT, "A model is in the middle of a reply. Wait for it, or stop it.".into()));
            }
            if what == "test" {
                return s.others.test(&place).await.map(Json).map_err(wrong);
            }
            s.others.start(&place);
        }
        "stop" => s.others.stop(),
        "log" => return Ok(Json(json!(s.others.log()))),
        _ => return Err(wrong("There is nothing by that name.")),
    }
    Ok(Json(json!({})))
}

/// Keeps the key of a place, or sees whether it can be used.
async fn place(s: Ctx, Path(what): Path<String>, Json(ask): Json<Value>) -> Answer {
    let of = |name: &str| ask[name].as_str().unwrap_or_default();
    match what.as_str() {
        "key" if !store::plain(of("id")) => return Err(wrong("That is not a place.")),
        "key" if of("key").is_empty() => keys::forget(of("id")).map_err(wrong)?,
        "key" => keys::put(of("id"), of("key")).map_err(wrong)?,
        "check" => {
            let place = store::settings().places.into_iter().find(|p| p.id == of("id")).ok_or_else(|| wrong("That place is no longer in Settings."))?;
            let found = others::ask_models(&s.http, &place, 10).await.map_err(wrong)?;
            return Ok(Json(json!({ "models": found.len() })));
        }
        _ => return Err(wrong("There is nothing by that name.")),
    }
    Ok(Json(json!({})))
}

async fn load(s: Ctx, Json(body): Json<Value>) -> Answer {
    s.engine.start(&local(body["model"].as_str().unwrap_or_default())?);
    Ok(Json(json!({})))
}

/// Takes the pictures out of a request, for a model that cannot see. Says whether there were any.
fn blindfold(body: &mut Value) -> bool {
    let mut any = false;
    for message in body["messages"].as_array_mut().into_iter().flatten() {
        let Some(parts) = message["content"].as_array() else { continue };
        any |= parts.iter().any(|p| p["type"] != "text");
        let text: Vec<&str> = parts.iter().filter_map(|p| p["text"].as_str()).collect();
        message["content"] = json!(text.join("\n"));
    }
    any
}

/// How hard to think, from least to most.
const EFFORTS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];

/// Puts the effort asked for in terms this model understands: one of its own levels if it was made with
/// any, or else a limit on how long it may think, which works for every model that thinks.
fn set_effort(body: &mut Value, effort: &str, info: &Info) {
    if effort == "off" {
        body["reasoning_effort"] = json!("none");
        // For a model that thinks whatever it is told.
        body["reasoning_budget_tokens"] = json!(0);
        return;
    }
    let Some(rank) = EFFORTS.iter().position(|e| *e == effort) else { return };
    let nearest = info.efforts.iter().filter_map(|e| Some((EFFORTS.iter().position(|k| k == e)?.abs_diff(rank), e))).min_by_key(|(far, _)| *far);
    if let Some((_, level)) = nearest {
        body["reasoning_effort"] = json!(level);
    } else if let Some(tokens) = [256, 1024, 4096, 16384].get(rank) {
        body["reasoning_budget_tokens"] = json!(tokens);
        body["reasoning_budget_message"] = json!("\n\nThat is enough thinking. Now for the answer.\n");
    }
}

/// Has the model stop thinking and get to its answer.
async fn answer_now(s: Ctx, Json(body): Json<Value>) -> Answer {
    let engine = s.engine.status();
    let ask = s.http.post(format!("http://127.0.0.1:{}/v1/chat/completions/control", engine.port)).bearer_auth(engine.key);
    let said: Value = ask.json(&json!({ "id": body["id"], "action": "reasoning_end" })).send().await.map_err(wrong)?.json().await.map_err(wrong)?;
    Ok(Json(json!({ "done": said["success"] == true })))
}

/// Counts tokens with the loaded model's own dictionary: a whole chat, and pieces of text by name.
/// `exact` is false when that model is not the one loaded, and then there is nothing to count with.
async fn count(s: Ctx, Json(body): Json<Value>) -> Answer {
    let engine = s.engine.status();
    if engine.stage != Stage::Ready || engine.model.as_deref() != body["model"].as_str() {
        return Ok(Json(json!({ "exact": false })));
    }
    let ask = |path: &str, what: Value| {
        let sent = s.http.post(format!("http://127.0.0.1:{}{path}", engine.port)).bearer_auth(&engine.key).timeout(Duration::from_secs(20)).json(&what).send();
        async move { sent.await.ok()?.error_for_status().ok()?.json::<Value>().await.ok() }
    };
    let mut parts = serde_json::Map::new();
    for (name, text) in body["texts"].as_object().into_iter().flatten() {
        let said = ask("/tokenize", json!({ "content": text })).await;
        let Some(tokens) = said.as_ref().and_then(|v| v["tokens"].as_array()) else { return Ok(Json(json!({ "exact": false }))) };
        parts.insert(name.clone(), json!(tokens.len()));
    }
    let total = ask("/v1/chat/completions/input_tokens", {
        let mut whole = json!({ "messages": body["messages"] });
        // Left out and not empty: some chat formats write a heading for tools even when there are none.
        if body["tools"].as_array().is_some_and(|t| !t.is_empty()) {
            whole["tools"] = body["tools"].clone();
        }
        whole
    }).await;
    Ok(Json(json!({ "exact": true, "parts": parts, "total": total.map(|v| v["input_tokens"].clone()) })))
}

/// Keeps a file put in a chat, whole.
async fn keep_file(bytes: Bytes) -> Answer {
    aside(move || originals::keep(&bytes).map(|id| json!({ "id": id }))).await
}

fn lost() -> Problem {
    Problem(StatusCode::NOT_FOUND, "The original of that file is not kept any more.".into())
}

async fn kept_file(Path(id): Path<String>) -> Result<Response, Problem> {
    let path = originals::path(&id).ok_or_else(lost)?;
    let bytes = tokio::task::spawn_blocking(move || std::fs::read(path)).await.map_err(wrong)?.map_err(wrong)?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
}

/// Saves something wherever you choose: `text`, what is in a `data` URL, or a kept `file`.
async fn save(Json(body): Json<Value>) -> Answer {
    use base64::Engine as _;
    enum What { Bytes(Vec<u8>), File(std::path::PathBuf) }
    // Looked at before asking where, so nobody picks a place for nothing.
    let what = if let Some(id) = body["file"].as_str() {
        What::File(originals::path(id).ok_or_else(lost)?)
    } else if let Some(data) = body["data"].as_str() {
        let (_, data) = data.split_once(";base64,").ok_or_else(|| wrong("That cannot be saved."))?;
        What::Bytes(base64::engine::general_purpose::STANDARD.decode(data).map_err(wrong)?)
    } else {
        What::Bytes(body["text"].as_str().unwrap_or_default().into())
    };
    let name: String = body["name"].as_str().unwrap_or("file").chars().map(|c| if c.is_control() || r#"\/:*?"<>|"#.contains(c) { '-' } else { c }).collect();
    let mut ask = rfd::AsyncFileDialog::new().set_title("Save as").set_file_name(&name);
    // Without this Windows leaves the ending off when you type a name of your own.
    if let Some((_, ending)) = name.rsplit_once('.').filter(|(_, e)| (1..=8).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric())) {
        ask = ask.add_filter(format!("{} file", ending.to_uppercase()), &[ending]).add_filter("Any file", &["*"]);
    }
    let Some(to) = ask.save_file().await else { return Ok(Json(json!({ "saved": false }))) };
    aside(move || {
        match what {
            What::Bytes(bytes) => std::fs::write(to.path(), bytes),
            What::File(from) => std::fs::copy(from, to.path()).map(|_| ()),
        }
        .map_err(|e| format!("It could not be saved: {e}"))?;
        Ok(json!({ "saved": true }))
    })
    .await
}

/// Saves many texts, each in a file of its own, in a folder you choose.
async fn export_many(Json(body): Json<Value>) -> Answer {
    let Some(folder) = rfd::AsyncFileDialog::new().set_title("Choose where to save them").pick_folder().await else { return Ok(Json(json!({ "saved": 0 }))) };
    aside(move || {
        let mut saved = 0;
        for file in body["files"].as_array().into_iter().flatten() {
            let name: String = file["name"].as_str().unwrap_or("chat").chars().filter(|c| !c.is_control() && !r#"\/:*?"<>|"#.contains(*c)).collect();
            let name = name.trim().trim_end_matches('.');
            let name = if name.is_empty() { "chat" } else { name };
            // Nothing already there is written over.
            let path = (1..).map(|n| folder.path().join(if n == 1 { format!("{name}.md") } else { format!("{name} ({n}).md") })).find(|p| !p.exists()).unwrap();
            std::fs::write(path, file["text"].as_str().unwrap_or_default()).map_err(|e| e.to_string())?;
            saved += 1;
        }
        Ok(json!({ "saved": saved }))
    })
    .await
}

/// Shows the folder everything is kept in, or one of ours in it. Never any other.
async fn open_folder(Json(body): Json<Value>) -> Answer {
    let folder = match body["what"].as_str() {
        Some(name @ ("logs" | "skills" | "chats")) => store::root().join(name),
        _ => store::root(),
    };
    std::fs::create_dir_all(&folder).map_err(wrong)?;
    let program = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(program).arg(folder).spawn().map_err(wrong)?;
    Ok(Json(json!({})))
}

/// Opens a web page in the browser this PC uses. Nothing but web pages: a link can also name a program.
async fn open_link(Json(body): Json<Value>) -> Answer {
    let url = reqwest::Url::parse(body["url"].as_str().unwrap_or_default()).map_err(wrong)?;
    if !["http", "https"].contains(&url.scheme()) {
        return Err(wrong("Only web pages can be opened."));
    }
    #[cfg(windows)]
    // SAFETY: both texts end in a zero and outlive the call.
    unsafe {
        let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
        windows_sys::Win32::UI::Shell::ShellExecuteW(std::ptr::null_mut(), wide("open").as_ptr(), wide(url.as_str()).as_ptr(), std::ptr::null(), std::ptr::null(), 1);
    }
    #[cfg(not(windows))]
    std::process::Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" }).arg(url.as_str()).spawn().map_err(wrong)?;
    Ok(Json(json!({})))
}

/// Passes a chat to the model asked for and its answer back, piece by piece as it is written.
/// When the window hangs up (Stop), the line to the model is dropped too, and it stops writing.
async fn chat(s: Ctx, Json(mut body): Json<Value>) -> Result<Response, Problem> {
    let place = body["place"].as_str().unwrap_or(HERE).to_owned();
    let model = body["model"].as_str().unwrap_or_default().to_owned();
    let effort = body["effort"].as_str().unwrap_or_default().to_owned();
    let chat = body["chat"].as_str().unwrap_or_default().to_owned();
    let asked = body.as_object_mut().ok_or_else(|| wrong("Nothing was asked."))?;
    asked.remove("place");
    asked.remove("effort");
    asked.remove("chat");
    body["stream"] = json!(true);
    body["stream_options"] = json!({ "include_usage": true });

    let mut left_out = false;
    let mut answering = None;
    let request = if place == HERE {
        let model = local(&model)?;
        if model.eyes.is_none() {
            left_out = blindfold(&mut body);
        }
        if s.engine.taken(&model) {
            return Err(Problem(StatusCode::CONFLICT, "Another model is in the middle of a reply, in another window or for another program. Wait for it, or stop it.".into()));
        }
        answering = Some(s.engine.answering());
        let engine = s.engine.ready(&model).await.map_err(|why| Problem(StatusCode::SERVICE_UNAVAILABLE, why))?;
        set_effort(&mut body, &effort, &engine.info.unwrap_or_default());
        engine::strengths(&mut body, &model.id);
        body["reasoning_control"] = json!(true);
        body["return_progress"] = json!(true);
        s.http.post(format!("http://127.0.0.1:{}/v1/chat/completions", engine.port)).bearer_auth(engine.key)
    } else {
        let settings = store::settings();
        let mut place = settings.places.into_iter().find(|p| p.id == place).ok_or_else(|| wrong("That place is no longer in Settings."))?;
        if !place.command.is_empty() {
            if s.others.taken(&place) {
                return Err(Problem(StatusCode::CONFLICT, "Another model is in the middle of a reply, in another window or for another program. Wait for it, or stop it.".into()));
            }
            answering = Some(s.others.answering());
            place = s.others.ready(&place).await.map_err(|why| Problem(StatusCode::SERVICE_UNAVAILABLE, why))?;
        }
        if effort == "off" {
            body["reasoning_effort"] = json!("none");
        } else if EFFORTS.contains(&effort.as_str()) {
            body["reasoning_effort"] = json!(effort);
        }
        place.with_key(s.http.post(place.address("chat/completions")))
    };

    if !chat.is_empty() {
        let mut kept = worded(&body);
        kept["place"] = json!(place);
        kept["model"] = json!(body["model"]);
        let mut sent = s.sent.lock().unwrap();
        if sent.len() > 20 && !sent.contains_key(&chat) {
            sent.clear();
        }
        sent.insert(chat, kept);
    }

    let send = |body: &Value| request.try_clone().unwrap().json(body).send();
    let unreachable = |e: reqwest::Error| Problem(StatusCode::BAD_GATEWAY, format!("The model could not be reached: {}", e.without_url()));
    let mut answer = send(&body).await.map_err(unreachable)?;
    // Elsewhere there is no telling beforehand whether a model can see: ask again without the pictures if it was refused.
    if answer.status().is_client_error() && place != HERE && blindfold(&mut body) {
        left_out = true;
        answer = send(&body).await.map_err(unreachable)?;
    }
    if !answer.status().is_success() {
        let status = answer.status();
        let said: Value = serde_json::from_str(&answer.text().await.unwrap_or_default()).unwrap_or_default();
        let why = said["error"]["message"].as_str().or(said["error"].as_str()).unwrap_or("no reason given");
        return Err(Problem(StatusCode::BAD_GATEWAY, format!("The model refused ({}): {why}", status.as_u16())));
    }
    let mut response = Response::new(Body::from_stream(answer.bytes_stream().map(move |piece| {
        // Kept until the last of it has gone by, so nothing else puts another model in its place.
        let _still = &answering;
        piece
    })));
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream"));
    if left_out {
        response.headers_mut().insert("x-pictures-left-out", HeaderValue::from_static("1"));
    }
    Ok(response)
}

async fn read_chat(Path(id): Path<String>) -> Answer {
    store::chat(&id).map(Json).ok_or_else(|| Problem(StatusCode::NOT_FOUND, "That chat is not there any more.".into()))
}

async fn write_chat(Path(id): Path<String>, Json(chat): Json<Value>) -> Answer {
    store::save_chat(&id, chat).map_err(wrong)?;
    Ok(Json(json!({})))
}

async fn remove_chat(s: Ctx, Path(id): Path<String>) -> Answer {
    let had = store::chat(&id).map(|chat| originals::of(&chat.to_string())).unwrap_or_default();
    store::remove_chat(&id).map_err(wrong)?;
    tokio::task::spawn_blocking(move || originals::sweep(&had));
    s.bench.forget(&id);
    s.sent.lock().unwrap().remove(&id);
    s.prism.ended(&id).await;
    Ok(Json(json!({})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_work_with_and_without_v1() {
        for base in ["http://10.0.0.2:8080", "http://10.0.0.2:8080/", "http://10.0.0.2:8080/v1", "http://10.0.0.2:8080/v1/"] {
            let place = crate::store::Place { id: "b".into(), label: "Blade".into(), base_url: base.into(), api_key_env: String::new(), key: false, engine: false, command: String::new() };
            assert_eq!(place.address("models"), "http://10.0.0.2:8080/v1/models");
        }
    }

    #[test]
    fn effort_is_put_in_the_models_own_terms() {
        let asked = |effort: &str, own: &[&str]| {
            let mut body = json!({});
            set_effort(&mut body, effort, &Info { efforts: own.iter().map(|e| e.to_string()).collect(), ..Default::default() });
            (body["reasoning_effort"].as_str().unwrap_or("-").to_owned(), body["reasoning_budget_tokens"].as_i64())
        };
        assert_eq!(asked("medium", &["low", "medium", "high"]), ("medium".into(), None));
        assert_eq!(asked("max", &["low", "high"]), ("high".into(), None));
        assert_eq!(asked("low", &[]), ("-".into(), Some(1024)));
        assert_eq!(asked("max", &[]), ("-".into(), None));
        assert_eq!(asked("off", &[]), ("none".into(), Some(0)));
        assert_eq!(asked("auto", &["low"]), ("-".into(), None));
    }

    #[test]
    fn a_model_that_cannot_see_gets_the_words_only() {
        let mut body = json!({ "messages": [{ "role": "user", "content": [{ "type": "text", "text": "what is this" }, { "type": "image_url", "image_url": { "url": "data:" } }] }, { "role": "user", "content": "plain" }] });
        assert!(blindfold(&mut body));
        assert_eq!(body["messages"][0]["content"], "what is this");
        assert_eq!(body["messages"][1]["content"], "plain");
        assert!(!blindfold(&mut body));
    }
}
