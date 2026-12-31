# Dicesuki - 3D Dice Simulator

A physics-based 3D dice-rolling PWA with single-player and multiplayer support.

Dice physics run in one shared Rust core, `dicesuki-core`, compiled to two targets from a
single source (see [Shared-ADR-007](docs/adrs/shared)):

- **Solo** runs that core as a **WASM room** inside a Web Worker in the browser — no network,
  no local server. `npm run dev` is all solo needs.
- **Multiplayer** runs the same core as a **native Rust/Axum server** that owns physics and
  streams server-authoritative snapshots (60Hz) over a WebSocket room protocol.

Both modes flow through the identical room protocol; they differ only in player count and where
the room runs, never in code path.

## Playing together

The app opens on your own table, ready to roll. To play with others, tap **Rooms** at the top and choose **Create**. Enter a display name and leave the room **Unlisted** to keep it out of public browsing. Share the link or code from the invite sheet. Friends can follow the link, or tap **Rooms** and paste the code or link. Room codes are case-sensitive. In a room, the same button shows the code. Tap it to see who's connected or to leave.

On a phone, **Shake** turns tilt and shake controls on or off. Tap the result to change dice, group terms or add a bonus. **Saved** opens your roll library. See [Editing a roll](docs/guides/saved-rolls.md#editing-a-roll) for a worked example. Rooms share the dice and faces; your saved formula and its bonuses stay private.

## Quick Start

```bash
npm install       # install dependencies
npm run dev       # start the dev server (solo runs entirely in-browser)
npm test          # run unit tests (Vitest)
npm run build     # production build
npm run preview   # preview the production build
```

To rebuild the committed WASM room artifacts after changing `server/core` or `server/wasm`:

```bash
npm run build:wasm-room
```

## Commands

| Command | Description |
|---------|-------------|
| `npm test` | Run unit tests (Vitest) |
| `npm run build` | Production build |
| `npm run dev` | Start dev server |
| `npm run test:e2e:calculator` | Check score editing, saved sets, history and a fresh roll after reload in Chrome |
| `npm run test:e2e:rooms` | Check room codes, invite links and public discovery with two browsers and a running local server |
| `npm run test:e2e:shake` | Check that Shake decides whether moving the phone moves the dice, using Chrome's simulated motion sensor |
| `~/.cargo/bin/cargo test` | Run server tests (from `server/`) |

> `cargo` is not on `PATH` in this environment — use `~/.cargo/bin/cargo` for server commands.

These phone suites use installed Chrome for WebGL. Start the Rust server with `npm run dev:server` before running `npm run test:e2e:rooms` in another terminal. If you already have a local server on a different port, use `PLAYWRIGHT_ROOM_PORT=8081 npm run test:e2e:rooms` with that port instead. The room tests block off-machine connections. The calculator and Shake tests use the bundled WASM room and need no server.

## Woodland Scene Experiment

Choose **Sunlit Glade** in Settings → Change Theme. The scene quality follows the
existing device tier, with compact/coarse-pointer devices capped below desktop
quality. `?lodTier=low`, `mid`, or `high` makes tier comparisons reproducible;
reduced-motion preferences stop ambient animation.

The wood D6 authoring proof is local-only. Generate the files with the pipeline
under `scripts/environment-assets/`, then run
`node scripts/environment-assets/wood-d6-variants.mjs`, open `/?woodlandDice=1`
and add a basic D6. Vite serves only the raw GLB/metadata and two explicitly
allowlisted tier variants from the ignored
`.artifacts/theme-workshop/experiments/woodland/` directory. The endpoint does not
exist in production builds; it cannot load arbitrary paths or replace owned or
network dice. No new environment variables are required by this route.

Run `node scripts/environment-performance.mjs` for repeated idle/rolling frame
cadence and draw-work samples. `PERF_URL`, `PERF_OUT`, `PERF_THEME`, `PERF_CHROME`,
and optional `PERF_CDP` select the local origin, output file, theme, Chrome
executable and a physical-device debugging connection. These are benchmark
process settings, not app configuration. See the
[execution plan](docs/exec-plans/active/woodland-environment.md) for measurement
limits and asset provenance.
The [prototype evidence](docs/guides/woodland-prototype-evidence.md) records
rendered checks, rejected measurements and remaining device/art acceptance.

`node scripts/capture-meadow-proof.mjs` checks full-floor blade coverage and
actual center-region grass motion, with particles hidden. Set `MEADOW_VIDEO=1`
to also render a four-second, 30 fps wind study with ffmpeg. Frames use fixed
shader times from the real scene; the encoded clip is visual evidence, not a
real-time frame-rate measurement. Outputs stay in the ignored woodland tree.

`MEADOW_VIDEO=1 node scripts/capture-grass-reaction.mjs` isolates dice-driven
compression and recovery through the live renderer. It pauses incoming worker
messages only in that disposable test page and feeds controlled snapshots;
the resulting clip is not a real physics roll. The normal table uses the live
room snapshots, with grass and dice sharing the interpolation clock.

## Tech Stack

- **Frontend**: React 19 + TypeScript, Vite, Tailwind CSS
- **3D rendering**: Three.js via `@react-three/fiber` v9 (+ drei)
- **Physics**: Rapier, run inside `dicesuki-core` (never client-side) — one engine for solo and multiplayer
- **State**: Zustand
- **Multiplayer server**: Rust + Axum + Tokio (`server/`)
- **Identity & durable data**: Supabase (Discord OAuth, Postgres with RLS)
- **PWA**: `vite-plugin-pwa`
- **Payments** (planned): Xsolla

## Project Structure

```
src/           → React frontend (components, hooks, stores, lib, config, themes)
server/        → Rust/Axum multiplayer server (native binary in server/src)
server/core/   → dicesuki-core: shared physics/room engine (native + WASM targets)
server/wasm/   → wasm-bindgen host for the in-browser room worker
supabase/      → database migrations
docs/          → guides and ADRs
```

## Documentation

- **Guides**: [docs/guides/](docs/guides/) — [testing](docs/guides/testing.md),
  [server](docs/guides/server.md), [debugging](docs/guides/debugging.md),
  [patterns](docs/guides/patterns.md), [tech stack](docs/guides/tech-stack.md),
  [deployment](docs/guides/deployment.md), and more (see [index](docs/guides/index.md)).
- **Architecture Decision Records**: [docs/adrs/](docs/adrs/) — the authoritative source for
  architecture rules ([.claude/rules/architecture.md](.claude/rules/architecture.md)).
- **Contributor map**: [CLAUDE.md](CLAUDE.md).

## License

Application code: MIT. Monster Manual data has separate licenses: the 5e SRD 5.1 (2014) mechanics are CC BY 4.0; the adapted PF2e Remaster mechanics are ORC Licensed Material. Attribution, unchanged upstream notice, publication supplement and ORC license copy are bundled under [public/licenses/monster-manual](public/licenses/monster-manual/).

## Monster manual

Open **Saved rolls → Monster rolls → Monster manual**. It has all 334 monsters from the 5e SRD 5.1 (2014) and five from Pathfinder 2e Remaster, with search and filters for game, challenge rating and type. Every page rolls: attacks, damage, saves, initiative, recharges and, where supported, spells. A roll replaces only your own dice.

The star saves a whole monster under **Monster rolls**. There are no saved single rolls. A saved monster always shows the current manual entry, and falls back to its own stored copy if the manual ever drops it. Reopening Saved rolls returns to the monster you last rolled.

The player still decides critical damage, multiattack order, conditions and most spells. Only the Priest and Kobold Cavern Mage have spells you can roll; other casters roll their spell attack and list their spells.

### Monster data

- `node scripts/monster-manual/import-srd.mjs` builds `src/generated/monsterManual5e.json` from one pinned file and checks its SHA-256. Dice come from the stat block text, because the source's own dice fields leave out about a hundred, such as spider poison and metallic dragon breath. Each place the two disagree is listed in `scripts/monster-manual/srd-differences.json`. A new disagreement stops the import until someone checks it and reruns with `--review`.
- `node scripts/monster-manual/import.mjs --online` builds the Pathfinder creatures and the Priest's and Kobold Cavern Mage's spells. The Priest comes from a live address, so its SHA-256 check fails if the source changes.
- `src/lib/monsterManual/catalog.ts` is large and loads only with the monster screens. Nothing the app needs at startup may import it.

### Roll library

Groups and saved monsters stay on the device, separately for guests and each account (`dicesuki-roll-library:v1:*`). They do not sync. Removing a group moves its rolls to Ungrouped. Limits: 50 groups, 50 saved monsters, 1,000 memberships and 2 MiB per account. If stored data cannot be read, the library becomes read-only rather than overwriting it.

`npm run test:e2e:monster-manual` covers finding, rolling, saving, renaming and removing monsters on the real dice table.
