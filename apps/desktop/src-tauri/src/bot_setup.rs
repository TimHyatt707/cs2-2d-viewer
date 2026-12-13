//! Sets up and runs the match bot (match-bot/ in the repo) on this computer, so nobody needs the
//! install scripts or a terminal. The bot's source ships inside the app; this writes it to the
//! app's data folder, writes its .env, and runs `docker compose` there. The bot itself needs
//! Docker Desktop; this can check for it, install it with winget, and start it.
//!
//! Only the bot's code and Docker files are embedded: never its .env, data/ or node_modules.

use include_dir::{include_dir, Dir};
use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter, Manager};

static BOT_SRC: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../../../match-bot/src");
const BOT_FILES: &[(&str, &str)] = &[
    ("Dockerfile", include_str!("../../../../match-bot/Dockerfile")),
    ("docker-compose.yml", include_str!("../../../../match-bot/docker-compose.yml")),
    ("package.json", include_str!("../../../../match-bot/package.json")),
    ("package-lock.json", include_str!("../../../../match-bot/package-lock.json")),
    (".dockerignore", include_str!("../../../../match-bot/.dockerignore")),
];

/// Compose project name for the bot this app runs (the container is always `cs2v-match-bot`).
const PROJECT: &str = "cs2v-match-bot";
const CONTAINER: &str = "cs2v-match-bot";
const VERSION_FILE: &str = ".bundle-version";
const LOG_EVENT: &str = "bot-setup-log";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSetupStatus {
    docker_installed: bool,
    docker_running: bool,
    /// Where this app keeps its bot.
    dir: String,
    /// This app has set up a bot (its folder has a .env).
    installed: bool,
    /// The installed bot is the version that ships with this app.
    up_to_date: bool,
    /// The bot container's state ("running", "exited", ...) when it exists.
    container: Option<String>,
    /// Address and token of this app's bot, so the app can connect on its own.
    address: Option<String>,
    token: Option<String>,
    /// A match bot container set up some other way (the repo's install script): its folder,
    /// address and token, so the app can connect to it instead of setting up a second one.
    other_dir: Option<String>,
    other_address: Option<String>,
    other_token: Option<String>,
    default_demos_folder: String,
}

#[tauri::command]
pub fn bot_setup_status(app: AppHandle) -> Result<BotSetupStatus, String> {
    let dir = bot_dir(&app)?;
    let docker = docker_exe();
    let docker_running = docker.as_ref().is_some_and(|d| quiet(d).args(["info", "--format", "{{.ServerVersion}}"]).status().is_ok_and(|s| s.success()));
    let env = read_env(&dir.join(".env"));
    let installed = !env.is_empty();
    let installed_version = std::fs::read_to_string(dir.join(VERSION_FILE)).unwrap_or_default();

    let mut container = None;
    let (mut other_dir, mut other_address, mut other_token) = (None, None, None);
    if let (Some(d), true) = (&docker, docker_running) {
        let out = quiet(d)
            .args(["ps", "-a", "--filter", &format!("name=^/{CONTAINER}$"), "--format", "{{.State}}|{{.Label \"com.docker.compose.project.working_dir\"}}"])
            .output();
        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some((state, wd)) = text.lines().next().and_then(|l| l.split_once('|')) {
                if same_dir(Path::new(wd.trim()), &dir) {
                    container = Some(state.trim().to_string());
                } else if !wd.trim().is_empty() {
                    let other = PathBuf::from(wd.trim());
                    let oenv = read_env(&other.join(".env"));
                    other_address = Some(address_of(&oenv));
                    other_token = env_get(&oenv, "BOT_TOKEN");
                    other_dir = Some(other.to_string_lossy().to_string());
                }
            }
        }
    }

    Ok(BotSetupStatus {
        docker_installed: docker.is_some(),
        docker_running,
        dir: dir.to_string_lossy().to_string(),
        installed,
        up_to_date: installed && installed_version.trim() == bundle_version(),
        container,
        address: installed.then(|| address_of(&env)),
        token: env_get(&env, "BOT_TOKEN"),
        other_dir,
        other_address,
        other_token,
        default_demos_folder: app
            .path()
            .document_dir()
            .map(|d| d.join("CS2 Match Demos").to_string_lossy().to_string())
            .unwrap_or_default(),
    })
}

/// Writes the bot and its settings, then builds and starts it (`docker compose up -d --build`).
/// Also updates an existing bot: settings left empty keep their current values. Build output is
/// sent to the web view as `bot-setup-log` events.
#[tauri::command]
pub async fn bot_install(app: AppHandle, api_key: Option<String>, demos_folder: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || install(&app, api_key, demos_folder))
        .await
        .map_err(|e| e.to_string())?
}

fn install(app: &AppHandle, api_key: Option<String>, demos_folder: Option<String>) -> Result<(), String> {
    let docker = docker_exe().ok_or("Docker Desktop isn't installed.")?;
    let dir = bot_dir(app)?;
    log(app, &format!("Writing the bot to {}", dir.display()));
    write_bot_files(&dir)?;

    // Settings: keep what's there, fill in what's new or missing.
    let env_path = dir.join(".env");
    let mut env = read_env(&env_path);
    if let Some(k) = api_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        if !(k.len() == 32 && k.chars().all(|c| c.is_ascii_hexdigit())) {
            return Err("That doesn't look like a Steam Web API key (32 letters and digits, 0-9 and A-F).".into());
        }
        env_set(&mut env, "STEAM_API_KEY", &k);
    }
    if env_get(&env, "STEAM_API_KEY").is_none() {
        return Err("Enter a Steam Web API key.".into());
    }
    if let Some(f) = demos_folder.map(|f| f.trim().to_string()).filter(|f| !f.is_empty()) {
        env_set(&mut env, "DEMOS_FOLDER", &f);
    }
    let defaults = [("POLL_MINUTES", "10".to_string()), ("STATUS_PORT", "8730".to_string()), ("BIND_ADDRESS", "127.0.0.1".to_string())];
    for (k, v) in defaults {
        if env_get(&env, k).is_none() {
            env_set(&mut env, k, &v);
        }
    }
    if env_get(&env, "DEMOS_FOLDER").is_none() {
        let d = app.path().document_dir().map_err(|e| e.to_string())?.join("CS2 Match Demos");
        env_set(&mut env, "DEMOS_FOLDER", &d.to_string_lossy());
    }
    if env_get(&env, "BOT_TOKEN").is_none() {
        env_set(&mut env, "BOT_TOKEN", &new_token()?);
    }
    write_env(&env_path, &env)?;
    let demos = PathBuf::from(env_get(&env, "DEMOS_FOLDER").unwrap_or_default());
    for d in [dir.join("data"), demos.clone()] {
        std::fs::create_dir_all(&d).map_err(|e| format!("Couldn't create {}: {e}", d.display()))?;
    }

    log(app, "Building and starting the bot. The first time takes a minute or two.");
    run_logged(app, quiet(&docker).current_dir(&dir).args(["compose", "-p", PROJECT, "up", "-d", "--build"]))?;
    std::fs::write(dir.join(VERSION_FILE), bundle_version()).map_err(|e| e.to_string())?;
    log(app, "The bot is running.");
    Ok(())
}

/// Starts this app's bot without rebuilding it (after Docker restarts, or after `bot_stop`).
#[tauri::command]
pub async fn bot_start(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let docker = docker_exe().ok_or("Docker Desktop isn't installed.")?;
        let dir = bot_dir(&app)?;
        run_logged(&app, quiet(&docker).current_dir(&dir).args(["compose", "-p", PROJECT, "up", "-d"]))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stops this app's bot. It stays stopped until started again, even across Docker restarts.
#[tauri::command]
pub async fn bot_stop(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let docker = docker_exe().ok_or("Docker Desktop isn't installed.")?;
        let dir = bot_dir(&app)?;
        run_logged(&app, quiet(&docker).current_dir(&dir).args(["compose", "-p", PROJECT, "stop"]))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Removes this app's bot: stops it, deletes its container and image, and deletes its folder
/// (code, .env with the API key and token, data/ with its Steam login and match list). The demos
/// folder is kept. Docker Desktop stays installed.
#[tauri::command]
pub async fn bot_uninstall(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = bot_dir(&app)?;
        if let Some(docker) = docker_exe() {
            if dir.join("docker-compose.yml").is_file() {
                log(&app, "Stopping the bot and removing its container and image.");
                run_logged(&app, quiet(&docker).current_dir(&dir).args(["compose", "-p", PROJECT, "down", "--rmi", "all"]))?;
            }
        } else if dir.join(".env").is_file() {
            return Err("Docker Desktop isn't installed or can't be found, so the bot's container can't be removed.".into());
        }
        if dir.exists() {
            log(&app, &format!("Deleting {}", dir.display()));
            std::fs::remove_dir_all(&dir).map_err(|e| format!("Couldn't delete {}: {e}", dir.display()))?;
        }
        log(&app, "The bot is removed. Your demos are still in their folder.");
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Installs Docker Desktop with winget. Windows asks for permission; a restart may follow.
#[tauri::command]
pub async fn docker_install(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        log(&app, "Installing Docker Desktop with winget. Windows will ask for permission.");
        run_logged(
            &app,
            quiet(Path::new("winget")).args([
                "install",
                "-e",
                "--id",
                "Docker.DockerDesktop",
                "--accept-package-agreements",
                "--accept-source-agreements",
                "--disable-interactivity",
            ]),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens Docker Desktop, which starts its engine.
#[tauri::command]
pub fn docker_start() -> Result<(), String> {
    let exe = docker_desktop_exe().ok_or("Couldn't find Docker Desktop. Start it from the Start menu.")?;
    Command::new(exe).spawn().map(|_| ()).map_err(|e| format!("Couldn't start Docker Desktop: {e}"))
}

/// Pages the setup screen links to. Only these open, so the web view can't launch anything else.
const LINKS: &[&str] = &[
    "https://www.docker.com/products/docker-desktop/",
    "https://docs.docker.com/desktop/setup/install/windows-install/",
    "https://steamcommunity.com/dev/apikey",
];

/// Opens one of the setup screen's help pages in the default browser.
#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    if !LINKS.contains(&url.as_str()) {
        return Err("That link isn't one the app opens.".into());
    }
    // explorer.exe hands an https URL to the default browser.
    Command::new("explorer.exe").arg(&url).spawn().map(|_| ()).map_err(|e| format!("Couldn't open {url}: {e}"))
}

// --- helpers ---

/// Writes the embedded bot into `dir`, replacing its code; .env, data/ and the rest are left alone.
fn write_bot_files(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    for (name, text) in BOT_FILES {
        std::fs::write(dir.join(name), text).map_err(|e| format!("Couldn't write {name}: {e}"))?;
    }
    // Replace src/ entirely, so files removed from the bot don't linger. extract() needs the
    // folder to exist.
    let src = dir.join("src");
    let _ = std::fs::remove_dir_all(&src);
    std::fs::create_dir_all(&src).map_err(|e| format!("Couldn't create {}: {e}", src.display()))?;
    BOT_SRC.extract(&src).map_err(|e| format!("Couldn't write the bot's code to {}: {e}", src.display()))
}

fn bot_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map(|d| d.join("match-bot")).map_err(|e| e.to_string())
}

/// Identifies the embedded bot, to tell whether the installed one is older.
fn bundle_version() -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325; // FNV-1a
    let mut eat = |bytes: &[u8]| {
        for b in bytes {
            h ^= *b as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    };
    for (name, text) in BOT_FILES {
        eat(name.as_bytes());
        eat(text.as_bytes());
    }
    let mut files: Vec<_> = BOT_SRC.files().collect();
    files.sort_by_key(|f| f.path().to_path_buf());
    for f in files {
        eat(f.path().to_string_lossy().as_bytes());
        eat(f.contents());
    }
    format!("{h:016x}")
}

fn docker_exe() -> Option<PathBuf> {
    // Docker Desktop's CLI; a freshly installed one may not be on this process's PATH yet.
    let candidates = [
        PathBuf::from("docker"),
        PathBuf::from(r"C:\Program Files\Docker\Docker\resources\bin\docker.exe"),
    ];
    candidates.into_iter().find(|c| quiet(c).arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success()))
}

fn docker_desktop_exe() -> Option<PathBuf> {
    let mut roots = vec![PathBuf::from(r"C:\Program Files")];
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        roots.insert(0, PathBuf::from(pf));
    }
    roots.into_iter().map(|r| r.join("Docker").join("Docker").join("Docker Desktop.exe")).find(|p| p.is_file())
}

/// A command that doesn't flash a console window.
fn quiet(exe: &Path) -> Command {
    let mut c = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

fn log(app: &AppHandle, line: &str) {
    let _ = app.emit(LOG_EVENT, line.to_string());
}

/// Runs a command, sending each output line to the web view. On failure the error carries the
/// last lines of output.
fn run_logged(app: &AppHandle, cmd: &mut Command) -> Result<(), String> {
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Couldn't run {cmd:?}: {e}"))?;
    let tail = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let pump = |r: Box<dyn std::io::Read + Send>| {
        let app = app.clone();
        let tail = tail.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(r).lines().map_while(Result::ok) {
                let line = line.trim_end().to_string();
                if line.is_empty() {
                    continue;
                }
                log(&app, &line);
                let mut t = tail.lock().unwrap();
                t.push(line);
                if t.len() > 8 {
                    t.remove(0);
                }
            }
        })
    };
    let a = pump(Box::new(child.stdout.take().unwrap()));
    let b = pump(Box::new(child.stderr.take().unwrap()));
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = (a.join(), b.join());
    if status.success() {
        Ok(())
    } else {
        Err(tail.lock().unwrap().join("\n"))
    }
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| p.to_string_lossy().trim_end_matches(['\\', '/']).to_ascii_lowercase().replace('/', "\\");
    norm(a) == norm(b)
}

/// .env as ordered lines; comments and unknown keys are kept as they are.
fn read_env(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path).map(|t| t.lines().map(str::to_string).collect()).unwrap_or_default()
}

fn env_get(env: &[String], key: &str) -> Option<String> {
    env.iter().rev().find_map(|l| l.strip_prefix(key)?.strip_prefix('=').map(|v| v.trim().to_string())).filter(|v| !v.is_empty())
}

fn env_set(env: &mut Vec<String>, key: &str, value: &str) {
    let line = format!("{key}={value}");
    match env.iter().position(|l| l.strip_prefix(key).is_some_and(|r| r.starts_with('='))) {
        Some(i) => env[i] = line,
        None => env.push(line),
    }
}

fn write_env(path: &Path, env: &[String]) -> Result<(), String> {
    let mut text = env.join("\n");
    text.push('\n');
    std::fs::write(path, text).map_err(|e| format!("Couldn't write {}: {e}", path.display()))
}

fn address_of(env: &[String]) -> String {
    format!("http://127.0.0.1:{}", env_get(env, "STATUS_PORT").unwrap_or_else(|| "8730".into()))
}

pub(crate) fn new_token() -> Result<String, String> {
    let mut buf = [0u8; 24];
    getrandom::fill(&mut buf).map_err(|e| format!("Couldn't make a bot token: {e}"))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_editing_keeps_other_lines() {
        let mut env = vec!["# comment".to_string(), "STEAM_API_KEY=abc".to_string(), "BOT_TOKEN=".to_string()];
        assert_eq!(env_get(&env, "STEAM_API_KEY").as_deref(), Some("abc"));
        assert_eq!(env_get(&env, "BOT_TOKEN"), None); // empty counts as missing
        env_set(&mut env, "BOT_TOKEN", "t");
        env_set(&mut env, "STATUS_PORT", "9000");
        assert_eq!(env, vec!["# comment", "STEAM_API_KEY=abc", "BOT_TOKEN=t", "STATUS_PORT=9000"]);
        assert_eq!(address_of(&env), "http://127.0.0.1:9000");
        // A key that merely starts the same isn't matched.
        assert_eq!(env_get(&["BOT_TOKEN_OLD=x".to_string()], "BOT_TOKEN"), None);
    }

    #[test]
    fn embeds_the_bot_without_secrets() {
        assert!(BOT_SRC.get_file("main.ts").is_some());
        assert!(BOT_FILES.iter().any(|(n, t)| *n == "Dockerfile" && t.contains("node")));
        for f in BOT_SRC.files() {
            let p = f.path().to_string_lossy();
            assert!(!p.contains(".env") && !p.contains("node_modules"), "{p}");
        }
        assert_eq!(bundle_version().len(), 16);
    }

    #[test]
    fn writes_the_bot_into_a_new_folder_and_over_an_old_one() {
        let dir = std::env::temp_dir().join(format!("cs2v-bot-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        write_bot_files(&dir).unwrap(); // the folder doesn't exist yet
        assert!(dir.join("Dockerfile").is_file());
        assert!(dir.join("src").join("main.ts").is_file());
        // A second write replaces src/ (dropping stale files) and keeps .env.
        std::fs::write(dir.join("src").join("stale.ts"), "x").unwrap();
        std::fs::write(dir.join(".env"), "BOT_TOKEN=keep").unwrap();
        write_bot_files(&dir).unwrap();
        assert!(!dir.join("src").join("stale.ts").exists());
        assert_eq!(std::fs::read_to_string(dir.join(".env")).unwrap(), "BOT_TOKEN=keep");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn compares_folders_loosely() {
        assert!(same_dir(Path::new(r"C:\Users\X\AppData\match-bot\"), Path::new("c:/users/x/appdata/match-bot")));
        assert!(!same_dir(Path::new(r"C:\a"), Path::new(r"C:\b")));
    }
}
