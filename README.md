# NULLPOINT

A browser-based, third-person, multiplayer shooter. Personal project, single
developer, built for entertainment.

> **Status: playable single-player combat prototype.** Phases 1 and 2 are
> complete — a third-person character with movement, camera, physics and
> animation, plus an assault rifle with aiming, hitscan, damage, reloading and
> training targets, on a designed combat map (**Map 01 “Substation”**), plus a
> combat sandbox: moving targets, a training bot that
> chases and shoots back, and player health with death and respawn. The real
> rigged humanoid has full generated locomotion — idle, walk, run, sprint,
> crouch, jump, fall and landing.
>
> **Phase 3 (Server Core & Transport) was formally completed on 2026-12-19:** an authoritative Node
> server accepts WebSocket connections, validates every frame, simulates
> movement at a fixed 60 Hz and broadcasts snapshots.
>
> **Phase 4 (Networked Movement) was formally completed on 2026-12-21:** up
> to 8 browsers join one server, each predicts its own movement and sees the
> others move. No Firebase yet.
>
> **Phase 5 (Combat) was formally completed on 2026-12-23:** server-decided
> shooting, health, death and respawn work between browsers. Known limitations
> are in [PROJECT_STATUS.md](PROJECT_STATUS.md).
>
> **Phase 6 (World Foundation and Asset Pipeline) started on 2026-12-23.** Its
> first milestone, movement fixes and a performance baseline, is in progress.

---

## Running

```
npm run dev          # client dev server (Vite)
npm run dev:server   # authoritative game server, ws://127.0.0.1:8080
```

The game server listens on `NULLPOINT_PORT` (default 8080) for both WebSocket
connections and `GET /health`, a JSON report of tick rate, room count, players
and uptime. A room holds at most 8 players.

Its defaults are the safe ones; each relaxation is an explicit setting:

| Setting | Default | To change |
| ------- | ------- | --------- |
| Interface | `127.0.0.1` — this machine only | `NULLPOINT_HOST=0.0.0.0` for LAN play (logged as exposed) |
| Development auth (any non-empty token) | **off** | `npm run dev:server` passes `--dev-auth`; or `NULLPOINT_DEV_AUTH=1`. Refused under `NODE_ENV=production` |
| Browser origins | the Vite dev server and `vite preview` on localhost | `NULLPOINT_ALLOWED_ORIGINS`, comma-separated, e.g. `http://192.168.1.10:5173` |

Firebase verification replaces development auth in Phase 7. Local only for now;
TLS and hosting are Phase 10.

## Playing together (local)

Start both servers, then open the client with a `server` and a `name`:

```
npm run dev:server
npm run dev
```

```
http://localhost:5173/?server=ws://localhost:8080&name=alpha
http://localhost:5173/?server=ws://localhost:8080&name=bravo
```

Each tab is one player — open two windows, or two browsers. Without `?server=`
the client starts the single-player sandbox as before. `server` accepts only
`localhost`, `127.0.0.1` and `[::1]`; `name` is the development token and the
name the others see, cleaned up by the server and at most 32 bytes. `F4` shows
the netgraph (latency, bandwidth, prediction corrections). The client plays the
map it loaded — `MAP01` unless `?map=` says otherwise — and refuses a server
running another, so for a server started with `NULLPOINT_MAP=TRAINING` add
`&map=TRAINING`. Players pass through each other. Bots and training targets are
single-player only.

Switching to another tab is safe: a hidden tab stays connected, and one the
browser freezes or that loses its connection gets its own player back, where it
stood, if it returns within two minutes. Closing or reloading the tab leaves the
game.

Vite reloads the client when the code changes; the game server does not. After
changing or pulling anything under `packages/shared` or `packages/server`, stop
the server (`Ctrl+C`) and start it again. Its log line `protocol vN` and
`GET /health`'s `protocolVersion` show which version it is running. A browser
that shows *version mismatch*, or any disconnect on joining, usually means the
two are out of step. Since protocol v3 the server answers a client on another
version with *version mismatch*. A v2 or older server answers a v3 client with
`BadLength: type 0x1 declares …`.

## Maps

`MAP01` — *Substation*, the default. A 48 × 40 m industrial arena: a central
space with low, medium and full-height cover, two flanking routes, an elevated
deck reached by stairs on the east and a ramp on the west, and one long
sightline (~25 m) down the open centre lane. Four spawn points.

`IRON_VEIL` — *Iron Veil*, an industrial complex, in progress. So far a loading
yard and its warehouse, 36 × 28 m, six spawn points. Load it with
`?map=IRON_VEIL`; in multiplayer, start the server with `NULLPOINT_MAP=IRON_VEIL`
and add `&map=IRON_VEIL`.

`TRAINING` — the Phase 1 grey-box test bed and the Phase 2 firing range, kept
because the regression suites are written against its exact geometry. Load it
with `?map=TRAINING`.

## Documents

Read them in this order.

| Document | What it owns |
| -------- | ------------ |
| [CLAUDE.md](CLAUDE.md) | Development rules. **Binding** — these outrank convenience. |
| [PROJECT.md](PROJECT.md) | What the game is, scope, design pillars, open questions |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Client, server, networking, physics, assets, Firebase, testing |
| [PROJECT_STATUS.md](PROJECT_STATUS.md) | Phases, exit criteria, current state |
| [NETWORK_PROTOCOL.md](NETWORK_PROTOCOL.md) | Wire format, message contracts, validation |
| [ASSET_CREDITS.md](ASSET_CREDITS.md) | Every third-party asset and its license |

## Stack

TypeScript · Three.js · Rapier · Node.js · WebSockets (`ws`) · Firebase ·
Vite · Playwright · Git

Adding anything to this list requires explicit approval — see `CLAUDE.md` §4.

## Layout

```
packages/shared    Protocol, simulation, math, constants — imported by both sides
packages/client    Browser: Three.js rendering, input, prediction
packages/server    Node.js: authoritative Rapier simulation, WebSocket transport
assets/            Source art (committed) and built runtime assets (ignored)
tools/             Asset pipeline, Blender runner, benchmark
tests/             unit · integration · soak · e2e
docs/adr/          Architecture Decision Records
```

`shared` imports nothing. `client` and `server` never import each other.

## Two rules worth repeating

1. **The server is authoritative.** The client renders, predicts and requests.
   It never decides a hit, a death, a score or a spawn.
2. **No phase starts until the developer says so.** See `PROJECT_STATUS.md`.

## Getting started

Requires Node 22 or newer.

```bash
npm install
npm run dev          # http://localhost:5173
```

| Command | What it does |
| ------- | ------------ |
| `npm run dev` | Vite dev server for the client |
| `npm run build` | Production client bundle |
| `npm run preview` | Serve the production bundle |
| `npm run typecheck` | `tsc --noEmit` across every package |
| `npm test` | Unit tests (Node's built-in runner) |
| `npm run test:integration` | Real server and real sockets, on an injected clock |
| `npm run test:soak` | 60 s real-time tick-rate measurement (not part of the regular suites) |
| `npm run test:e2e` | Playwright end-to-end tests |
| `npm run assets` | Checks and builds the 3D models, and halves the character's large textures. Run by `dev`, `build` and `benchmark` themselves; needs no Blender. `-- --check` only checks |
| `npm run blender -- <script.py>` | Runs a Blender 5.2 script without its window (`NULLPOINT_BLENDER` says where Blender is) |
| `npm run benchmark` | Performance on this machine's real browser and GPU ([BENCHMARK.md](BENCHMARK.md)). `-- --map IRON_VEIL` for that map |
| `npm run benchmark:textures` | What the character's textures take on an NVIDIA card ([report](docs/texture-compression.md)) |
| `npm run benchmark:ktx2` | The KTX2 trial: `-- png`, `encode`, `sizes`, `load` or `quality`, with case letters. Needs KTX-Software 4.4.2 |
| `npm run benchmark:pose` | What posing the characters costs, by part and number of players ([report](docs/pose-performance.md)) |
| `npm run dev:server` | Authoritative game server on port 8080 |

Playwright needs its browser once: `npx playwright install chromium`.

## Controls

| Input | Action |
| ----- | ------ |
| `W` `A` `S` `D` | Move, relative to the camera |
| Mouse | Look (click the canvas to capture the cursor, `Esc` to release). Horizontal and vertical sensitivity are sliders on the pause screen, kept per browser |
| Left mouse | Fire (automatic) |
| Right mouse | Aim |
| `R` | Reload |
| `Shift` | Sprint |
| `Alt` | Walk |
| `Space` | Jump |
| `Ctrl` or `C` | Crouch |
| `F3` | Toggle the development HUD — `npm run dev` only, absent from a production build |
| `F4` | Toggle the netgraph (networked play) |
| `Shift`+`F3` | Toggle the hit volumes — `npm run dev` only, absent from a production build |

The player character is Quaternius's **Superhero Male** (CC0), loaded from
`assets/source/models/`. It ships with no animation clips, so locomotion is
generated from a hand-authored pose library and retargeted onto its skeleton
(`ASSET_CREDITS.md` §6). A procedural rig remains as the fallback if the asset
fails to load.

To use a different character, record it in [ASSET_CREDITS.md](ASSET_CREDITS.md)
first, then follow §6.1 there: a GLB, its URL in `VITE_CHARACTER_GLB`, and a file
describing its skeleton.
