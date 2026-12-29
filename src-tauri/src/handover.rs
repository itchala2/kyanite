//! How one Kyanite makes way for the next while it updates, without a moment where nothing is there.
//!
//! Three programs take part, all of them Kyanite:
//! - the old one. It starts a copy of itself as the update is fetched, and gives way to it.
//! - that copy, with `--updating`: see `updating.rs`. It shows the animation and runs the installer.
//! - the new one, started by the copy with `--arrived`. It loads unseen and opens around the same crystal.
//!
//! They talk over the pipes of the programs they started, one line at a time. The new one may be of
//! a later version than the copy, so what these two say to each other has to stay as it is:
//! `ready {size, scale}`, `show`, `here`, `gone`.
//!
//! Whatever fails here, the update goes in the plain way, with the installer's own small window.

use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{atomic::{AtomicBool, Ordering::SeqCst}, mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, PhysicalPosition, State, WebviewWindow};
use windows_sys::Win32::{Foundation::{HWND, RECT}, Graphics::Dwm::*, UI::WindowsAndMessaging::*};

pub const UPDATING: &str = "--updating";
pub const ARRIVED: &str = "--arrived";

pub fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/* ── Lines between the programs ─ */

pub struct Line {
    to: Mutex<Box<dyn Write + Send>>,
    ear: Mutex<mpsc::Receiver<String>>,
}

impl Line {
    fn new(from: impl Read + Send + 'static, to: impl Write + Send + 'static) -> Self {
        let (heard, ear) = mpsc::channel();
        std::thread::spawn(move || BufReader::new(from).lines().map_while(Result::ok).for_each(|line| drop(heard.send(line))));
        Line { to: Mutex::new(Box::new(to)), ear: Mutex::new(ear) }
    }

    /// To the program that started this one.
    pub fn back() -> Self {
        Self::new(std::io::stdin(), std::io::stdout())
    }

    /// To a program this one starts.
    pub fn start(program: &std::path::Path, args: &[String]) -> std::io::Result<(Child, Self)> {
        let mut child = Command::new(program).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let line = Self::new(child.stdout.take().unwrap(), child.stdin.take().unwrap());
        Ok((child, line))
    }

    pub fn say(&self, line: &str) {
        let mut to = self.to.lock().unwrap();
        let _ = writeln!(to, "{line}").and_then(|_| to.flush());
    }

    /// Waits for a line that starts with this word, and gives the rest of it. `Err` when it does not come, or the other one ended.
    pub fn hear(&self, word: &str, within: Duration) -> Result<String, String> {
        let ear = self.ear.lock().unwrap();
        let until = Instant::now() + within;
        loop {
            let line = ear.recv_timeout(until.saturating_duration_since(Instant::now())).map_err(|_| format!("\"{word}\" was not said"))?;
            if let Some(rest) = line.strip_prefix(word) {
                return Ok(rest.trim().into());
            }
        }
    }
}

/* ── Windows ─ */

pub fn hwnd(window: &WebviewWindow) -> HWND {
    window.hwnd().map_or(std::ptr::null_mut(), |h| h.0 as HWND)
}

/// Unseen but still drawn, which a hidden window is not.
pub fn cloak(window: &WebviewWindow, on: bool) {
    let on = on as i32;
    unsafe { DwmSetWindowAttribute(hwnd(window), DWMWA_CLOAK as u32, &on as *const _ as _, 4) };
}

/// Comes and goes at once, without Windows fading it.
pub fn no_fading(window: &WebviewWindow) {
    let off = 1i32;
    unsafe { DwmSetWindowAttribute(hwnd(window), DWMWA_TRANSITIONS_FORCEDISABLED as u32, &off as *const _ as _, 4) };
}

/// Where the window can be seen, without the room its shadow takes: left, top, width, height.
fn seen(window: &WebviewWindow) -> [i32; 4] {
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    unsafe { DwmGetWindowAttribute(hwnd(window), DWMWA_EXTENDED_FRAME_BOUNDS as u32, &mut r as *mut _ as _, 16) };
    [r.left, r.top, r.right - r.left, r.bottom - r.top]
}

fn put(window: &WebviewWindow, over: HWND) {
    unsafe { SetWindowPos(hwnd(window), over, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
}

/* ── The old Kyanite ─ */

/// What an update needs while it runs. Every Kyanite has a folder by its own identifier.
pub fn folder(app: &AppHandle) -> PathBuf {
    std::env::temp_dir().join(format!("{}-update", app.config().identifier))
}

/// The copy that will show the animation, once there is one.
#[derive(Default)]
pub struct Helper {
    copy: Mutex<Option<(Child, Arc<Line>)>>,
    /// It is on the screen in place of this window.
    covering: AtomicBool,
}

impl Helper {
    fn end(&self) {
        self.covering.store(false, SeqCst);
        if let Some((mut child, _)) = self.copy.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn line(&self) -> Option<Arc<Line>> {
        self.copy.lock().unwrap().as_ref().map(|(_, line)| line.clone())
    }

    pub fn is_covering(&self) -> bool {
        self.covering.load(SeqCst)
    }

    /// Leaves the update to the copy. False when it does not take it: then it has to go in the plain way.
    pub fn take(&self, app: &AppHandle, file: &[u8], version: &str) -> bool {
        let Some(line) = self.line() else { return false };
        let setup = folder(app).join("setup.exe");
        let taken = std::fs::write(&setup, file).is_ok() && {
            line.say(&format!("install {}", json!({ "setup": setup, "version": version })));
            line.hear("mine", Duration::from_secs(3)).is_ok()
        };
        if !taken {
            self.end();
        }
        taken
    }
}

/// Starts the copy, so that it is ready by the time the update is. It takes a second or two.
#[tauri::command(async)]
pub fn prepare_animation(app: AppHandle, helper: State<Helper>) -> Result<(), String> {
    let mut copy = helper.copy.lock().unwrap();
    if copy.is_some() {
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(text)?;
    let folder = folder(&app);
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).map_err(text)?;
    let program = folder.join("kyanite-updating.exe");
    std::fs::copy(&exe, &program).map_err(text)?;
    let (child, line) = Line::start(&program, &[UPDATING.into()]).map_err(text)?;
    line.say(&json!({ "exe": exe, "pid": std::process::id() }).to_string());
    *copy = Some((child, Arc::new(line)));
    Ok(())
}

/// The update was let go of.
#[tauri::command(async)]
pub fn drop_animation(helper: State<Helper>) {
    if !helper.is_covering() {
        helper.end();
    }
}

/// Puts the animation in place of this window, which holds still by now. False when that did not
/// work out, with everything as it was.
#[tauri::command(async)]
pub fn hand_over(window: WebviewWindow, helper: State<Helper>, page: Value) -> bool {
    let Some(line) = helper.line() else { return false };
    let shown = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true);
    let covered = shown && {
        line.hear("ready", Duration::from_secs(5)).and_then(|_| {
            // The picture is taken from the screen, so nothing may be in front of it.
            put(&window, HWND_TOPMOST);
            no_fading(&window);
            unsafe { DwmFlush() };
            let (at, size) = (window.inner_position().map_err(text)?, window.inner_size().map_err(text)?);
            line.say(&format!("take {}", json!({ "page": page, "client": [at.x, at.y, size.width as i32, size.height as i32], "seen": seen(&window) })));
            line.hear("covered", Duration::from_secs(8))
        })
    }
    .is_ok();
    if covered {
        helper.covering.store(true, SeqCst);
        cloak(&window, true);
        unsafe { DwmFlush() };
        line.say("hidden");
    } else {
        put(&window, HWND_NOTOPMOST);
        helper.end();
    }
    covered
}

/// Throws away what the last update left behind, once that is surely over.
pub fn tidy(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(30));
        // Held on to, so that no update begins while it goes.
        let helper = app.state::<Helper>();
        let copy = helper.copy.lock().unwrap();
        if copy.is_none() {
            let _ = std::fs::remove_dir_all(folder(&app));
        }
    });
}

/* ── The new Kyanite ─ */

/// Set when this Kyanite was started by the animation of an update.
pub struct Arrival {
    line: Line,
    /// A place on the screen to open on.
    pub at: PhysicalPosition<i32>,
    /// The moment the crystal's letters are counted from, so that they are the same ones here.
    pub since: String,
    here: AtomicBool,
}

impl Arrival {
    pub fn find() -> Option<Self> {
        let args: Vec<_> = std::env::args().skip(1).collect();
        let [flag, x, y, since] = args.as_slice() else { return None };
        let ours = flag == ARRIVED && since.parse::<f64>().is_ok();
        Some(Arrival { at: PhysicalPosition::new(x.parse().ok()?, y.parse().ok()?), since: ours.then(|| since.clone())?, line: Line::back(), here: AtomicBool::new(false) })
    }

    /// Should the page never get to `arrive`, better a broken window than one that cannot be seen.
    pub fn mind(app: AppHandle) {
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(25));
            if let (Some(window), arrival) = (app.get_webview_window("main"), app.state::<Arrival>()) {
                if !arrival.here.load(SeqCst) {
                    let _ = window.show();
                    come_forward(&window);
                }
            }
        });
    }
}

fn come_forward(window: &WebviewWindow) {
    let _ = window.set_ignore_cursor_events(false);
    put(window, HWND_NOTOPMOST);
    let _ = window.set_focus();
}

/// Shows the window with nothing in it yet: a page is only drawn while its window is there, and
/// not behind another one. Clicks go through it.
#[tauri::command]
pub fn show_empty(window: WebviewWindow) -> tauri::Result<()> {
    no_fading(&window);
    window.set_ignore_cursor_events(true)?;
    window.show()?;
    put(&window, HWND_TOPMOST);
    Ok(())
}

/// The crystal is drawn and the app is loaded. Comes back when it is time to be seen.
#[tauri::command(async)]
pub fn arrive(window: WebviewWindow, arrival: State<Arrival>, size: f64, scale: f64) {
    arrival.line.say(&format!("ready {}", json!({ "size": size, "scale": scale })));
    let _ = arrival.line.hear("show", Duration::from_secs(20));
    arrival.here.store(true, SeqCst);
    come_forward(&window);
    put(&window, HWND_TOPMOST);
}

/// The crystal can be seen here. Comes back once it is the only one.
#[tauri::command(async)]
pub fn here(window: WebviewWindow, arrival: State<Arrival>) {
    arrival.line.say("here");
    let _ = arrival.line.hear("gone", Duration::from_secs(2));
    put(&window, HWND_NOTOPMOST);
    // The other end is gone now. Programs started from here must not be given these.
    use windows_sys::Win32::System::Console::*;
    for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE] {
        unsafe { SetStdHandle(which, std::ptr::null_mut()) };
    }
}
