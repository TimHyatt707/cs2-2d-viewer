import { useCallback, useEffect, useRef, useState } from "react";
import { DemoParser, type ParseProgress } from "@cs2v/parser";
import { ReplayViewer } from "@cs2v/player";
import { decodeReplay, encodeReplay, gunzip, gzip, type Replay } from "@cs2v/replay-format";
import { demoKey, deleteReplay, listReplays, loadReplay, saveReplay, type ReplaySummary } from "./storage";
import { ensurePermission, folderPickerSupported, pickFolder, savedFolder, scanFolder, type FolderDemo } from "./demo-source/folder";
import { prettyMapName, getMap } from "@cs2v/map-data";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource-variable/inter";
import { ACCEPT, DEFAULT_DEMO_FOLDER, pickFromDataTransfer, readDemoFile } from "./demo-source/web";
import { demoNameFromUrl, downloadDemo, parseDemoLink, type DownloadProgress } from "./demo-source/link";

type Status =
  | { kind: "idle" }
  | { kind: "reading"; name: string }
  | { kind: "downloading"; name: string; progress: DownloadProgress | null }
  | { kind: "parsing"; name: string; progress: ParseProgress | null; sizeMb: number; compressed?: boolean }
  | { kind: "error"; message: string };

const STAGE_TEXT: Record<string, string> = {
  unpacking: "Unpacking the .bz2 file",
  header: "Reading header",
  positions: "Reading player positions",
  events: "Reading kills, rounds and bomb events",
  grenades: "Tracing grenades",
  building: "Building the replay",
};

export function App() {
  const parser = useRef<DemoParser | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [replay, setReplay] = useState<{ replay: Replay; name: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => () => parser.current?.dispose(), []);

  useEffect(() => {
    if (status.kind !== "parsing") return;
    const start = performance.now();
    const id = setInterval(() => setElapsed((performance.now() - start) / 1000), 200);
    return () => clearInterval(id);
  }, [status.kind]);

  const show = useCallback((r: Replay, name: string) => {
    if (!getMap(r.meta.map)) {
      setStatus({ kind: "error", message: `This demo is on ${r.meta.map}, which the viewer has no radar for yet.` });
      return;
    }
    setReplay({ replay: r, name });
    setStatus({ kind: "idle" });
  }, []);

  const openReplayBytes = useCallback(
    async (buf: ArrayBuffer, name: string) => {
      const bytes = new Uint8Array(buf);
      const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(buf) : buf;
      show(decodeReplay(raw), name.replace(/\.cs2r(\.gz)?$/i, ""));
    },
    [show],
  );

  const open = useCallback(
    async (file: File) => {
      try {
        if (/\.cs2r(\.gz)?$/i.test(file.name)) {
          setStatus({ kind: "reading", name: file.name });
          await openReplayBytes(await file.arrayBuffer(), file.name);
          return;
        }
        const key = demoKey(file);
        const cached = await loadReplay(key);
        if (cached) {
          try {
            const bytes = new Uint8Array(cached.data);
            const r = decodeReplay(bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(cached.data) : cached.data);
            // Replays cached before callouts were added get parsed again, since we have the file.
            if (!r.places || !r.rounds.some((x) => x.equip)) throw new Error("older replay");
            show(r, cached.name);
            return;
          } catch {
            await deleteReplay(key); // older format: parse again
          }
        }
        setStatus({ kind: "reading", name: file.name });
        const demo = await readDemoFile(file);
        const sizeMb = demo.bytes.byteLength / 1e6;
        const compressed = !!demo.compression;
        setStatus({ kind: "parsing", name: demo.name, progress: null, sizeMb, compressed });
        parser.current ??= new DemoParser();
        const t0 = performance.now();
        const { replay, bytes } = await parser.current.parse(
          demo.bytes,
          demo.name,
          (progress) => setStatus({ kind: "parsing", name: demo.name, progress, sizeMb, compressed }),
          demo.compression,
        );
        console.info(`Parsed ${demo.name} (${sizeMb.toFixed(0)} MB) in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
        show(replay, demo.name);
        const last = replay.rounds[replay.rounds.length - 1];
        await saveReplay({
          key,
          name: demo.name,
          map: replay.meta.map,
          scoreLine: last ? finalScore(replay) : "",
          rounds: replay.rounds.length,
          savedAt: Date.now(),
          data: await gzip(bytes),
        });
        setRecent(await listReplays());
      } catch (e) {
        setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    },
    [openReplayBytes, show],
  );

  // Pasted download links (e.g. Leetify's "Download demo") and ?demo=<link> share links.
  const [link, setLink] = useState("");
  const openLink = useCallback(
    async (input: string) => {
      try {
        const url = parseDemoLink(input);
        const name = demoNameFromUrl(url);
        setStatus({ kind: "downloading", name, progress: null });
        const file = await downloadDemo(url, (progress) => setStatus({ kind: "downloading", name, progress }));
        await open(file);
        setLink("");
      } catch (e) {
        setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    },
    [open],
  );
  useEffect(() => {
    const demo = new URLSearchParams(location.search).get("demo");
    if (demo) openLink(demo);
  }, [openLink]);

  // Recent replays and the remembered demo folder.
  const [recent, setRecent] = useState<ReplaySummary[]>([]);
  const [folder, setFolder] = useState<{ name: string; demos: FolderDemo[] | null } | null>(null);
  useEffect(() => {
    listReplays().then(setRecent);
    savedFolder().then((d) => d && setFolder({ name: d.name, demos: null }));
  }, []);

  // ?replay=<url> opens a replay file hosted anywhere that allows cross-origin downloads.
  useEffect(() => {
    const url = new URLSearchParams(location.search).get("replay");
    if (!url) return;
    (async () => {
      try {
        setStatus({ kind: "reading", name: url.split("/").pop() ?? "replay" });
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Couldn't download the replay (HTTP ${res.status}).`);
        await openReplayBytes(await res.arrayBuffer(), url.split("/").pop() ?? "replay");
      } catch (e) {
        setStatus({ kind: "error", message: `Couldn't open the shared replay: ${e instanceof Error ? e.message : e}` });
      }
    })();
  }, [openReplayBytes]);

  const openFolder = async (fresh: boolean) => {
    try {
      let dir = fresh ? undefined : await savedFolder();
      if (dir && !(await ensurePermission(dir))) dir = undefined;
      dir ??= await pickFolder();
      setFolder({ name: dir.name, demos: await scanFolder(dir) });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setStatus({
        kind: "error",
        message:
          "Chrome won't open folders inside Program Files, which is where Steam keeps CS2 by default. If your games are on another drive, pick that drive's SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo folder. Otherwise, drop the demo file in instead.",
      });
    }
  };

  const saveFile = async () => {
    if (!replay) return;
    const buf = await gzip(encodeReplay(replay.replay));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([buf], { type: "application/octet-stream" }));
    a.download = `${replay.name.replace(/\.dem$/i, "")}.cs2r`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const [file] = pickFromDataTransfer(e.dataTransfer);
    const any = e.dataTransfer.files[0];
    if (file) open(file);
    else if (any && /\.cs2r/i.test(any.name)) open(any);
    else setStatus({ kind: "error", message: "Drop a .dem file (or a .dem.bz2, .dem.gz or .zip), or a .cs2r replay a friend sent you." });
  };

  if (replay) {
    return (
      <div className="app-viewer">
        <ReplayViewer
          replay={replay.replay}
          title={replay.name}
          onClose={() => {
            setReplay(null);
            if (location.search) history.replaceState(null, "", location.pathname);
          }}
          actions={
            <button className="cs2v-dock-btn" onClick={saveFile} title="Download the parsed replay (a few MB) to send to friends. They drop it on this site to watch.">
              Save replay
            </button>
          }
        />
      </div>
    );
  }

  const busy = status.kind === "reading" || status.kind === "parsing" || status.kind === "downloading";
  const stages = ["unpacking", "header", "positions", "events", "grenades", "building"].filter((s) => s !== "unpacking" || (status.kind === "parsing" && status.compressed));
  const stageIdx = status.kind === "parsing" && status.progress ? stages.indexOf(status.progress.stage) : -1;
  return (
    <div
      className={`landing${dragging ? " dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className="bg-grid" />
      <div className="bg-glow t" />
      <div className="bg-glow ct" />

      <header className="hero">
        <div className="eyebrow">
          <span className="dot" /> CS2 demo viewer
        </div>
        <h1>
          Rewatch every round
          <br />
          <span>from above.</span>
        </h1>
        <p className="lede">Drop a demo and watch the match play out in 2D. Everything runs in your browser. Nothing gets uploaded.</p>
      </header>

      <label className={`drop${busy ? " busy" : ""}`}>
        <input
          type="file"
          accept={`${ACCEPT},.cs2r`}
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) open(f);
            e.target.value = "";
          }}
        />
        <div className="drop-inner">
          {status.kind === "downloading" ? (
            <div className="progress">
              <div className="radar-spin">
                <i />
              </div>
              <b>{status.name}</b>
              <div className="dl-bar">
                <i style={{ width: status.progress?.total ? `${Math.min(100, (100 * status.progress.received) / status.progress.total)}%` : "0%" }} />
              </div>
              <small>
                Downloading the demo
                {status.progress
                  ? ` · ${(status.progress.received / 1e6).toFixed(0)}${status.progress.total ? ` of ${(status.progress.total / 1e6).toFixed(0)}` : ""} MB`
                  : ""}
              </small>
            </div>
          ) : status.kind === "parsing" || status.kind === "reading" ? (
            <div className="progress">
              <div className="radar-spin">
                <i />
              </div>
              <b>{status.name}</b>
              <div className="steps">
                {stages.map((s, i) => (
                  <span key={s} className={i < stageIdx ? "done" : i === stageIdx ? "on" : ""}>
                    {STAGE_SHORT[s]}
                  </span>
                ))}
              </div>
              <small>
                {status.kind === "parsing" ? `${status.sizeMb.toFixed(0)} MB · ${elapsed.toFixed(0)} s · ` : ""}
                {status.kind === "parsing" && status.progress ? STAGE_TEXT[status.progress.stage] : "Opening the file"}
              </small>
            </div>
          ) : (
            <>
              <div className="drop-icon">
                <svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden>
                  <path d="M11 3h2v10.2l3.6-3.6 1.4 1.4-6 6-6-6 1.4-1.4 3.6 3.6V3ZM4 19h16v2H4z" />
                </svg>
              </div>
              <b>{dragging ? "Let go to load it" : "Drop a .dem file here"}</b>
              <span>
                or <u>browse your files</u>. Zipped demos and .cs2r replays from friends work too
              </span>
            </>
          )}
        </div>
      </label>

      <form
        className="link-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) openLink(link);
        }}
      >
        <input
          type="text"
          inputMode="url"
          placeholder="…or paste a demo download link from Leetify"
          value={link}
          disabled={busy}
          onChange={(e) => setLink(e.target.value)}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (!busy && /^\s*https?:\/\/\S+\s*$/i.test(text)) {
              e.preventDefault();
              setLink(text.trim());
              openLink(text);
            }
          }}
        />
        <button type="submit" disabled={busy || !link.trim()}>
          Open
        </button>
      </form>

      {status.kind === "error" && <div className="error">{status.message}</div>}

      {(recent.length > 0 || folderPickerSupported()) && (
        <div className="lists">
          {folderPickerSupported() && (
            <section className="panel">
              <div className="panel-head">
                <b>Demo folder</b>
                {folder ? (
                  <span>
                    <button onClick={() => openFolder(false)}>{folder.demos ? "Rescan" : `Open ${folder.name}`}</button>
                    <button onClick={() => openFolder(true)}>Change</button>
                  </span>
                ) : (
                  <button onClick={() => openFolder(true)}>Choose folder</button>
                )}
              </div>
              {folder?.demos ? (
                folder.demos.length ? (
                  <ul className="rows">
                    {folder.demos.slice(0, 12).map((d) => (
                      <li key={d.name}>
                        <button onClick={async () => open(await d.handle.getFile())}>
                          <span className="row-name">{d.name}</span>
                          <span className="row-meta">
                            {(d.size / 1e6).toFixed(0)} MB · {ago(d.modified)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">No demos in this folder.</p>
                )
              ) : (
                <p className="muted">
                  {folder ? "Click Open to list your newest demos." : "Pick your CS2 csgo folder once and the newest demos show up here. Chrome and Edge only, and only for Steam libraries outside Program Files."}
                </p>
              )}
            </section>
          )}
          {recent.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <b>Recently watched</b>
                <span className="muted">opens instantly</span>
              </div>
              <ul className="rows">
                {recent.slice(0, 8).map((r) => (
                  <li key={r.key}>
                    <button
                      onClick={async () => {
                        const c = await loadReplay(r.key);
                        if (c) openReplayBytes(c.data, c.name).catch(() => setStatus({ kind: "error", message: "This saved replay is from an older version. Drop the demo in again." }));
                      }}
                    >
                      <span className="row-map">{prettyMapName(r.map)}</span>
                      <span className="row-name">{r.name}</span>
                      <span className="row-meta">{r.scoreLine}</span>
                    </button>
                    <button className="row-x" title="Forget" onClick={async () => (await deleteReplay(r.key), setRecent(await listReplays()))}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      <div className="where">
        <div className="where-head">
          <b>Where are my demos?</b>
          <span>
            In CS2: <i>Watch → Your Matches → Download</i>
          </span>
        </div>
        <CopyPath path={DEFAULT_DEMO_FOLDER} />
        <p>Paste this path into the file picker's address bar. If Steam is on another drive, look in that drive's SteamLibrary folder.</p>
      </div>

      <div className="maps">
        {MAPS.map((m) => (
          <span key={m}>{prettyMapName(m)}</span>
        ))}
      </div>
      <footer className="landing-foot">Free and non-commercial. Radar images © Valve Corporation. Not affiliated with Valve.</footer>
    </div>
  );
}

function finalScore(r: Replay): string {
  const last = r.rounds[r.rounds.length - 1];
  const t = last.clanT || "T";
  const ct = last.clanCT || "CT";
  return `${t} ${last.scoreT} : ${last.scoreCT} ${ct}`;
}

function ago(ms: number): string {
  const m = (Date.now() - ms) / 60000;
  if (m < 60) return `${Math.max(1, Math.round(m))} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 60 / 24)} d ago`;
}

const MAPS = ["de_mirage", "de_inferno", "de_dust2", "de_nuke", "de_ancient", "de_anubis", "de_train", "de_overpass", "de_vertigo", "de_cache"];
const STAGE_SHORT: Record<string, string> = { unpacking: "Unzip", header: "Header", positions: "Positions", events: "Events", grenades: "Grenades", building: "Replay" };

function CopyPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy">
      <code>{path}</code>
      <button
        onClick={async () => {
          await navigator.clipboard.writeText(path);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
