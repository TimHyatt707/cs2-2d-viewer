import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { TEAM_CT, TEAM_T, type Replay } from "@cs2v/replay-format";
import { getMap, prettyMapName } from "@cs2v/map-data";
import { PlaybackClock } from "../clock";
import { MapRenderer } from "../renderer";
import { roundClock, viewStateAt } from "../state";
import { useClockTick } from "./useClock";
import { TeamPanel } from "./TeamPanel";
import { KillFeed } from "./KillFeed";
import { Timeline } from "./Timeline";
import "./viewer.css";

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

export interface ReplayViewerProps {
  replay: Replay;
  /** Shown in the header, e.g. the demo's file name. */
  title?: string;
  onClose?: () => void;
}

export function ReplayViewer({ replay, title, onClose }: ReplayViewerProps) {
  const map = useMemo(() => getMap(replay.meta.map), [replay]);
  const clock = useMemo(() => {
    const first = replay.rounds[0];
    const last = replay.rounds[replay.rounds.length - 1];
    const c = new PlaybackClock(first?.startTick ?? 0, last?.lastTick ?? 0, replay.meta.tickRate);
    if (first) c.seek(first.freezeEndTick - 3 * replay.meta.tickRate);
    return c;
  }, [replay]);
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<MapRenderer | null>(null);
  const [selected, setSelected] = useState(-1);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const tick = useClockTick(clock);

  useEffect(() => {
    if (!hostRef.current || !map) return;
    const renderer = new MapRenderer(hostRef.current);
    rendererRef.current = renderer;
    renderer.setMap(map, replay);
    clock.start();
    const unsub = clock.subscribe((t) => {
      if (replay.rounds.length) renderer.render(replay, viewStateAt(replay, t));
    });
    return () => {
      unsub();
      clock.stop();
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [clock, map, replay]);

  useEffect(() => {
    if (rendererRef.current) rendererRef.current.selected = selected;
  }, [selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
        if (e.key !== " ") return;
      }
      const s = viewStateAt(replay, clock.tick);
      const rate = replay.meta.tickRate;
      const goRound = (i: number) => {
        const r = replay.rounds[Math.max(0, Math.min(replay.rounds.length - 1, i))];
        clock.seek(r.freezeEndTick - 3 * rate);
      };
      switch (e.key) {
        case " ":
          clock.toggle();
          break;
        case "ArrowLeft":
          clock.skip(e.shiftKey ? -1 : -5);
          break;
        case "ArrowRight":
          clock.skip(e.shiftKey ? 1 : 5);
          break;
        case "ArrowUp":
          clock.setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(clock.speed) + 1)]);
          break;
        case "ArrowDown":
          clock.setSpeed(SPEEDS[Math.max(0, SPEEDS.indexOf(clock.speed) - 1)]);
          break;
        case ",":
          clock.pause();
          clock.seek(Math.round(clock.tick) - replay.meta.sampleStride);
          break;
        case ".":
          clock.pause();
          clock.seek(Math.round(clock.tick) + replay.meta.sampleStride);
          break;
        case "[":
          goRound(s.roundIndex - 1);
          break;
        case "]":
          goRound(s.roundIndex + 1);
          break;
        default:
          return;
      }
      e.preventDefault();
      refresh();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clock, replay]);

  if (!replay.rounds.length) {
    return <div className="cs2v-error">This demo has no complete rounds to show.</div>;
  }
  const state = viewStateAt(replay, tick);
  const rc = roundClock(replay, state);
  const r = state.round;

  return (
    <div className="cs2v-viewer">
      <header className="cs2v-top">
        <div className="cs2v-title">
          {onClose && (
            <button className="cs2v-back" onClick={onClose} title="Open another demo">
              ←
            </button>
          )}
          <span className="cs2v-map">{prettyMapName(replay.meta.map)}</span>
          {title && <span className="cs2v-file">{title}</span>}
        </div>
        <div className="cs2v-score">
          <span className="t">{r.clanT || "T"}</span>
          <span className="t num">{scoreNow(state, TEAM_T)}</span>
          <span className="cs2v-clock">
            <small>Round {r.number}</small>
            <b className={rc.urgent ? "urgent" : ""}>{rc.text || rc.label}</b>
            {rc.text && rc.label && <small>{rc.label}</small>}
          </span>
          <span className="ct num">{scoreNow(state, TEAM_CT)}</span>
          <span className="ct">{r.clanCT || "CT"}</span>
        </div>
        <div className="cs2v-help" title="Space: play/pause · ←/→: 5 s (Shift: 1 s) · ↑/↓: speed · , and .: step · [ and ]: round · wheel: zoom · drag: pan · double-click: reset view">
          ⌨ shortcuts
        </div>
      </header>
      <aside className="cs2v-side-left">
        <TeamPanel replay={replay} state={state} team={TEAM_T} selected={selected} onSelect={setSelected} />
      </aside>
      <main className="cs2v-stage">
        {map ? <div className="cs2v-canvas" ref={hostRef} /> : <div className="cs2v-error">No radar for {replay.meta.map} yet.</div>}
        <KillFeed replay={replay} state={state} />
      </main>
      <aside className="cs2v-side-right">
        <TeamPanel replay={replay} state={state} team={TEAM_CT} selected={selected} onSelect={setSelected} />
      </aside>
      <footer className="cs2v-bottom">
        <Timeline replay={replay} clock={clock} state={state} playing={clock.playing} speed={clock.speed} onChange={refresh} />
      </footer>
      <div className="cs2v-credit">Radar images © Valve Corporation</div>
    </div>
  );
}

/** Score shown for the team on `side`: before the round, then updated once it ends. */
function scoreNow(state: ReturnType<typeof viewStateAt>, side: number): number {
  const r = state.round;
  const after = side === TEAM_T ? r.scoreT : r.scoreCT;
  const ended = r.endTick >= 0 && state.tick >= r.endTick;
  return ended || r.winner !== side ? after : after - 1;
}
