// Optional background mode: closing the window hides the app to the system tray (so the match bot
// it runs keeps going), and it can start with Windows straight into the tray. Off by default.
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

const TRAY_ID: &str = "main";
/// The command-line flag the Windows startup entry passes: start hidden in the tray.
pub const BACKGROUND_FLAG: &str = "--background";
#[cfg(windows)]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_VALUE: &str = "CS2 2D Viewer";

#[derive(Serialize, Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// Closing the window keeps the app running in the tray.
    pub keep_in_tray: bool,
    /// Start with Windows, in the tray.
    pub start_with_windows: bool,
}

#[tauri::command]
pub fn get_prefs(app: AppHandle) -> Prefs {
    load(&app)
}

#[tauri::command]
pub fn set_prefs(app: AppHandle, prefs: Prefs) -> Result<Prefs, String> {
    // Starting with Windows only makes sense in the tray.
    let prefs = Prefs { keep_in_tray: prefs.keep_in_tray || prefs.start_with_windows, ..prefs };
    set_startup(prefs.start_with_windows)?;
    let path = file(&app)?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(&path, serde_json::to_string_pretty(&prefs).unwrap()).map_err(|e| format!("Couldn't save the setting: {e}"))?;
    apply(&app, prefs);
    Ok(prefs)
}

pub fn load(app: &AppHandle) -> Prefs {
    file(app).ok().and_then(|p| std::fs::read_to_string(p).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Shows or removes the tray icon to match the settings.
pub fn apply(app: &AppHandle, prefs: Prefs) {
    if !prefs.keep_in_tray {
        let _ = app.remove_tray_by_id(TRAY_ID);
        return;
    }
    if app.tray_by_id(TRAY_ID).is_some() {
        return;
    }
    let build = || -> tauri::Result<()> {
        let open = MenuItem::with_id(app, "open", "Open CS2 2D Viewer", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "Quit (stops the match bot)", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &quit])?;
        let mut tray = TrayIconBuilder::with_id(TRAY_ID)
            .tooltip("CS2 2D Viewer")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, e| match e.id().as_ref() {
                "open" => show_main(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, e| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                    show_main(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() {
            tray = tray.icon(icon.clone());
        }
        tray.build(app)?;
        Ok(())
    };
    if let Err(e) = build() {
        eprintln!("Couldn't create the tray icon: {e}");
    }
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        #[cfg(windows)]
        crate::update::check(app);
    }
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map(|d| d.join("prefs.json")).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn set_startup(on: bool) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    let key = winreg::RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE)
        .map_err(|e| format!("Couldn't change the Windows startup list: {e}"))?;
    if on {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        key.set_value(RUN_VALUE, &format!("\"{}\" {BACKGROUND_FLAG}", exe.display())).map_err(|e| format!("Couldn't add the app to Windows startup: {e}"))
    } else {
        match key.delete_value(RUN_VALUE) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Couldn't remove the app from Windows startup: {e}")),
            _ => Ok(()),
        }
    }
}

#[cfg(not(windows))]
fn set_startup(_on: bool) -> Result<(), String> {
    Ok(())
}
