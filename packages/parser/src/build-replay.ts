/**
 * Turns a raw CS2 demo into a compact Replay. Runtime-agnostic: it takes an initialised
 * WASM module, so it runs in a browser worker, in Node, or (later) behind Tauri.
 */
import {
  FLAG_ALIVE,
  FLAG_DEFUSER,
  FLAG_HELMET,
  FORMAT_VERSION,
  TEAM_CT,
  TEAM_T,
  type BombAction,
  type PlayerInfo,
  type Replay,
  type ReplayEvent,
  type Round,
  type RoundTracks,
  type Team,
} from "@cs2v/replay-format";

/** The subset of the WASM module's exports this file uses. */
export interface ParserWasm {
  parseHeader(file: Uint8Array): Record<string, string>;
  parseTicks(file: Uint8Array, props: string[], ticks: Int32Array | number[]): Record<string, unknown[]>;
  parseEvents(file: Uint8Array, events: string[], playerProps: string[], otherProps: string[]): GameEvent[];
}

type GameEvent = Record<string, unknown> & { tick: number; event_name: string };

export type ParseStage = "header" | "positions" | "events" | "building";

export interface BuildOptions {
  source?: string;
  parserRev?: string;
  /** Sample every Nth tick. 4 at 64 tick = 16 Hz. */
  sampleStride?: number;
  onStage?: (stage: ParseStage) => void;
}

const TICK_PROPS = [
  "X",
  "Y",
  "Z",
  "yaw",
  "health",
  "armor_value",
  "has_helmet",
  "has_defuser",
  "balance",
  "active_weapon_name",
  "team_num",
  "is_alive",
  "flash_duration",
  "name",
  "team_clan_name",
];

const EVENTS = [
  "round_start",
  "round_freeze_end",
  "round_end",
  "begin_new_match",
  "round_announce_match_start",
  "player_death",
  "player_hurt",
  "weapon_fire",
  "bomb_pickup",
  "bomb_dropped",
  "bomb_planted",
  "bomb_defused",
  "bomb_exploded",
];

/** Upper bound on demo length in ticks (2.5 hours at 64 tick). */
const MAX_TICKS = 64 * 60 * 150;

export function buildReplay(wasm: ParserWasm, demo: Uint8Array, opts: BuildOptions = {}): Replay {
  const stride = opts.sampleStride ?? 4;
  opts.onStage?.("header");
  const header = wasm.parseHeader(demo);

  opts.onStage?.("positions");
  const wanted = new Int32Array(MAX_TICKS / stride);
  for (let i = 0; i < wanted.length; i++) wanted[i] = i * stride;
  const cols = wasm.parseTicks(demo, TICK_PROPS, wanted);

  opts.onStage?.("events");
  const events = wasm.parseEvents(demo, EVENTS, ["X", "Y", "Z"], ["total_rounds_played"]);
  events.sort((a, b) => a.tick - b.tick);

  opts.onStage?.("building");
  return assemble(header, cols, events, stride, opts);
}

function assemble(
  header: Record<string, string>,
  cols: Record<string, unknown[]>,
  events: GameEvent[],
  stride: number,
  opts: BuildOptions,
): Replay {
  const col = <T>(name: string) => (cols[name] ?? []) as T[];
  const tickCol = col<number>("tick");
  const steamCol = col<string>("steamid");
  const teamCol = col<number>("team_num");
  const nameCol = col<string>("name");
  const rowCount = tickCol.length;
  const lastTick = rowCount ? tickCol[rowCount - 1] : 0;

  // Players: anyone who was ever on T or CT, ordered by their first team then name.
  const playerIndex = new Map<string, number>();
  const players: (PlayerInfo & { firstTeam: number })[] = [];
  for (let i = 0; i < rowCount; i++) {
    const team = teamCol[i];
    const sid = String(steamCol[i]);
    if ((team !== TEAM_T && team !== TEAM_CT) || sid === "0") continue;
    let idx = playerIndex.get(sid);
    if (idx === undefined) {
      idx = players.length;
      playerIndex.set(sid, idx);
      players.push({ steamid: sid, name: nameCol[i] ?? sid, firstTeam: team });
    } else {
      players[idx].name = nameCol[i] ?? players[idx].name;
    }
  }
  const order = players
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.firstTeam - b.p.firstTeam || a.p.name.localeCompare(b.p.name));
  const remap = new Map<number, number>();
  order.forEach((o, newIdx) => remap.set(o.i, newIdx));
  const finalPlayers: PlayerInfo[] = order.map((o) => ({ steamid: o.p.steamid, name: o.p.name }));
  for (const [sid, old] of playerIndex) playerIndex.set(sid, remap.get(old)!);
  const P = finalPlayers.length;
  const pidx = (sid: unknown) => (sid == null || sid === "" ? -1 : (playerIndex.get(String(sid)) ?? -1));

  // Rows grouped by tick (rows arrive sorted by tick).
  const rowsByTick = new Map<number, [number, number]>();
  for (let i = 0; i < rowCount; ) {
    const t = tickCol[i];
    let j = i;
    while (j < rowCount && tickCol[j] === t) j++;
    rowsByTick.set(t, [i, j]);
    i = j;
  }

  // Weapon table.
  const weapons = [""];
  const weaponIdx = new Map<string, number>([["", 0]]);
  const weaponId = (name: unknown) => {
    const n = name == null ? "" : String(name);
    let id = weaponIdx.get(n);
    if (id === undefined) {
      id = weapons.length;
      if (id > 255) return 0;
      weapons.push(n);
      weaponIdx.set(n, id);
    }
    return id;
  };

  const rounds = findRounds(events, lastTick);

  const X = col<number>("X"), Y = col<number>("Y"), Z = col<number>("Z"), YAW = col<number>("yaw");
  const HP = col<number>("health"), AR = col<number>("armor_value"), HELM = col<boolean>("has_helmet");
  const KIT = col<boolean>("has_defuser"), BAL = col<number>("balance"), WEP = col<string>("active_weapon_name");
  const ALIVE = col<boolean>("is_alive"), FLASH = col<number>("flash_duration"), CLAN = col<string>("team_clan_name");

  const outRounds: Round[] = rounds.map((r) => {
    const firstTick = Math.floor(r.startTick / stride) * stride;
    const sampleCount = Math.max(1, Math.floor((r.lastTick - firstTick) / stride) + 1);
    const n = sampleCount * P;
    const tracks: RoundTracks = {
      firstTick,
      sampleCount,
      x: new Float32Array(n),
      y: new Float32Array(n),
      z: new Float32Array(n),
      yaw: new Float32Array(n),
      health: new Uint8Array(n),
      armor: new Uint8Array(n),
      money: new Uint16Array(n),
      weapon: new Uint8Array(n),
      team: new Uint8Array(n),
      flags: new Uint8Array(n),
      flash: new Uint8Array(n),
    };
    let clanT = "";
    let clanCT = "";
    for (let s = 0; s < sampleCount; s++) {
      const range = rowsByTick.get(firstTick + s * stride);
      if (range) {
        for (let i = range[0]; i < range[1]; i++) {
          const p = playerIndex.get(String(steamCol[i]));
          const team = teamCol[i];
          if (p === undefined || (team !== TEAM_T && team !== TEAM_CT)) continue;
          const k = s * P + p;
          tracks.x[k] = X[i] ?? 0;
          tracks.y[k] = Y[i] ?? 0;
          tracks.z[k] = Z[i] ?? 0;
          tracks.yaw[k] = YAW[i] ?? 0;
          tracks.health[k] = clamp(HP[i] ?? 0, 255);
          tracks.armor[k] = clamp(AR[i] ?? 0, 255);
          tracks.money[k] = clamp(BAL[i] ?? 0, 65535);
          tracks.weapon[k] = weaponId(WEP[i]);
          tracks.team[k] = team;
          tracks.flags[k] = (ALIVE[i] ? FLAG_ALIVE : 0) | (HELM[i] ? FLAG_HELMET : 0) | (KIT[i] ? FLAG_DEFUSER : 0);
          tracks.flash[k] = clamp(Math.round((FLASH[i] ?? 0) * 10), 255);
          // Names are read after freeze time: sides may still be swapping at round start.
          if (CLAN[i] && firstTick + s * stride >= r.freezeEndTick) {
            if (team === TEAM_T) clanT ||= CLAN[i];
            else clanCT ||= CLAN[i];
          }
        }
      }
      // A player missing from this sample keeps their previous state.
      if (s > 0) {
        for (let p = 0; p < P; p++) {
          const k = s * P + p;
          if (tracks.team[k] !== 0) continue;
          const prev = k - P;
          tracks.x[k] = tracks.x[prev];
          tracks.y[k] = tracks.y[prev];
          tracks.z[k] = tracks.z[prev];
          tracks.yaw[k] = tracks.yaw[prev];
          tracks.money[k] = tracks.money[prev];
          tracks.team[k] = tracks.team[prev];
          tracks.flags[k] = tracks.flags[prev] & ~FLAG_ALIVE;
        }
      }
    }

    return {
      ...r,
      clanT,
      clanCT,
      tracks,
      events: roundEvents(events, r.startTick, r.lastTick, pidx),
    };
  });

  fixScoresAcrossSwaps(outRounds, P, stride);

  return {
    meta: {
      formatVersion: FORMAT_VERSION,
      map: header.map_name ?? "unknown",
      tickRate: 64,
      sampleStride: stride,
      patchVersion: header.patch_version ?? "",
      parserRev: opts.parserRev ?? "",
      source: opts.source ?? "",
      serverName: header.server_name ?? "",
      parsedAt: new Date().toISOString(),
    },
    players: finalPlayers,
    weapons,
    rounds: outRounds,
  };
}

interface RoundSkeleton {
  number: number;
  startTick: number;
  freezeEndTick: number;
  endTick: number;
  lastTick: number;
  winner: Team | 0;
  reason: string;
  scoreT: number;
  scoreCT: number;
}

/**
 * Rounds are anchored on round_freeze_end. Warm-up and anything before the last match
 * (re)start is dropped; a round replayed after a backup restore replaces the earlier copy.
 */
function findRounds(events: GameEvent[], lastTick: number): RoundSkeleton[] {
  let matchStart = 0;
  for (const e of events) {
    if (e.event_name === "begin_new_match" || e.event_name === "round_announce_match_start") {
      // The round_start just before the announcement belongs to the first live round.
      matchStart = e.tick;
    }
  }
  const starts = events.filter((e) => e.event_name === "round_start").map((e) => e.tick);
  // The match-start announcement fires on the first live round's freeze end, so keep
  // freeze ends from that tick on.
  const freezeEnds = events.filter((e) => e.event_name === "round_freeze_end" && e.tick >= matchStart);
  const byNumber = new Map<number, RoundSkeleton>();
  for (const fe of freezeEnds) {
    const startTick = lastBefore(starts, fe.tick) ?? Math.max(0, fe.tick - 64 * 20);
    const number = Number(fe.total_rounds_played ?? 0) + 1;
    byNumber.set(number, {
      number,
      startTick,
      freezeEndTick: fe.tick,
      endTick: -1,
      lastTick,
      winner: 0,
      reason: "",
      scoreT: 0,
      scoreCT: 0,
    });
  }
  const rounds = [...byNumber.values()].sort((a, b) => a.startTick - b.startTick);
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    r.lastTick = i + 1 < rounds.length ? rounds[i + 1].startTick - 1 : lastTick;
    const end = events.find((e) => e.event_name === "round_end" && e.tick > r.freezeEndTick && e.tick <= r.lastTick);
    if (end) {
      r.endTick = end.tick;
      r.reason = String(end.reason ?? "");
      const w = end.winner;
      r.winner = w === "T" || w === TEAM_T ? TEAM_T : w === "CT" || w === TEAM_CT ? TEAM_CT : 0;
    }
  }
  return rounds;
}

function roundEvents(events: GameEvent[], from: number, to: number, pidx: (sid: unknown) => number): ReplayEvent[] {
  const out: ReplayEvent[] = [];
  const pos = (e: GameEvent, who: string): [number, number, number] | null =>
    typeof e[`${who}_X`] === "number"
      ? [e[`${who}_X`] as number, e[`${who}_Y`] as number, e[`${who}_Z`] as number]
      : null;
  for (const e of events) {
    if (e.tick < from || e.tick > to) continue;
    switch (e.event_name) {
      case "player_death":
        out.push({
          type: "kill",
          tick: e.tick,
          attacker: pidx(e.attacker_steamid),
          victim: pidx(e.user_steamid),
          assister: pidx(e.assister_steamid),
          weapon: String(e.weapon ?? ""),
          headshot: !!e.headshot,
          wallbang: Number(e.penetrated ?? 0) > 0,
          throughSmoke: !!e.thrusmoke,
          noscope: !!e.noscope,
          attackerBlind: !!e.attackerblind,
          flashAssist: !!e.assistedflash,
          victimPos: pos(e, "user") ?? [0, 0, 0],
          attackerPos: pos(e, "attacker"),
        });
        break;
      case "player_hurt":
        out.push({
          type: "hurt",
          tick: e.tick,
          attacker: pidx(e.attacker_steamid),
          victim: pidx(e.user_steamid),
          damage: Number(e.dmg_health ?? 0),
          healthAfter: Number(e.health ?? 0),
          weapon: String(e.weapon ?? ""),
        });
        break;
      case "weapon_fire":
        out.push({ type: "shot", tick: e.tick, player: pidx(e.user_steamid), weapon: String(e.weapon ?? "") });
        break;
      case "bomb_pickup":
      case "bomb_dropped":
      case "bomb_planted":
      case "bomb_defused":
      case "bomb_exploded": {
        const action = BOMB_ACTIONS[e.event_name];
        out.push({
          type: "bomb",
          tick: e.tick,
          action,
          player: pidx(e.user_steamid),
          pos: pos(e, "user"),
          ...(e.site != null ? { site: Number(e.site) } : {}),
        });
        break;
      }
    }
  }
  return out;
}

const BOMB_ACTIONS: Record<string, BombAction> = {
  bomb_pickup: "pickup",
  bomb_dropped: "drop",
  bomb_planted: "plant",
  bomb_defused: "defuse",
  bomb_exploded: "explode",
};

/**
 * scoreT/scoreCT should show the score of the team currently on each side. Teams swap sides
 * at half-time and in overtime, so follow a team by its players: a team is identified by the
 * set of players that start on a side, and its wins carry over when it switches.
 */
function fixScoresAcrossSwaps(rounds: Round[], P: number, stride: number) {
  const wins = new Map<string, number>();
  for (const r of rounds) {
    const s = Math.min(r.tracks.sampleCount - 1, Math.max(0, Math.floor((r.freezeEndTick - r.tracks.firstTick) / stride)));
    const keyFor = (team: number) => {
      const ids: number[] = [];
      for (let p = 0; p < P; p++) if (r.tracks.team[s * P + p] === team) ids.push(p);
      return ids;
    };
    const tIds = keyFor(TEAM_T);
    const ctIds = keyFor(TEAM_CT);
    const teamKey = (ids: number[]) => {
      // Match to an existing team key with the most overlap (handles substitutes).
      let best = "";
      let bestOverlap = 0;
      for (const k of wins.keys()) {
        const set = new Set(k.split(",").map(Number));
        const ov = ids.filter((i) => set.has(i)).length;
        if (ov > bestOverlap) {
          bestOverlap = ov;
          best = k;
        }
      }
      if (bestOverlap * 2 >= ids.length && best) return best;
      const k = ids.join(",");
      wins.set(k, 0);
      return k;
    };
    const kT = teamKey(tIds);
    const kCT = teamKey(ctIds);
    if (r.winner === TEAM_T) wins.set(kT, (wins.get(kT) ?? 0) + 1);
    if (r.winner === TEAM_CT) wins.set(kCT, (wins.get(kCT) ?? 0) + 1);
    r.scoreT = wins.get(kT) ?? 0;
    r.scoreCT = wins.get(kCT) ?? 0;
  }
}

function lastBefore(sorted: number[], t: number): number | undefined {
  let res: number | undefined;
  for (const v of sorted) {
    if (v <= t) res = v;
    else break;
  }
  return res;
}

function clamp(v: number, max: number): number {
  return v < 0 ? 0 : v > max ? max : v;
}
