import { Application, Assets, Container, Graphics, Sprite, Text, Texture } from "pixi.js";
import { FLAG_ALIVE, RADAR_SIZE, TEAM_CT, isLowerLevel, worldToRadar, type Replay } from "@cs2v/replay-format";
import type { MapInfo } from "@cs2v/map-data";
import type { ViewState } from "./state";
import { renderHeatCanvas, type HeatKind, type HeatPoint } from "./heatmap";

export const COLORS = {
  t: 0xf5a524,
  ct: 0x4da3ff,
  bg: 0x0b0e13,
  bomb: 0xff4040,
  tracer: 0xfff3b0,
  selected: 0xffffff,
};

const NADE_COLORS: Record<string, number> = {
  smoke: 0xd6dde6,
  flash: 0xffffff,
  he: 0xff5d4a,
  molotov: 0xff8a1f,
  incendiary: 0xff8a1f,
  decoy: 0x9aa4b5,
};

const DOT = 8;
const CONE_LEN = 34;
const CONE_HALF = (28 * Math.PI) / 180;
const TRACER_TICKS = 6;
const TRACER_LEN = 1200; // world units when no hit

/**
 * Draws the radar, players, bomb, deaths and tracers with PixiJS (WebGL).
 * Coordinates inside `world` are radar pixels (0..1024 per level). The camera is the
 * `world` container's position and scale.
 */
export class MapRenderer {
  private app = new Application();
  private world = new Container();
  private radarLayer = new Container();
  private fx = new Graphics();
  private dots = new Graphics();
  private labelLayer = new Container();
  private labels: Text[] = [];
  private heatSprite = new Sprite();
  private heat: { points: HeatPoint[]; kind: HeatKind; lines: boolean } | null = null;
  private map: MapInfo | null = null;
  private levels = 1;
  private zoom = 1;
  private fitScale = 1;
  private destroyed = false;
  /** Area to frame when fitting, in radar pixels: where players actually went. */
  private focus: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private ready: Promise<void>;
  selected = -1;

  constructor(
    private host: HTMLElement,
    /** Screen space covered by overlay panels; the map is framed inside what's left. */
    private insets = { left: 0, right: 0, top: 0, bottom: 0 },
  ) {
    this.ready = this.init();
  }

  private async init() {
    // Labels are drawn in Barlow Condensed; make sure it's loaded before the first text render.
    await document.fonts?.load('600 28px "Barlow Condensed"').catch(() => undefined);
    await this.app.init({
      resizeTo: this.host,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
    });
    if (this.destroyed) {
      this.app.destroy(true);
      return;
    }
    this.host.appendChild(this.app.canvas);
    this.world.addChild(this.radarLayer, this.heatSprite, this.fx, this.dots, this.labelLayer);
    this.app.stage.addChild(this.world);
    this.app.ticker.stop(); // we render on the playback clock instead
    this.bindCamera();
    new ResizeObserver(() => this.fit()).observe(this.host);
  }

  async setMap(map: MapInfo, replay?: Replay) {
    await this.ready;
    if (this.destroyed) return;
    this.map = map;
    this.radarLayer.removeChildren();
    const urls = [map.radar, ...(map.radarLower ? [map.radarLower] : [])];
    const textures = await Promise.all(urls.map((u) => Assets.load<Texture>(u)));
    textures.forEach((tex, i) => {
      const s = new Sprite(tex);
      s.width = RADAR_SIZE;
      s.height = RADAR_SIZE;
      s.x = i * RADAR_SIZE;
      this.radarLayer.addChild(s);
    });
    this.levels = textures.length;
    this.focus = null;
    if (replay) this.focusOn(replay);
    else this.fit();
    if (this.heat) this.setHeatmap(this.heat);
  }

  /** Frames the part of the radar players actually used, so big empty margins don't waste space. */
  focusOn(replay: Replay) {
    if (!this.map) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of replay.rounds) {
      const t = r.tracks;
      for (let i = 0; i < t.x.length; i += 3) {
        if (!(t.flags[i] & FLAG_ALIVE)) continue;
        const [x, y] = this.toScreen(t.x[i], t.y[i], t.z[i]);
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (!isFinite(x0)) return;
    const pad = 60;
    this.focus = { x0: Math.max(0, x0 - pad), y0: Math.max(0, y0 - pad), x1: Math.min(RADAR_SIZE * this.levels, x1 + pad), y1: Math.min(RADAR_SIZE, y1 + pad) };
    this.fit();
  }

  /** Fits the radar(s) to the canvas and resets zoom. */
  fit() {
    if (!this.app.renderer) return;
    // Drop side insets on narrow screens, where the panels move below the map.
    const ins = this.app.screen.width > 1100 ? this.insets : { left: 0, right: 0, top: this.insets.top, bottom: this.insets.bottom };
    const w = this.app.screen.width - ins.left - ins.right;
    const h = this.app.screen.height - ins.top - ins.bottom;
    const f = this.focus ?? { x0: 0, y0: 0, x1: RADAR_SIZE * this.levels, y1: RADAR_SIZE };
    const cw = f.x1 - f.x0;
    const ch = f.y1 - f.y0;
    this.fitScale = Math.min(w / cw, h / ch) * 0.98;
    this.zoom = 1;
    this.world.scale.set(this.fitScale);
    this.world.position.set(
      ins.left + (w - cw * this.fitScale) / 2 - f.x0 * this.fitScale,
      ins.top + (h - ch * this.fitScale) / 2 - f.y0 * this.fitScale,
    );
  }

  private bindCamera() {
    const canvas = this.app.canvas;
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0015);
        const newZoom = Math.max(0.5, Math.min(8, this.zoom * factor));
        const k = newZoom / this.zoom;
        this.zoom = newZoom;
        this.world.scale.set(this.fitScale * this.zoom);
        this.world.position.set(mx - (mx - this.world.x) * k, my - (my - this.world.y) * k);
      },
      { passive: false },
    );
    let drag: { x: number; y: number } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      this.world.x += e.clientX - drag.x;
      this.world.y += e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener("pointerup", () => (drag = null));
    canvas.addEventListener("dblclick", () => this.fit());
  }

  /** Radar-pixel position for a world position, picking the level for multi-level maps. */
  private toScreen(x: number, y: number, z: number): [number, number] {
    const map = this.map!;
    const [px, py] = worldToRadar(map, x, y);
    return [px + (this.levels > 1 && isLowerLevel(map, z) ? RADAR_SIZE : 0), py];
  }

  /** Switches to heatmap mode with these points, or back to the live replay with null. */
  setHeatmap(heat: { points: HeatPoint[]; kind: HeatKind; lines: boolean } | null) {
    this.heat = heat;
    if (this.heatSprite.texture && this.heatSprite.texture !== Texture.EMPTY) this.heatSprite.texture.destroy(true);
    this.heatSprite.texture = Texture.EMPTY;
    this.heatSprite.visible = false;
    if (!heat || !this.map) return;
    const pts = heat.points.map((p) => this.toScreen(...p.pos));
    const canvas = renderHeatCanvas(pts, RADAR_SIZE * this.levels, RADAR_SIZE);
    this.heatSprite.texture = Texture.from(canvas);
    this.heatSprite.width = RADAR_SIZE * this.levels;
    this.heatSprite.height = RADAR_SIZE;
    this.heatSprite.visible = true;
  }

  private renderHeat() {
    const h = this.heat!;
    const inv = 1 / this.zoom;
    const fx = this.fx.clear();
    const dots = this.dots.clear();
    for (const l of this.labels) l.visible = false;
    for (const p of h.points) {
      const [x, y] = this.toScreen(...p.pos);
      const c = p.side === TEAM_CT ? COLORS.ct : COLORS.t;
      if (h.lines && p.other) {
        const [ox, oy] = this.toScreen(...p.other);
        fx.moveTo(x, y).lineTo(ox, oy).stroke({ width: 1.3 * inv, color: c, alpha: 0.6 });
      }
      if (h.kind === "deaths") {
        const r = 3.2 * inv;
        dots.moveTo(x - r, y - r).lineTo(x + r, y + r).moveTo(x + r, y - r).lineTo(x - r, y + r).stroke({ width: 1.6 * inv, color: c, alpha: 0.95 });
      } else {
        dots.circle(x, y, 2.6 * inv).fill({ color: c, alpha: 0.95 }).stroke({ width: 1 * inv, color: 0x000000, alpha: 0.7 });
      }
    }
    this.app.render();
  }

  render(replay: Replay, s: ViewState) {
    if (!this.map || !this.app.renderer) return;
    if (this.heat) return this.renderHeat();
    const inv = 1 / this.zoom; // keep markers a constant size on screen while zooming
    const fx = this.fx.clear();
    const dots = this.dots.clear();
    const P = replay.players.length;

    // Deaths this round.
    for (const k of s.kills) {
      const [x, y] = this.toScreen(...k.victimPos);
      const victimTeam = s.frames.find((f) => f.index === k.victim)?.team;
      const c = victimTeam === TEAM_CT ? COLORS.ct : COLORS.t;
      const r = 4.5 * inv;
      fx.circle(x, y, r * 1.9).fill({ color: 0x000000, alpha: 0.35 });
      fx.moveTo(x - r, y - r).lineTo(x + r, y + r).moveTo(x + r, y - r).lineTo(x - r, y + r).stroke({ width: 2.2 * inv, color: c, alpha: 0.85, cap: "round" });
    }

    this.drawGrenades(fx, s, inv);

    // Shot tracers: from the shooter along their view; end on the victim if the shot hit.
    const byIndex = new Map(s.frames.map((f) => [f.index, f]));
    for (const e of s.round.events) {
      if (e.tick > s.tick) break;
      if (e.type !== "shot" || e.tick < s.tick - TRACER_TICKS || isUtility(e.weapon)) continue;
      const f = byIndex.get(e.player);
      if (!f) continue;
      const hit = s.round.events.find((h) => h.type === "hurt" && h.attacker === e.player && Math.abs(h.tick - e.tick) <= 1);
      const victim = hit && hit.type === "hurt" ? byIndex.get(hit.victim) : undefined;
      const [x0, y0] = this.toScreen(f.x, f.y, f.z);
      let x1: number, y1: number;
      if (victim) [x1, y1] = this.toScreen(victim.x, victim.y, victim.z);
      else {
        const a = (f.yaw * Math.PI) / 180;
        [x1, y1] = this.toScreen(f.x + Math.cos(a) * TRACER_LEN, f.y + Math.sin(a) * TRACER_LEN, f.z);
      }
      const alpha = 1 - (s.tick - e.tick) / TRACER_TICKS;
      fx.moveTo(x0, y0).lineTo(x1, y1).stroke({ width: 1.5 * inv, color: COLORS.tracer, alpha: 0.8 * alpha });
    }

    // Bomb on the ground / planted.
    const b = s.bomb;
    if (b && b.kind !== "carried") {
      const [x, y] = this.toScreen(...b.pos);
      const r = 6 * inv;
      const color = b.kind === "defused" ? COLORS.ct : COLORS.bomb;
      if (b.kind === "planted") {
        const pulse = 0.5 + 0.5 * Math.sin(s.tick / 8);
        fx.circle(x, y, r * (1.8 + pulse)).stroke({ width: 1.5 * inv, color, alpha: 0.6 });
      }
      fx.rect(x - r, y - r * 0.7, r * 2, r * 1.4).fill({ color, alpha: b.kind === "exploded" ? 0.4 : 1 }).stroke({ width: 1 * inv, color: 0x000000 });
    }

    // Players.
    while (this.labels.length < P) {
      const t = new Text({ text: "", style: { fontFamily: "Barlow Condensed, system-ui, sans-serif", fontWeight: "600", fontSize: 28, letterSpacing: 1, fill: 0xffffff, stroke: { color: 0x05070a, width: 6, join: "round" } } });
      t.anchor.set(0.5, 0);
      this.labels.push(t);
      this.labelLayer.addChild(t);
    }
    for (const l of this.labels) l.visible = false;
    for (const f of s.frames) {
      if (!(f.flags & FLAG_ALIVE)) continue;
      const [x, y] = this.toScreen(f.x, f.y, f.z);
      const color = f.team === TEAM_CT ? COLORS.ct : COLORS.t;
      const a = (-f.yaw * Math.PI) / 180; // screen y points down
      const r = DOT * inv;
      const cl = CONE_LEN * inv;
      // Glow, then view cone (two layers fake a fade-out).
      dots.circle(x, y, r * 2.4).fill({ color, alpha: 0.12 });
      for (const [len, alpha] of [[cl, 0.16], [cl * 0.6, 0.22]] as const) {
        dots
          .moveTo(x, y)
          .lineTo(x + Math.cos(a - CONE_HALF) * len, y + Math.sin(a - CONE_HALF) * len)
          .arc(x, y, len, a - CONE_HALF, a + CONE_HALF)
          .lineTo(x, y)
          .fill({ color, alpha });
      }
      // Blind: dot turns white and a white ring drains as the flash wears off.
      const bl = s.blind.get(f.index);
      const flash = bl ? Math.min(1, bl.remaining / 1.5) : 0;
      dots.circle(x, y, r).fill({ color: flash > 0 ? mix(color, 0xffffff, flash) : color }).stroke({ width: 2 * inv, color: 0x0a0d12, alpha: 0.95 });
      if (bl) {
        const rr = r + 6 * inv;
        dots.circle(x, y, rr).stroke({ width: 1.5 * inv, color: 0xffffff, alpha: 0.15 });
        dots
          .moveTo(x, y - rr)
          .arc(x, y, rr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (bl.remaining / bl.duration))
          .stroke({ width: 2.5 * inv, color: 0xffffff, alpha: 0.9 });
      }
      // HP ring.
      if (f.health < 100) {
        const rr = r + 2.5 * inv;
        // moveTo first: arc() otherwise joins the previous path with a straight line.
        dots
          .moveTo(x, y - rr)
          .arc(x, y, rr, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * f.health) / 100)
          .stroke({ width: 2 * inv, color: hpColor(f.health) });
      }
      if (f.index === this.selected) dots.circle(x, y, r + 6 * inv).stroke({ width: 2 * inv, color: COLORS.selected });
      if (s.bomb?.kind === "carried" && s.bomb.player === f.index) {
        dots.rect(x + r * 0.4, y + r * 0.4, r * 1.1, r * 0.8).fill({ color: COLORS.bomb }).stroke({ width: 1 * inv, color: 0x000000 });
      }
      const label = this.labels[f.index];
      label.visible = true;
      label.text = replay.players[f.index].name;
      label.alpha = this.selected < 0 || this.selected === f.index ? 1 : 0.55;
      label.scale.set(0.5 * inv);
      label.position.set(x, y + r + 2 * inv);
    }

    this.app.render();
  }

  private drawGrenades(g: Graphics, s: ViewState, inv: number) {
    const map = this.map!;
    const t = s.tick;
    const path = s.round.tracks.grenadePath;
    const units = (u: number) => u / map.scale;
    for (const n of s.round.grenades) {
      if (n.pathStartTick > t) break;
      const color = NADE_COLORS[n.kind];
      const detonated = n.detonateTick >= 0 && t >= n.detonateTick;

      // Effect on the ground.
      if (detonated && n.detonatePos) {
        const [x, y] = this.toScreen(...n.detonatePos);
        const age = (t - n.detonateTick) / 64;
        const left = (n.endTick - t) / 64;
        if (n.kind === "smoke" && t < n.endTick) {
          const k = Math.min(1, age / 0.6) * Math.min(1, left / 1.2);
          const rad = units(144) * (0.6 + 0.4 * Math.min(1, age / 0.6));
          g.circle(x, y, rad).fill({ color: 0xc9d1dc, alpha: 0.55 * k });
          g.circle(x, y, rad * 0.7).fill({ color: 0xe8edf3, alpha: 0.35 * k });
          g.circle(x, y, rad).stroke({ width: 1.5 * inv, color: this.teamColorOf(s, n.thrower), alpha: 0.6 * k });
        } else if ((n.kind === "molotov" || n.kind === "incendiary") && t < n.endTick) {
          const k = Math.min(1, age / 0.3) * Math.min(1, left / 0.8);
          const flicker = 0.85 + 0.15 * Math.sin(t * 0.9) * Math.sin(t * 0.37);
          const rad = units(125) * (0.5 + 0.5 * Math.min(1, age / 1.5));
          g.circle(x, y, rad).fill({ color: 0xff5a1f, alpha: 0.38 * k * flicker });
          g.circle(x, y, rad * 0.6).fill({ color: 0xffb02e, alpha: 0.45 * k * flicker });
          g.circle(x, y, rad).stroke({ width: 1.5 * inv, color: 0xff7a2f, alpha: 0.8 * k });
        } else if (n.kind === "he" && age < 0.6) {
          const k = age / 0.6;
          g.circle(x, y, units(60 + 300 * k)).stroke({ width: 3 * inv, color, alpha: 1 - k });
          g.circle(x, y, units(40 + 120 * k)).fill({ color, alpha: 0.5 * (1 - k) });
        } else if (n.kind === "flash" && age < 0.45) {
          const k = age / 0.45;
          g.circle(x, y, units(40 + 260 * k)).fill({ color: 0xffffff, alpha: 0.55 * (1 - k) });
        } else if (n.kind === "decoy" && t < n.endTick) {
          g.circle(x, y, 3 * inv).fill({ color, alpha: 0.8 });
        }
      }

      // Flight: trail plus the grenade itself. The trail lingers briefly after it lands.
      const flightEnd = n.pathStartTick + (n.pathCount - 1) * n.pathStride;
      const linger = detonated ? 1 - (t - Math.max(flightEnd, n.detonateTick)) / 64 : 1;
      if (linger <= 0 || n.pathCount < 2) continue;
      const upto = Math.min(n.pathCount - 1, Math.floor((t - n.pathStartTick) / n.pathStride));
      const o = n.pathOffset * 3;
      let [px, py] = this.toScreen(path[o], path[o + 1], path[o + 2]);
      g.moveTo(px, py);
      for (let i = 1; i <= upto; i++) {
        [px, py] = this.toScreen(path[o + i * 3], path[o + i * 3 + 1], path[o + i * 3 + 2]);
        g.lineTo(px, py);
      }
      g.stroke({ width: 1.6 * inv, color, alpha: 0.75 * linger });
      if (!detonated || t <= flightEnd) {
        g.circle(px, py, 3.2 * inv).fill({ color }).stroke({ width: 1 * inv, color: 0x000000, alpha: 0.8 });
      }
    }
  }

  private teamColorOf(s: ViewState, player: number) {
    const f = s.frames.find((p) => p.index === player);
    return f?.team === TEAM_CT ? COLORS.ct : COLORS.t;
  }

  destroy() {
    this.destroyed = true;
    if (this.app.renderer) this.app.destroy(true, { children: true });
  }
}

function isUtility(weapon: string) {
  return /grenade|flashbang|molotov|incgrenade|decoy|knife|bayonet|c4|taser/i.test(weapon);
}

function hpColor(hp: number) {
  return hp > 60 ? 0x4cd964 : hp > 25 ? 0xffcc00 : 0xff3b30;
}

function mix(a: number, b: number, k: number) {
  const ch = (c: number, s: number) => (c >> s) & 255;
  const m = (s: number) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * k) << s;
  return m(16) | m(8) | m(0);
}
