//! Kyanite while it updates: a copy of the old version, started with `--updating`, in a see-through
//! window over the screen. It shows the animation, keeps the old version, runs the installer unseen,
//! and starts the new Kyanite. Whatever goes wrong, a Kyanite that works is put back and opened.
//!
//! `handover.rs` has the other two programs, and `src/updating/` what is on the screen.

use crate::handover::{cloak, folder, no_fading, text, Line, ARRIVED};
use serde_json::{json, Value};
use std::{
    fs,
    os::windows::{ffi::OsStrExt, process::CommandExt},
    path::{Path, PathBuf},
    process::Command,
    sync::{atomic::{AtomicU64, AtomicU8, Ordering::SeqCst}, mpsc, Arc, Mutex},
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::{Foundation::*, Graphics::Gdi::*, Storage::FileSystem::*, System::{Registry::*, Threading::*}, UI::WindowsAndMessaging::*};

const LABEL: &str = "updating";
const SOON: Duration = Duration::from_millis(40);

/// Whether the update can still be let go of.
const OPEN: u8 = 0;
const LET_GO: u8 = 1;
const PAST: u8 = 2;

/// What the page lets the story go on with.
#[derive(PartialEq)]
enum Sign {
    Covered,
    Again,
    Old,
    Swap,
    Gone,
}

struct Show {
    old: Line,
    told: Mutex<Value>,
    sign: Mutex<mpsc::Sender<Sign>>,
    choice: AtomicU8,
    /// Where the page can be clicked, from the corner of this window: left, top, width, height.
    hits: Mutex<Vec<[f64; 4]>>,
    /// The size a new Kyanite opens with.
    opens: (f64, f64),
    since: Mutex<String>,
    began: Instant,
    /// When the page last said that it is alive, in milliseconds after `began`.
    alive: AtomicU64,
}

impl Show {
    fn say(&self, sign: Sign) {
        let _ = self.sign.lock().unwrap().send(sign);
    }

    fn is_alive(&self) -> bool {
        (self.began.elapsed().as_millis() as u64).saturating_sub(self.alive.load(SeqCst)) < 15_000
    }
}

/* ── What the page can ask ─ */

/// Everything that takes time to get ready is.
#[tauri::command]
fn updating_ready(show: State<Show>) {
    show.old.say("ready");
}

#[tauri::command]
fn updating_alive(show: State<Show>) {
    show.alive.store(show.began.elapsed().as_millis() as u64, SeqCst);
}

/// Exactly what is on the screen where the old window is.
#[tauri::command(async)]
fn updating_picture(show: State<Show>) -> Result<tauri::ipc::Response, String> {
    let [x, y, w, h] = four(&show.told.lock().unwrap()["seen"]);
    if w <= 0 || h <= 0 {
        return Err("the window has no size".into());
    }
    let rgba = picture(x, y, w, h);
    Ok(tauri::ipc::Response::new(png(&rgba, w as u32, h as u32, profile(x + w / 2, y + h / 2))?))
}

/// How bright the screen is there, from 0 to 1, for words that have to be read on it. From the corner of this window.
#[tauri::command(async)]
fn updating_brightness(show: State<Show>, at: [f64; 4]) -> f64 {
    let mine = four(&show.told.lock().unwrap()["mine"]);
    let [x, y, w, h] = at.map(|n| n as i32);
    if w <= 0 || h <= 0 {
        return 0.0;
    }
    let rgba = picture(mine[0] + x, mine[1] + y, w, h);
    let sum: f64 = rgba.chunks_exact(4).map(|p| 0.2126 * p[0] as f64 + 0.7152 * p[1] as f64 + 0.0722 * p[2] as f64).sum();
    sum / (w * h) as f64 / 255.0
}

/// The bright pink of `#mark`, whatever the colours of the screen make of it.
fn is_mark(rgba: &[u8]) -> bool {
    matches!(rgba, [r, g, b, ..] if *r > 170 && *g < 110 && *b > 170)
}

/// The picture is drawn. Shows it, and comes back once the old window has gone from behind it.
#[tauri::command(async)]
fn updating_cover(window: WebviewWindow, show: State<Show>, since: String) -> Result<(), String> {
    *show.since.lock().unwrap() = since;
    let [x, y, w, _] = four(&show.told.lock().unwrap()["seen"]);
    cloak(&window, false);
    // How long until this is on the screen differs a lot. The two look the same but for the mark, so
    // that is looked for. Without one in sight it goes on as well: then there may be a blink.
    let until = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < until && !is_mark(&picture(x + w / 2, y + 2, 1, 1)) {
        std::thread::sleep(Duration::from_millis(8));
    }
    // Every screen draws at its own pace, and a slow one may be a few frames behind.
    std::thread::sleep(Duration::from_millis(120));
    show.old.say("covered");
    let hidden = show.old.hear("hidden", Duration::from_secs(5)).map(drop);
    show.say(Sign::Covered);
    hidden
}

#[tauri::command]
fn updating_hits(show: State<Show>, at: Vec<[f64; 4]>) {
    *show.hits.lock().unwrap() = at;
}

/// False when it is too late for that.
#[tauri::command]
fn updating_cancel(show: State<Show>) -> bool {
    show.choice.compare_exchange(OPEN, LET_GO, SeqCst, SeqCst).is_ok()
}

#[tauri::command]
fn updating_go_on(show: State<Show>, how: String) {
    show.say(match how.as_str() {
        "again" => Sign::Again,
        "old" => Sign::Old,
        "swap" => Sign::Swap,
        _ => Sign::Gone,
    });
}

/* ── The story ─ */

pub fn run(mut context: tauri::Context) {
    let line = Line::back();
    // Started by hand it has nothing to do.
    let Some(told) = line.hear("", Duration::from_secs(10)).ok().and_then(|l| serde_json::from_str::<Value>(&l).ok()) else { return };
    let opens = context.config().app.windows.first().map_or((1180.0, 800.0), |w| (w.width, w.height));
    context.config_mut().app.windows.clear();
    let (sign, signs) = mpsc::channel();
    tauri::Builder::default()
        .manage(Show { old: line, told: Mutex::new(told), sign: Mutex::new(sign), choice: AtomicU8::new(OPEN), hits: Mutex::default(), opens, since: Mutex::new("0".into()), began: Instant::now(), alive: AtomicU64::new(0) })
        .invoke_handler(tauri::generate_handler![updating_ready, updating_alive, updating_picture, updating_brightness, updating_cover, updating_hits, updating_cancel, updating_go_on])
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("updating.html".into()))
                .title("Updating Kyanite")
                // A folder of its own: the new Kyanite needs the usual one while this is still open.
                .data_directory(folder(app.handle()).join("web"))
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .visible(false)
                .resizable(false)
                .maximizable(false)
                .always_on_top(true)
                .skip_taskbar(true)
                // The first three are what it would be started with anyway. The last would have it stop drawing while it is cloaked.
                .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion")
                .build()?;
            no_fading(&window);
            cloak(&window, true);
            window.set_ignore_cursor_events(true)?;
            window.show()?;
            let app = app.handle().clone();
            std::thread::spawn(move || {
                tell(&app, &window, &signs);
                app.exit(0);
            });
            Ok(())
        })
        .run(context)
        .expect("the update could not open its window");
}

fn tell(app: &AppHandle, window: &WebviewWindow, signs: &mpsc::Receiver<Sign>) {
    let show = app.state::<Show>();
    // The old Kyanite closed, or let go of the update: nothing has happened yet.
    let Some(take) = show.old.hear("take", Duration::from_secs(24 * 60 * 60)).ok().and_then(|l| serde_json::from_str::<Value>(&l).ok()) else { return };
    let home = match place(app, window, &take) {
        Ok(home) => home,
        Err(_) => return,
    };
    let told = {
        let mut told = show.told.lock().unwrap();
        for name in ["page", "client", "seen"] {
            told[name] = take[name].clone();
        }
        told["home"] = json!(home);
        told["mine"] = json!(corner(window));
        told["scale"] = json!(window.scale_factor().unwrap_or(1.0));
        told.clone()
    };
    let _ = app.emit("take", &told);
    if signs.recv_timeout(Duration::from_secs(12)) != Ok(Sign::Covered) {
        return;
    }
    clicks(app.clone(), window.clone());
    let exe = PathBuf::from(told["exe"].as_str().unwrap_or_default());
    let open = |quiet: bool| open(app, &exe, home, signs, quiet);
    let job = show.old.hear("install", Duration::from_secs(90)).ok().and_then(|l| serde_json::from_str::<Value>(&l).ok());
    let pid = told["pid"].as_u64().unwrap_or(0) as u32;
    // Let go of at the last moment, or the old one fell over: it is opened again as it was.
    let Some(job) = job else {
        ended(pid, 8000);
        let _ = app.emit("back", ());
        let _ = open(true);
        return;
    };
    show.old.say("mine");
    let work = Work { exe: &exe, kept: folder(app).join("before"), setup: job["setup"].as_str().unwrap_or_default().into(), version: job["version"].as_str().unwrap_or_default().into(), pid, name: app.config().product_name.clone().unwrap_or_default(), was: app.package_info().version.to_string() };
    loop {
        let went = match work.install(&show.choice, |far| drop(app.emit("progress", far))) {
            Ok(true) => open(false).map_err(|why| (why, work.put_back().is_ok())),
            Ok(false) => open(true).map_err(|why| (why, true)),
            Err(failed) => Err(failed),
        };
        let Err((why, back)) = went else { return };
        eprintln!("Kyanite: the update did not go in: {why}");
        let _ = app.emit("failed", json!({ "why": why, "back": back }));
        // Until somebody chooses. Without a page there is nobody to ask.
        let again = loop {
            match signs.recv_timeout(Duration::from_secs(1)) {
                Ok(Sign::Again) => break true,
                Ok(Sign::Old) => break false,
                Err(mpsc::RecvTimeoutError::Disconnected) => break false,
                _ if !show.is_alive() => break false,
                _ => {}
            }
        };
        if !again {
            let _ = open(true);
            return;
        }
        show.choice.store(OPEN, SeqCst);
    }
}

fn four(value: &Value) -> [i32; 4] {
    std::array::from_fn(|n| value[n].as_i64().unwrap_or(0) as i32)
}

fn corner(window: &WebviewWindow) -> [i32; 4] {
    let (at, size) = (window.inner_position().unwrap_or_default(), window.inner_size().unwrap_or_default());
    [at.x, at.y, size.width as i32, size.height as i32]
}

/// Puts this window over the free part of the screen the old one is on, and over the old one should
/// it stick out of that. Gives where the new one will open: in the middle, see `middle` in lib.rs.
fn place(app: &AppHandle, window: &WebviewWindow, take: &Value) -> tauri::Result<[i32; 4]> {
    let ([x, y, w, h], (wide, high)) = (four(&take["seen"]), app.state::<Show>().opens);
    let (mut r, mut home) = ([x, y, x + w, y + h], four(&take["client"]));
    let (cx, cy) = (x + w / 2, y + h / 2);
    let on = |m: &tauri::Monitor| {
        let (p, s) = (m.position(), m.size());
        cx >= p.x && cx < p.x + s.width as i32 && cy >= p.y && cy < p.y + s.height as i32
    };
    if let Some(m) = app.available_monitors()?.into_iter().find(on).or(app.primary_monitor()?) {
        let (whole, free, scale) = (m.size(), m.work_area(), m.scale_factor());
        (home[2], home[3]) = ((wide * scale).round() as i32, (high * scale).round() as i32);
        let along = |start: i32, whole: u32, own: i32, free: i32, size: u32| (start + (whole as i32 - own) / 2).min(free + size as i32 - own).max(free);
        home[0] = along(m.position().x, whole.width, home[2], free.position.x, free.size.width);
        home[1] = along(m.position().y, whole.height, home[3], free.position.y, free.size.height);
        // One line short of a whole screen, or Windows takes it for a game.
        let bottom = free.position.y + free.size.height as i32 - (free.size.height == whole.height) as i32;
        r = [r[0].min(free.position.x), r[1].min(free.position.y), r[2].max(free.position.x + free.size.width as i32), r[3].max(bottom)];
    }
    // Moved to a screen with another scale, Windows changes the size once more.
    for _ in 0..2 {
        window.set_position(PhysicalPosition::new(r[0], r[1]))?;
        window.set_size(PhysicalSize::new((r[2] - r[0]) as u32, (r[3] - r[1]) as u32))?;
        std::thread::sleep(Duration::from_millis(20));
    }
    window.set_zoom(take["page"]["zoom"].as_f64().filter(|z| (0.25..=5.0).contains(z)).unwrap_or(1.0))?;
    Ok(home)
}

/// Clicks go through to whatever is behind, except on what can be pressed.
fn clicks(app: AppHandle, window: WebviewWindow) {
    std::thread::spawn(move || {
        let mut catching = false;
        loop {
            std::thread::sleep(Duration::from_millis(16));
            let mut p = POINT { x: 0, y: 0 };
            unsafe { GetCursorPos(&mut p) };
            let show = app.state::<Show>();
            let mine = four(&show.told.lock().unwrap()["mine"]);
            let (x, y) = ((p.x - mine[0]) as f64, (p.y - mine[1]) as f64);
            let on = show.hits.lock().unwrap().iter().any(|h| x >= h[0] && y >= h[1] && x < h[0] + h[2] && y < h[1] + h[3]);
            if on != catching {
                catching = on;
                let _ = window.set_ignore_cursor_events(!on);
            }
        }
    });
}

/// Starts Kyanite and gives way to it. `Err` when it ended before it could open.
fn open(app: &AppHandle, exe: &Path, home: [i32; 4], signs: &mpsc::Receiver<Sign>, quiet: bool) -> Result<(), String> {
    let show = app.state::<Show>();
    let args = [ARRIVED.into(), home[0].to_string(), home[1].to_string(), show.since.lock().unwrap().clone()];
    let (mut child, line) = Line::start(exe, &args).map_err(|e| format!("the new Kyanite could not be started: {e}"))?;
    let line = Arc::new(line);
    let until = Instant::now() + Duration::from_secs(45);
    let ready = loop {
        if let Ok(ready) = line.hear("ready", Duration::from_millis(200)) {
            break ready;
        }
        if child.try_wait().ok().flatten().is_some() {
            // Nothing is left to go back to when it is the old one that does not open.
            return if quiet { Ok(()) } else { Err("the new Kyanite closed as soon as it was opened".into()) };
        }
        // It shows itself in the end, with or without this.
        if Instant::now() > until {
            return Ok(());
        }
    };
    let _ = app.emit("arrived", serde_json::from_str::<Value>(&ready).unwrap_or_default());
    // Should the page be gone, it goes on without it.
    let until = Instant::now() + Duration::from_secs(12);
    while Instant::now() < until && !matches!(signs.recv_timeout(SOON), Ok(Sign::Swap)) {}
    unsafe { AllowSetForegroundWindow(child.id()) };
    line.say("show");
    if line.hear("here", Duration::from_secs(5)).is_ok() {
        let _ = app.emit("leave", ());
        let until = Instant::now() + Duration::from_secs(2);
        while Instant::now() < until && !matches!(signs.recv_timeout(SOON), Ok(Sign::Gone)) {}
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        cloak(&window, true);
    }
    line.say("gone");
    std::thread::sleep(Duration::from_millis(200));
    Ok(())
}

/// Waits for a program to end. True when it has.
fn ended(pid: u32, within: u32) -> bool {
    unsafe {
        let program = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if program.is_null() {
            return true;
        }
        let ended = WaitForSingleObject(program, within) == WAIT_OBJECT_0;
        CloseHandle(program);
        ended
    }
}

/* ── Putting the update in ─ */

struct Work<'a> {
    exe: &'a Path,
    /// Where the old version is kept until the new one has opened.
    kept: PathBuf,
    setup: PathBuf,
    version: String,
    pid: u32,
    /// What Windows lists the app as, and its version until now.
    name: String,
    was: String,
}

/// Why it did not go in, and whether the old version is as it was.
type Failed = (String, bool);

impl Work<'_> {
    fn home(&self) -> &Path {
        self.exe.parent().unwrap_or(Path::new("."))
    }

    /// Everything the installer writes over. Speech-to-text is not: an update leaves it alone.
    fn files(&self) -> Vec<PathBuf> {
        let within = |folder: &str| fs::read_dir(self.home().join(folder)).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_file())).map(|e| Path::new(folder).join(e.file_name())).collect::<Vec<_>>();
        let own = self.exe.file_name().map(PathBuf::from);
        own.into_iter().chain(["uninstall.exe".into()]).chain(within("runtime")).chain(within("licences")).filter(|f| self.home().join(f).is_file()).collect()
    }

    fn keep(&self) -> std::io::Result<()> {
        if self.kept.is_dir() {
            return Ok(());
        }
        // Whole or not at all: it only gets its name at the end.
        let half = self.kept.with_extension("half");
        let _ = fs::remove_dir_all(&half);
        for file in self.files() {
            let to = half.join(&file);
            fs::create_dir_all(to.parent().unwrap_or(&half))?;
            fs::copy(self.home().join(&file), to)?;
        }
        fs::rename(half, &self.kept)
    }

    fn put_back(&self) -> std::io::Result<()> {
        fn walk(from: &Path, to: &Path) -> std::io::Result<()> {
            fs::create_dir_all(to)?;
            for entry in fs::read_dir(from)? {
                let entry = entry?;
                let to = to.join(entry.file_name());
                if entry.file_type()?.is_dir() {
                    walk(&entry.path(), &to)?;
                    continue;
                }
                // What has just been ended may hold on to its file for a moment more.
                let mut tries = 0;
                while let Err(why) = if same(&entry.path(), &to) { Ok(0) } else { fs::copy(entry.path(), &to) } {
                    tries += 1;
                    if tries > 25 {
                        return Err(why);
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
            Ok(())
        }
        walk(&self.kept, self.home())?;
        listed_as(&self.name, &self.was);
        Ok(())
    }

    /// True when the new version is in its place, and false when it was let go of.
    fn install(&self, choice: &AtomicU8, far: impl Fn(f64)) -> Result<bool, Failed> {
        let let_go = || choice.load(SeqCst) == LET_GO;
        let until = Instant::now() + Duration::from_secs(20);
        while !ended(self.pid, 40) {
            if Instant::now() > until {
                break;
            }
        }
        far(0.12);
        self.keep().map_err(|e| (format!("the old version could not be kept: {e}"), true))?;
        if let_go() {
            return Ok(false);
        }
        far(0.22);
        let (size, before) = about(self.exe);
        let began = SystemTime::now();
        // Without /R it does not open the app itself, and /D has to be the last and without quotes.
        let mut setup = Command::new(&self.setup).args(["/S", "/UPDATE"]).raw_arg(format!("/D={}", self.home().display())).spawn().map_err(|e| (format!("the installer could not be started: {e}"), true))?;
        let how = loop {
            if let Ok(Some(how)) = setup.try_wait() {
                break how;
            }
            if let_go() {
                let _ = setup.kill();
                let _ = setup.wait();
                return self.put_back().map(|_| false).map_err(|e| (format!("the old version could not be put back: {e}"), false));
            }
            let (now, when) = about(self.exe);
            if about(&self.home().join("uninstall.exe")).1.is_some_and(|t| t >= began) {
                far(0.85);
            } else if when != before {
                far(0.22 + 0.4 * (now as f64 / size.max(1) as f64).min(1.0));
            }
            std::thread::sleep(SOON);
        };
        let failed = |why: String| Err((why, self.put_back().is_ok()));
        // From here on it is too late to let go, unless somebody just did.
        if choice.compare_exchange(OPEN, PAST, SeqCst, SeqCst).is_err() {
            return self.put_back().map(|_| false).map_err(|e| (format!("the old version could not be put back: {e}"), false));
        }
        if !how.success() {
            return failed(format!("the installer stopped (code {})", how.code().unwrap_or(-1)));
        }
        // An installer that nobody sees skips what it cannot write, and says all went well.
        if version(self.exe).as_deref() != Some(self.version.as_str()) {
            return failed("Kyanite's files are in use, or can't be changed".into());
        }
        far(1.0);
        Ok(true)
    }
}

/// How big a file is and when it was last written.
fn about(file: &Path) -> (u64, Option<SystemTime>) {
    fs::metadata(file).map_or((0, None), |m| (m.len(), m.modified().ok()))
}

fn same(one: &Path, other: &Path) -> bool {
    about(one).0 == about(other).0 && matches!((fs::read(one), fs::read(other)), (Ok(a), Ok(b)) if a == b)
}

fn wide(text: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

/// The version a program says it is, as three numbers.
fn version(file: &Path) -> Option<String> {
    let name = wide(file);
    unsafe {
        let size = GetFileVersionInfoSizeW(name.as_ptr(), std::ptr::null_mut());
        // Of numbers, as what is in it is read as numbers.
        let mut all = vec![0u32; size as usize / 4 + 1];
        if size == 0 || GetFileVersionInfoW(name.as_ptr(), 0, size, all.as_mut_ptr() as _) == 0 {
            return None;
        }
        let (mut at, mut long) = (std::ptr::null_mut(), 0);
        if VerQueryValueW(all.as_ptr() as _, wide("\\").as_ptr(), &mut at, &mut long) == 0 || (long as usize) < size_of::<VS_FIXEDFILEINFO>() {
            return None;
        }
        let of = &*(at as *const VS_FIXEDFILEINFO);
        Some(format!("{}.{}.{}", of.dwFileVersionMS >> 16, of.dwFileVersionMS & 0xffff, of.dwFileVersionLS >> 16))
    }
}

/// Has Windows list the app with this version again, if it lists it at all.
fn listed_as(name: &str, version: &str) {
    let key = wide(format!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{name}"));
    let value = wide(version);
    unsafe {
        let mut open = std::ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, key.as_ptr(), 0, KEY_SET_VALUE, &mut open) == ERROR_SUCCESS {
            RegSetValueExW(open, wide("DisplayVersion").as_ptr(), 0, REG_SZ, value.as_ptr() as _, value.len() as u32 * 2);
            RegCloseKey(open);
        }
    }
}

/* ── Pictures of the screen ─ */

/// What is on the screen there, as RGBA.
fn picture(x: i32, y: i32, w: i32, h: i32) -> Vec<u8> {
    let mut out = vec![0u8; (w * h * 4) as usize];
    unsafe {
        let screen = GetDC(std::ptr::null_mut());
        let dc = CreateCompatibleDC(screen);
        let map = CreateCompatibleBitmap(screen, w, h);
        let before = SelectObject(dc, map as _);
        BitBlt(dc, 0, 0, w, h, screen, x, y, SRCCOPY | CAPTUREBLT);
        SelectObject(dc, before);
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER { biSize: 40, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..std::mem::zeroed() };
        GetDIBits(dc, map, 0, h as u32, out.as_mut_ptr() as _, &mut info, DIB_RGB_COLORS);
        DeleteObject(map as _);
        DeleteDC(dc);
        ReleaseDC(std::ptr::null_mut(), screen);
    }
    for p in out.chunks_exact_mut(4) {
        p.swap(0, 2);
        p[3] = 255;
    }
    out
}

/// The colour profile of the screen that point is on. Pages are drawn through it.
fn profile(x: i32, y: i32) -> Option<Vec<u8>> {
    unsafe {
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST), &mut info as *mut _ as _) == 0 {
            return None;
        }
        let dc = CreateDCW(info.szDevice.as_ptr(), std::ptr::null(), std::ptr::null(), std::ptr::null());
        let (mut name, mut long) = ([0u16; 520], 520u32);
        let found = windows_sys::Win32::UI::ColorSystem::GetICMProfileW(dc, &mut long, name.as_mut_ptr());
        DeleteDC(dc);
        if found == 0 {
            return None;
        }
        fs::read(String::from_utf16_lossy(&name[..name.iter().position(|c| *c == 0)?])).ok()
    }
}

/// A picture of the screen has gone through the screen's colours already. Marked as such, it is not
/// put through them twice.
fn png(rgba: &[u8], w: u32, h: u32, profile: Option<Vec<u8>>) -> Result<Vec<u8>, String> {
    let mut info = png::Info::with_size(w, h);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = png::BitDepth::Eight;
    info.icc_profile = profile.map(Into::into);
    let mut out = Vec::new();
    let mut encoder = png::Encoder::with_info(&mut out, info).map_err(text)?;
    encoder.set_compression(png::Compression::Fastest);
    encoder.write_header().and_then(|mut w| w.write_image_data(rgba)).map_err(text)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn work<'a>(exe: &'a Path, kept: PathBuf) -> Work<'a> {
        Work { exe, kept, setup: PathBuf::new(), version: String::new(), pid: 0, name: "Kyanite that is not there".into(), was: String::new() }
    }

    #[test]
    fn the_old_version_comes_back_whole() {
        let root = std::env::temp_dir().join(format!("kyanite-keep-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let home = root.join("app");
        fs::create_dir_all(home.join("runtime")).unwrap();
        fs::create_dir_all(home.join("speech")).unwrap();
        for (file, what) in [("kyanite.exe", "old"), ("uninstall.exe", "old"), ("runtime/a.dll", "old"), ("speech/big", "big")] {
            fs::write(home.join(file), what).unwrap();
        }
        let exe = home.join("kyanite.exe");
        let work = work(&exe, root.join("before"));
        work.keep().unwrap();
        assert!(!root.join("before/speech").exists());
        // The installer got half way.
        fs::write(&exe, "ne").unwrap();
        fs::remove_file(home.join("runtime/a.dll")).unwrap();
        // A second try must not keep that in place of the old one.
        work.keep().unwrap();
        work.put_back().unwrap();
        for file in ["kyanite.exe", "uninstall.exe", "runtime/a.dll"] {
            assert_eq!(fs::read_to_string(home.join(file)).unwrap(), "old");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_program_says_its_version() {
        let windows = PathBuf::from(std::env::var_os("SystemRoot").unwrap());
        assert!(version(&windows.join("System32/notepad.exe")).is_some_and(|v| v.split('.').count() == 3 && v != "0.0.0"));
        assert_eq!(version(&windows.join("win.ini")), None);
    }
}
