//! Tools for models, from any MCP server: a program started here, or a web address.
//! A server is started when a chat first wants it and ends with the app.

use crate::{kyanite, store::{self, Server}};
use axum::http::{HeaderName, HeaderValue};
use rmcp::{
    model::{CallToolRequestParams, ClientCapabilities, ClientConfig, ContentBlock, Implementation, JsonObject, ResourceContents, Tool},
    service::{NotificationContext, Peer, RoleClient, RunningService},
    transport::{streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport},
    ClientHandler, ServiceExt,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::{HashMap, VecDeque}, process::Stdio, sync::{atomic::{AtomicBool, Ordering::Relaxed}, Arc, Mutex}, time::Duration};
use tokio::{process::{Child, Command}, sync::{oneshot, watch}};

/// The first start of an `npx` or `uvx` server downloads it, which can take a while.
const PATIENCE: Duration = Duration::from_secs(180);

type Log = Arc<Mutex<VecDeque<String>>>;

#[derive(Clone, Copy, Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Connecting,
    Ready,
    Failed,
}

struct Entry {
    /// How it was reached, to tell when a setting has changed since.
    server: Server,
    stage: Stage,
    problem: Option<String>,
    tools: Vec<Value>,
    peer: Option<Peer<RoleClient>>,
    log: Log,
    /// Counts starts, so news from a connection since replaced is ignored.
    run: u64,
    /// Dropped, it ends the connection and the program.
    _stop: oneshot::Sender<()>,
}

pub struct Hub {
    list: Mutex<HashMap<String, Entry>>,
    /// Goes up with every change, so the window knows when to look again.
    news: watch::Sender<u64>,
    /// The Kyanite app is known to be closed, so there is no use trying to reach its tools.
    kyanite_shut: AtomicBool,
}

struct Handler {
    hub: Arc<Hub>,
    id: String,
    run: u64,
}

impl ClientHandler for Handler {
    fn get_info(&self) -> ClientConfig {
        ClientConfig::new(ClientCapabilities::default(), Implementation::new("kyanite-core", env!("CARGO_PKG_VERSION")))
    }

    async fn on_tool_list_changed(&self, context: NotificationContext<RoleClient>) {
        let (hub, id, run) = (self.hub.clone(), self.id.clone(), self.run);
        // Asked from elsewhere: the answer cannot come in while this is still being handled.
        tokio::spawn(async move {
            if let Ok(tools) = context.peer.list_all_tools().await {
                hub.change(&id, run, |e| e.tools = tools.iter().map(told).collect());
            }
        });
    }
}

fn told(tool: &Tool) -> Value {
    let hints = tool.annotations.as_ref();
    json!({
        "name": tool.name,
        "title": tool.title.as_ref().or(hints.and_then(|h| h.title.as_ref())),
        "about": tool.description,
        "schema": tool.input_schema,
        "reads": hints.and_then(|h| h.read_only_hint) == Some(true),
    })
}

/// Fills in `${NAME}` from the environment, so a key need not be kept in the settings.
fn filled(text: &str) -> Result<String, String> {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("${") {
        let Some(end) = rest[at..].find('}') else { break };
        let name = &rest[at + 2..at + end];
        out += &rest[..at];
        out += &std::env::var(name).map_err(|_| format!("It asks for the environment variable {name}, which is not set."))?;
        rest = &rest[at + end + 1..];
    }
    Ok(out + rest)
}

/// Why it did not work: the whole chain of reasons, since the first is often only "it failed".
fn reasons(error: &(dyn std::error::Error + 'static)) -> String {
    let mut all: Vec<String> = vec![];
    let mut next = Some(error);
    while let Some(e) = next {
        let text = e.to_string();
        if !all.last().is_some_and(|last| last.contains(&text)) {
            all.push(text);
        }
        next = e.source();
    }
    all.join(": ")
}

fn unreachable(server: &Server, why: String, log: &Log) -> String {
    if why.to_lowercase().contains("auth required") || why.contains("401") {
        return "This server wants you to sign in, which Kyanite Core cannot do yet. If it can give you a key, put that under Headers.".into();
    }
    if !server.url.is_empty() {
        if why.contains("error sending request") {
            return "Nothing answered at that address. If it belongs to an app on this PC, is that app open?".into();
        }
        return format!("It could not be reached. {why}");
    }
    let log = log.lock().unwrap();
    let last = log.iter().rev().filter(|l| !l.trim().is_empty()).take(3).cloned().collect::<Vec<_>>();
    if last.is_empty() {
        format!("It did not start properly. {why}")
    } else {
        format!("It did not start properly. Its last words were:\n{}", last.into_iter().rev().collect::<Vec<_>>().join("\n"))
    }
}

/// A server's own program, and what ends everything it started when this is dropped.
struct Program {
    child: Child,
    #[cfg(windows)]
    _job: Option<win32job::Job>,
}

async fn connect(server: &Server, handler: Handler, log: &Log) -> Result<(RunningService<RoleClient, Handler>, Option<Program>), String> {
    if !server.url.is_empty() {
        let mut headers = HashMap::new();
        for (name, value) in &server.headers {
            let name = HeaderName::from_bytes(name.trim().as_bytes()).map_err(|_| format!("\"{name}\" cannot be the name of a header."))?;
            let mut value = HeaderValue::from_str(filled(value)?.trim()).map_err(|_| format!("The header {name} has something in it that cannot be sent."))?;
            value.set_sensitive(true);
            headers.insert(name, value);
        }
        let config = StreamableHttpClientTransportConfig::with_uri(filled(&server.url)?).custom_headers(headers);
        let http = reqwest::Client::builder().connect_timeout(Duration::from_secs(8)).build().map_err(|e| e.to_string())?;
        let transport = StreamableHttpClientTransport::with_client(http, config);
        let service = handler.serve(transport).await.map_err(|e| unreachable(server, reasons(&e), log))?;
        return Ok((service, None));
    }
    // Finds npx.cmd and the like, which Windows does not do by itself.
    let program = which::which(&server.command).map_err(|_| format!("The program \"{}\" was not found on this PC.", server.command))?;
    let mut command = Command::new(program);
    for arg in &server.args {
        command.arg(filled(arg)?);
    }
    for (name, value) in &server.env {
        command.env(name, filled(value)?);
    }
    command.current_dir(store::root()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // no console window
    let mut child = command.spawn().map_err(|e| format!("It could not be started: {e}"))?;
    #[cfg(windows)]
    let job = {
        // npx runs the real server as a child of a child: all of it ends with the job.
        let mut limits = win32job::ExtendedLimitInfo::new();
        limits.limit_kill_on_job_close();
        let job = win32job::Job::create_with_limit_info(&limits).ok();
        if let (Some(job), Some(handle)) = (&job, child.raw_handle()) {
            let _ = job.assign_process(handle as isize);
        }
        job
    };
    let noise = tokio::spawn(crate::engine::keep(log.clone(), child.stderr.take().unwrap()));
    let transport = (child.stdout.take().unwrap(), child.stdin.take().unwrap());
    let program = Program { child, #[cfg(windows)] _job: job };
    match handler.serve(transport).await {
        Ok(service) => Ok((service, Some(program))),
        Err(e) => {
            // Its last lines may still be on their way.
            let _ = tokio::time::timeout(Duration::from_millis(500), noise).await;
            Err(unreachable(server, reasons(&e), log))
        }
    }
}

impl Hub {
    pub fn new() -> Self {
        Hub { list: Mutex::default(), news: watch::channel(0).0, kyanite_shut: AtomicBool::new(false) }
    }

    /// Changes whenever anything about any server does.
    pub fn version(&self) -> u64 {
        *self.news.borrow()
    }

    fn change(&self, id: &str, run: u64, with: impl FnOnce(&mut Entry)) {
        if let Some(entry) = self.list.lock().unwrap().get_mut(id).filter(|e| e.run == run) {
            with(entry);
        }
        self.news.send_modify(|n| *n += 1);
    }

    pub fn all(&self) -> Value {
        let list = self.list.lock().unwrap();
        let all: serde_json::Map<String, Value> = list
            .iter()
            .map(|(id, e)| (id.clone(), json!({ "stage": e.stage, "problem": e.problem, "tools": e.tools, "log": *e.log.lock().unwrap() })))
            .collect();
        json!(all)
    }

    /// Lets go of servers that were removed or are reached differently now.
    pub fn sync(&self) {
        let servers = store::settings().servers;
        self.list.lock().unwrap().retain(|id, e| servers.iter().any(|s| s.id == *id && s.same_way(&e.server)));
        self.news.send_modify(|n| *n += 1);
    }

    /// The Kyanite app was opened or closed: its tools come and go with it.
    pub fn kyanite_is(self: &Arc<Self>, open: bool) {
        self.kyanite_shut.store(!open, Relaxed);
        self.list.lock().unwrap().retain(|_, e| !kyanite::is_it(&e.server.url));
        self.news.send_modify(|n| *n += 1);
        for server in store::settings().servers.iter().filter(|s| open && kyanite::is_it(&s.url)) {
            self.start(&server.id, false);
        }
    }

    /// Starts a server, unless it is up or on its way. `again`: even then.
    pub fn start(self: &Arc<Self>, id: &str, again: bool) {
        let Some(server) = store::settings().servers.into_iter().find(|s| s.id == id) else { return };
        if kyanite::is_it(&server.url) && self.kyanite_shut.load(Relaxed) {
            return;
        }
        let mut list = self.list.lock().unwrap();
        if list.get(id).is_some_and(|e| !again && e.stage != Stage::Failed && e.server.same_way(&server)) {
            return;
        }
        let run = list.get(id).map_or(0, |e| e.run + 1);
        let (stop, stopped) = oneshot::channel();
        let log = Log::default();
        list.insert(id.into(), Entry { server: server.clone(), stage: Stage::Connecting, problem: None, tools: vec![], peer: None, log: log.clone(), run, _stop: stop });
        drop(list);
        self.news.send_modify(|n| *n += 1);
        let (hub, id) = (self.clone(), id.to_owned());
        tokio::spawn(async move {
            if let Err(why) = hub.live(&id, run, server, log, stopped).await {
                hub.change(&id, run, |e| (e.stage, e.problem, e.peer) = (Stage::Failed, Some(why), None));
            }
        });
    }

    /// One connection's whole life. An error is why it ended when nobody asked it to.
    async fn live(self: &Arc<Self>, id: &str, run: u64, server: Server, log: Log, mut stopped: oneshot::Receiver<()>) -> Result<(), String> {
        let handler = Handler { hub: self.clone(), id: id.into(), run };
        let up = async {
            let (service, program) = connect(&server, handler, &log).await?;
            let tools = service.list_all_tools().await.map_err(|e| format!("It would not say which tools it has. {}", reasons(&e)))?;
            Ok::<_, String>((service, program, tools))
        };
        let (service, mut program, tools) = tokio::select! {
            _ = &mut stopped => return Ok(()),
            up = tokio::time::timeout(PATIENCE, up) => up.map_err(|_| "It did not answer in three minutes.".to_owned())??,
        };
        let peer = service.peer().clone();
        self.change(id, run, |e| (e.stage, e.tools, e.peer) = (Stage::Ready, tools.iter().map(told).collect(), Some(peer)));
        let ended = tokio::select! {
            _ = &mut stopped => false,
            _ = service.waiting() => true,
        };
        // Its line is closed now, which is how a server is told to go. What is left after that is ended.
        if let Some(program) = &mut program {
            let _ = tokio::time::timeout(Duration::from_secs(1), program.child.wait()).await;
        }
        if ended { Err("It closed. It is started again the next time a chat needs it.".into()) } else { Ok(()) }
    }

    /// Starts what is not up yet and waits a while for it. What is not there by then is left out.
    pub async fn ready(self: &Arc<Self>, ids: &[String], wait: Duration) {
        for id in ids {
            self.start(id, false);
        }
        let mut news = self.news.subscribe();
        let all_in = async {
            loop {
                news.borrow_and_update();
                if !ids.iter().any(|id| self.list.lock().unwrap().get(id).is_some_and(|e| e.stage == Stage::Connecting)) || news.changed().await.is_err() {
                    break;
                }
            }
        };
        let _ = tokio::time::timeout(wait, all_in).await;
    }

    /// Uses a tool. What it says, any pictures it gave, and whether it went wrong; all of that is for the model to read.
    pub async fn call(self: &Arc<Self>, id: &str, tool: &str, args: JsonObject) -> Value {
        let failed = |why: String| json!({ "text": why, "images": [], "failed": true });
        self.ready(&[id.to_owned()], Duration::from_secs(30)).await;
        let peer = self.list.lock().unwrap().get(id).map(|e| e.peer.clone().ok_or_else(|| e.problem.clone().unwrap_or("It is still starting.".into())));
        let peer = match peer {
            Some(Ok(peer)) => peer,
            Some(Err(why)) => return failed(format!("This tool cannot be reached. {why}")),
            None => return failed("This tool is not there any more: it was removed in Settings, or the app it belongs to was closed.".into()),
        };
        // Given up on by the window (Stop), this is dropped and the server is told to stop as well.
        let said = match peer.call_tool(CallToolRequestParams::new(tool.to_owned()).with_arguments(args)).await {
            Ok(said) => said,
            Err(e) => return failed(reasons(&e)),
        };
        let (mut text, mut images) = (vec![], vec![]);
        for block in &said.content {
            match block {
                ContentBlock::Text(t) => text.push(t.text.clone()),
                ContentBlock::Image(i) => images.push(format!("data:{};base64,{}", i.mime_type, i.data)),
                ContentBlock::Audio(_) => text.push("[sound, which cannot be shown here]".into()),
                ContentBlock::Resource(r) => text.push(match &r.resource {
                    ResourceContents::TextResourceContents { text, .. } => text.clone(),
                    _ => "[a file that is not text]".into(),
                }),
                ContentBlock::ResourceLink(r) => text.push(format!("{}: {}", r.name, r.uri)),
                #[allow(unreachable_patterns)]
                _ => {}
            }
        }
        if text.is_empty() && images.is_empty() {
            text.extend(said.structured_content.as_ref().map(|v| v.to_string()));
        }
        json!({ "text": text.join("\n\n"), "images": images, "failed": said.is_error == Some(true) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_in_the_environment_are_filled_in() {
        std::env::set_var("KYANITE_TEST_KEY", "abc");
        assert_eq!(filled("Bearer ${KYANITE_TEST_KEY}!").unwrap(), "Bearer abc!");
        assert_eq!(filled("plain $5 ${open").unwrap(), "plain $5 ${open");
        assert!(filled("${KYANITE_NOT_THERE}").unwrap_err().contains("KYANITE_NOT_THERE"));
    }
}
