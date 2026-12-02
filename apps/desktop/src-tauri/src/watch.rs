//! Watches the demo folders and tells the web view when demos appear, grow or go away.
//! Events are debounced, so a demo that is still downloading triggers one refresh per pause.

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::Path;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct WatchState(Mutex<Option<RecommendedWatcher>>);

/// Replaces the current watch with one on these folders and their `replays` subfolders.
/// The web view calls it again after each refresh, so a `replays` folder created later is picked up.
#[tauri::command]
pub fn watch_folders(app: AppHandle, state: State<WatchState>, folders: Vec<String>) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<()>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(ev) = res else { return };
        if matches!(ev.kind, EventKind::Access(_)) {
            return;
        }
        let relevant = ev.paths.iter().any(|p| {
            let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            crate::demos::is_demo_name(&name) || name.eq_ignore_ascii_case("replays")
        });
        if relevant {
            let _ = tx.send(());
        }
    })
    .map_err(|e| e.to_string())?;

    for folder in &folders {
        let dir = Path::new(folder);
        for d in [dir.to_path_buf(), dir.join("replays")] {
            if d.is_dir() {
                let _ = watcher.watch(&d, RecursiveMode::NonRecursive);
            }
        }
    }

    // Dropping the old watcher closes its channel, which ends its debounce thread.
    *state.0.lock().unwrap() = Some(watcher);

    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            loop {
                match rx.recv_timeout(Duration::from_millis(1500)) {
                    Ok(()) => continue,
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            let _ = app.emit("demos-changed", ());
        }
    });
    Ok(())
}
