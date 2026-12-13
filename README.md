# CS2 2D Replay Viewer

**[Download for Windows (x64)](https://github.com/TimHyatt707/cs2-2d-viewer/releases/latest/download/CS2-2D-Viewer-Setup.exe)** · [Portable ZIP](https://github.com/TimHyatt707/cs2-2d-viewer/releases/latest/download/CS2-2D-Viewer-portable.zip) · [Viewer only (.exe)](https://github.com/TimHyatt707/cs2-2d-viewer/releases/latest/download/CS2-2D-Viewer-portable.exe)

Watch CS2 demos as a 2D top-down replay. Phase 1 is a static website: drop a `.dem` file on the
page, it's parsed in your browser (nothing is uploaded) and played back on the map's radar.

There's also a **Windows app** (`apps/desktop`) that finds your demos on its own: it looks up
every Steam library (registry plus `libraryfolders.vdf`), lists the demos in CS2's
`game\csgo` and `game\csgo\replays` folders, and adds new ones as soon as CS2 downloads them.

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

## Windows app

The links above always point to the latest successful Windows build from main. Use the installer or extract the entire portable ZIP to include the match bot. The standalone EXE runs without the bundled bot. All versions require WebView2. Each desktop-v* tag also gets its own release.

Build it yourself on Windows (needs Rust and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)):

```sh
pnpm install
pnpm --filter @cs2v/desktop dev     # opens the app against the Vite dev server
pnpm --filter @cs2v/desktop build   # apps/desktop/src-tauri/target/release
```

It's a [Tauri 2](https://v2.tauri.app) shell around the same website build. The Rust side
(`apps/desktop/src-tauri/src`) finds the Steam libraries, lists and reads demos, reads the map name
from each demo's header, and watches the folders. The website switches to that source when it runs
inside the app (`apps/web/src/demo-source/desktop.ts`, `DesktopDemos.tsx`). Folders added with
**Add folder** are remembered.

## Match bot: download your matchmaking demos automatically

The optional match bot (`match-bot/`) uses a separate free Steam bot account to follow your CS2
match history, the same way Leetify and similar sites do. It saves every new Premier and
competitive demo as a `.dem` before Valve deletes it. In the Windows app's **Match bot** panel you
see what it has found, open matches, log the bot account in, follow players and fetch older
matches.

Ways to run it:

- **Inside the Windows app**, nothing else to install: **Match bot** → **Inside this app**. It
  runs while the app is open, or in the system tray.
- **As an always-on Docker service on your PC**: **Match bot** → **Docker service, always on**
  (needs Docker Desktop), or the install script (`match-bot/install.ps1` on Windows,
  `match-bot/install.sh` on Linux and macOS).
- **On a server** (home server, NAS, Proxmox VM or LXC), with the app connecting over your
  network: follow the step-by-step [server install guide](match-bot/INSTALL-DOCKER.md).

Setup details, the bot account, commands and the API: [match-bot/README.md](match-bot/README.md).

## Layout

One codebase, shared by the website and the Windows app:

| Path | What it is |
| --- | --- |
| `packages/replay-format` | The compact replay format: types, binary encode/decode, gzip, interpolation, world-to-radar math. No browser or Node APIs beyond `CompressionStream`. |
| `packages/parser` | Turns a demo into a replay. `build-replay.ts` is runtime-agnostic (takes the WASM module); `client.ts` + `worker.ts` run it in a Web Worker. The compiled WASM lives in `wasm/`. |
| `crates/parser-wasm` | Rust source of that WASM: thin bindings over [demoparser2](https://github.com/LaihoE/demoparser)'s parser crate at a pinned commit. |
| `packages/map-data` | Valve radar images and overview calibration (pos_x, pos_y, scale, lower-level split). |
| `packages/player` | Playback clock, PixiJS map renderer, and the React viewer (scoreboard, kill feed, timeline). |
| `apps/web` | The website shell. `src/demo-source/` is where demos come from: drag and drop, file picker and unzip on the web; Steam folder scanning in the app. |
| `apps/desktop` | The Windows app: Tauri config, icons and the Rust commands for finding, listing, reading and watching demos. |
| `match-bot` | Optional match bot that follows your match history with a Steam bot account and downloads each new demo; runs inside the Windows app or in Docker ([README](match-bot/README.md), [server guide](match-bot/INSTALL-DOCKER.md)). Standalone Node project, not part of the pnpm workspace. |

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
