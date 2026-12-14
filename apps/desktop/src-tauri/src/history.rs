// The Steam window has no Tauri capabilities. Only accept replay links, never session data.
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder};

static BUSY: AtomicBool = AtomicBool::new(false);

fn replay(raw: &str) -> Option<(Url, String)> {
    let url = Url::parse(raw).ok()?;
    let server = url
        .host_str()?
        .strip_prefix("replay")?
        .strip_suffix(".valve.net")?;
    let file = url.path().strip_prefix("/730/")?;
    let stem = file.strip_suffix(".dem.bz2")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || server.is_empty()
        || !server.bytes().all(|b| b.is_ascii_digit())
        || stem.len() > 100
        || !stem.starts_with(|c: char| c.is_ascii_digit())
        || !stem.bytes().all(|b| b.is_ascii_digit() || b == b'_')
    {
        return None;
    }
    let name = file.to_owned();
    Some((url, name))
}

fn save(client: &reqwest::blocking::Client, url: Url, path: &Path) -> std::io::Result<()> {
    use std::io::Error;
    let mut response = client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(Error::other)?;
    let len = response.content_length();
    const MAX: u64 = 512 * 1024 * 1024;
    let mut header = [0; 4];
    response.read_exact(&mut header)?;
    if !response.status().is_success() || !header.starts_with(b"BZh") || len.unwrap_or(0) > MAX {
        return Err(Error::other("Invalid replay"));
    }
    let part = path.with_extension("bz2.part");
    let mut out = fs::File::create(&part)?;
    out.write_all(&header)?;
    let n = 4 + std::io::copy(&mut response.take(MAX), &mut out)?;
    drop(out);
    if n > MAX || len.is_some_and(|size| size != n) {
        return Err(Error::other("Incomplete replay"));
    }
    fs::rename(part, path)
}

fn sync(app: AppHandle, links: Vec<String>) {
    if BUSY.swap(true, Ordering::Relaxed) {
        return;
    }
    std::thread::spawn(move || {
        let report = |s: String| {
            let _ = app.emit_to("main", "steam-sync", s);
        };
        let run = || -> Result<(), Box<dyn std::error::Error>> {
            let dir = app.path().app_local_data_dir()?.join("Steam demos");
            fs::create_dir_all(&dir)?;
            let client = reqwest::blocking::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(300))
                .build()?;
            let mut added = 0;
            let mut failed = 0;
            let mut found = 0;
            for (url, name) in links.iter().filter_map(|s| replay(s)).take(5) {
                found += 1;
                let path = dir.join(name);
                if path.exists() {
                    continue;
                }
                report(format!("Downloading replay {found}…"));
                if save(&client, url, &path).is_ok() {
                    added += 1;
                    let _ = app.emit_to("main", "demos-changed", ());
                } else {
                    failed += 1;
                    let _ = fs::remove_file(path.with_extension("bz2.part"));
                }
            }
            report(if found == 0 {
                "No replay links found. Check your Steam login and match history.".into()
            } else {
                format!("Checked {found} · {added} downloaded · {failed} unavailable")
            });
            Ok(())
        };
        if run().is_err() {
            report("Steam sync failed. Check your connection and disk space.".into())
        }
        BUSY.store(false, Ordering::Relaxed);
    });
}

#[tauri::command]
pub async fn steam_history(app: AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("Steam demos");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if let Some(w) = app.get_webview_window("steam-history") {
        let _ = w.set_focus();
        let _ = w.eval("window.cs2Scan?.()");
    } else {
        let handle = app.clone();
        let start =
            Url::parse("https://steamcommunity.com/my/gcpd/730/?tab=matchhistorypremier").unwrap();
        WebviewWindowBuilder::new(&app, "steam-history", WebviewUrl::External(start))
            .title("Steam Personal Game Data")
            .inner_size(1050., 740.)
            .initialization_script(include_str!("history.js"))
            .on_navigation(move |url| {
                if url.host_str() == Some("cs2v.invalid") {
                    if url.as_str().len() < 8192 {
                        sync(
                            handle.clone(),
                            url.query_pairs()
                                .filter(|(k, _)| k == "replay")
                                .map(|(_, v)| v.into_owned())
                                .collect(),
                        );
                    }
                    return false;
                }
                url.scheme() == "https"
                    && matches!(
                        url.host_str(),
                        Some(
                            "steamcommunity.com"
                                | "login.steampowered.com"
                                | "store.steampowered.com"
                                | "help.steampowered.com"
                        )
                    )
            })
            .build()
            .map_err(|e| e.to_string())?;
    }
    Ok(dir.to_string_lossy().into_owned())
}

#[test]
fn accepts_only_valve_replays() {
    assert!(replay("http://replay123.valve.net/730/123_456_789.dem.bz2").is_some());
    for bad in [
        "https://replay1.valve.net.example/730/12.dem.bz2",
        "https://replay1.valve.net/730/1/2.dem.bz2",
        "http://localhost/730/1.dem.bz2",
        "file:///730/1.dem.bz2",
    ] {
        assert!(replay(bad).is_none());
    }
}
