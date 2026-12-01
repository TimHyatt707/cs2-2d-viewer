import { TEAM_CT, type Replay } from "@cs2v/replay-format";
import type { ViewState } from "../state";
import { weaponLabel } from "./weapons";

const SHOW_SECONDS = 6;

export function KillFeed({ replay, state }: { replay: Replay; state: ViewState }) {
  const rate = replay.meta.tickRate;
  const teamOf = new Map(state.frames.map((f) => [f.index, f.team]));
  const recent = state.kills.filter((k) => state.tick - k.tick < SHOW_SECONDS * rate).slice(-6);
  const name = (i: number) => (i >= 0 ? replay.players[i].name : "");
  const cls = (i: number) => (teamOf.get(i) === TEAM_CT ? "ct" : "t");
  return (
    <div className="cs2v-killfeed">
      {recent.map((k, i) => (
        <div key={`${k.tick}-${k.victim}-${i}`} className="cs2v-kill">
          {k.attacker >= 0 && k.attacker !== k.victim && <span className={cls(k.attacker)}>{name(k.attacker)}</span>}
          {k.assister >= 0 && (
            <span className={`${cls(k.assister)} cs2v-assist`}>
              {" + "}
              {k.flashAssist ? "⚡" : ""}
              {name(k.assister)}
            </span>
          )}
          <span className="cs2v-kw">
            {k.attackerBlind ? "◐ " : ""}
            {weaponLabel(k.weapon)}
            {k.noscope ? " ⌀" : ""}
            {k.throughSmoke ? " ☁" : ""}
            {k.wallbang ? " ⇶" : ""}
            {k.headshot ? " ⌖" : ""}
          </span>
          <span className={cls(k.victim)}>{name(k.victim)}</span>
        </div>
      ))}
    </div>
  );
}
