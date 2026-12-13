// Desktop shell for the CS2 2D viewer. The UI is the website (apps/web); this adds what a browser
// can't do: find the CS2 replay folders in every Steam library, list and read demos from them,
// and watch them so freshly downloaded demos show up on their own. It can also set up and run the
// match bot (match-bot/) in Docker, so it needs no install script.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bot_setup;
mod demos;
mod steam;
mod watch;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(watch::WatchState::default())
        .invoke_handler(tauri::generate_handler![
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running the CS2 2D viewer");
}
