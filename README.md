# CS2 2D Replay Viewer

Watch CS2 demos as a 2D top-down replay. Phase 1 is a static website: drop a `.dem` file on the
page, it's parsed in your browser (nothing is uploaded) and played back on the map's radar.

## Run it

```sh
pnpm install
pnpm dev          # http://localhost:5173
pnpm build        # static site in apps/web/dist (deploys to Cloudflare Pages as-is)
pnpm test         # unit tests
pnpm typecheck
```

Parse a demo from the command line (prints rounds, scores and replay size):

```sh
pnpm --filter @cs2v/parser parse path/to/match.dem [out.cs2r]
```

## Layout

One codebase, so the Tauri desktop app (Phase 3) can reuse everything:

| Path | What it is |
| --- | --- |
| `packages/replay-format` | The compact replay format: types, binary encode/decode, gzip, interpolation, world-to-radar math. No browser or Node APIs beyond `CompressionStream`. |
| `packages/parser` | Turns a demo into a replay. `build-replay.ts` is runtime-agnostic (takes the WASM module); `client.ts` + `worker.ts` run it in a Web Worker. The compiled WASM lives in `wasm/`. |
| `crates/parser-wasm` | Rust source of that WASM: thin bindings over [demoparser2](https://github.com/LaihoE/demoparser)'s parser crate at a pinned commit. |
| `packages/map-data` | Valve radar images and overview calibration (pos_x, pos_y, scale, lower-level split). |
| `packages/player` | Playback clock, PixiJS map renderer, and the React viewer (scoreboard, kill feed, timeline). |
| `apps/web` | The website shell. Only `src/demo-source/` is web-specific (drag and drop, file picker, unzip). The desktop app will swap that for a folder scanner. |

## How it works

1. The worker runs two passes of demoparser2 (compiled to WASM): player state every 4th tick
   (16 Hz: position, view angle, health, armor, money, weapon, flash) and the game events
   (rounds, kills, damage, shots, bomb).
2. `build-replay.ts` cuts that into rounds (dropping warm-up and restarted rounds), follows teams
   across half-time for the score, and packs each round into typed arrays. A 283 MB pro demo
   becomes about 9 MB raw / 2.6 MB gzipped, and parses in about 10 s in Chrome.
3. Each shot also carries the shooter's speed, crouch, scope and aim at that exact tick, and the
   16 Hz samples record who had whom spotted. The Duels panel (`packages/player/src/duels.ts`)
   uses this to find every rifle 1v1 that ended in a kill, grade each shot as accurate (speed at or
   below 34% of the weapon's top speed) or not, and show who saw whom first. Thresholds and the
   rifle list live in `DUEL_CONFIG` and `DUEL_WEAPONS` at the top of that file.
4. The player keeps the current tick as a decimal, interpolates between samples every frame, and
   draws with WebGL. React re-renders the panels about 10 times a second.

## Updating after a CS2 patch

- **Demo won't parse**: bump `DEMOPARSER_REV` in `crates/parser-wasm/build.sh` to a newer
  demoparser2 commit and run `pnpm wasm` (needs Rust with the `wasm32-unknown-unknown` target,
  `protoc`, and `cargo install wasm-bindgen-cli --version 0.2.100`). Commit the new files in
  `packages/parser/wasm/`.
- **Map changed or new map**: add it to `MAPS` in `scripts/update-maps.mjs` and run `pnpm maps`.

## Keyboard

Space play/pause · ← → 5 s (Shift: 1 s) · ↑ ↓ speed · `,` `.` step · `[` `]` previous/next round ·
`D` duels ·
mouse wheel zoom · drag to pan · double-click to reset the view.

## Credits

Parsing by [demoparser2](https://github.com/LaihoE/demoparser) (MIT). Radar images and calibration
© Valve Corporation, via [cs2-map-icons](https://github.com/MurkyYT/cs2-map-icons). Not affiliated
with Valve. This is a free, non-commercial tool.
