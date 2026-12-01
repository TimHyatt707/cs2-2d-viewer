import { useCallback, useEffect, useRef, useState } from "react";
import { DemoParser, type ParseProgress } from "@cs2v/parser";
import { ReplayViewer } from "@cs2v/player";
import type { Replay } from "@cs2v/replay-format";
import { prettyMapName, getMap } from "@cs2v/map-data";
import { ACCEPT, DEFAULT_DEMO_FOLDER, pickFromDataTransfer, readDemoFile } from "./demo-source/web";

type Status =
  | { kind: "idle" }
  | { kind: "reading"; name: string }
  | { kind: "parsing"; name: string; progress: ParseProgress | null; sizeMb: number }
  | { kind: "error"; message: string };

const STAGE_TEXT: Record<string, string> = {
  header: "Reading header",
  positions: "Reading player positions",
  events: "Reading kills, rounds and bomb events",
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

  const open = useCallback(async (file: File) => {
    try {
      setStatus({ kind: "reading", name: file.name });
      const demo = await readDemoFile(file);
      const sizeMb = demo.bytes.byteLength / 1e6;
      setStatus({ kind: "parsing", name: demo.name, progress: null, sizeMb });
      parser.current ??= new DemoParser();
      const t0 = performance.now();
      const { replay } = await parser.current.parse(demo.bytes, demo.name, (progress) =>
        setStatus({ kind: "parsing", name: demo.name, progress, sizeMb }),
      );
      console.info(`Parsed ${demo.name} (${sizeMb.toFixed(0)} MB) in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      if (!getMap(replay.meta.map)) {
        setStatus({ kind: "error", message: `This demo is on ${replay.meta.map}, which the viewer has no radar for yet.` });
        return;
      }
      setReplay({ replay, name: demo.name });
      setStatus({ kind: "idle" });
    } catch (e) {
      setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const [file] = pickFromDataTransfer(e.dataTransfer);
    if (file) open(file);
    else setStatus({ kind: "error", message: "Drop a .dem file (or a .dem.bz2, .dem.gz or .zip)." });
  };

  if (replay) {
    return (
      <div className="app-viewer">
        <ReplayViewer replay={replay.replay} title={replay.name} onClose={() => setReplay(null)} />
      </div>
    );
  }

  const busy = status.kind === "reading" || status.kind === "parsing";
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
      <h1>CS2 2D Replay Viewer</h1>
      <p className="lede">Watch any CS2 match from above. Your demo is parsed right here in the browser and never uploaded.</p>

      <label className={`drop${busy ? " busy" : ""}`}>
        <input
          type="file"
          accept={ACCEPT}
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) open(f);
            e.target.value = "";
          }}
        />
        {status.kind === "parsing" ? (
          <div className="progress">
            <div className="spinner" />
            <b>{status.name}</b>
            <span>
              {status.progress ? STAGE_TEXT[status.progress.stage] : "Starting the parser"} · {elapsed.toFixed(0)} s
            </span>
            <small>{status.sizeMb.toFixed(0)} MB demo. A full match usually takes 10 to 30 seconds.</small>
          </div>
        ) : status.kind === "reading" ? (
          <div className="progress">
            <div className="spinner" />
            <b>Opening {status.name}</b>
          </div>
        ) : (
          <>
            <div className="drop-icon">⤓</div>
            <b>Drop a demo here</b>
            <span>or click to choose a .dem file (.dem.bz2, .dem.gz and .zip work too)</span>
          </>
        )}
      </label>

      {status.kind === "error" && <div className="error">{status.message}</div>}

      <div className="where">
        <b>Where are my demos?</b>
        <p>
          In CS2, open <i>Watch → Your Matches</i> and download a match. CS2 saves it here; paste this path into the
          file dialog's address bar:
        </p>
        <CopyPath path={DEFAULT_DEMO_FOLDER} />
        <p className="muted">If your Steam library is on another drive, use that drive's SteamLibrary folder instead.</p>
      </div>

      <footer className="landing-foot">
        Maps: {["de_mirage", "de_inferno", "de_dust2", "de_nuke", "de_ancient", "de_anubis", "de_train", "de_overpass", "de_vertigo"].map(prettyMapName).join(", ")}.
        Radar images © Valve Corporation. Not affiliated with Valve.
      </footer>
    </div>
  );
}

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
