//! The system tray icon, for when Kyanite goes on without its window.

use crate::{engine::{Engine, Stage}, models, others::Others};
use std::{path::Path, sync::{atomic::{AtomicBool, Ordering::SeqCst}, Arc}, time::Duration};
use tauri::{image::Image, menu::{Menu, MenuItem}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent}, AppHandle, Emitter, Manager};

const ID: &str = "kyanite";

pub struct Tray {
    engine: Arc<Engine>,
    others: Arc<Others>,
    /// The setting: closing the window leaves the app running.
    keep: AtomicBool,
    /// The window is closed and the app is not.
    away: AtomicBool,
}

impl Tray {
    pub fn new(engine: Arc<Engine>, others: Arc<Others>) -> Self {
        Tray { engine, others, keep: false.into(), away: false.into() }
    }

    pub fn is_away(&self) -> bool {
        self.away.load(SeqCst)
    }
}

/// What the window says the setting is.
#[tauri::command]
pub fn keep(app: AppHandle, on: bool) {
    app.state::<Tray>().keep.store(on, SeqCst);
    draw(&app);
}

/// Puts the window away. The icon comes first, so there is always a way back.
#[tauri::command]
pub fn away(app: AppHandle) -> Result<(), String> {
    let tray = app.state::<Tray>();
    tray.away.store(true, SeqCst);
    let gone = show(&app).and_then(|_| app.get_webview_window("main").map_or(Ok(()), |w| w.hide()));
    if gone.is_err() {
        tray.away.store(false, SeqCst);
    }
    gone.map_err(|e| e.to_string())
}

/// Brings the window back, from wherever it is.
#[tauri::command]
pub fn back(app: AppHandle) {
    app.state::<Tray>().away.store(false, SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = app.emit_to("main", "back", ());
        crate::handover::cloak(&window, false);
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    draw(&app);
}

/// Asks the window to close for good: it has things to save. If it does not manage to, the app ends without it.
fn quit(app: &AppHandle) {
    let _ = app.emit_to("main", "quit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        app.exit(0);
    });
}

/// Keeps the icon in step with the engines.
pub async fn watch(app: AppHandle) {
    let (mut news, mut other) = (app.state::<Tray>().engine.watch(), app.state::<Tray>().others.watch());
    while tokio::select! { a = news.changed() => a.is_ok(), b = other.changed() => b.is_ok() } {
        let on = app.clone();
        let _ = app.run_on_main_thread(move || draw(&on));
    }
}

fn draw(app: &AppHandle) {
    if let Err(e) = show(app) {
        eprintln!("Kyanite: the system tray icon: {e}");
    }
}

fn show(app: &AppHandle) -> tauri::Result<()> {
    let tray = app.state::<Tray>();
    if !tray.keep.load(SeqCst) && !tray.is_away() {
        app.remove_tray_by_id(ID);
        return Ok(());
    }
    let now = tray.engine.status();
    let name = now.model.as_deref().map(named).unwrap_or_default();
    let (loaded, says) = match now.stage {
        Stage::Ready => (true, format!("Kyanite · {name} is loaded")),
        Stage::Loading => (true, format!("Kyanite · {name} is loading")),
        // An engine somebody added.
        Stage::Idle | Stage::Failed => match tray.others.name() {
            Some(name) => (true, format!("Kyanite · {name} is running")),
            None => (false, "Kyanite · no model loaded".into()),
        },
    };
    let menu = Menu::with_items(app, &[
        &MenuItem::with_id(app, "open", "Open Kyanite", true, None::<&str>)?,
        &MenuItem::with_id(app, "free", "Free the graphics card", loaded, None::<&str>)?,
        &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
    ])?;
    let icon = app.default_window_icon().map(|i| if loaded { dotted(i) } else { i.clone().to_owned() });
    if let Some(there) = app.tray_by_id(ID) {
        there.set_menu(Some(menu))?;
        there.set_tooltip(Some(says))?;
        return there.set_icon(icon);
    }
    let mut new = TrayIconBuilder::with_id(ID)
        .menu(&menu)
        .tooltip(says)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => back(app.clone()),
            "free" => {
                app.state::<Tray>().engine.stop();
                app.state::<Tray>().others.stop();
            }
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                back(tray.app_handle().clone());
            }
        });
    if let Some(icon) = icon {
        new = new.icon(icon);
    }
    new.build(app)?;
    Ok(())
}

/// A model's name out of where its file is, short enough for the little label Windows shows.
fn named(id: &str) -> String {
    let stem = Path::new(id).file_stem().unwrap_or_default().to_string_lossy().into_owned();
    models::part(&stem).map_or(stem.as_str(), |(name, ..)| name).chars().take(80).collect()
}

/// The same picture with a green dot in its corner: a model is in memory.
fn dotted(icon: &Image) -> Image<'static> {
    let (wide, high) = (icon.width(), icon.height());
    let mut dots = icon.rgba().to_vec();
    let size = wide.min(high) as f32;
    let radius = size * 0.22;
    let (x, y) = (wide as f32 - radius - 0.5, high as f32 - radius - 0.5);
    for (n, dot) in dots.chunks_exact_mut(4).enumerate() {
        let (at, down) = ((n as u32 % wide) as f32 + 0.5, (n as u32 / wide) as f32 + 0.5);
        let over = (radius - ((at - x).powi(2) + (down - y).powi(2)).sqrt() + 0.5).clamp(0.0, 1.0);
        for (part, green) in dot.iter_mut().zip([74.0, 222.0, 128.0, 255.0]) {
            *part = (*part as f32 * (1.0 - over) + green * over) as u8;
        }
    }
    Image::new_owned(dots, wide, high)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_loaded_model_is_named_and_dotted() {
        assert_eq!(named(r"D:\models\Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf"), "Qwen4-35B-A3B-UD-Q4_K_XL");
        assert_eq!(named("gemma-4-E2B-it-Q4_K_M.gguf"), "gemma-4-E2B-it-Q4_K_M");
        let icon = dotted(&Image::new_owned(vec![0; 32 * 32 * 4], 32, 32));
        let at = |x: usize, y: usize| icon.rgba()[(y * 32 + x) * 4..][..4].to_vec();
        assert_eq!(at(24, 24), [74, 222, 128, 255]);
        assert_eq!(at(3, 3), [0; 4]);
    }
}
