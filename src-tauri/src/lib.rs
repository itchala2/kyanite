//! Kyanite: an app for talking to models that run on this computer.
//!
//! Not to be confused with "the core", which is what the separate app Kyanite Prism
//! calls its own inner engine. The two share a design and nothing else.
//!
//! - `store`: settings and chats, kept as plain files in `~/.kyanite-core`
//! - `models`: which model files there are
//! - `engine`: starts and stops llama.cpp's server for one of them
//! - `setup`: gets the llama.cpp that fits this PC
//! - `fetch`: brings in a big file and checks it
//! - `hub`: finds models on Hugging Face
//! - `downloads`: brings those in
//! - `usage`: how much memory the loaded model takes
//! - `share`: lets other programs use the models, when switched on
//! - `skills`: folders that tell a model how to do a kind of job
//! - `work`: lets a model work in a folder, and undoes what it did
//! - `speech`: turns what is said into text
//! - `tools`: MCP servers, and using their tools
//! - `originals`: the files put in chats, whole
//! - `others`: engines somebody added themself
//! - `prism`: tells Kyanite Prism about the chats, while it is open
//! - `tray`: the system tray icon, for when the window is closed and the app is not
//! - `update`: looks for a newer Kyanite and puts it in place
//! - `handover`: gives way to the animation of an update, and opens out of it
//! - `updating`: that animation, in a program of its own that runs the installer
//! - `server`: the local endpoint the window talks to

use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use tauri::{window::{Color, Effect, EffectsBuilder}, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

mod downloads;
mod engine;
mod fetch;
mod handover;
mod hub;
mod keys;
mod originals;
mod others;
mod prism;
mod models;
mod server;
mod setup;
mod share;
mod skills;
pub mod speech;
mod store;
mod tools;
mod tray;
mod update;
mod updating;
mod usage;
mod work;

/// The room Windows takes for a shadow out of what the window shows: left, top, and both ways together.
struct Edge {
    left: i32,
    top: i32,
    wide: u32,
    high: u32,
    /// It is done once: a page loaded again asks again.
    done: AtomicBool,
}

/// Puts the window in the middle of the whole screen, the logo's place as it opens. Only on a
/// screen too small for that does it keep clear of the taskbar instead.
fn middle(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(screen) = window.current_monitor()?.or(window.primary_monitor()?) else { return window.center() };
    let (size, free) = (window.outer_size()?, screen.work_area());
    let along = |start: i32, whole: u32, own: u32, free_start: i32, free_size: u32| {
        let last = free_start + free_size as i32 - own as i32;
        (start + (whole as i32 - own as i32) / 2).min(last).max(free_start)
    };
    window.set_position(PhysicalPosition::new(
        along(screen.position().x, screen.size().width, size.width, free.position.x, free.size.width),
        along(screen.position().y, screen.size().height, size.height, free.position.y, free.size.height),
    ))
}

/// Measures that room while the window is still hidden, and puts the window in the middle of the screen.
fn settle(window: &WebviewWindow) -> tauri::Result<Edge> {
    let size = window.inner_size()?;
    window.set_shadow(true)?;
    let (inner, outer) = (window.inner_position()?, window.outer_position()?);
    let (within, whole) = (window.inner_size()?, window.outer_size()?);
    window.set_shadow(false)?;
    window.set_size(size)?;
    middle(window)?;
    Ok(Edge { left: inner.x - outer.x, top: inner.y - outer.y, wide: whole.width - within.width, high: whole.height - within.height, done: AtomicBool::new(false) })
}

/// Gives the window its frosted glass and its shadow, which it is made without so that it can
/// open from nothing. The window grows by the room the shadow takes just before it is taken,
/// so what it shows keeps its size and place.
#[tauri::command]
fn dress(window: WebviewWindow, edge: tauri::State<Edge>) -> tauri::Result<()> {
    if edge.done.swap(true, Relaxed) {
        return Ok(());
    }
    window.set_effects(EffectsBuilder::new().effect(Effect::Acrylic).color(Color(8, 24, 66, 64)).build())?;
    if window.is_maximized()? {
        return window.set_shadow(true);
    }
    let (size, place) = (window.inner_size()?, window.inner_position()?);
    // In this order nothing has to be drawn again in between, so no edge is seen bare.
    window.set_size(PhysicalSize::new(size.width + edge.wide, size.height + edge.high))?;
    window.set_shadow(true)?;
    window.set_position(PhysicalPosition::new(place.x - edge.left, place.y - edge.top))
}

/// The key to the local endpoint. Only pages of the app itself can ask for this.
#[tauri::command]
fn pass(key: tauri::State<Pass>) -> String {
    key.0.to_string()
}

struct Pass(std::sync::Arc<str>);

pub fn run() {
    let mut context = tauri::generate_context!();
    if std::env::args().nth(1).is_some_and(|flag| flag == handover::UPDATING) {
        return updating::run(context);
    }
    let arrival = handover::Arrival::find();
    let at = arrival.as_ref().map(|a| a.at);
    if let (Some(arrival), Some(window)) = (&arrival, context.config_mut().app.windows.first_mut()) {
        window.url = tauri::WebviewUrl::App(format!("index.html?arrived={}", arrival.since).into());
    }
    let state = server::State::new();
    let on_exit = state.clone();
    tauri::Builder::default()
        // First of all: opened a second time, the one already open comes forward, also from the system tray.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| tray::back(app.clone())))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Pass(state.pass.clone()))
        .manage(tray::Tray::new(state.engine.clone(), state.others.clone()))
        .invoke_handler(tauri::generate_handler![dress, pass, tray::keep, tray::away, tray::back, handover::prepare_animation, handover::drop_animation, handover::hand_over, handover::show_empty, handover::arrive, handover::here])
        .manage(handover::Helper::default())
        .setup(move |app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(tray::watch(handle.clone()));
            tauri::async_runtime::spawn(async move {
                state.ear.warm();
                tauri::async_runtime::spawn_blocking(|| originals::sweep(&[]));
                tauri::async_runtime::spawn(state.prism.clone().watch(state.tools.clone()));
                state.downloads.go_on();
                tauri::async_runtime::spawn(state.others.clone().mind());
                state.setup.renew(state.engine.clone());
                tauri::async_runtime::spawn(state.updates.clone().watch(handle));
                server::serve(state).await;
            });
            let window = app.get_webview_window("main").expect("the window is in tauri.conf.json");
            if let (Some(arrival), Some(at)) = (arrival, at) {
                // Onto the screen it was on, where the rest finds the middle.
                window.set_position(at)?;
                app.manage(arrival);
                handover::Arrival::mind(app.handle().clone());
            }
            handover::tidy(app.handle().clone());
            app.manage(settle(&window).unwrap_or(Edge { left: 0, top: 0, wide: 0, high: 0, done: AtomicBool::new(false) }));
            // The page shows its window itself, once it has something to show. Should it never manage to, better a broken window than none.
            let app = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(8));
                if let Some(window) = app.get_webview_window("main").filter(|w| !w.is_visible().unwrap_or(false) && !app.state::<tray::Tray>().is_away()) {
                    let _ = window.show();
                }
            });
            Ok(())
        })
        .build(context)
        .expect("Kyanite could not open its window")
        .run(move |app, event| {
            // The app is its main window: chats in windows of their own go with it.
            if let tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } = &event {
                if label == "main" {
                    app.exit(0);
                }
            }
            if let tauri::RunEvent::Exit = event {
                on_exit.engine.stop();
                on_exit.bench.end();
                let bye = async { tokio::time::timeout(std::time::Duration::from_secs(1), on_exit.prism.all_ended()).await };
                let _ = tauri::async_runtime::block_on(bye);
                on_exit.updates.put_in_place(app);
            }
        });
}
