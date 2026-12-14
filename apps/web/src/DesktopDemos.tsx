import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { prettyMapName } from "@cs2v/map-data";
import {
  extraFolders,
  hiddenFolders,
  setHiddenFolders,
  findDemoFolders,
  listDemos,
  onDemosChanged,
  pickFolder,
  readLocalDemo,
  setExtraFolders,
  watchFolders,
  type DemoFolder,
  type LocalDemo,
} from "./demo-source/desktop";
import "./desktop.css";

/** A demo modified this recently is probably still being written by CS2. */
const WRITING_MS = 6000;
const PAGE = 15;

/** The desktop app's demo list: every demo in CS2's folders, updated live as new ones download. */
export function DesktopDemos({ onOpen, busy, onError }: { onOpen: (f: File) => void; busy: boolean; onError: (message: string) => void }) {
  const [found, setFound] = useState<DemoFolder[] | null>(null);
  const [extra, setExtra] = useState<string[]>(extraFolders);
  const [hidden, setHidden] = useState<string[]>(hiddenFolders);
  const [demos, setDemos] = useState<LocalDemo[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(Date.now());
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const [steamStatus, setSteamStatus] = useState("");
  useEffect(() => {
    const subscription = listen<string>("steam-sync", ({ payload }) => setSteamStatus(payload));
    return () => { void subscription.then((stop) => stop()); };
  }, []);

  async function syncSteam() {
    setSteamStatus("Sign in on Steam and leave Personal Game Data open to sync.");
    try {
      const dir = await invoke<string>("steam_history");
      if (!extra.includes(dir)) {
        const next = [...extra, dir];
        setExtraFolders(next);
        setExtra(next);
      }
    } catch (err) {
      setSteamStatus(String(err));
    }
  }

  const auto = found ? found.map((f) => f.path).filter((p) => !hidden.includes(p)) : null;
  const hiddenFound = found ? found.map((f) => f.path).filter((p) => hidden.includes(p)) : [];
  const folders = auto ? [...auto, ...extra] : null;
  const key = folders?.join("|");

  useEffect(() => {
    findDemoFolders()
      .then(setFound)
      .catch(() => setFound([]));
  }, []);

  const refresh = useCallback(async () => {
    if (!folders) return;
    const list = await listDemos(folders);
    // Anything that wasn't there on the first scan gets a "New" tag.
    if (known.current) {
      const added = list.filter((d) => !known.current!.has(d.path)).map((d) => d.path);
      if (added.length) setFresh((s) => new Set([...s, ...added]));
    }
    known.current = new Set(list.map((d) => d.path));
    setDemos(list);
    setNow(Date.now());
    await watchFolders(folders).catch(() => {});
    // Re-check once a download in progress has had time to finish.
    if (list.some((d) => Date.now() - d.modified < WRITING_MS)) setTimeout(() => refreshRef.current(), WRITING_MS);
  }, [key]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!folders) return;
    refresh();
    const un = onDemosChanged(() => refreshRef.current());
    const onFocus = () => refreshRef.current();
    window.addEventListener("focus", onFocus);
    return () => {
      un.then((f) => f());
      window.removeEventListener("focus", onFocus);
    };
  }, [key]);

  const addFolder = async () => {
    const p = await pickFolder();
    if (!p || extra.includes(p)) return;
    if (found?.some((f) => f.path === p)) {
      // One of CS2's folders the user hid earlier: scan it again.
      const next = hidden.filter((x) => x !== p);
      setHidden(next);
      setHiddenFolders(next);
      return;
    }
    const next = [...extra, p];
    setExtra(next);
    setExtraFolders(next);
  };
  const removeFolder = (p: string) => {
    if (found?.some((f) => f.path === p)) {
      const next = [...hidden, p];
      setHidden(next);
      setHiddenFolders(next);
    } else {
      const next = extra.filter((x) => x !== p);
      setExtra(next);
      setExtraFolders(next);
    }
  };
  const restoreFolder = (p: string) => {
    const next = hidden.filter((x) => x !== p);
    setHidden(next);
    setHiddenFolders(next);
  };

  const shown = demos ? (showAll ? demos : demos.slice(0, PAGE)) : [];
  return (
    <section className="panel desk">
      <div className="panel-head">
        <b>
          Your demos {demos && demos.length > 0 && <span className="desk-count">{demos.length}</span>}
        </b>
        <span>
          <span className="desk-live" title="New demos show up here as soon as CS2 finishes downloading them">
            <i /> Watching
          </span>
          <button onClick={() => refresh()}>Refresh</button>
          <button onClick={addFolder}>Add folder</button>
        </span>
      </div>

      <div className="steam-sync">
        <button onClick={syncSteam}>Sync from Steam</button>
        <span>Checks your five latest available replays every 15 minutes while the Steam history window is open. Close it to stop new scans.</span>
        {steamStatus && <strong role="status">{steamStatus}</strong>}
      </div>

      {demos === null ? (
        <p className="muted">Looking for your CS2 demos…</p>
      ) : demos.length === 0 ? (
        <p className="muted">
          {folders && folders.length === 0
            ? found && found.length > hiddenFound.length
              ? "Couldn't find CS2 in your Steam libraries. Click Add folder and pick the folder your demos are in."
              : "Not scanning any folders. Click Add folder to pick one."
            : "No demos yet. In CS2, go to Watch → Your Matches and download one. It shows up here on its own."}
        </p>
      ) : (
        <ul className="rows desk-rows">
          {shown.map((d) => {
            const writing = now - d.modified < WRITING_MS;
            return (
              <li key={d.path}>
                <button
                  disabled={busy || writing}
                  title={d.path}
                  onClick={async () => {
                    try {
                      onOpen(await readLocalDemo(d));
                    } catch (e) {
                      onError(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  <span className="row-map">{d.map ? prettyMapName(d.map) : "Demo"}</span>
                  <span className="row-name">{d.name}</span>
                  {writing ? <span className="desk-tag dl">Downloading</span> : fresh.has(d.path) && <span className="desk-tag">New</span>}
                  <span className="row-meta">
                    {(d.size / 1e6).toFixed(0)} MB · {when(d.modified)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {demos && demos.length > PAGE && (
        <button className="desk-more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${demos.length}`}
        </button>
      )}

      {folders && (folders.length > 0 || hiddenFound.length > 0) && (
        <details className="desk-folders">
          <summary>
            Scanning {folders.length} folder{folders.length === 1 ? "" : "s"}
            {hiddenFound.length > 0 ? ` (${hiddenFound.length} hidden)` : ""}
          </summary>
          <ul>
            {folders.map((p) => (
              <li key={p}>
                <code title={p}>{p}</code>
                <button className="desk-folder-btn" title="Stop listing demos from this folder. Nothing is deleted." onClick={() => removeFolder(p)}>
                  Remove
                </button>
              </li>
            ))}
            {hiddenFound.map((p) => (
              <li key={p} className="desk-folder-hidden">
                <code title={p}>{p}</code>
                <button className="desk-folder-btn" onClick={() => restoreFolder(p)}>
                  Show again
                </button>
              </li>
            ))}
          </ul>
          <p className="desk-folders-note">Removing a folder only stops the app listing it. The demos stay on disk.</p>
        </details>
      )}
    </section>
  );
}

function when(ms: number): string {
  const m = (Date.now() - ms) / 60000;
  if (m < 1) return "just now";
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  if (m < 60 * 24 * 7) return `${Math.round(m / 60 / 24)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
