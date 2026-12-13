// Runs the match bot inside the app, with no Docker: the installer carries Node's runtime and the
// bot (resources/embedded-bot, staged by scripts/prepare-embedded-bot.mjs). The bot runs while the
// app runs (in the window or the tray), listens on 127.0.0.1 only, and quits when the app closes
// its stdin, which also happens if the app crashes.
//
// Its settings, Steam login and match list live in <app data>/embedded-bot; demos go to the folder
// the user picked.
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const LOG_EVENT: &str = "embedded-bot-log";
const PREFERRED_PORT: u16 = 8731;
const LOG_LINES: usize = 200;

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
struct Settings {
    api_key: String,
    demos_folder: String,
    token: String,
}

struct Running {
    child: Child,
    /// Dropping this closes the bot's stdin, which tells it to quit.
    stdin: Option<ChildStdin>,
    port: u16,
}

#[derive(Default)]
pub struct EmbeddedBot {
    running: Mutex<Option<Running>>,
    log: Arc<Mutex<VecDeque<String>>>,
    /// How the last run ended, if it ended by itself.
    exit: Mutex<Option<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedStatus {
    /// This build carries the bot (a dev build may not).
    available: bool,
    configured: bool,
    running: bool,
    url: Option<String>,
    token: Option<String>,
    demos_folder: Option<String>,
    has_api_key: bool,
    default_demos_folder: String,
    /// Why the bot stopped, when it stopped on its own.
    exit: Option<String>,
    log: Vec<String>,
}

#[tauri::command]
pub fn embedded_bot_status(app: AppHandle, bot: State<'_, EmbeddedBot>) -> Result<EmbeddedStatus, String> {
    let settings = load_settings(&app)?;
    let port = bot.port_if_running();
    Ok(EmbeddedStatus {
        available: node_exe(&app).is_some(),
        configured: settings.is_some(),
        running: port.is_some(),
        url: port.map(|p| format!("http://127.0.0.1:{p}")),
        token: settings.as_ref().map(|s| s.token.clone()),
        demos_folder: settings.as_ref().map(|s| s.demos_folder.clone()),
        has_api_key: settings.as_ref().is_some_and(|s| !s.api_key.is_empty()),
        default_demos_folder: default_demos_folder(&app),
        exit: bot.exit.lock().unwrap().clone(),
        log: bot.log.lock().unwrap().iter().cloned().collect(),
    })
}

/// Saves the bot's settings (empty values keep the current ones) and (re)starts it.
#[tauri::command]
pub async fn embedded_bot_setup(app: AppHandle, api_key: Option<String>, demos_folder: Option<String>) -> Result<(), String> {
    let mut s = load_settings(&app)?.unwrap_or_default();
    if let Some(k) = api_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        if k.len() != 32 || !k.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("That doesn't look like a Steam Web API key (32 letters and digits).".into());
        }
        s.api_key = k;
    }
    if let Some(f) = demos_folder.map(|f| f.trim().to_string()).filter(|f| !f.is_empty()) {
        s.demos_folder = f;
    }
    if s.demos_folder.is_empty() {
        s.demos_folder = default_demos_folder(&app);
    }
    if s.api_key.is_empty() {
        return Err("Enter the Steam Web API key.".into());
    }
    if s.token.is_empty() {
        s.token = crate::bot_setup::new_token()?;
    }
    std::fs::create_dir_all(&s.demos_folder).map_err(|e| format!("Couldn't create {}: {e}", s.demos_folder))?;
    save_settings(&app, &s)?;
    tauri::async_runtime::spawn_blocking(move || {
        let bot = app.state::<EmbeddedBot>();
        bot.stop();
        bot.start(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn embedded_bot_start(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<EmbeddedBot>().start(&app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn embedded_bot_stop(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<EmbeddedBot>().stop()).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Stops the bot and deletes its settings, Steam login and match list. Demos are kept.
#[tauri::command]
pub async fn embedded_bot_remove(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<EmbeddedBot>().stop();
        let dir = home(&app)?;
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| format!("Couldn't delete {}: {e}", dir.display()))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// At app start: run the bot if it has been set up.
pub fn start_if_configured(app: &AppHandle) {
    if matches!(load_settings(app), Ok(Some(_))) {
        let app = app.clone();
        std::thread::spawn(move || {
            if let Err(e) = app.state::<EmbeddedBot>().start(&app) {
                app.state::<EmbeddedBot>().note(&format!("Couldn't start the bot: {e}"));
            }
        });
    }
}

impl EmbeddedBot {
    fn port_if_running(&self) -> Option<u16> {
        let mut running = self.running.lock().unwrap();
        let r = running.as_mut()?;
        match r.child.try_wait() {
            Ok(None) => Some(r.port),
            _ => {
                *running = None;
                None
            }
        }
    }

    fn note(&self, line: &str) {
        push(&self.log, line.to_string());
    }

    fn start(&self, app: &AppHandle) -> Result<(), String> {
        if self.port_if_running().is_some() {
            return Ok(());
        }
        let s = load_settings(app)?.ok_or("The bot isn't set up yet.")?;
        let node = node_exe(app).ok_or("This build of the app doesn't include the bot.")?;
        let bot_dir = node.parent().unwrap().to_path_buf();
        let data = home(app)?.join("data");
        std::fs::create_dir_all(&data).map_err(|e| format!("Couldn't create {}: {e}", data.display()))?;
        let port = free_port();
        *self.exit.lock().unwrap() = None;
        self.note(&format!("Starting the bot on port {port}."));

        let mut cmd = Command::new(&node);
        cmd.current_dir(&bot_dir)
            .args(["src/main.ts", "run"])
            .env("STEAM_API_KEY", &s.api_key)
            .env("BOT_TOKEN", &s.token)
            .env("DATA_DIR", &data)
            .env("DEMOS_DIR", &s.demos_folder)
            .env("STATUS_PORT", port.to_string())
            .env("LISTEN_HOST", "127.0.0.1")
            .env("EXIT_WITH_STDIN", "1")
            .env_remove("NODE_OPTIONS")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn().map_err(|e| format!("Couldn't start the bot: {e}"))?;
        for out in [child.stdout.take().map(|o| Box::new(o) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|e| Box::new(e) as _)]
            .into_iter()
            .flatten()
        {
            let log = self.log.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(out).lines().map_while(Result::ok) {
                    let _ = app.emit(LOG_EVENT, &line);
                    push(&log, line);
                }
            });
        }
        let stdin = child.stdin.take();
        *self.running.lock().unwrap() = Some(Running { child, stdin, port });

        // Wait until its API answers (or it exits), so the app can connect right away.
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(20) {
            if std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(300)).is_ok() {
                return Ok(());
            }
            let mut running = self.running.lock().unwrap();
            if let Some(r) = running.as_mut() {
                if let Ok(Some(status)) = r.child.try_wait() {
                    *running = None;
                    drop(running);
                    std::thread::sleep(Duration::from_millis(200)); // let the log threads catch its last words
                    let why = format!("The bot stopped right away ({status}). {}", self.last_error());
                    *self.exit.lock().unwrap() = Some(why.trim().to_string());
                    return Err(why.trim().to_string());
                }
            }
            drop(running);
            std::thread::sleep(Duration::from_millis(250));
        }
        Ok(()) // still starting; the panel keeps checking
    }

    /// Asks the bot to quit (closes its stdin), and ends it if it hasn't after a few seconds.
    pub fn stop(&self) {
        let Some(mut r) = self.running.lock().unwrap().take() else { return };
        r.stdin.take();
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(4) {
            if matches!(r.child.try_wait(), Ok(Some(_))) {
                self.note("The bot stopped.");
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = r.child.kill();
        let _ = r.child.wait();
        self.note("The bot was ended.");
    }

    fn last_error(&self) -> String {
        let log = self.log.lock().unwrap();
        log.iter()
            .rev()
            .find(|l| l.contains("Error") || l.contains("error") || l.contains("isn't") || l.contains("Couldn't"))
            .cloned()
            .unwrap_or_default()
    }
}

fn push(log: &Mutex<VecDeque<String>>, line: String) {
    let mut log = log.lock().unwrap();
    if log.len() >= LOG_LINES {
        log.pop_front();
    }
    log.push_back(line);
}

/// 8731 if it's free (8730 is the Docker bot's), else any free port.
fn free_port() -> u16 {
    if TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).is_ok() {
        return PREFERRED_PORT;
    }
    TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map(|a| a.port()).unwrap_or(PREFERRED_PORT)
}

fn node_exe(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().resource_dir().ok()?.join("embedded-bot");
    let exe = dir.join("node.exe");
    (exe.is_file() && dir.join("src").join("main.ts").is_file()).then_some(exe)
}

fn home(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map(|d| d.join("embedded-bot")).map_err(|e| e.to_string())
}

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(home(app)?.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Result<Option<Settings>, String> {
    read_settings(&settings_file(app)?)
}

fn read_settings(path: &Path) -> Result<Option<Settings>, String> {
    match std::fs::read_to_string(path) {
        // Tolerate a byte-order mark, in case someone edited the file in Notepad or PowerShell.
        Ok(text) => serde_json::from_str(text.trim_start_matches('\u{feff}')).map(Some).map_err(|e| format!("The bot's settings file is damaged ({e}).")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read the bot's settings: {e}")),
    }
}

fn save_settings(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let path = settings_file(app)?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(&path, serde_json::to_string_pretty(s).unwrap()).map_err(|e| format!("Couldn't save the bot's settings: {e}"))
}

fn default_demos_folder(app: &AppHandle) -> String {
    app.path()
        .document_dir()
        .map(|d| d.join("CS2 Match Demos").to_string_lossy().into_owned())
        .unwrap_or_else(|_| "CS2 Match Demos".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip_and_missing_file() {
        let dir = std::env::temp_dir().join(format!("cs2v-embedded-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        assert!(read_settings(&path).unwrap().is_none());
        let s = Settings { api_key: "k".into(), demos_folder: "d".into(), token: "t".into() };
        std::fs::write(&path, serde_json::to_string(&s).unwrap()).unwrap();
        let back = read_settings(&path).unwrap().unwrap();
        assert_eq!((back.api_key, back.demos_folder, back.token), ("k".into(), "d".into(), "t".into()));
        std::fs::write(&path, format!("\u{feff}{}", serde_json::to_string(&s).unwrap())).unwrap();
        assert!(read_settings(&path).unwrap().is_some());
        std::fs::write(&path, "{oops").unwrap();
        assert!(read_settings(&path).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn picks_a_usable_port() {
        let p = free_port();
        assert!(p > 0);
    }
}
