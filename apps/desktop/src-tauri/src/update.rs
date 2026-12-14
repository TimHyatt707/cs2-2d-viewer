// Only check from the native shell. No webview command can supply a URL or run a file.
use reqwest::blocking::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const REPO: &str = "TimHyatt707/cs2-2d-viewer";
const SETUP: &str = "CS2-2D-Viewer-Setup.exe";
static CHECKED: AtomicBool = AtomicBool::new(false);
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    digest: Option<String>,
}

fn build(tag: &str) -> Option<(u64, u64)> {
    let (run, attempt) = tag.strip_prefix("windows-")?.split_once('-')?;
    Some((run.parse().ok()?, attempt.parse().ok()?))
}

pub fn check(app: &AppHandle) {
    // GitHub sets both variables during the Windows workflow. Skip local and debug builds.
    let (Some(run), Some(attempt)) = (
        option_env!("GITHUB_RUN_NUMBER"),
        option_env!("GITHUB_RUN_ATTEMPT"),
    ) else {
        return;
    };
    if cfg!(debug_assertions) || CHECKED.swap(true, Ordering::Relaxed) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = offer(&app, &format!("windows-{run}-{attempt}")) {
            eprintln!("Update check skipped: {e}");
        }
    });
}

fn offer(app: &AppHandle, current: &str) -> Result<()> {
    let client = Client::builder()
        .https_only(true)
        .user_agent("CS2-2D-Viewer")
        .connect_timeout(Duration::from_secs(10))
        .build()?;
    let release: Release = client
        .get(format!(
            "https://api.github.com/repos/{REPO}/releases/latest"
        ))
        .timeout(Duration::from_secs(15))
        .send()?
        .error_for_status()?
        .json()?;
    let tag = &release.tag_name;
    let (Some(new), Some(old)) = (build(tag), build(current)) else {
        return Ok(());
    };
    if new <= old {
        return Ok(());
    }
    let asset = release
        .assets
        .iter()
        .find(|a| a.name == SETUP)
        .ok_or("Missing setup")?;
    let digest = asset.digest.as_deref().ok_or("Missing checksum")?;
    if !(1..=256_000_000).contains(&asset.size) {
        return Err("Invalid setup size".into());
    }
    let accepted = app.dialog().message(format!(
        "Build {}.{} is available. You're running {}.{}.\n\nDownload and run Windows Setup now? The viewer and its bot will close after download. Setup installs the full app and leaves portable copies unchanged.",
        new.0, new.1, old.0, old.1))
        .title("CS2 2D Viewer update")
        .buttons(MessageDialogButtons::OkCancelCustom("Update now".into(), "Later".into()))
        .blocking_show();
    if accepted {
        match install(&client, tag, asset.size, digest) {
            Ok(()) => app.exit(0),
            Err(e) => {
                app.dialog().message(format!("Could not start the update. Your app is unchanged. Restart to retry.\n\n{e}"))
                    .title("CS2 2D Viewer").blocking_show();
            }
        }
    }
    Ok(())
}

fn install(client: &Client, tag: &str, size: u64, digest: &str) -> Result<()> {
    let url = format!("https://github.com/{REPO}/releases/download/{tag}/{SETUP}");
    let mut data = Vec::new();
    client
        .get(url)
        .timeout(Duration::from_secs(300))
        .send()?
        .error_for_status()?
        .take(size + 1)
        .read_to_end(&mut data)?;
    if !verified(&data, size, digest) {
        return Err("Installer verification failed".into());
    }
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "Random ID unavailable")?;
    let dir = std::env::temp_dir().join(format!("cs2v-{:032x}", u128::from_le_bytes(random)));
    fs::create_dir(&dir)?;
    let path = dir.join(SETUP);
    let mut file = fs::File::create_new(&path)?;
    file.write_all(&data)?;
    drop(file);
    Command::new(path).current_dir(dir).spawn()?;
    Ok(())
}

fn verified(data: &[u8], size: u64, digest: &str) -> bool {
    data.len() as u64 == size && format!("sha256:{:x}", Sha256::digest(data)) == digest
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_changed_or_truncated_installers() {
        let digest = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(verified(b"abc", 3, digest));
        assert!(!verified(b"abd", 3, digest));
        assert!(!verified(b"abc", 4, digest));
    }

    #[test]
    fn compares_numeric_builds_and_retries() {
        assert!(build("windows-10-1") > build("windows-9-20"));
        assert!(build("windows-10-2") > build("windows-10-1"));
        assert_eq!(build("desktop-v2"), None);
        assert_eq!(build("windows-10-2/other"), None);
    }
}
