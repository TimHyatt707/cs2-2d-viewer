//! Lists demo files in the CS2 folders and reads them for the parser in the web view.

use serde::Serialize;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Serialize, Clone, Debug)]
pub struct DemoEntry {
    pub path: String,
    pub name: String,
    pub size: u64,
    /// Last modified, in ms since the epoch (the website uses the same for its replay cache key).
    pub modified: u64,
    /// The map, read from the demo header. Missing for compressed or unreadable files.
    pub map: Option<String>,
}

pub fn is_demo_name(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.ends_with(".dem") || n.ends_with(".dem.bz2") || n.ends_with(".dem.gz")
}

/// The demos in each folder and its `replays` subfolder, newest first.
#[tauri::command]
pub fn list_demos(folders: Vec<String>) -> Vec<DemoEntry> {
    let mut out: Vec<DemoEntry> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for folder in folders {
        let dir = Path::new(&folder);
        for d in [dir.to_path_buf(), dir.join("replays")] {
            let Ok(entries) = std::fs::read_dir(&d) else { continue };
            for e in entries.flatten() {
                let path = e.path();
                let name = e.file_name().to_string_lossy().to_string();
                if !is_demo_name(&name) || !seen.insert(path.clone()) {
                    continue;
                }
                let Ok(meta) = e.metadata() else { continue };
                if !meta.is_file() {
                    continue;
                }
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                out.push(DemoEntry { map: read_map(&path), path: path.to_string_lossy().to_string(), name, size: meta.len(), modified });
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out
}

/// The demo's bytes, sent to the web view as a binary response (no JSON round trip).
#[tauri::command]
pub fn read_demo(path: String) -> Result<tauri::ipc::Response, String> {
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if !is_demo_name(&name) {
        return Err(format!("{name} isn't a demo file."));
    }
    std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| format!("Couldn't read {name}: {e}"))
}

/// Reads `map_name` from the CDemoFileHeader that opens every CS2 demo.
fn read_map(path: &Path) -> Option<String> {
    let mut buf = vec![0u8; 4096];
    let mut f = std::fs::File::open(path).ok()?;
    let n = f.read(&mut buf).ok()?;
    map_from_header(&buf[..n])
}

pub fn map_from_header(b: &[u8]) -> Option<String> {
    // "PBDEMS2\0", two u32 offsets, then the first frame: cmd, tick, size (varints) and the message.
    if b.len() < 16 || &b[..8] != b"PBDEMS2\0" {
        return None;
    }
    let mut i = 16;
    let cmd = varint(b, &mut i)?;
    if cmd & 64 != 0 {
        return None; // compressed header; never seen in practice
    }
    let _tick = varint(b, &mut i)?;
    let size = varint(b, &mut i)? as usize;
    let msg = b.get(i..(i + size).min(b.len()))?;
    let mut j = 0;
    while j < msg.len() {
        let tag = varint(msg, &mut j)?;
        match tag & 7 {
            0 => {
                varint(msg, &mut j)?;
            }
            1 => j += 8,
            5 => j += 4,
            2 => {
                let len = varint(msg, &mut j)? as usize;
                let val = msg.get(j..j + len)?;
                if tag >> 3 == 5 {
                    let s = String::from_utf8(val.to_vec()).ok()?;
                    return (!s.is_empty()).then_some(s);
                }
                j += len;
            }
            _ => return None,
        }
    }
    None
}

fn varint(b: &[u8], i: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *b.get(*i)?;
        *i += 1;
        v |= ((byte & 0x7f) as u64) << shift;
        if byte & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_map_from_header() {
        // CDemoFileHeader { demo_file_stamp(1) = "PBDEMS2", server_name(3) = "Valve", map_name(5) = "de_mirage" }
        let mut msg = vec![0x0a, 7];
        msg.extend_from_slice(b"PBDEMS2");
        msg.extend_from_slice(&[0x10, 0x96, 0x01]); // network_protocol(2) = 150
        msg.extend_from_slice(&[0x1a, 5]);
        msg.extend_from_slice(b"Valve");
        msg.extend_from_slice(&[0x2a, 9]);
        msg.extend_from_slice(b"de_mirage");
        let mut b = b"PBDEMS2\0".to_vec();
        b.extend_from_slice(&[0; 8]);
        b.extend_from_slice(&[1, 0, msg.len() as u8]);
        b.extend_from_slice(&msg);
        assert_eq!(map_from_header(&b).as_deref(), Some("de_mirage"));
        assert_eq!(map_from_header(b"nope"), None);
    }

    #[test]
    fn demo_names() {
        assert!(is_demo_name("match730_003.dem"));
        assert!(is_demo_name("x.DEM.bz2"));
        assert!(!is_demo_name("x.dem.info"));
    }
}
