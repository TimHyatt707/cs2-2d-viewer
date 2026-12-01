import { useCallback, useEffect, useRef, useState } from "react";
import { DemoParser, type ParseProgress } from "@cs2v/parser";
import { ReplayViewer } from "@cs2v/player";
import type { Replay } from "@cs2v/replay-format";
import { prettyMapName, getMap } from "@cs2v/map-data";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource-variable/inter";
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
  const stages = ["header", "positions", "events", "building"];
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
          accept={ACCEPT}
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) open(f);
            e.target.value = "";
          }}
        />
        <div className="drop-inner">
          {status.kind === "parsing" || status.kind === "reading" ? (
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
                or <u>browse your files</u>. Zipped demos (.zip, .bz2, .gz) work too
              </span>
            </>
          )}
        </div>
      </label>

      {status.kind === "error" && <div className="error">{status.message}</div>}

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

const MAPS = ["de_mirage", "de_inferno", "de_dust2", "de_nuke", "de_ancient", "de_anubis", "de_train", "de_overpass", "de_vertigo"];
const STAGE_SHORT: Record<string, string> = { header: "Header", positions: "Positions", events: "Events", building: "Replay" };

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
