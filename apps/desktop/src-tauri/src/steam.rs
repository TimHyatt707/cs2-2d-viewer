//! Finds CS2's `game\csgo` folder in every Steam library. Steam's own install comes from the
//! registry; extra libraries (other drives) are listed in `steamapps\libraryfolders.vdf`.

use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const CS2_CSGO: &[&str] = &["steamapps", "common", "Counter-Strike Global Offensive", "game", "csgo"];

#[derive(Serialize, Clone, Debug)]
pub struct DemoFolder {
    /// The `game\csgo` folder. Match demos land in its `replays` subfolder.
    pub path: String,
    /// The Steam library it belongs to, for display.
    pub library: String,
}

/// Every CS2 `csgo` folder on this computer, Steam's main library first.
#[tauri::command]
pub fn demo_folders() -> Vec<DemoFolder> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for lib in steam_libraries() {
        let csgo = CS2_CSGO.iter().fold(lib.clone(), |p, s| p.join(s));
        if csgo.is_dir() && seen.insert(key(&csgo)) {
            out.push(DemoFolder { path: display(&csgo), library: display(&lib) });
        }
    }
    out
}

/// Steam install folders plus every library listed in their libraryfolders.vdf.
pub fn steam_libraries() -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut libs = Vec::new();
    let mut push = |p: PathBuf, libs: &mut Vec<PathBuf>| {
        if p.is_dir() && seen.insert(key(&p)) {
            libs.push(p);
        }
    };
    for root in steam_roots() {
        push(root.clone(), &mut libs);
        for vdf in [root.join("steamapps").join("libraryfolders.vdf"), root.join("config").join("libraryfolders.vdf")] {
            if let Ok(text) = std::fs::read_to_string(&vdf) {
                for p in library_paths(&text) {
                    push(PathBuf::from(p), &mut libs);
                }
            }
        }
    }
    libs
}

fn steam_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        use winreg::RegKey;
        let read = |hive, key: &str, value: &str| -> Option<String> {
            RegKey::predef(hive).open_subkey(key).ok()?.get_value::<String, _>(value).ok()
        };
        let candidates = [
            read(HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"),
            read(HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"),
            read(HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam", "InstallPath"),
        ];
        for p in candidates.into_iter().flatten() {
            roots.push(PathBuf::from(p.replace('/', "\\")));
        }
        // CS2's own uninstall entry points straight at its folder, wherever the library is.
        for key in [
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Steam App 730",
            r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Steam App 730",
        ] {
            if let Some(loc) = read(HKEY_LOCAL_MACHINE, key, "InstallLocation") {
                // ...\steamapps\common\Counter-Strike Global Offensive -> the library root
                if let Some(lib) = Path::new(&loc).ancestors().nth(3) {
                    roots.push(lib.to_path_buf());
                }
            }
        }
        roots.push(PathBuf::from(r"C:\Program Files (x86)\Steam"));
        roots.push(PathBuf::from(r"C:\Program Files\Steam"));
    }
    #[cfg(not(windows))]
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        roots.push(home.join(".steam").join("steam"));
        roots.push(home.join(".local").join("share").join("Steam"));
    }
    roots
}

/// The `"path"` values in a libraryfolders.vdf (Valve KeyValues text, backslashes escaped).
pub fn library_paths(vdf: &str) -> Vec<String> {
    let tokens = tokens(vdf);
    tokens
        .windows(2)
        .filter(|w| w[0].eq_ignore_ascii_case("path"))
        .map(|w| w[1].clone())
        .collect()
}

fn tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '"' {
            continue;
        }
        let mut s = String::new();
        while let Some(c) = chars.next() {
            match c {
                '"' => break,
                '\\' => match chars.next() {
                    Some('n') => s.push('\n'),
                    Some('t') => s.push('\t'),
                    Some(o) => s.push(o),
                    None => {}
                },
                o => s.push(o),
            }
        }
        out.push(s);
    }
    out
}

fn key(p: &Path) -> String {
    let p = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = p.to_string_lossy().to_string();
    if cfg!(windows) { s.to_lowercase() } else { s }
}

fn display(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_library_folders() {
        let vdf = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
		"apps"
		{
			"228980"		"1033207074"
		}
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
		"apps"
		{
			"730"		"64018373012"
		}
	}
}
"#;
        assert_eq!(library_paths(vdf), vec![r"C:\Program Files (x86)\Steam", r"D:\SteamLibrary"]);
    }
}
