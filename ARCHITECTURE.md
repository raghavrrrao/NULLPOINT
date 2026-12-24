# ARCHITECTURE.md — NULLPOINT

> **Status:** Describes the system as built through Phase 3 (formally complete
> 2026-12-19), and the intended design of what is not built yet. Sections say
> which is which. Where a decision is not yet made it is marked **OPEN** and
> cross-referenced to `PROJECT.md` §6.

---

## 1. Guiding shape

```
                    ┌──────────────────────────────┐
                    │        Firebase              │
                    │  Auth  ·  Firestore          │
                    │  (identity + persistence)    │
                    └───────┬──────────────┬───────┘
                            │              │
                  ID token  │              │  Admin SDK
                  (client)  │              │  (server, verify + write)
                            │              │
┌────────────────────┐      │      ┌───────┴────────────────────┐
│   Browser client   │◄─────┘      │   Node.js game server      │
│                    │             │                            │
│  Three.js render   │             │  Rapier simulation         │
│  Rapier prediction │◄═══════════►│  Room / match state        │
│  Input capture     │  WebSocket  │  Authoritative decisions   │
│  Interpolation     │  (binary)   │  Lag compensation          │
└────────────────────┘             └────────────────────────────┘
                            ▲
                            │
                  ┌─────────┴──────────┐
                  │  packages/shared   │
                  │  protocol · sim ·  │
                  │  math · constants  │
                  └────────────────────┘
```

Two runtimes, one shared core. **The shared package is the contract.** Anything
both sides must agree on — wire format, movement integration, collision shapes,
tunable constants — lives there and is imported by both. Nothing is duplicated.

---

## 2. Repository layout

A single npm workspace monorepo.

```
NULLPOINT/
├── CLAUDE.md                 Development rules (binding)
├── PROJECT.md                What the game is
├── ARCHITECTURE.md           This file
├── PROJECT_STATUS.md         Phases and current state
├── NETWORK_PROTOCOL.md       Wire format
├── ASSET_CREDITS.md          Third-party asset ledger
├── BENCHMARK.md              How performance is measured, and the results
│
├── packages/
│   ├── shared/               Imported by BOTH client and server
│   │   └── src/
│   │       ├── protocol/     Message IDs, encoders, decoders, versioning
│   │       ├── types/        Wire and domain types (single definition)
│   │       ├── constants/    Tick rates, speeds, limits — one source of truth
│   │       ├── math/         Vec3/Quat helpers, fixed-point quantisation
│   │       └── sim/          Deterministic step: movement, collision queries
│   │
│   ├── client/               Browser bundle (Vite)
│   │   └── src/
│   │       ├── core/         Bootstrap, game loop, scene lifecycle
│   │       ├── render/       Three.js: renderer, camera rig, scene graph
│   │       ├── input/        Keyboard/mouse, pointer lock, input buffer
│   │       ├── physics/      Rapier world, colliders, shape queries
│   │       ├── world/        Arena description and construction
│   │       ├── character/    Asset loading, bone mapping, IK, weapon pose, clips
│   │       ├── net/          WebSocket client, prediction, reconciliation (Phase 4)
│   │       ├── entities/     Local view models of replicated entities
│   │       ├── ui/           HUD, menus, DOM overlay
│   │       ├── audio/        Web Audio playback (Phase 9)
│   │       ├── benchmark/    The benchmark's half of the page; only in `--mode benchmark` builds
│   │       └── debug/        Frame meter, dev-only panels (the Shift+F3 hit volumes are render/HitboxView.ts)
│   │
│   └── server/               Node.js authoritative server
│       └── src/
│           ├── net/          HTTP + ws server, sessions, validation, /health
│           ├── sim/          Rapier world, clock, fixed-tick loop, server player
│           ├── rooms/        Room container, player registry, spawning, snapshots
│           ├── combat/       Weapons, health, shot resolution, death and respawn (Phase 5)
│           ├── match/        Match rules, scoring, respawn (Match Flow)
│           ├── persistence/  Firebase Admin, stat writes (Phase 7)
│           └── config/       Env parsing, runtime configuration
│
├── assets/
│   ├── source/               Editable originals (.blend, .wav) — committed
│   ├── manifest/             Asset manifests — committed
│   └── build/                Generated GLB/KTX2 — GITIGNORED
│
├── tools/
│   ├── asset-pipeline/       Source → runtime asset conversion
│   ├── blender/              `npm run blender -- <script.py>`: Blender without its window
│   └── benchmark/            `npm run benchmark`: server, scripted players, sampling, report
│
├── tests/
│   ├── unit/                 Node test runner: protocol, sim, math
│   ├── integration/          Real server, headless clients, no browser
│   ├── soak/                 Real-time measurements, run on demand only
│   ├── e2e/                  Playwright, real browsers
│   └── fixtures/             Shared test data
│
└── docs/
    └── adr/                  Architecture Decision Records
```

**Dependency direction is strictly one-way:**

```
shared  ←  client
shared  ←  server
```

`shared` imports nothing from `client` or `server`. `client` and `server` never
import each other. This is enforced by review, and later by a lint rule.

**How `shared` is consumed (as of Phase 1).** It is resolved as TypeScript
*source* through a path alias — `@nullpoint/shared` → `packages/shared/src` — in
both `tsconfig.json` and `vite.config.ts`, rather than being built to `dist`
first. That keeps hot reload working across the package boundary and removes a
build step that buys nothing while there is only one consumer. The one-way
dependency rule is unchanged.

The server consumes `shared` the same way: `@nullpoint/shared` is an npm
workspace package whose `exports` point at its `src/`, and the server runs as
TypeScript under `node --experimental-strip-types` with no build step. The single
root `tsconfig.json` type-checks shared, client, server, tools and tests together.

---

## 3. The shared package

### 3.1 Why it exists

The single largest failure mode in a predicted-movement shooter is the client
and server disagreeing about what a given input does. The only reliable fix is
to make it impossible: **there is exactly one movement implementation**, in
`shared/src/sim`, and both runtimes call it.

### 3.2 Constraints on shared code

- No DOM, no `window`, no Three.js.
- No Node built-ins (`fs`, `path`, `process`).
- No wall-clock reads. Time is passed in.
- No randomness without an injected, seeded PRNG.
- Pure functions where possible; explicit state objects otherwise.

This keeps it runnable in a browser, in Node, and in a unit test with no
environment at all.

### 3.3 Constants

Every tunable number lives in `shared/src/constants` and is imported. A value
that appears in two files is a bug.

| Constant | Initial value | Notes |
| -------- | ------------- | ----- |
| `SIM_HZ` | 60 | Fixed simulation rate |
| `SIM_DT` | `1 / SIM_HZ` s | Fixed timestep, never variable |
| `SNAPSHOT_HZ` | 20 | Server → client state rate |
| `INPUT_HZ` | 60 | Client → server input rate |
| `MAX_PLAYERS_PER_ROOM` | 8 | Q1, decided 2026-12-19. Must stay ≤ `MAX_FULL_SNAPSHOT_ENTITIES` (247), the most a FULL snapshot can carry |
| `PROTOCOL_VERSION` | 2 | See `NETWORK_PROTOCOL.md` |

Phase 1 added two more tables of the same kind: `PLAYER_CONFIG` (speeds,
acceleration, gravity, jump, capsule dimensions, slope and step limits) and
`CAMERA_CONFIG` (boom length, pivot heights, sensitivity, pitch limits,
smoothing, collision radius). Both live in `shared/src/constants`, and no
gameplay file is permitted to hardcode a value that belongs in them.

Phase 4 added a third, `shared/src/constants/net.ts`: input redundancy (3),
the prediction history (256 commands), the reconcile tolerances (1 cm,
0.05 m/s), correction smoothing, the interpolation delay (100 ms, grown by
measured jitter to at most 250 ms), extrapolation (at most 100 ms), the input
starvation window (15 ticks), ping interval, handshake timeout and reconnect
backoff. Client and server read the same table.

**The rates are engineering defaults, not design requirements.** Phase 4
checked them against measurement and kept them: a full room costs ≈ 5 KiB/s
per client (`NETWORK_PROTOCOL.md` §8) and steady-state prediction makes no
corrections at all (§4.5). No alternative rates were benchmarked, because
nothing measured asked for a change.

---

## 4. Client architecture

### 4.1 The loop

The client runs **three decoupled clocks**:

| Clock | Rate | Responsibility |
| ----- | ---- | -------------- |
| Render | `requestAnimationFrame` (display rate) | Draw, interpolate, camera |
| Simulation | fixed `SIM_DT`, accumulator-driven | Predict local player |
| Network send | once per frame, when there are new commands (≤ `INPUT_HZ`) | Flush new commands plus up to 3 redundant ones |

```
frame(now):
  dtReal   = now - last
  acc     += dtReal
  while acc >= SIM_DT:
      cmd = input.sample()
      predictor.step(cmd, SIM_DT)     ← shared/sim
      net.queue(cmd)
      acc -= SIM_DT
  alpha = acc / SIM_DT
  remote.interpolate(renderTime)
  renderer.draw(alpha)
```

Rendering never advances simulation state. It only reads it and interpolates
between the previous and current simulation states by `alpha`.

### 4.2 Rendering (`render/`)

- One `WebGLRenderer`. WebGL2 required.
- Scene graph is a **view** of simulation state. Render objects hold a reference
  to an entity id, never authoritative data.
- Camera rig: a third-person boom arm anchored to the player's head position.
  Pitch is clamped; yaw drives the character's aim direction.
- **Walls move the camera. They never turn it.** The view points exactly where
  the player aims, because that is what the command carries and what the server
  traces a shot along. An earlier design swung the camera overhead when its room
  ran short and tilted the view with it, up to 69° away from where the shots
  went; the first two-browser playtest found it.
- *Pivot follow.* The pivot follows the character across the ground at
  `followDamp` (20 /s), and up and down at the looser `verticalFollowDamp`
  (9 /s). It never trails more than `maxVerticalLag` (0.45 m), so a stair, a
  step or a landing does not jolt the view, while a fall stays in frame.
- **Camera collision** (`cameraCollision.ts`, tuned in `CAMERA_CONFIG`) has four
  parts:
  1. *Where the camera can be* (`cameraSweeps.ts`). A 0.22 m sphere is swept
     from inside the character's capsule up to the pivot, across to where the
     pivot trails, up by the rise, right by the shoulder offset, then back along
     the boom. Each leg starts where the last one ended, so the camera is never
     on the far side of anything, and never less than 0.22 m from a surface.
     No minimum distance is enforced: enforcing one means looking through walls.
  2. *Where it is heading* (`cameraLookAhead.ts`). The same sweeps are asked
     what the walls will allow over the next 0.5 s, if the player keeps moving
     and turning as they are. The look-ahead slides along walls as the character
     does, falls when they fall, and times each edge it finds. The boom spends
     that time closing in, at up to 12 m/s (18 for a wall seen late), rather than
     arriving in one frame. The camera also rises, by up to 0.4 m (0.6 m
     crouched), when that keeps the boom long over low cover, or shows the view
     over the character's head beside a wall that takes the shoulder offset.
  3. *How it lets go* (`cameraGive.ts`). Critically damped from rest, about 0.6 s
     to 90 %. When an edge clears it waits first, until the player has moved
     0.75 m or turned 0.15 rad from there, or for 0.6 s. Otherwise aiming past a
     pillar pumps the boom in and out with every small correction.
  4. *When there is no room* (`CharacterFade.ts`). With the player's back against
     a wall, the wall is 0.36 m behind the pivot and the sphere needs 0.22 m of
     that. No camera position is both further back and outside the wall, so the
     character and rifle fade instead, from 0.7 m to 0.35 m of the camera. They
     are dithered, not blended, on that player's own screen only, and their
     shadow stays.

  What the walls allow *this frame* always wins over the easing, so a wall that
  nobody could see coming (a flick of the mouse, a sudden change of direction)
  still cuts. It costs about 50 sweeps a frame, 220 at most: 0.2 ms in Node on
  the development machine.
- **Horizontal look is unbounded.** The camera's yaw accumulates without limit
  and is never wrapped, clamped or reset — turning right past a full circle
  continues to 2π, 4π and beyond. Rendering uses that raw value; only gameplay
  consumers that want a canonical angle take the wrapped one.

  An Euler angle of 7π and one of π describe the same orientation, so
  normalising is invisible in a still frame. It is not invisible to anything that
  *interpolates* the value: damping across a ±π step sweeps the long way round
  and snaps. Keeping the rendered angle unbounded means no such seam can be
  introduced by a later change. Vertical pitch is the opposite — clamped, never
  wrapped, so it cannot roll over the top.
- The camera never drives the character's facing directly. The character turns on
  a deadzone (§4.6), so the two headings are deliberately independent and the
  camera may rotate freely without the body following one-to-one.
- Y-up, right-handed, metres. Model forward is −Z.
- Lighting, post-processing and material strategy are **OPEN (Q10)** — deferred
  to Phase 8/9. Until then: flat grey-box materials and a single directional
  light.

### 4.3 Input (`input/`)

- Pointer Lock API for mouse look. **Relative deltas only** — `movementX`/
  `movementY` accumulated per event and consumed once per frame. Nothing reads
  the cursor's screen position: a locked cursor does not move, so a
  position-based camera would stop turning almost immediately. Raw deltas, no
  smoothing by default. Pointer lock asks for **unadjusted movement** where
  the browser offers it, so no operating-system acceleration sits on top. A
  browser that refuses it gets ordinary pointer lock.
- **Look sensitivity.** `CAMERA_CONFIG.sensitivity` (0.0012 rad/px) is the
  default, scaled per axis by the player's horizontal and vertical setting
  (0.10–3.00×, steps of 0.05). The settings are kept in `localStorage`
  (`nullpoint.look.v1`) by `settings/lookSettings.ts`, which reads a missing,
  corrupt or out-of-range value as the default for that axis and never lets
  storage that throws stop the game. They are set from two sliders on the
  pause overlay (`ui/LookSettingsPanel.ts`) and apply at once. This is the
  smallest form a setting can take; Phase 9's settings menu will absorb it.
- Losing pointer lock clears held keys and any pending mouse delta, so a delta
  accumulated while the page was not in control cannot be applied as one jump
  when it returns.
- Input is sampled into an immutable `InputCommand` per simulation tick, each
  carrying a monotonically increasing sequence number.
- Commands are stored in a ring buffer until the server acknowledges them; they
  are needed for reconciliation replay.
- Keybindings are data, not `if` statements.

### 4.4 Prediction and reconciliation (`net/`)

1. Client applies input `n` locally and immediately (prediction).
2. Client sends input `n` to the server.
3. Server simulates and returns an authoritative state stamped with the last
   input sequence it processed, `ack`.
4. Client compares its recorded state at `ack` with the authoritative one.
   - Within tolerance → accept, do nothing.
   - Outside tolerance → snap to authoritative state and **replay** every
     buffered input after `ack` through `shared/sim`.

Remote players are **not** predicted. They are rendered in the past, at
`now - interpolationDelay`, interpolated between the two bracketing snapshots.
This is a deliberate trade: remote motion is smooth and slightly stale.

**As implemented (Phase 4).** One module per job, none of them touching
Three.js except the last two:

| Module | Job |
| ------ | ---- |
| `Connection` | One socket: `C_HELLO`, the welcome checks and handshake timeout, decoding, and every close turned into a reason (`NETWORK_PROTOCOL.md` §3) |
| `NetworkSession` | Owns the connection over time: retries through `ReconnectPolicy`, pings (kept alive from arriving snapshots when timers are throttled), the resume token, measurements, and queues game-facing events until the game's loop calls `pump()` — so nothing reaches the game mid-tick |
| `CommandStream` | One command per tick; one `C_INPUT` per frame with the new commands and up to 3 redundant ones |
| `SnapshotReceiver` | Applies FULL and delta snapshots against kept baselines; discards stale ones and deltas without their baseline |
| `Predictor` / `LocalPrediction` | History, reconciliation and replay for the local player |
| `NetClock` / `EntityInterpolator` | Remote players' playback time and pose |
| `NetworkPlay`, `RemotePlayer` | The game's side: drives the above from the fixed tick and draws remote players |

- **Joining.** The client builds its map (`?map=`, else the default), starts
  its loop and draws a frame before it connects: building and the first
  frame's shader compiles hold the main thread for seconds on a slow machine,
  and a connected client that falls silent is disconnected. The session then
  joins only a server running that map; any other `mapId` is refused at the
  welcome (`NETWORK_PROTOCOL.md` §3, §5.1). The handshake timeout does not
  count time the page itself was stalled.
- **A tab in the background.** A browser stops a hidden tab's frames at once,
  and throttles its timers. In Chrome, a tab hidden for five minutes gets one
  wake-up a minute, and one hidden longer can be frozen outright. The session
  handles each stage:
  - *No frames.* With no frames the tab sends no input, so the server simply
    holds the player where they stood.
  - *Throttled timers.* Pings no longer depend on timers alone: the socket's
    messages are still delivered, so a ping goes out from an arriving
    snapshot whenever none has gone for a second. The events queue keeps only
    the newest local state, so an hour in the background queues one, not
    72 000.
  - *Frozen, or dropped.* If the tab is frozen, or its connection drops, the
    server **suspends** the player for two minutes instead of removing them
    (`NETWORK_PROTOCOL.md` §3.1). The session offers the resume token from its
    last welcome, kept in the tab's `sessionStorage` so a reload of the same
    tab has it too (`net/resumeTokenStore.ts`). A resumed welcome brings back
    the same player, and the client spawns from the server's state as on any
    join, so it never teleports to a spawn and never replays a stale command.
    The client forgets the token after it says goodbye. A page that closes,
    reloads or navigates away is removed by the server at once, from the
    browser's own `1001` close.
- **Spawning.** The client does not predict until the first snapshot that
  carries its own entity; it adopts that state exactly. The server holds a new
  player still until their first command (§5.3), so that state is precisely
  where the first command starts.
- **Reconciling.** At each new `ack` the predicted state after that command is
  compared with the server's: position within 1 cm, velocity within 0.05 m/s,
  grounded and crouching equal. A mismatch rewinds to the server's state —
  keeping the timers only the client tracks, such as coyote time — and replays
  every later command, syncing colliders between ticks. An `ack` the history no
  longer holds (more than 256 commands behind) adopts the server's state
  outright.
- **Smoothing.** The simulation snaps; the drawn character does not. A
  correction becomes a visual offset that decays at 20 /s (~0.1 s), and one
  over 2 m is drawn as a snap.
- **Remote playback.** `NetClock` estimates the server's clock from snapshot
  arrivals — the earliest-arriving of the last 32, so queueing delay cannot
  inflate it — and RTT and jitter from pongs. Remote players are drawn at that
  estimate minus a delay of one snapshot interval plus three times the measured
  arrival jitter, clamped to 100–250 ms. Playback time slews by at most ±10 %
  to follow the estimate, snaps if it is over 250 ms off, and never runs
  backwards — so it starts only with a connection's first snapshot: begun from
  the page's own clock, a page older than the server would be held that far
  ahead. Past the newest snapshot a pose is extrapolated for at most
  100 ms — horizontally only while grounded — then held; a jump of more than
  4 m between snapshots (a respawn) is never blended across.
- **Diagnostics.** F4 opens the netgraph: RTT and jitter, snapshot rate,
  bandwidth both ways, interpolation delay and snapshot arrival jitter, how
  remote players are being played back (interpolated, extrapolated, held),
  confirmations, corrections and resets with the last and worst error and the
  correction still being drawn, snapshot counts (delta, full, lost baseline),
  commands dropped, reconnects, and the roster. A banner says when the client
  is connecting, reconnecting or disconnected, and why.

### 4.5 Physics on the client

Rapier runs on the client **only** for local prediction and camera collision.
It never determines a hit, a damage value, or another player's position.

**Validated in Phase 4 — and stronger than the assumption it replaces.** Given
the same commands, client prediction and server authority agree **to the bit**,
and `tests/integration/simParity.test.ts` asserts exactly that, tick by tick,
including along walls with a full room on the server. Four things make it so;
each was found by a correction that should not have happened:

1. **One movement tick.** Both sides run `shared/sim`'s `advanceCharacter` on a
   Rapier capsule configured from the shared `CHARACTER_CONTROLLER`, through a
   thin adapter each, one Rapier call a method (`CharacterMotor`, `ServerCharacterPhysics`).
2. **Wire precision inside the simulation.** Position and velocity are rounded
   to `f32` at the end of every tick (`quantiseCharacterState`). Snapshots are
   `f32`, so a client adopting one holds exactly the server's state; without
   the rounding, a 1e-7 m difference flipped the controller's discrete seam and
   step decisions and grew into a full tick of motion (0.13 m measured).
3. **The map indexed once, before the first tick.** Scene queries see only what
   a Rapier step has indexed, so both worlds step once when the map is built —
   otherwise the first tick has no floor.
4. **Never stepped again.** The character controller resolves contacts in the
   order Rapier's broad phase yields them, so *anything else* in that structure
   changes the result by rounding — other players' capsules however far away,
   even disabled ones, and the moving capsule's own past positions. The client
   can mirror the static map and nothing else. So neither world is stepped
   after the map is built: capsules are moved and **synced**
   (`propagateModifiedBodyPositionsToColliders`), never indexed, and the broad
   phase holds the static map alone, identically on both sides. Placing a
   capsule syncs it at once (`placeCapsule`): a crouch resizes and places it in
   the middle of a tick, and the move that follows is solved from the collider.
   One consequence of not stepping: **players do not collide with each other**
   (`PROJECT.md` §6, Assumption A-1). The offline sandbox still steps, because
   its bots and moving targets need to be seen.

**Walking is solved from just above the floor** (`moveOverGround`, Phase 6). A
capsule at rest sits exactly its skin width (20 mm) from the floor, and there the
contact normals Rapier computes for a slightly downward move are unreliable: it
sank a few millimetres a tick, and now and then took the floor for a wall and
discarded the whole move. So a walking tick:

1. finds the real gap to the floor with a slim sphere swept down from inside the
   capsule;
2. starts the move from 20 mm above the resting height and presses down only 10 mm;
   the controller's own snap sets the capsule back on the floor;
3. if that ends in the air above where it began — Rapier's step-up can climb a smooth
   wall onto nothing — takes the move along the level instead.

The lift is measured each tick because a fixed one ratchets a character up any wall it
leans on. It is a function of the state and the static map alone, so a replay repeats it
exactly. `velocity.y` keeps the −2 m/s it always had on the ground, so walking off a ledge is
unchanged. The controller's step height is lowered by the lift, which would otherwise add
to it.

**A ceiling is a rise cut short by more than 1 mm** (`CEILING_TOLERANCE`). Sliding up a
wall, the controller returns up to half a millimetre less than asked, and that is not
a ceiling.

Reconciliation is still the safety net. It catches what exactness cannot
promise: a player simulated without input after the starvation window (§5.3),
a lost command the redundancy did not cover, and any future change that breaks
one of the four rules above.

The room counts the first two, with queue overflows, as **departures** from a
client's commands (`RoomDiagnostics.idleRuns`, `inputGaps`, `queueOverflows`):
the only times a correction is right. The browser tests hold corrections to at
most one per departure, which is exactly zero when nothing departed. Both happen
to a client that draws below 12 fps, because it can run at most
`MAX_STEPS_PER_FRAME` (5) ticks a frame and so sends fewer than 60 commands a
second; and because redundancy repeats the last 3 *commands*, one lost message
from such a client, carrying up to 5 new ones, loses some for good.

---

### 4.6 The character (`character/`)

The rendered character is an **adapter over an asset**, not a hard-coded rig. Four
layers sit between a downloaded glTF and the gameplay code:

```
GLTF file  ──►  characterAssets  ──►  CharacterAsset  ──►  humanoidRig  ──►  weaponPose
               (URL resolution)      (load, fallback)     (bone mapping)    (posing, IK)
```

1. **`characterAssets.ts` — URL resolution.** A glTF references its `.bin` and
   textures by bare filename, and the bundler fingerprints emitted assets, so
   those references cannot resolve on their own. Each file is imported for its
   URL and a basename → URL map is handed to `GLTFLoader` via a `LoadingManager`.
   The source asset is never copied into `public/` and never edited. The five large
   textures are the pipeline's 1024 × 1024 copies (§9).
2. **`CharacterAsset.ts` — loading.** Loads the glTF, disables frustum culling on
   skinned meshes (they cull against an un-posed bounding box), matches whatever
   animation clips the file carries against the movement states, and falls back
   to the procedural placeholder rig if anything fails. The placeholder is kept
   deliberately: it keeps the game runnable without an asset, and it keeps a
   second rig honest about the assumptions in the posing code.
   `CharacterLibrary` loads the file once a game and makes every character, local
   and remote, a copy of it (`sharedModel.ts`). **Geometry and textures belong to
   the library** and are shared; bones and materials are each character's own.
   A character frees only its own; the library frees the rest, last.
3. **`humanoidRig.ts` — bone mapping.** Gameplay asks for
   `HumanoidBone.RightHand`, not `hand_r`. A rig missing a gameplay-required
   joint fails the load rather than substituting a plausible neighbour. Segment
   lengths for IK are **measured from the asset's own bind pose**, never assumed.
   What is particular to one asset (its bone names, where its palms are, how it
   stands) is data in a file of its own: `quaterniusSkeleton.ts` for the shipped
   character. A replacement character needs its own such file.
4. **`weaponPose.ts` — posing.** Places the weapon from the aim direction, then
   solves both arms onto its grips (*Holding the rifle*, below).

Three conventions make an arbitrary asset usable:

- **Orientation.** The glTF specification places an asset's front on **+Z**;
  NULLPOINT uses **−Z**. The correction is a single rotation on a model-root group
  *above* the skeleton — never on individual bones, which would corrupt every
  pose written afterwards. A frame node under the chest carries the inverse, so
  weapon offsets stay written in character space.
- **Scale.** The asset is normalised so its rendered height matches
  `PLAYER_CONFIG.standHeight`, then shifted so its lowest vertex sits on the
  character's ground plane. The physics capsule is authoritative; the mesh
  conforms to it.
- **Rest direction.** Two-bone IK needs to know which way a bone points at rest.
  This differs per rig (the placeholder's limbs hang along −Y, an Unreal-style
  skeleton's run along +Y), so it is a property of the arm chain rather than a
  constant. Elbow pole targets are expressed in **character space** for the same
  reason.

Rendering-only. Nothing here writes simulation state.

#### Holding the rifle

The upper body is posed every frame, after the mixer has written the locomotion
clip, and for remote players exactly as for the local one. The order matters:

```
torso, neck, head  →  weapon placed from the aim  →  shoulder blades reach  →  both arms onto the grips
   (torsoPose)              (weaponPose)               (weaponHold)              (weaponHold, armIK)
```

- **A grip is where the middle of a *palm* rests**, with the direction of the
  fingers and of the thumb. The wrist follows from it. Both hands used to take
  the rifle's own orientation, with the *wrist* on the grip, which stood them
  flat against the rifle with the wrists bent by up to 109°.
- **Every angle is about the character's axes, and tips back when positive.** The
  rig turns it into a bone's own rotation (`TurnedBone`). The two skeletons'
  bones face opposite ways, so a number written straight to `rotation.x` leans
  one back and the other forward. That is how the shipped character came to look
  at the floor when its player looked up, while the placeholder was right. The
  `torsoPitch` and `headPitch` hooks measure where the chest and face *point*,
  for the same reason: read off the bone, they agreed with the mistake.
- **Posture belongs to the skeleton** (`Posture`): how far the chest, neck and
  head lean at a level aim, how much of the aim each takes, and what a crouch
  adds. The shipped character's is *fitted* so that the drawn head stays on the
  head's hit volume (`PROJECT.md` A-16). The volumes are gameplay and did not
  move; the drawing follows them.
- **The support hand always reaches.** The shoulder blade swings forward by up to
  28° first. If the grip is still out of reach, the weapon comes to the hand,
  without changing where the barrel points.
- **`armIK.ts`** solves the upper arm's direction and its elbow axis together, so
  the forearm only folds, and passes 60 % of the hand's twist up the forearm.
  Fingers close once, when a weapon is equipped.
- **Firing brings the rifle up.** A sprint carries it low and across the body, but
  the server fires from the nominal muzzle along the aim whatever is drawn. So
  each round holds the rifle in its firing pose for half a second
  (`FIRING_READY_SECONDS`), for the local player and for everyone else.

#### Locomotion

The character has locomotion clips even though the asset ships none. They are
**generated and retargeted**, not imported:

```
clips.ts (character-space poses)  →  retarget.ts (bind-pose composition)  →  AnimationClip
```

Poses are authored once in **character space** — "swing the thigh forward by
0.4 rad about the character's own X axis" — and `retarget.ts` converts each key
into the target skeleton's local bone frame with

```
local = parentBind⁻¹ · q · parentBind · localBind
```

Without that step a clip is welded to one skeleton: the placeholder's limbs hang
along local −Y from identity rotations, while the Quaternius skeleton's run along
+Y from bind rotations nowhere near identity, so the same numbers produce a
different pose on each. Retargeting also removes the sign-convention trap that
has bitten this project twice, because every authored angle is now about one set
of axes in one space.

**The arms are authored hanging at the sides, whatever the bind pose** (fixed
after the Phase 4 playtest). The character asset is bound in a T-pose, and
because `q` is applied *to* the bind, every generated clip held its arms out
horizontally. The local player hid this: its arms are posed onto the weapon's
grips. Remote players, who carry no weapon (`PROJECT.md` A-4), showed it. Each
arm chain now carries a reference correction `r` — the character-space swing
from where the bind points the upper arm to straight down — shared by its
forearm and hand:

```
local = (rParent · parentBind)⁻¹ · q · r · parentBind · localBind
```

The upper arms are keyed in every clip, so no clip can fall back to the bind
pose. A rig bound with its arms already down gets no correction.

An asset's own clips always take precedence over the generated ones, per state,
so dropping in a real animation library later replaces them piecemeal with no
code change.

`AnimationController` selects the clip from the simulated movement state. It
resolves three cases the movement state machine does not distinguish: a crouch
that is not moving (`CROUCH_IDLE`, so the feet do not shuffle on the spot); a
crouch in the air, drawn crouched because the capsule and the hit volumes are; and
touchdown (`LAND`, a one-shot compression), only for someone who comes down
standing or walking. A run, a sprint or a crouch takes a landing in its stride,
since its hit volumes are already there.

**No root motion, anywhere.** The mixer poses bones beneath the character root;
the root itself is placed by the physics step. Animation reads movement state and
never writes it.

#### Foot grounding

Joint angles do not know how long a particular character's legs are, so a clip
authored against one rig puts another's feet through the floor or floats them
above it. `footGrounding.ts` measures the lower foot each frame and offsets the
pelvis to put it back where the bind pose has it — a value read from the asset,
so it is right for any rig. The correction is damped rather than exact, which
removes the average error without cancelling the vertical bob that gives a stride
its weight, and it releases while airborne where feet should hang free (unless
drawn up in a crouch, when they are at the foot of the capsule, as on the floor).

**Every player drawn is grounded, not only the local one.** The hit volumes are
measured on a grounded character. Remote players used to be left to their clips
alone, which floated a sprinter: about half of the rounds aimed at a sprinting
player's drawn head missed it.

It moves one bone inside the model. The collider, the simulation and the camera
are untouched.

### 4.7 Combat entities (`entities/`)

Three things can be damaged, and all three satisfy the same `Damageable`
contract from `shared/combat` so that there is exactly one damage system:

| Thing | Where | Notes |
| ----- | ----- | ----- |
| `TrainingTarget` | `world/` | Static, or travelling on a kinematic body |
| `CombatBot` | `entities/` | Shoots back, dies, respawns |
| `PlayerCombatant` | `entities/` | The player's own health and respawn |

`PlayerCombatant` is separate from `Player` deliberately: `Player` owns
simulation and rendering and has no business knowing what a hit point is. The
bot's hitscan resolves against the player by the identical path the player's
hitscan resolves against a target — collider handle → `DamageableRegistry` →
`takeDamage`.

**The bot reuses the player's machinery rather than approximating it.** It moves
through the same `stepCharacterMovement` on the same kind of Rapier kinematic
capsule, so it cannot accelerate impossibly, pass through walls or teleport; its
damage runs through the same falloff curve. Its decisions come from
`stepBotBrain` in `shared/sim`, which is pure — no Rapier, no Three.js — so the
state machine is unit-tested without a browser and is where a server-side bot
would run unchanged.

Line of sight is a ray from the bot's muzzle to the player's centre of mass,
excluding only the bot's own capsule. Anything else the ray reaches first means
no shot. That is the whole of "the bot cannot shoot through cover".

A travelling target sits on a **kinematic** body whose collider is placed
directly, in the same call that moves its mesh. Issuing
`setNextKinematicTranslation` from the render loop instead leaves the collider
behind at its spawn until the next fixed step, and a plate that cannot be hit
where it is drawn is worse than a stationary one.

**All of this is the single-player sandbox.** Networked play has no targets, no
bots, and no client-side damage at all (§4.8).

### 4.8 Networked combat (Phase 5)

The client decides nothing. It predicts its own weapon so the rifle feels
immediate, draws what it predicts, and reports what the server needs and
cannot know. Everything else comes from the server.

| Module | Job |
| ------ | ---- |
| `net/WeaponPrediction` | Steps the shared weapon (`stepWeaponCommand`) once per command, from the command's buttons, exactly as the server does. Each snapshot's self block is the server's weapon as of `ack`; the prediction adopts it and replays the commands since. Each command is kept with the buttons of the one before it, which its presses are edges from, so a replay needs nothing from the acknowledged command — a snapshot can acknowledge `0`, or the same command twice. A replayed shot is not drawn again. |
| `core/NetworkCombat` | For each predicted shot: the shared `resolveShot` against the map and the remote players as drawn, **only for what is over in a moment**, and a `C_SHOT` with the camera offset (clamped, in millimetres) and the playback time. For each `S_COMBAT` event: hit markers from `HIT` alone, the health HUD and damage arcs from `DAMAGED`, the death screen from `DEATH`. Other players' shots wait until the playback time reaches them, so a flash comes from where the shooter is drawn. |
| `net/SessionQueue` | Holds events for the game loop. A background tab keeps receiving: the local state keeps only its newest copy, even with combat events between, and combat events are capped at 256, oldest dropped. They are cosmetic, since the state they announce comes in snapshots too. |
| `ui/HealthHud`, `ui/DamageIndicator`, `ui/DeathOverlay` | DOM, updated only when a value changes. Health is shown, never predicted. |
| `entities/RemotePlayer` | The same rifle, socket and arm IK as the local player; aim and reload stances from `stateFlags`; the shared death pose while health is 0 (*Death as drawn*, below). All procedural, interim until there are clips. |
| `combat/BloodEffects` | Drops and mist for every round that struck a player, from fixed pools: 160 drops in one instanced draw, 8 puffs. No decals. The shooter's are drawn from `HIT.point`; everyone else's, the victim's included, with the `SHOT` they belong to. A `SHOT` that a `DEATH` followed gets the lethal size. Nothing else can make blood, a predicted hit least of all. |
| `combat/ImpactEffects` | Tracers, in one instanced draw, and what a round does to the map, for everyone's shots together. `world/SurfaceMap` finds the visible surface at the end of a shot — the model's own triangles where a model covers the box, sorted into cells once by `world/ModelTriangles` — and its kind: metal, concrete or wood, by the name of its material (`world/mapMaterials`). `BulletMarks`: at most 512, for 45 s (`MARK_LIMITS`), one instanced draw, aged by the graphics card. `ImpactDebris`: sparks, chips and splinters, flashes and dust, three instanced draws from fixed pools. Other players' shots are shown at the point `S_COMBAT` SHOT gives; the shooter's own are shown where the shared shot code predicts them, and marked only where their own SHOT says they struck (`NETWORK_PROTOCOL.md` §5.7) |
| `combat/MuzzleFlash` | Everyone's flashes, a cone and a glow each, in two instanced draws, placed once a frame after everyone is posed |

- **Death as drawn** (`character/deathPose.ts`, with its keys in
  `deathKeys.ts`). One module draws the local player's body and everyone
  else's. It is a function of three things: the seconds since the death, the
  way the killing round went (`DEATH.shotYaw`) and the pose the player was
  killed in. So two clients that agree on those draw the same body, with no
  ragdoll to keep in step. It takes over the whole skeleton: the mixer, the
  foot grounding and the weapon pose do not run, so neither the dead player's
  mouse nor their last stride moves the body.
  - The body falls along the shot: on its back, or on its face when hit from
    behind. A client that joined later was told no direction, and shows it
    already lying, fallen backward.
  - Each frame the lowest joint is put on the character's floor, so the body
    neither sinks nor floats. Level rays keep it out of walls by sliding the
    feet back.
  - The order of the hold is reversed: the rifle is laid on the floor beside
    the body, and the right hand follows it.
  - The death moves a node *inside* the character. The character's own position
    is still the server's. A respawn gives every bone back its rest pose and
    restarts the mixer, which writes a bone only when its value changes and
    would otherwise leave limbs lying.
- **Order on the wire.** `NetworkSession.flush` sends a tick's shot reports
  ahead of the `C_INPUT` carrying their command, so the server holds the
  report when the command fires it (`NETWORK_PROTOCOL.md` §4.5). Reports never
  outlive their connection.
- **Dead.** While the self block says dead, the motor simulation runs every
  command with its buttons released (`releasedCommand`), live and in replay,
  as the server applies them, so prediction stays confirmed while dead. Combat
  corrects a moving player at most twice: once when told of a death that came
  between snapshots, since the commands sent since were predicted live, and
  once at the respawn, a server-side move.
- **The local weapon's presentation.** `WeaponSystem` is handed the
  prediction's runtime, so the ammunition HUD shows it. In networked play it
  only presents shots: flash, kick, recoil, sound and tracer. Its raycast
  against `Damageable`s never runs.

---

## 5. Server architecture

### 5.1 Process shape

A single Node.js process hosting one HTTP server on one port
(`NULLPOINT_PORT`, default 8080). The `ws` WebSocket server is attached to it
and takes every upgrade request; every ordinary request goes to the HTTP
handler, which answers `GET /health` and returns 404 for anything else.

`/health` is JSON — out-of-band diagnostics, which §7 permits — and reports the
configured and **measured** tick rate, tick count, room count, players,
connections, last/worst tick duration, simulation time dropped by the catch-up
clamp, and uptime. Counts and timings only: no ids, names or addresses.

**Deployment (Q13): local only** until Phase 10. Firebase Hosting serves static
files only and cannot run this process; where it runs for remote play is
decided in Phase 10.

### 5.2 The tick loop

```
every SIM_DT (fixed, accumulator over a monotonic clock):
    1. drain and validate inbound input queues
    2. apply one input command per player per tick
    3. sync moved capsules into the Rapier world (never a step — §4.5)
    4. resolve gameplay events (hits, deaths, scoring)
    5. record the world state into the history ring buffer
    6. every (SIM_HZ / SNAPSHOT_HZ) ticks → build and send snapshots
```

The loop is driven by a monotonic clock (`performance.now()`), never by
`Date.now()`, and never by the arrival of packets. If the process falls behind,
it clamps the number of catch-up steps rather than spiralling.

**As implemented (Phase 3):**

- **One injected clock.** `server/src/sim/clock.ts` defines `Clock`; the default
  is `performance.now()`. The tick loop, the rate limits, the handshake and idle
  timeouts, and every timestamp sent to a client read it, and nothing on the
  server reads `Date.now()`. Tests inject a `ManualClock` and advance it
  explicitly, so time-dependent behaviour is tested as logic.
- **The timer only decides when to look.** A `setInterval` wakes the server
  about every 8 ms; what happens on a wake is decided by elapsed clock time.
  Each wake first expires stale connections, then hands elapsed time to
  `TickLoop`.
- **`TickLoop` is pure** (`server/src/sim/tickLoop.ts`): told the time and what a
  step is, it runs whole steps and carries the remainder. Time is accumulated in
  **ms·Hz** units, in which one step costs exactly 1000. Subtracting a
  16.666… ms step instead is inexact in binary, so a loop advanced by exactly N
  steps could run N−1. Catch-up is clamped at 250 ms per wake; the discarded time
  is counted and reported by `/health`. A clock reading in the past counts as no
  time passing.
- **Measured:** 60.015 Hz averaged over 60 s on real timers, every 1 s window
  within 59.1–60.9 Hz, nothing dropped (`npm run test:soak`).

**Input, as implemented (Phase 4).** Step 2 is precise about what "one per
tick" means, because the server's state at an acknowledged command must be
exactly what the client predicted for it:

- A player with a queued command gets exactly one, plus at most **one extra**
  while recovering ticks they were held for.
- A player whose input has stopped arriving is **held** — not simulated — for
  up to `INPUT_STARVATION_TICKS` (15, 250 ms). An invented idle tick would be a
  tick the client never simulated.
- Past that window the player is simulated without input, so going quiet
  cannot freeze anyone in mid-air. Their client then corrects.

### 5.3 Rooms (`rooms/`)

- A **room** owns one Rapier world, one player set, one match state, one tick
  loop budget.
- **Joining.** A new player is placed by `placeSpawn` — the next free spawn
  point in round-robin order, else a clear spot on a ring around one, never
  inside a wall or another player (`PROJECT.md` §6, Assumption A-8) — landed
  on the floor at once, and then held, unsimulated, until their first command.
  Idle ticks are not a fixed point (snap-to-ground moves a standing capsule by
  fractions of a millimetre), so landing must finish before anyone, the
  player's own client included, is told where they are.
- **Suspending and resuming.** A player whose connection ended without
  leaving (`NETWORK_PROTOCOL.md` §3.1) stays in the room, suspended: their
  queue is cleared and they are simulated with no input, exactly as a starved
  player is. The tokens and the 120 s grace are kept by
  `server/src/net/resumption.ts`. `Room.resumePlayer` gives the player a new
  connection's starting point — a fresh baseline (so the next snapshot is
  `FULL`), sequences from the start, held until the first command — and never
  touches their simulated state.
- Rooms are isolated: no shared mutable state between them.
- Room capacity is **8** (`MAX_PLAYERS_PER_ROOM`, Q1). The session refuses the
  ninth authenticated handshake with `REASON_ROOM_FULL`, and `Room.addPlayer`
  throws as a backstop, so no path grows a room past what a snapshot can carry.
  Room discovery is **OPEN (Q14)**.

### 5.4 Trust boundary

Everything from a client is hostile until proven otherwise:

| Check | Rule |
| ----- | ---- |
| Size | Reject frames over a fixed byte cap before parsing. |
| Type | Unknown message id → disconnect with a reason code. |
| Version | `PROTOCOL_VERSION` mismatch on handshake → refuse the connection. |
| Rate | Per-message-type token bucket. Exceed it → disconnect. |
| Range | Every numeric field is clamped to a documented domain. |
| Sequence | Input sequence numbers must advance; replays and gaps are dropped. |
| Time | Client-supplied timestamps are advisory only, clamped to a sane window. |
| Identity | The `playerId` is the one the server assigned. A client-claimed id is ignored. |
| Transport | `ws` buffers at most `TRANSPORT_MAX_PAYLOAD_BYTES` (8 × `MAX_FRAME_BYTES`) per message; past that it closes with 1009 without handing the frame over. Per-message compression is off. |
| Liveness | No `C_HELLO` within 5 s, or no traffic for 10 s after it, closes the connection — judged on the server clock. |

**Validation order.** `NETWORK_PROTOCOL.md` §6 interleaves stateless and
per-connection checks: type (4), handshake (5), length (6), rate (7), fields
(8). One `decode` call cannot honour that, because it does not know the
connection. So `shared/src/protocol/preflight.ts` exposes the header-only
checks, and `Session.handleFrame` runs framing and type → handshake gate →
length → rate limit → full decode, in that order. A flood of frames with bad
fields is therefore charged against the rate limit before its fields are read.

**Admission, before any of the above.** The server handles the HTTP upgrade
itself (`ws` in `noServer` mode), so these refusals happen before a WebSocket
exists:

| Check | Rule |
| ----- | ---- |
| Origin | A handshake whose `Origin` is not on the allowlist gets HTTP 403. Browsers always send `Origin` and page script cannot forge it, so this is what stops an arbitrary web page — including one DNS-rebound to 127.0.0.1 — from joining. No `Origin` means not a browser; such a client could claim any origin, so it is left to the protocol checks. |
| Capacity | At `maxConnections` (default 4 × `MAX_PLAYERS_PER_ROOM` = 32) open or upgrading sockets, the next gets HTTP 503. |
| Host | While bound to loopback, plain HTTP with a `Host` that is not `localhost`, `127.0.0.1` or `[::1]` gets 421 — the DNS-rebinding guard for `/health`. |
| Failure | After a fail-safe (below), every upgrade gets 503. |

**Fail-safe.** A tick that throws — a server bug, since nothing a client sends
reaches one — stops the loop, closes every player with
`REASON_INTERNAL_ERROR`, refuses new connections and makes `/health` answer
503 with `status: "failed"`. The process stays up, so the failure is visible
rather than a silent exit.

**Configuration** (`server/src/config/index.ts`): every default is the safe one.

| Setting | Default | To change |
| ------- | ------- | --------- |
| Bind host | `127.0.0.1` | `NULLPOINT_HOST` — anything non-loopback exposes the server to the LAN, and is logged as such |
| Development auth | **off** | `--dev-auth` (what `npm run dev:server` passes) or `NULLPOINT_DEV_AUTH=1`; refused under `NODE_ENV=production` |
| Allowed origins | `http://localhost:5173`, `http://127.0.0.1:5173`, and the same on 4173 | `NULLPOINT_ALLOWED_ORIGINS`, comma-separated exact `scheme://host:port` |
| Port | 8080 | `NULLPOINT_PORT` |

With development auth off there is no verifier until Phase 7, so every
handshake is refused with `REASON_AUTH_FAILED`. That is deliberate: admitting
anyone without an identity has to be asked for.

The client is never asked "did you hit?" or "where are you?" — it is asked
"what did you press?".

### 5.5 Combat and lag compensation (Phase 5)

`combat/CombatSystem` holds each player's health, weapon, respawn timer and
pending shot reports. `Room` drives it through a narrow seam:
- `onCommand` after each applied command steps that player's weapon from the
  command's buttons and queues whatever it fired;
- `resolveTick` at the end of the tick respawns whoever is due, then resolves
  the tick's shots (`ShotResolver`) and applies their damage.

All of a tick's shots are resolved before any damage lands, so two players can
trade kills.

- **What a shot is decided from.** Everything is the server's except the
  shooter's camera offset. That offset is reported in `C_SHOT`, limited to
  6 m, and pulled in front of any wall between the pivot and it. A shot with no
  report uses a nominal camera and the present.
- **Two rays.** The crosshair ray finds the aim point. The ray from the
  nominal muzzle toward that point, with seeded spread, is the one that hits.
  So a player whose camera alone clears cover cannot shoot over it.
- **Rewind.** `SnapshotHistory` keeps every snapshot's states with its server
  time, plus the present. A shot's targets are taken at the reported
  `viewTimeMs`, clamped to the last 300 ms (`MAX_REWIND_MS`), interpolated as
  the shooter's client drew them, and never blended across a teleport. Within
  the clamp the shooter's view is honoured; beyond it the oldest allowed time
  wins.
- **How far the rewind reaches.** A shot needs a rewind of the shooter's whole
  round trip, plus the interpolation delay (100 ms, rising to 250 ms with
  jitter, §4.3), plus up to a frame and the room's queue. The 300 ms window
  therefore covers a round trip of roughly 150–180 ms at the default delay,
  and less on a jittery link. Past that, a moving target is resolved ahead of
  where the shooter saw it, by its speed times the excess, and the shooter
  must lead it by that much.
- **Hitboxes.** A vertical body capsule over the feet and a head sphere ahead
  of them along the body's facing, both lowered when crouched, intersected
  analytically in `shared/combat/hitbox.ts`. They are never in Rapier (§6).
  Their sizes are measured on the drawn model (`PROJECT.md` A-16). The rewind
  blends the facing as the client's interpolator does, the short way round,
  so the head is where the shooter saw it. Running and sprinting lower and
  advance the head (`HitboxGait`). The gait follows the player's *stride*
  (`strideSpeed`): the speed travelled between recorded states, nothing while in
  the air, eased over 0.18 s as the drawn body's is. Read from the instant, it
  stood a player's head volume up for 0.1–0.2 s each time they turned back at a
  sprint, while the shooter saw them run on. The client's `EntityInterpolator`
  asks the same function of the same states for the remote it draws.
  Shift+F3, in development builds only, draws every hittable player's volumes
  over the scene (`render/HitboxView.ts`) through the same `headCentre` and
  `bodyCapsuleTop` the server tests against. It is not in production because
  it draws through walls.
- **Death.** At 0 HP a player's commands are still applied and acknowledged,
  but with every button released, and their weapon does not run. Three
  seconds later they respawn with full health and ammunition at the free
  spawn furthest from everyone else (`rooms/spawnPlacement.ts` `safestFirst`,
  `PROJECT.md` A-13). Every client, the victim's own included, draws the dead
  character fallen (§4.8, *Death as drawn*); the victim's camera stays where
  it was. `ServerPlayer.respawnAt` places them as a
  join does — standing on nothing, so the spawner lands them — and syncs the
  capsule's collider at once: the respawn comes after the tick's sync, and
  the controller solves from the collider, which would otherwise still lie at
  the corpse, in the corpse's shape.

### 5.6 Snapshots

- Sent at `SNAPSHOT_HZ`.
- Delta-encoded against the last snapshot the client acknowledged, with periodic
  full baselines so a client can always recover.
- **As implemented (Phase 4):** the room records every snapshot's player states
  (`SnapshotHistory`, 32 ticks) and each recipient's acknowledgement
  (`RecipientBaseline`), and chooses per recipient: a delta against its newest
  acknowledged tick, or FULL under the rules of `NETWORK_PROTOCOL.md` §5.3. The
  state a delta is computed from is the same `f32` state the wire carries, so
  "unchanged" means bit-identical, and a player standing still costs nothing.
- Interest management (only sending what a player can perceive) is **not** in
  scope at current player counts. It is a note, not a plan.

---

## 6. Physics architecture (Rapier)

| Concern | Decision |
| ------- | -------- |
| Build | `@dimforge/rapier3d-compat` (WASM) on both runtimes, same version, pinned exactly. |
| Timestep | Fixed `SIM_DT`, integrated by `shared/sim`. Rapier is not stepped during play (below), so its own timestep never enters movement. |
| Broad phase | **The static map only.** Indexed by one step when the map is built; never stepped again in networked play, on either side. Capsules are synced, not indexed — see §4.5 for why. |
| Character | Kinematic character controller, not a dynamic rigid body. Shooter movement needs authored feel, not emergent physics. |
| Collision shape | Capsule for players. |
| World geometry | Static colliders built from level collision meshes, authored separately from render meshes. |
| Hitboxes | Not Rapier colliders at all: analytic spheres and capsules in `shared/combat/hitbox.ts` (§5.5), so movement parity is untouched. Walls are found by `ServerWorld.castStaticRay`, which excludes every kinematic capsule. |
| Units | Metres, kilograms, seconds, radians. Y-up, right-handed — identical to Three.js. |

Render meshes and collision meshes are separate assets. The renderer never
derives collision from visual geometry.

---

## 7. Networking architecture

Full wire specification lives in `NETWORK_PROTOCOL.md`. This section covers only
the structural decisions.

- **Transport:** WebSocket over TLS (`wss://`) in any non-local deployment.
- **Encoding:** binary `ArrayBuffer`, little-endian. Not JSON. JSON is permitted
  only for out-of-band, non-realtime messages (handshake errors, diagnostics).
- **Reliability:** WebSocket is TCP — ordered and reliable. This causes
  head-of-line blocking under loss. Accepted deliberately: WebTransport/WebRTC
  would remove it at a large complexity cost, and this is a hobby project. The
  decision is recorded, not hidden.
- **Firebase is never in the realtime loop.** No gameplay message touches
  Firestore, Realtime Database, or any HTTP endpoint during a match.

---

## 8. Firebase architecture

### 8.1 Division of responsibility

| Firebase does | Firebase never does |
| ------------- | ------------------- |
| Authenticate a player and issue an ID token | Carry gameplay state |
| Store the player profile and lifetime stats | Arbitrate hits, deaths or score |
| Persist post-match results | Sit in any per-tick code path |

### 8.2 Auth flow

```
1. Client signs in via the Firebase Web SDK          → ID token (JWT)
2. Client opens the WebSocket
3. Client sends HELLO { protocolVersion, idToken }
4. Server verifies the token with the Firebase Admin SDK
5. Verified → server assigns a playerId and admits the connection
   Rejected → clean close with an auth reason code
```

The display name, uid, and every persisted stat come from the **verified** token
and server-side records — never from a client-supplied field.

**OPEN (Q15, Q16):** which Firebase products and which sign-in methods.
Auth and Firestore are treated as necessary; everything else is undecided.

### 8.3 Credentials

- Firebase **client** config (apiKey, projectId, …) is public by design and is
  committed.
- Firebase **Admin** service-account credentials are secrets, supplied through
  the environment, never committed, never bundled into the client.
- Firestore security rules live in the repository and are reviewed whenever a
  document shape changes.

### 8.4 Write pattern

Stat writes happen at match end, batched, from the server, asynchronously and
off the tick path. A failed write is logged and retried; it never stalls or
fails a match.

---

## 8.5 Maps

A map has two halves, in two packages, for a reason that is structural rather
than tidy-minded: the authoritative server builds its own physics world from the
map and **cannot import the client**.

| Half | Lives in | Contains |
| ---- | -------- | -------- |
| Gameplay | `shared/src/map/` | Collision boxes, spawn points, bounds, metrics |
| Presentation | `client/src/map/` | Decoration, lighting, materials, targets, bots |

There is exactly **one** definition of every coordinate. The client builds its
meshes from the shared geometry rather than holding a parallel copy, so what a
player sees and what the server simulates cannot drift apart.

`GameplayMap` is the authoritative half: `id`, `bounds`, `geometry`, `spawns`.
The server turns it into colliders through `server/src/sim/collision.ts`, which
is pure and physics-engine-agnostic — half-extents and a transform per box, the
form Rapier's `ColliderDesc.cuboid` wants and the same list the client's `Arena`
already builds meshes from.

Three maps exist.

| Map | Purpose |
| --- | ------- |
| `MAP01` "Substation" | The first designed combat arena. The game's default. |
| `TRAINING` | The Phase 1 grey-box and the Phase 2 range, unchanged. |
| `IRON_VEIL` "Iron Veil" | The first map with real environment art. So far one slice of it: a loading yard and its warehouse, 36 × 28 m. |

`TRAINING` is kept because its stairs, ramp, crouch gate, corridor and inside
corner exist to exercise movement and camera, and the regression suites assert
against their exact coordinates. `?map=<id>` selects one; an unknown id falls
back to the default rather than failing to start.

**Gameplay geometry and decoration are separate types.** An `ArenaBox` always
gets a collider; a `DecorBox` never does, and `DecorBox` does not exist in shared
at all — the server cannot be handed decoration even by mistake.

**Placed models are a third type, and only looks.** A map's `placements` name a model, where it
stands and which `ArenaBox`es it `covers`. `client/src/world/MapDressing.ts` draws them; the
covered boxes are not drawn and stay just as solid. `mapDressing.test.ts` holds the two together:
model and boxes agree to 5 cm, a round stops where the model is seen, and placements never add a
collider. The server has no placements at all.

- Everything of one material in one 20 × 20 m zone is merged into one mesh (`world/mergeStatic`), whatever models it came from: script time follows the number of draw calls. Decorative boxes are merged by material.
- Materials are the client's, one of each, by the name the model carries (`mapMaterials.ts`).
  Most take their colours from the vertices, so a prop of many colours is one draw call, and a copy
  can have a `tint` of its own: one container model, any number of colours.
- `MaterialLibrary.ts` holds the materials and the tiling textures that they name. Texture coordinates are in metres, so
  a pattern is the same size on every model. A texture that fails to load leaves its surfaces plain.
- A model that fails to load is left out, and its boxes are drawn as they were.

**A box can also have a `finish`:** a material for a floor or a roof that needs no model. **Lighting can
have a `sky`**, painted from a few colours when the map loads (`render/sky.ts`): it is the background and
what every surface reflects. Both are optional; MAP01 and TRAINING have neither.

**How IRON VEIL is put together**, and how the next maps are meant to be:

1. Shared code makes the boxes from modules, a function for each: a wall, a loading bay, a container.
2. The client covers them by name, and takes each model's place from its boxes (`client/src/map/ironVeil.ts`).
   No coordinate is written twice.
3. What has no box is out of a player's reach, above or outside the walls. `mapDressing.test.ts` checks that, and
   that no box is left grey.
4. `ironVeil.test.ts` runs the real movement over it, on client and server code together: every route walked and sprinted, no way out, no
   gap to be wedged in, no spawn in sight of another.

Map geometry is sized from `PLAYER_CONFIG` rather than by eye: stair rise below
`stepHeight`, tread wider than the capsule diameter, ramp under the slope limit,
low cover below crouch height. A map that needs the movement system changed in
order to be walkable is a broken map.

### 8.6 Protocol implementation (`shared/src/protocol/`)

Protocol **v1** is implemented, exactly as specified in `NETWORK_PROTOCOL.md`,
which remains the source of truth. All ten message types encode and decode:
`C_HELLO`, `C_INPUT`, `C_PING`, `C_LEAVE`, `S_WELCOME`, `S_REJECT`,
`S_SNAPSHOT`, `S_PONG`, `S_PLAYER_JOIN`, `S_PLAYER_LEAVE`.

Three properties are deliberate:

- **Decoding never throws.** §6 requires a clean close with a reason code for
  every malformed frame and forbids throwing out of the read path, so a failure
  is an ordinary `DecodeFailure` value the caller is forced to handle.
- **Validation runs in the documented order** — framing, size, id, length, then
  fields. The reason code a client receives depends on which check fires first,
  so reordering them silently changes the protocol's behaviour.
- **Out-of-domain values are rejected, not clamped** (§6.2). Clamping is for
  values the server derives itself.

**Encoding throws on what the wire cannot represent** — an integer outside its
field's width, a non-finite number, a string over its byte cap, a `fieldMask`
bit with no value behind it, a frame over `MAX_FRAME_BYTES`. `DataView` would
otherwise wrap silently (`setUint8(256)` writes 0), producing a frame that looks
well-formed and is wrong. Domain rules such as reserved bits stay the decoder's,
so tests can still build a violating frame on purpose.

`preflight.ts` holds the header-only subset of those checks — size, type,
declared length — so the server can run the per-connection checks between them
in the documented order (§5.4). `decodeClientMessage` still performs all of
them itself and stays safe to call alone.

The layer knows nothing of WebSockets, Three.js, Rapier or the DOM. Endianness
is decided in one place (`cursor.ts`); `DataView` defaults to big-endian, which
is the easiest way to get a little-endian wire format silently wrong.

Tests cover round trips, every documented rejection, and **literal byte
layouts** compared against the document's offset tables. The last of those is
the one that matters: a round trip only proves the encoder and decoder agree
with each other, and two matching mistakes pass it happily.

---

## 9. Asset pipeline

```
assets/source/models/<slug>/      npm run assets               assets/build/
  build.py  ──►  model.glb   ──►   check → optimise   ──►   <slug>.glb   (gitignored)
  (Blender)      asset.json             │
  (all committed)                       └──►  assets/manifest/<slug>.json  (committed)
```

**The exported `model.glb` is a committed source.** Building the game needs Node only; Blender is
needed to change a model, never to build. `dev`, `build` and `benchmark` run `npm run assets` first.

`tools/asset-pipeline` holds a model to the glTF standard (Khronos's validator, errors and warnings,
before and after optimising) and to its `asset.json`, and refuses it with every reason at once:
a size more than 1 cm out, an origin not at the middle of its foot, a scale or rotation left on a
node, a skeleton, animation or texture, missing normals, a material the client does not have,
vertex colours missing, all white or in a second layer, too many triangles, or third-party and not
in `ASSET_CREDITS.md`. Then glTF-Transform welds, prunes and quantises (`KHR_mesh_quantization`,
which three.js reads without a decoder). Both tools are development-only.

**Axes.** A model's front is glTF's +Z and the game's forward is −Z: `MapDressing` turns each
placed model half round, once.

**Tiling textures** for maps are in `assets/source/textures/materials/<set>/`: colour, normal and
roughness, 1024 × 1024 JPEG, credited like any other asset. `npm run assets` checks and copies them to
`assets/build/materials/`. A model never carries a texture: it names a material and has texture coordinates.

**`tools/blender/kit.py`** has what the models are made of: boxes, ribbed sheet, cylinders and lettering, with colours and texture
coordinates in metres. A model's `build.py` is then mostly its dimensions.

Rules:

- Runtime format is **GLB**. Textures are PNG for now: KTX2 was measured and loads slower
  (`docs/texture-compression.md`),. The map's tiling textures are JPEG.
- **The character's five large textures are halved** to 1024 × 1024 by `npm run assets`, into
  `assets/build/textures/`. The originals are only read.
- **The character's model does not go through the pipeline yet.** The
  third-party glTF is consumed straight from `assets/source/` and adapted **at load time**
  (§4.6) — axes, scale and bone names are corrected in code, never in the
  file, so the committed asset stays byte-identical to its licensed source.
- Built output is generated, never committed, never edited by hand.
- Assets are loaded from the app's own origin. Nothing is hot-linked.
- **Every third-party asset is entered in `ASSET_CREDITS.md` before it is
  committed.** No entry, no commit.
- Character rigs and animation sets depend on **OPEN (Q10, Q12, Q19)**. The
  current character is CC0 and carries no animation clips; see
  `ASSET_CREDITS.md` §4.1.

---

## 10. Testing architecture

Each layer has a distinct job.

| Layer | Runner | Scope | Speed |
| ----- | ------ | ----- | ----- |
| Unit | Node built-in test runner | `shared/` — protocol codecs, sim step, math | ms |
| Integration | Node built-in test runner | Real server + scripted socket clients, no browser | seconds |
| E2E | **Playwright** | Real browsers against a real server | tens of seconds |
| Soak | Node built-in test runner | Real-time properties on real timers (tick-rate stability) | about a minute |
| Benchmark | `npm run benchmark`, a real browser on the real machine | Frame times, draw calls, GPU, CPU and memory (`BENCHMARK.md`). Reports; never passes or fails | minutes |
| Manual | — | Feel, camera, game juice — the things tests cannot judge | — |

### Non-negotiables

- **Every protocol message type has a round-trip encode/decode test.** Encode,
  decode, assert structural equality, plus malformed and truncated input.
- **Multiplayer is tested with two real browser contexts** against a real server
  — one browser cannot prove replication works.
- **Tests never read the wall clock.** The clock is injected. A test that
  `sleep`s to wait for a tick is a broken test. The one deliberate exception is
  the soak layer, which exists to measure a real-time property; it is run on
  demand (`npm run test:soak`), never as part of the regular suites, and every
  property it measures is also proven as logic with an injected clock. The
  older `netloop` integration tests still pace input with short sleeps; new
  integration tests drive a `ManualClock` and wait on events.
- **A bug fix begins with a failing test** that reproduces it.
- **Development surfaces stay out of a player's build.** The automation hook
  `window.__NULLPOINT__`, the F3 debug HUD and the Shift+F3 hit volumes are
  all behind `import.meta.env.DEV`, which Vite makes statically false in a
  production build. The browser suites run against the development server, so
  this is checked by inspecting the built bundle (Phase 5, 2026-12-22); the
  full suite against a production build is a Phase 10 criterion. The benchmark
  is kept out the same way, by `import.meta.env.MODE`: it needs a production
  build to measure, so it has a build mode of its own.
- Determinism check: the same input sequence through `shared/sim` produces
  identical state on client and server builds — exactly, not within a
  tolerance (`simParity.test.ts`, §4.5).
- **Networked movement has three layers of its own.** `tests/unit/netClient.test.ts`
  tests each client network module against fakes. `tests/integration/netclient.test.ts`
  runs those modules, headless and with no browser, against the real server
  over real sockets with an injected clock. Each step waits for the server to
  have the input before time moves, so the outcome never depends on how two
  sockets' I/O interleaves. `tests/e2e/multiplayer.spec.ts` runs real
  browsers, through a relay (`tests/fixtures/netConditioner.ts`) that adds
  latency and drops a seeded fraction of input, ping and snapshot messages.

### Playwright specifics

- Headless Chromium is the default target; WebGL runs under SwiftShader in CI.
- The game exposes a deterministic test hook (a seeded, fixed-step mode) so E2E
  runs are reproducible. Test hooks are stripped from production builds.
- Two-client scenarios: both contexts join a room, one moves, the other must
  observe the movement within a bounded number of snapshots.

---

## 11. Build and tooling

| Concern | Choice |
| ------- | ------ |
| Language | TypeScript, strict, across all packages |
| Client bundler | Vite |
| Server build | None: TypeScript run directly by `node --experimental-strip-types`, type-checked by the root `tsc --noEmit` |
| Module system | ESM everywhere |
| Workspaces | npm workspaces |
| Versions | Exact-pinned in `package.json`; lockfile committed |

All of the above is installed and in use since Phase 1; the server joined the
workspace in Phase 3. Versions are pinned exactly in each `package.json`.

---

## 12. What this architecture deliberately does not do

Recorded so they are never mistaken for oversights:

- No entity-component-system. Player counts are small; a plain entity registry
  is simpler and enough.
- No interest management / spatial partitioning for networking.
- No horizontal scaling, no matchmaking service, no server orchestration.
- No client-side rollback for remote players — they are interpolated, not
  predicted.
- No WebRTC or WebTransport.
- No shared-memory or worker-thread physics. Single-threaded until measured to
  be a problem.
- No custom engine abstraction over Three.js.
