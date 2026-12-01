import { FLAG_ALIVE, FLAG_DEFUSER, FLAG_HELMET, TEAM_CT, type Replay } from "@cs2v/replay-format";
import type { ViewState } from "../state";

interface Props {
  replay: Replay;
  state: ViewState;
  team: number;
  selected: number;
  onSelect: (index: number) => void;
}

export function TeamPanel({ replay, state, team, selected, onSelect }: Props) {
  const side = team === TEAM_CT ? "ct" : "t";
  const clan = team === TEAM_CT ? state.round.clanCT : state.round.clanT;
  const players = state.frames.filter((f) => f.team === team).sort((a, b) => b.money - a.money || a.index - b.index);
  const killsBy = new Map<number, number>();
  for (const k of state.kills) if (k.attacker >= 0) killsBy.set(k.attacker, (killsBy.get(k.attacker) ?? 0) + 1);
  return (
    <div className={`cs2v-team cs2v-${side}`}>
      <div className="cs2v-team-head">
        <span className="cs2v-side">{team === TEAM_CT ? "CT" : "T"}</span>
        <span className="cs2v-clan">{clan || (team === TEAM_CT ? "Counter-Terrorists" : "Terrorists")}</span>
      </div>
      {players.map((f) => {
        const alive = (f.flags & FLAG_ALIVE) !== 0;
        const weapon = replay.weapons[f.weapon] ?? "";
        const hasBomb = state.bomb?.kind === "carried" && state.bomb.player === f.index;
        const roundKills = killsBy.get(f.index) ?? 0;
        return (
          <button
            key={f.index}
            className={`cs2v-player${alive ? "" : " dead"}${selected === f.index ? " selected" : ""}`}
            onClick={() => onSelect(selected === f.index ? -1 : f.index)}
          >
            <div className="cs2v-hp" style={{ width: `${alive ? f.health : 0}%` }} />
            <div className="cs2v-row">
              <span className="cs2v-hpnum">{alive ? f.health : "✕"}</span>
              <span className="cs2v-name">{replay.players[f.index].name}</span>
              {roundKills > 0 && <span className="cs2v-rk" title="Kills this round">{"●".repeat(Math.min(roundKills, 5))}</span>}
              <span className="cs2v-money">${f.money}</span>
            </div>
            <div className="cs2v-row cs2v-sub">
              <span title="Armor">{f.armor > 0 ? (f.flags & FLAG_HELMET ? "⛑ " : "🛡 ") + f.armor : ""}</span>
              {f.flags & FLAG_DEFUSER ? <span title="Defuse kit">✂</span> : null}
              {hasBomb && <span className="cs2v-c4" title="Carrying the bomb">C4</span>}
              <span className="cs2v-weapon">{alive ? weapon : ""}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
