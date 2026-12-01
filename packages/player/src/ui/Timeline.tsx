import { TEAM_CT, TEAM_T, roundEndLabel, type Replay } from "@cs2v/replay-format";
import type { PlaybackClock } from "../clock";
import type { ViewState } from "../state";
import { fmt } from "../state";

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

interface Props {
  replay: Replay;
  clock: PlaybackClock;
  state: ViewState;
  playing: boolean;
  speed: number;
  onChange: () => void;
}

export function Timeline({ replay, clock, state, playing, speed, onChange }: Props) {
  const r = state.round;
  const span = Math.max(1, r.lastTick - r.startTick);
  const pct = (t: number) => `${((t - r.startTick) / span) * 100}%`;
  const rate = replay.meta.tickRate;
  const goRound = (i: number) => {
    const target = replay.rounds[Math.max(0, Math.min(replay.rounds.length - 1, i))];
    clock.seek(target.freezeEndTick - 3 * rate);
    onChange();
  };
  return (
    <div className="cs2v-timeline">
      <div className="cs2v-controls">
        <button onClick={() => goRound(state.roundIndex - 1)} title="Previous round ([)">⏮</button>
        <button onClick={() => (clock.skip(-5), onChange())} title="Back 5 s (←)">−5s</button>
        <button className="cs2v-play" onClick={() => (clock.toggle(), onChange())} title="Play / pause (space)">
          {playing ? "❚❚" : "▶"}
        </button>
        <button onClick={() => (clock.skip(5), onChange())} title="Forward 5 s (→)">+5s</button>
        <button onClick={() => goRound(state.roundIndex + 1)} title="Next round (])">⏭</button>
        <select value={speed} onChange={(e) => (clock.setSpeed(Number(e.target.value)), onChange())} title="Speed (↑ ↓)">
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        <span className="cs2v-time">
          {fmt((state.tick - r.startTick) / rate)} / {fmt(span / rate)}
        </span>
        <span className="cs2v-result">
          {r.winner ? `${r.winner === TEAM_CT ? "CT" : "T"} win: ${roundEndLabel(r.reason)}` : ""}
        </span>
      </div>
      <div className="cs2v-scrub">
        <input
          type="range"
          min={r.startTick}
          max={r.lastTick}
          step={1}
          value={Math.round(state.tick)}
          onChange={(e) => (clock.seek(Number(e.target.value)), onChange())}
        />
        <div className="cs2v-marks">
          <div className="cs2v-mark freeze" style={{ left: pct(r.freezeEndTick) }} title="Freeze time ends" />
          {r.events.map((e, i) =>
            e.type === "kill" ? (
              <div key={i} className="cs2v-mark kill" style={{ left: pct(e.tick) }} title={`${replay.players[e.victim]?.name ?? ""} died`} />
            ) : e.type === "bomb" && (e.action === "plant" || e.action === "defuse" || e.action === "explode") ? (
              <div key={i} className={`cs2v-mark bomb ${e.action}`} style={{ left: pct(e.tick) }} title={`Bomb ${e.action}`} />
            ) : null,
          )}
          {r.endTick >= 0 && <div className="cs2v-mark end" style={{ left: pct(r.endTick) }} title="Round end" />}
        </div>
      </div>
      <div className="cs2v-rounds">
        {replay.rounds.map((rd, i) => (
          <button
            key={rd.number}
            className={`cs2v-round ${rd.winner === TEAM_T ? "t" : rd.winner === TEAM_CT ? "ct" : ""}${i === state.roundIndex ? " current" : ""}${rd.number === 13 || (rd.number > 24 && (rd.number - 25) % 3 === 0) ? " half" : ""}`}
            onClick={() => goRound(i)}
            title={`Round ${rd.number}${rd.winner ? `: ${roundEndLabel(rd.reason)}` : ""}`}
          >
            {rd.number}
          </button>
        ))}
      </div>
    </div>
  );
}
