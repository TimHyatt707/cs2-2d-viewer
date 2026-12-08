import { useEffect, useRef, useState } from "react";
import { TEAM_CT, type Replay } from "@cs2v/replay-format";
import { SHOT_CLASS_COLOR, SHOT_CLASS_LABEL, duelWeaponLabel, speedSeries, type Duel } from "../duels";
import { teamAt } from "../stats";

interface Props {
  replay: Replay;
  duel: Duel;
  tick: number;
  onSeek: (tick: number) => void;
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
}

const H = 120;
const PAD = { l: 34, r: 8, t: 8, b: 18 };
const VMAX = 260;

/** Both players' speed through one duel, with each shot marked by its accuracy class. */
export function DuelStrip({ replay, duel, tick, onSeek, onPrev, onNext, onClose }: Props) {
  // Draw in real pixels so dots stay round at any panel width.
  const svgRef = useRef<SVGSVGElement>(null);
  const [W, setW] = useState(1000);
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(200, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rate = replay.meta.tickRate;
  const t0 = duel.startTick - Math.round(0.5 * rate);
  const t1 = duel.endTick + Math.round(0.4 * rate);
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - Math.min(VMAX, v) / VMAX) * (H - PAD.t - PAD.b);
  const round = replay.rounds[duel.roundIndex];
  const color = (p: number) => (teamAt(replay, round, p, duel.endTick) === TEAM_CT ? "var(--ct)" : "var(--t)");
  const name = (p: number) => replay.players[p]?.name ?? "?";
  const [w, l] = duel.sides;

  const summary = [
    `${name(w.player)} (${duelWeaponLabel(w.weapon)}) beat ${name(l.player)} (${duelWeaponLabel(l.weapon)})`,
    duel.headshotKill ? "headshot" : null,
    duel.seenFirst === 0 || duel.seenFirst === 1 ? `${name(duel.sides[duel.seenFirst].player)} saw first${duel.seenFirstMs !== null ? ` by ${duel.seenFirstMs} ms` : ""}` : null,
    duel.peeker !== null ? `${name(duel.sides[duel.peeker].player)} peeked` : null,
  ].filter(Boolean);

  return (
    <div className="cs2v-duel-strip">
      <div className="cs2v-duel-strip-head">
        <div>
          <b>Round {duel.roundNumber} duel</b>
          <span>{summary.join(" · ")}</span>
        </div>
        <div className="cs2v-duel-strip-nav">
          {[w, l].map((s) => (
            <span key={s.player} className="cs2v-duel-strip-side" style={{ color: color(s.player) }}>
              {name(s.player)} <b>{s.rating ?? "—"}</b>
              <small>
                {s.accurateShots}/{s.shots.length} accurate{s.inaccurateHits ? ` · ${s.inaccurateHits} inaccurate hit${s.inaccurateHits > 1 ? "s" : ""}` : ""}
                {s.reactionMs !== null ? ` · ${s.reactionMs} ms reaction` : ""}
              </small>
            </span>
          ))}
          <button onClick={onPrev} disabled={!onPrev} title="Previous duel">‹</button>
          <button onClick={onNext} disabled={!onNext} title="Next duel">›</button>
          <button onClick={onClose} title="Close">×</button>
        </div>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="cs2v-duel-chart"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const k = ((e.clientX - r.left) / r.width) * W;
          onSeek(t0 + ((k - PAD.l) / (W - PAD.l - PAD.r)) * (t1 - t0));
        }}
      >
        {[0, 100, 200].map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="grid" />
            <text x={PAD.l - 6} y={y(v) + 4} className="axis" textAnchor="end">{v}</text>
          </g>
        ))}
        <rect x={x(duel.startTick)} width={Math.max(0, x(duel.endTick) - x(duel.startTick))} y={PAD.t} height={H - PAD.t - PAD.b} className="window" />
        {[w, l].map((s) => {
          const pts = speedSeries(replay, duel.roundIndex, s.player, t0, t1);
          const thr = s.shots[0]?.threshold;
          return (
            <g key={s.player} style={{ color: color(s.player) }}>
              {thr !== undefined && <line x1={PAD.l} x2={W - PAD.r} y1={y(thr)} y2={y(thr)} className="thr" />}
              <polyline points={pts.map(([t, v]) => `${x(t)},${y(v)}`).join(" ")} className="speed" />
              {s.sightTick !== null && s.sightTick >= t0 && (
                <g>
                  <line x1={x(s.sightTick)} x2={x(s.sightTick)} y1={PAD.t} y2={H - PAD.b} className="sight" />
                  <text x={x(s.sightTick) + 3} y={H - PAD.b - 3} className="axis" fill="currentColor">sees</text>
                </g>
              )}
            </g>
          );
        })}
        {[w, l].flatMap((s) =>
          s.shots.map((sh, i) => (
            <g key={`${s.player}-${i}`}>
              <title>{`${name(s.player)}: ${SHOT_CLASS_LABEL[sh.cls]}, ${Math.round(sh.speed)} u/s (accurate ≤ ${Math.round(sh.threshold)})${sh.hit ? `, hit${sh.head ? " head" : ""} ${sh.damage}` : ", miss"}${sh.hit && !sh.accurate ? " — inaccurate hit" : ""}${sh.stopMs !== undefined ? `, stopped ~${sh.stopMs} ms before` : ""}`}</title>
              <circle cx={x(sh.tick)} cy={y(sh.speed)} r={sh.hit ? 6 : 4} fill={SHOT_CLASS_COLOR[sh.cls]} stroke={sh.hit ? "#fff" : "none"} strokeWidth={1.5} />
            </g>
          )),
        )}
        <line x1={x(tick)} x2={x(tick)} y1={PAD.t} y2={H - PAD.b} className="head" />
        <text x={W - PAD.r} y={H - 4} className="axis" textAnchor="end">speed u/s · dashed: accurate line · dots: shots (ringed = hit)</text>
      </svg>
    </div>
  );
}
