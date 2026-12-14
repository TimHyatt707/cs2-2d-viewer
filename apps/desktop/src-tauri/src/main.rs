// Desktop shell for the CS2 2D viewer. The UI is the website (apps/web); this adds what a browser
// can't do: find the CS2 replay folders in every Steam library, list and read demos from them,
// and watch them so freshly downloaded demos show up on their own. It can also set up and run the
// match bot (match-bot/): inside the app (embedded_bot, no Docker), or as an always-on Docker
// service (bot_setup). It can keep running in the tray when its window is closed (tray).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bot_setup;
mod demos;
mod history;
mod embedded_bot;
mod steam;
mod tray;
mod watch;
#[cfg(windows)]
mod update;

use tauri::{Manager, RunEvent, WindowEvent};

fn main() {
    let app = tauri::Builder::default()
        // A second launch (say from the Start menu while the app sits in the tray) shows this one
        // instead, so there's never a second copy running the bot.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .manage(watch::WatchState::default())
        .manage(embedded_bot::EmbeddedBot::default())
        .setup(|app| {
            let handle = app.handle();
            tray::apply(handle, tray::load(handle));
            // The window starts hidden; show it unless Windows started us into the tray.
            let background = std::env::args().any(|a| a == tray::BACKGROUND_FLAG) && tray::load(handle).keep_in_tray;
            if !background {
                tray::show_main(handle);
            }
            embedded_bot::start_if_configured(handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if tray::load(window.app_handle()).keep_in_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            history::steam_history,
            steam::demo_folders,
            demos::list_demos,
            demos::read_demo,
            watch::watch_folders,
            bot_setup::bot_setup_status,
            bot_setup::bot_install,
            bot_setup::bot_start,
            bot_setup::bot_stop,
            bot_setup::docker_install,
            bot_setup::docker_start,
            bot_setup::open_link,
            bot_setup::bot_uninstall,
            embedded_bot::embedded_bot_status,
            embedded_bot::embedded_bot_setup,
            embedded_bot::embedded_bot_start,
            embedded_bot::embedded_bot_stop,
            embedded_bot::embedded_bot_remove,
            tray::get_prefs,
            tray::set_prefs,
        ])
        .build(tauri::generate_context!())
        .expect("error while starting the CS2 2D viewer");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            // Let the bot log off Steam cleanly.
            app.state::<embedded_bot::EmbeddedBot>().stop();
        }
    });
}
