# PROJECT_STATUS.md — NULLPOINT

**Last updated:** 2026-12-24
**Current phase:** Phase 6 — World Foundation and Asset Pipeline 🔄, started 2026-12-23.
Milestone 1 of 6 is **complete**, accepted by the developer on 2026-12-23. MAP01's slit is closed as
well. **Milestone 2 has started**: the character textures are shared and Blender is set up. The
[world and asset plan](docs/world-and-asset-plan.md) is built as far as a test
crate and accepted. The character's textures are halved ([measurements](docs/texture-compression.md)) and accepted. The 8-player GTX 1650 benchmark is approved as the hardware baseline ([BENCHMARK.md](BENCHMARK.md) §4.0). Character posing is
57 % cheaper with every bone where it was ([results](docs/pose-performance.md), accepted 2026-12-24). **IRON VEIL has begun**: the
first slice, a loading yard and its warehouse, is playable with `?map=IRON_VEIL` and waits for the developer's review.
**Previous phase:** Phase 5 — Combat ✅ **formally complete** (2026-12-23). The developer
accepted it after two two-browser playtests. Its known limitations are listed at the end
of its section.

> **Phase naming (Q23, decided 2026-12-19).** The roadmap's **Phases 1–10 are
> the only phase numbers.** A *session* is a subdivision of a phase, never a
> phase of its own. Work the developer's briefs labelled "Phase 3", "Phase 3B",
> "Phase 3.5" and "Phase 4" — character, locomotion, camera, Map 01 — is
> recorded below as **interim work** between Phases 2 and 3: it is complete,
> but it does not count as, or toward, any roadmap phase. What was called
> "Phase 5 Session A" and "Session B" was Phase 3 work and is recorded as
> **Phase 3 Sessions A and B**.

> **Phases 1 and 2 were redefined by the developer** on 2026-08-10. Phase 1 now
> means "first playable single-player third-person prototype", merging the
> original Phase 1 (Toolchain & Workspace) with the original Phase 2 (Client
> Sandbox). Phase 2 now means "first playable single-player combat". Phases 3–10
> keep their original numbering and scope.

> Per `CLAUDE.md` §2: **no phase begins until the developer explicitly says to
> start it.** A phase is complete only when *every* exit criterion is true.
> Partial completion is reported as partial.

---

## Progress

| Phase | Name | Status |
| ----- | ---- | ------ |
| 0 | Foundation & Documentation | ✅ Complete |
| 1 | Toolchain & First Playable Third-Person Prototype | ✅ Complete |
| 2 | First Playable Combat (single-player) | ✅ Complete |
| — | *Interim:* Real Character Integration | ✅ Complete |
| — | *Interim:* Natural TPP Locomotion + Combat Sandbox | ✅ Complete |
| — | *Interim:* Camera & Mouse-Look Stabilisation | ✅ Complete |
| — | *Interim:* Map 01 — Playable Combat Map | ✅ Complete |
| 3 | Server Core & Transport — Sessions A, B, C, D | ✅ Complete |
| 4 | Networked Movement — **first playable multiplayer** | ✅ Complete — accepted by the developer 2026-12-21 |
| 5 | Combat | ✅ Complete — accepted by the developer 2026-12-23 |
| 6 | World Foundation & Asset Pipeline — first map IRON VEIL | 🔄 In progress — Milestone 2 of 6 |
| — | Match Flow (was Phase 6) | ⛔ To be scheduled |
| 7 | Firebase Identity & Persistence | ⛔ Not started |
| 8 | Assets & Content | ⛔ Not started |
| 9 | Polish — audio, UI, performance | ⛔ Not started |
| 10 | Hardening & Deployment | ⛔ Not started |

Legend: ✅ complete · 🔄 in progress · ⛔ not started · ⏸️ blocked

---

## Phase 0 — Foundation & Documentation ✅

**Goal:** Establish the rules, the shape of the system, and the directory
structure before any application code exists.

**Delivered**

- Directory skeleton for `packages/{shared,client,server}`, `assets/`, `tools/`,
  `tests/`, `docs/`.
- `CLAUDE.md` — binding development rules.
- `PROJECT.md` — what the game is, scope, pillars, open questions.
- `ARCHITECTURE.md` — client, server, networking, physics, assets, Firebase, testing.
- `PROJECT_STATUS.md` — this file.
- `NETWORK_PROTOCOL.md` — v1 wire specification.
- `ASSET_CREDITS.md` — third-party asset ledger (empty, structure in place).
- `README.md` (expanded from the existing one-line placeholder), `.gitignore`,
  `.editorconfig`.

**Pre-existing state found on inspection**

The directory was not bare. It already contained:

- A git repository on branch **`master`**, with remote `origin` pointing at
  `https://github.com/raghavrrrao/NULLPOINT.git` and one commit (`dfc8e6f`,
  "first commit") containing a single-line placeholder `README.md`.
- `.claude/skills/playwright-cli/` — Claude Code tooling configuration.
- An empty `.playwright/` directory.

**Nothing has been committed or pushed** — commits happen only when the
developer asks (`CLAUDE.md` §10).

> **Discrepancy — resolved 2026-12-19 (Q22).** `CLAUDE.md` §10 said "`main`
> stays working", but the repository's only branch is `master`, which is also
> the remote's default. `master` is canonical; `CLAUDE.md` was corrected. No
> branch was renamed and the remote was not changed.

**Exit criteria** — all met

- [x] Directory inspected before creation; pre-existing contents recorded above.
- [x] All six canonical documents exist.
- [x] No application code written.
- [x] No dependencies installed.
- [x] Undecided design is recorded as an **OPEN** question, never assumed.
- [x] Documents reviewed against each other for contradictions.

---

## Phase 1 — Toolchain & First Playable Third-Person Prototype ✅

**Goal:** A repository that builds, type-checks and tests, and a playable
single-player third-person prototype whose movement, camera and physics already
feel correct.

**Redefined by the developer on 2026-08-10**, merging the original Phase 1
(Toolchain & Workspace) and Phase 2 (Client Sandbox). Multiplayer, Firebase,
weapons and audio were explicitly excluded.

**Unblocked by:** Q9, Q12 and Q19, all answered in `PROJECT.md` §6 by the
Phase 1 brief.

### Delivered — toolchain

- npm workspaces: `@nullpoint/shared`, `@nullpoint/client`. The `server`
  package was intentionally **not** created yet — it had no code until Phase 3,
  and an empty package breaks `tsc --build`. *(Created in Phase 3 Session A.)*
- TypeScript strict with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `noImplicitOverride`, plus `noUnusedLocals`, `noUnusedParameters` and
  `verbatimModuleSyntax`. Zero `any`, zero non-null assertions.
- Vite 8 for the client; Node's built-in test runner for unit tests; Playwright
  for end-to-end.
- The project logger in `shared/src/util/logger.ts` — the only sanctioned
  `console` usage. No `console.log` anywhere.
- Scripts: `dev`, `build`, `preview`, `typecheck`, `test`, `test:e2e`.

### Delivered — prototype

- **Rendering:** WebGL2, capped device pixel ratio, resize handling, PCF shadow
  maps, sRGB output, ACES tone mapping, hemisphere + ambient fill + directional
  key light whose shadow frustum follows the player.
- **Physics:** Rapier 0.20 kinematic capsule with a `KinematicCharacterController`
  (autostep, ground snapping, slope limits). Rapier's own gravity is zero —
  gravity lives in the shared simulation so the server can run it identically.
- **Movement:** camera-relative, acceleration/deceleration, walk/run/sprint/crouch
  speeds, air control, coyote time, jump buffering. All of it in
  `packages/shared/src/sim/movement.ts`, free of Three.js, Rapier and the DOM.
- **Camera:** over-the-shoulder boom, mouse orbit under pointer lock, clamped
  pitch, exponential follow smoothing, sphere-cast collision that pulls in
  instantly and eases back out. The player's own capsule is excluded from the
  sweep, the collision result is never overridden upward, and a compressed boom
  lifts over the character rather than jamming into the back of their head.
- **Character:** procedural humanoid rig with authored `AnimationClip`s played
  through `AnimationMixer` with cross-fades and speed-scaled playback. Covers
  IDLE, WALK, RUN, SPRINT, JUMP, FALL and CROUCH.
- **Arena:** grey-box built from one data table, so every mesh has a matching
  collider by construction — perimeter walls, ramp to an elevated platform,
  staircase to a ledge, crouch gate, tight corridor, inside corner, pillars and
  graded crates.
- **HUD:** temporary development overlay — FPS, frame time, worst frame, physics
  ms, draw calls, triangles, movement state, grounded, speed, position, velocity,
  character source. `F3` toggles it.

### Exit criteria — all met

- [x] `npm run typecheck` passes with zero errors.
- [x] `npm run build` produces a client bundle.
- [x] `npm test` passes — 45 unit tests (88 as of Phase 2).
- [x] `npm run test:e2e` passes — 31 Playwright tests in real Chromium (64 as of Phase 2).
- [x] `shared` is imported by `client`; `client` imports nothing from a server.
- [x] No `any`, no non-null assertions, no `console.log` in committed code.
- [x] Lockfile committed; every dependency version exact-pinned.
- [x] Dev server starts and the game loads in Chromium.
- [x] Arena and a visible third-person humanoid render correctly.
- [x] WASD movement works and is camera-relative.
- [x] Sprint, walk modifier, jump, crouch and gravity all work.
- [x] Ground detection, wall collision, stairs and ramps all work.
- [x] Camera orbits, smooths, clamps pitch and does not clip through geometry.
- [x] Pointer lock engages on click and releases on Escape without stuck keys.
- [x] Idle, walk, run, sprint, jump, fall and crouch animations all play.
- [x] Movement is frame-rate independent — unit-tested at 30, 60 and 144 Hz.
- [x] Browser resize works.
- [x] No uncaught browser errors and no failed network requests.
- [x] **Measured 60 FPS at 1280×720 in Chrome with a GPU** — median frame time
      16.5 ms, p95 21.7 ms, physics step 0.3–0.9 ms, 87 draw calls, ~1000 triangles.
      *(`PROJECT.md` §5's 1080p figure remains an assumption — **Q21** stands.)*

### Deviations from `ARCHITECTURE.md`, and why

Recorded rather than silently absorbed:

1. **No TypeScript project references.** A single root `tsconfig.json` covers all
   packages. Project references need each package to emit declarations, which is
   pointless while `shared` is consumed as source. *Revisited in Phase 3: still
   unnecessary — the server also runs `shared` as source, and the root
   `tsconfig.json` now includes `packages/server/src`.*
2. **`shared` is consumed through a path alias, not a built package.** Vite and
   `tsc` both map `@nullpoint/shared` to `packages/shared/src`. Keeps HMR working
   across the boundary and removes a build step; the one-way dependency rule is
   unchanged.
3. **Three client directories added** beyond those listed in `ARCHITECTURE.md` §2:
   `character/` (rig, clips, asset loading, animation control), `physics/`
   (Rapier world and queries) and `world/` (arena data and construction).
   `net/` and `audio/` remain empty, awaiting Phases 4 and 9.
4. **The `server` package is not scaffolded.** See above. *(Resolved in Phase 3.)*

### Camera collision — fixed after manual testing (2026-08-10)

Two defects were reported from manual play and fixed:

1. **Jumping pulled the camera in on open ground.** The collision sweep starts
   at the pivot, which is inside the character, and the player's own collider was
   not excluded. While rising, the damped pivot lagged to torso height where the
   capsule is at full radius, the probe sphere started penetrating, and Rapier's
   `stopAtPenetration` reported a time-of-impact of zero. Measured: the boom
   collapsed from 5.03 m to 1.07 m for the whole ascent.
2. **`minDistance` was applied as a lower clamp on the collision result**, so a
   boom shorter than the floor was extended back out *through* whatever the sweep
   had just hit. Measured: cornered against a wall whose face is at z = 29.5, the
   camera sat at z = 29.64.

A minimum distance can never be enforced by overriding a collision result. It is
now earned by tilting the boom up over the character when space behind runs out,
and `minDistance` is a small floor that is itself capped by the contact distance.

### Known limitations

- *Superseded 2026-12-23, with the next two: the camera no longer goes overhead or
  tilts, and the character fades (Phase 5, the first two-browser playtest).*
  **A player pressed flat against a tall wall still gets a close, steeply
  overhead camera** (boom ≈ 0.4–0.5 m at the capsule's contact limit). With only
  ~0.36 m between the pivot and the wall, and a 0.22 m probe sphere, no camera
  position exists that is both further back and outside the wall. The camera
  stays out of geometry, which is the property that matters; framing in that
  pocket is inherently poor. Fading the character out at very short boom lengths
  would be the next step, and belongs with the art pass in Phase 8/9.
- Cornering produces a noticeable rise to ~72°. This is deliberate and is the
  only way to keep a usable distance without clipping, but it is a large view
  change; the rate is tunable via `CAMERA_CONFIG.liftDamp`.
- The over-the-shoulder lateral offset is not reduced as the boom shortens, so a
  fully compressed camera is still offset ~0.55 m to the side.
- ~~The character is a **procedural placeholder**, not a licensed rigged asset.~~
  **Resolved 2026-08-10** by the character integration below; the procedural rig
  is now only the fallback. See `ASSET_CREDITS.md` §4.1.
- The client bundle is ~3.5 MB (~1.26 MB gzipped), dominated by Rapier's inlined
  WASM and Three.js. No code splitting yet — a Phase 9 concern.
- `@types/three` pulls in a second, older copy of `@dimforge/rapier3d-compat`
  (0.12.0) at the workspace root. The client resolves the pinned 0.20.0 from its
  own `node_modules`; the duplicate is unused but present in the lockfile.
- Headless Chromium has no GPU and renders at roughly 12 FPS through SwiftShader.
  End-to-end tests therefore wait on game state, never on frame counts.

---

## Phase 2 — First Playable Combat ✅

**Goal:** The first complete single-player combat loop — equip, aim, fire, hit,
reload — on top of the Phase 1 controller, without rebuilding any of it.

**Redefined by the developer on 2026-08-10.** This is not the original Phase 2
(Client Sandbox, retired into Phase 1) but a new single-player combat phase.
Multiplayer, networking, Firebase and server authority remain out of scope.

### Weapon architecture

All weapon *rules* live in `packages/shared/src/combat`, free of Three.js,
Rapier and the DOM:

| Module | Owns |
| ------ | ---- |
| `weapon.ts` | `WeaponDefinition` — every tunable number for a weapon |
| `weaponState.ts` | The state machine: IDLE / FIRING / RELOADING / EMPTY, fire rate, ammunition, reload |
| `ballistics.ts` | Damage falloff, spread cone, recoil accumulation and recovery, seeded PRNG |
| `damage.ts` | The `Damageable` contract and the `applyDamage` arithmetic |

The client half is orchestration only: `WeaponSystem` connects those rules to the
physics world and the renderer. That split is deliberate — Phase 4 moves damage
behind server authority, and the rules should move without being rewritten
(Phase 2 brief §30). Nothing in the shared half trusts its caller: damage clamps
and rejects non-finite input, and the movement speed multiplier is clamped too.

Adding a second weapon means adding a `WeaponDefinition`, not touching any of
the above.

### Rifle configuration

| Setting | Value |
| ------- | ----- |
| Damage | 25 (four hits kill a 100 HP target) |
| Fire rate | 700 RPM, automatic |
| Magazine / reserve | 30 / 120 |
| Reload | 2.1 s |
| Range | 120 m, full damage to 40 m, ×0.55 at maximum |
| Spread | 0.006 rad aimed, 0.038 rad from the hip |
| Recoil | 0.013 rad/shot pitch, capped at 0.24, recovers at 7/s |
| Aim | FOV 72 → 54, boom 5.0 → 2.1 m, movement ×0.55 |

### Delivered

- **Aiming from the camera, not the character.** A ray from screen centre finds
  the world point under the crosshair; the shot is then traced from the *muzzle*
  toward that point, so shots agree with the crosshair despite the weapon sitting
  half a metre from the eye.
- **Hitscan** against Rapier, resolved through a collider-handle → `Damageable`
  registry, so the physics layer knows nothing about targets and the weapon knows
  nothing about colliders.
- **Five training targets** — close, medium, long, behind cover, elevated — plus a
  narrow firing lane, an open lane and a backstop.
- **Feedback:** pooled muzzle flash, pooled tracers and impact marks, hit marker,
  kill marker, target flash/kick/tip-over, health bars, synthesised audio.
- **Combat HUD** (crosshair that tightens on aim, hit marker, ammunition) kept
  separate from the development HUD, which gained weapon, ammo, state, aim,
  target and last-damage lines.
- **Upper-body weapon pose** applied after the animation mixer, so the character
  carries and aims the rifle while the legs keep running the Phase 1 locomotion
  clips untouched.

### Exit criteria — all met

- [x] Rifle equipped, visible, and follows the character's movement and rotation.
- [x] Aim mode: smooth blend of FOV, boom length, shoulder offset and pivot.
- [x] Camera collision, jump-boom, self-collider and lift behaviour all unchanged.
- [x] Crosshair, hit marker on a hit, no marker on a miss.
- [x] Left mouse fires, automatic, fire rate enforced and frame-rate independent.
- [x] Hitscan works; camera-based aiming works; muzzle flash, recoil and spread work.
- [x] All five targets take damage; damage is exactly 25 inside falloff.
- [x] Magazine decrements, reserve works, empty magazine prevents firing.
- [x] Reload works, moves the right rounds, and blocks firing while it runs.
- [x] Weapon state machine prevents every invalid combination.
- [x] Debug HUD shows weapon state and ammunition.
- [x] Audio abstraction works, with a silent fallback.
- [x] No console errors; typecheck, unit tests, build and Playwright all pass.
- [x] **Measured 60 FPS under sustained fire** — median frame 16.6 ms, p95 20.7 ms,
      physics 0.4–3.5 ms, ~118 draw calls.

### Bugs found during verification, and fixed

1. **Fire rate quantised to the frame rate.** Clamping the shot cooldown at zero
   discarded the sub-tick remainder, so 700 RPM fired at 600. The remainder is
   now carried, with a guard so credit cannot bank up while the trigger is
   released.
2. **Aiming threw the shot off the crosshair.** The camera looked *at* the pivot,
   so changing boom length and shoulder offset rotated the view. Orientation now
   comes from yaw and pitch directly — screen centre means the aim direction and
   nothing else.
3. **The anti-corner camera lift fired on every aim.** The aim boom (2.1 m) is
   shorter than `comfortableDistance` (2.4 m), which looked like an obstruction
   and tilted the view 13° up. The comfort threshold is now capped by the boom
   length actually wanted.
4. **Destroyed targets still blocked shots.** The plate tipped over visually while
   its collider stayed upright, silently absorbing everything aimed behind it.
   The collider is now disabled on death and restored on reset.
5. **The three range targets were collinear** from the firing line, so the near
   plate absorbed every round aimed at the two behind it. They are now staggered
   in z, measured from the camera rather than the player because the
   over-the-shoulder offset moves the eye ~0.8 m sideways.
6. **The new range geometry reached into ground a Phase 1 test relied on.** A lane
   wall crossed x = 0, blocking the approach the cornered-camera regression test
   walks down. The lane was shortened.
7. **Arm pose rotations were inverted**, pointing the arms behind the character,
   and the carry tilt raised the muzzle 26° skyward. Both signs corrected.

### Known limitations

- The rifle and all weapon audio are **placeholders** (`ASSET_CREDITS.md` §6.2,
  §6.3), as is the character.
- **Camera/muzzle parallax near cover.** The crosshair ray starts at the camera
  and the bullet starts at the muzzle, roughly a metre apart, so at a cover edge
  the two can disagree about what is blocked. This is inherent to third person
  rather than a defect, and every commercial TPS lives with some version of it.
  Aiming at the muzzle's own line instead would decouple the shot from the
  crosshair, which is worse.
- The weapon mounts on the **chest**, not the hand. Hanging it off the hand makes
  it inherit the whole arm chain's rotation and need a counter-transform that
  breaks whenever an arm angle is touched. The arms are posed to meet the weapon
  instead. A real rigged GLB should bring its own aim poses and hand attachment.
- Recoil fully recovers to the original aim, so a burst climbs and settles rather
  than requiring the player to pull down. Predictable and testable, but less
  demanding than a real shooter.
- Damage is applied **client-side**. That is correct for a single-player phase and
  the architecture is ready to move it, but nothing is authoritative yet.
- No weapon switching, inventory, or second weapon — one rifle, by design.
- Targets are stationary with no AI, and there is no player health, death or
  respawn; those belong to Phases 5 and 6.

---

### Character and weapon handling polish (2026-08-10)

A follow-up pass on presentation only; the combat rules were not touched.

**The problem.** The rifle sat diagonally across the torso and did not connect to
the hands, and the character rotated to face the camera every frame like a
turret on a base.

**Weapon handling.** The chain was inverted. It used to pose the arms from
hand-authored angles and mount the weapon at a fixed chest offset, hoping the
two would line up. It now runs:

```
aim direction  →  weapon transform  →  grip points  →  two-bone arm IK  →  hands
```

The weapon is placed first from the aim direction, and both arms are solved onto
grip anchors on the weapon itself, so the grip is correct by construction rather
than by tuning. Measured hand-to-grip error is **0.000 m** in every stance except
sprint (0.07 m, where the carry is deliberately across the body).

Three stances — HIP, AIM and SPRINT — blend by two independent weights, so
aiming out of a sprint pulls the weapon up smoothly without a special case.

**Character rotation.** Replaced "face the camera while aiming" with a deadzone
model, which is the main thing separating a prototype from a shooter:

- Moving: the legs follow the direction of travel, or the aim direction while
  aiming so a strafing player keeps the weapon on target.
- Standing: the legs hold still while the torso absorbs the offset, and only
  turn once the aim leaves the deadzone (48° aiming, 85° at the hip). The turn
  over-rotates slightly past the limit so the aim is not left pinned to the edge.
- Every turn is capped by `maxTurnSpeed`, because exponential damping alone
  starts a large swing with a lurch.

**Upper body.** The torso twists up to 55° toward the aim and pitches with it;
the head takes the remainder, so the character keeps watching the target even
when the torso has run out of twist. Legs stay entirely on the locomotion clips.

**Rig correction.** The bone table had the left and right sides mirrored: with a
−Z forward axis the character's right is +X, but `ArmR` sat at −X. The weapon was
therefore held on the side away from the camera's shoulder offset and hid behind
the torso. Sides are now correct and the weapon is visible over the shoulder.

**Camera.** Aim framing widened from 2.1 m / 54° to 2.7 m / 58°, where the body
no longer dominates the frame. All Phase 1 collision behaviour is untouched and
still passes its regression tests.

**Prepared for a real character.** `AttachmentPoint` names the sockets
semantically (`RIGHT_HAND`, `LEFT_HAND`, `WEAPON_SOCKET`, `HEAD`) and arm
segment lengths are read from the joint table, so a rigged GLB maps its own
bones without the weapon system knowing anything about placeholder geometry.

**Remaining limitations.**

- The mannequin is boxy and roughly as wide as the rifle is long, so from
  directly behind the weapon is largely occluded — it points away from the
  camera and is foreshortened. A real character with human proportions fixes
  this; further tuning of the placeholder is not worth the effort
  (`ASSET_CREDITS.md` §6.1). **Resolved 2026-08-10** — the real character has
  human proportions.
- The support hand falls ~0.07 m short of its grip during sprint, where the
  weapon is carried across the body at the edge of the arm's reach.
- There are no dedicated fire or reload animations; the weapon kick and the
  recoil offset carry that feedback.

---

## Interim work — Real Character Integration ✅

**Interim work, not a roadmap phase** (Q23). The developer's brief of 2026-08-10
called it "Phase 3"; it is unrelated to the roadmap's Phase 3 (Server Core &
Transport) and touches nothing networked.

**Goal:** replace the procedural mannequin with a real rigged humanoid, driving
it through the existing camera, movement, weapon and IK systems rather than
rebuilding those around the asset.

### The asset

| Field | Value |
| ----- | ----- |
| Asset | Superhero Male, from *Universal Base Characters* |
| Author | Quaternius |
| Source | https://quaternius.itch.io/universal-base-characters |
| License | **CC0 1.0 Universal** |
| Format | glTF 2.0 + external `.bin` + 7 PNG textures |
| Geometry | 3 skinned meshes, 14,318 triangles |
| Skeleton | 65 bones, Unreal-style naming |
| Animation clips | **none** |
| Source height | 1.8196 m, feet at y = −0.0095 |
| Axes | up +Y, forward +Z |

Recorded in full in `ASSET_CREDITS.md` §4.1–4.2. The source files are used
exactly as supplied — nothing renamed, moved or edited.

### Delivered

Four adapters, each isolating one mismatch between the asset and the engine.

**Asset URL resolution** — `client/src/character/characterAssets.ts`. The glTF
references its buffer and textures by bare filename, and Vite fingerprints
emitted assets, so those relative paths cannot resolve in a build. Each file is
imported for its URL so the bundler emits it, and a basename → URL map is fed to
`GLTFLoader` through a `LoadingManager`. This also absorbs an exporter artefact
where the glTF asks for `*_png.png` but the file on disk is `*.png`. Imports are
explicit rather than globbed: the texture directory holds variants for other
characters and other engines, and a glob shipped ~13 MB the character never
references.

**Semantic bone mapping** — `client/src/character/humanoidRig.ts`. A fixed
vocabulary (root, pelvis, spine, chest, neck, head, and left/right upper arm,
forearm, hand, thigh, shin, foot) mapped onto the asset's names. Gameplay code
never sees a bone name. A missing required joint fails the load rather than
substituting a plausible neighbour.

| Semantic joint | Quaternius bone |
| -------------- | --------------- |
| root · pelvis | `root` · `pelvis` |
| spine · chest | `spine_01` · `spine_03` |
| neck · head | `neck_01` · `Head` |
| upper arm · forearm · hand | `upperarm_*` · `lowerarm_*` · `hand_*` |
| thigh · shin · foot | `thigh_*` · `calf_*` · `foot_*` |

**Orientation** — the glTF specification places an asset's front on **+Z**;
NULLPOINT uses **−Z** (`CLAUDE.md` §5, corrected in this change: it previously
described −Z as the glTF convention, which is wrong). The half-turn is applied
once to a model-root group above the skeleton, never to individual bones. A
frame node under the chest carries the inverse, so weapon stance offsets stay
written in character space and work unchanged for both rigs.

**Scale and grounding** — normalised 1.8196 m → 1.8 m (×0.9892) to match
`PLAYER_CONFIG.standHeight`, then shifted so the lowest vertex sits on the
character's ground plane. The physics capsule was not touched.

**Arm IK generalised** — the two-bone solver's mathematics is unchanged. What was
hard-coded, the direction a bone points at rest, is now a per-chain property: the
mannequin's limbs hang along −Y, the Quaternius bones run along +Y toward their
child. Both rigs remain valid, and the placeholder is still the fallback when the
asset fails to load. Two robustness fixes fell out of the real skeleton:
`setFromUnitVectors` has no defined answer when a bone's rest axis is exactly
opposite its target, so the bend plane's normal now picks the axis deliberately;
and elbow poles are expressed in character space rather than chest-local space,
because a pole written against a bone's own axes lands on the wrong side as soon
as an asset with a different forward axis is loaded.

### Measured

Hand-to-grip error, metres, via the existing development hook:

| Stance | Right | Left |
| ------ | ----- | ---- |
| Aiming — level, up, down | 0.0000 | 0.0000 |
| Crouch + aim | 0.0000 | 0.0000 |
| Jump + aim | 0.0000 | 0.0000 |
| 360° sweep, worst sample | 0.0000 | 0.0000 |
| Hip idle / running | 0.0000 | 0.0079 |
| Sprinting | 0.0000 | 0.0346 |

Barrel direction tracks `−sin(aimPitch)` while shouldered. Feet sit at 0.095 m
(the ankle joint's natural height above the sole), symmetric to 2 dp. 58–60 FPS,
~99 draw calls, ~29,700 triangles including the shadow pass — up from ~1,400
with the placeholder.

### Known limitations

- **No animations.** The asset ships zero clips, so the character holds its bind
  pose: legs straight, torso upright, arms driven entirely by the weapon IK.
  Locomotion, jump and fall have no visual representation. Nothing here invents
  animation data (`CLAUDE.md` §3).
- **Crouch has no visual pose,** and this breaks one Phase 2 test — see
  Regressions below. The capsule shrinks and the camera lowers correctly, so the
  player can still move under low cover, but the mesh stays standing and the head
  visibly sits above the crouched collider. A procedural knee-bend was attempted
  and reverted: it moved the pelvis without the thigh following, which lifted the
  feet ~0.09 m off the floor.
- **The base character wears only shorts.** It is a base mesh, not a soldier.
- The support hand sits ~0.03 m off its grip while sprinting, where the weapon is
  carried across the body at the edge of the arm's 0.495 m reach.
- Triangle count is the project's first real geometry budget. No measurable
  frame-time cost at this scale.

### Regressions

- `combat.spec.ts` › "crouching folds the torso forward, not backward"
  **fails.** It asserts that the crouch clip folds the spine; with no clips the
  spine holds its bind rotation in both stances, so the two readings are
  identical. The test has been left failing rather than weakened
  (`CLAUDE.md` §9) — it is a true statement about behaviour the asset cannot
  currently provide, and it should pass again once crouch clips exist.
  **Decision needed from the developer:** leave it red, or skip it with a
  documented reason until animations land.
- `combat.spec.ts` › "deals the configured damage per hit" was flaky and is
  fixed. It polled from the test process while holding an automatic trigger; a
  poll costs a round trip, four hits destroy the plate, and the heavier scene
  slowed the headless frame rate enough that the poll began landing after the
  target died. It now samples per frame inside the page and asserts on the first
  round fired — a tighter test, not a relaxed one.

---

## Interim work — Natural TPP Locomotion + Combat Sandbox ✅

**Interim work, not a roadmap phase** (Q23). The developer's brief of 2026-08-10
called it "Phase 3B". Nothing here is networked.

**Goal:** make the third-person character actually move like one, then give it
something to fight.

### Locomotion

The Quaternius character ships **no animation clips** and `assets/source/animations/`
is empty, so per the brief's fallback the locomotion is generated rather than
imported. No third-party animation was downloaded and no licence was assumed.

What made this more than "write some keyframes" is that a clip written as joint
angles is welded to one skeleton. The placeholder's limbs hang along local −Y
from identity bind rotations; the Quaternius skeleton's run along +Y from bind
rotations nowhere near identity. So poses are authored once in **character
space** and retargeted per rig:

```
local = parentBind⁻¹ · q · parentBind · localBind
```

`clips.ts` holds the pose library, `retarget.ts` does the conversion. A useful
side effect: every authored angle is now about one set of axes in one space,
which retires the two-opposite-sign-conventions trap that caused both the
inverted-aim and inverted-crouch bugs in earlier phases.

**States delivered:** idle, walk, run, sprint, crouch idle, crouch move, jump,
fall, landing. Crouch splits in two because the movement state machine does not
distinguish a stationary crouch, and a shuffle played at zero speed is the
classic sliding-feet artefact. Landing is a one-shot compression.

**An asset's own clips always win**, per state, so a real animation library can
replace these piecemeal with no code change.

**Foot grounding.** Joint angles do not know how long a character's legs are.
The same crouch that sat correctly on the placeholder pushed the Quaternius
character's feet 26 mm through the floor, and the run cycle floated its planted
foot 50 mm above it. Rather than retune every clip for every future character,
`footGrounding.ts` measures the lower foot each frame and offsets the pelvis to
put it back where the **asset's own bind pose** has it. Damped, not exact, so it
removes the average error without cancelling the bob that gives a stride its
weight; released while airborne.

Measured, character space, metres:

| State | Stride (fore/aft foot travel) | Lowest foot |
| ----- | ----------------------------- | ----------- |
| Idle | 0.007 | 0.094 |
| Walk | 0.78 | 0.083 |
| Run | 1.16 | 0.065 |
| Sprint | 1.30 | 0.004 |
| Crouch idle | 0.086 | 0.090 *(was 0.002)* |
| Crouch move | 0.22 | 0.079 *(was −0.026 — through the floor)* |

**No root motion.** The mixer poses bones beneath the character root; the root is
placed by the physics step. An idle character drifts < 0.02 m over a full clip
cycle, which is the assertion that proves it.

### Weapon and animation layering

Unchanged in architecture, and verified not to have regressed. The order is still

```
movement state → locomotion clip → body pose → weapon pose → arm IK → hands
```

The locomotion clips write the arm bones too; the weapon pose runs after the
mixer and wins. Worst hand-to-grip error across idle, run, sprint, and aiming
while running, backpedalling and strafing: **0.000 m trigger hand, 0.021 m
support hand** (sprint, where the weapon is carried across the body at the edge
of the arm's reach).

### Combat sandbox

**Two moving targets** on the existing `Damageable` contract — `MOVER_H` crosses
the firing lane, `MOVER_V` rises and falls. Both sit on kinematic bodies whose
colliders are placed in the same call that moves their meshes.

Placing them was most of the work. Both had to stay off every static target's
sight line from the firing line, or they would intermittently eat rounds aimed at
a plate — the same defect the existing z-stagger exists to avoid, except
intermittent, so it surfaces as a flaky test rather than an obvious one.
`MOVER_H` ended up **above** the lane at 3.4 m: the lane is narrow and the sight
lines to `MEDIUM` and `LONG` run down the middle of it, so no amount of shuffling
it sideways would clear them, but 3.4 m clears them in elevation.

**A training bot** (`BOT_ALPHA`), spawned at (−14, −25) — beyond its own
`loseTargetRadius` from both the player spawn and the range firing line, so it
never wanders into the range. Lifecycle: spawn → idle → detect → chase → engage →
fire → take damage → die → respawn.

It reuses the player's machinery rather than approximating it: the same
`stepCharacterMovement`, the same kind of Rapier kinematic capsule, the same
falloff curve and `Damageable` contract. Its decisions live in `shared/sim/botBrain.ts`,
which is pure and has 12 unit tests.

- Sight is required to **acquire** a target but not to keep chasing one, with a
  2.5 s blind-pursuit window — otherwise stepping behind a crate is an off
  switch rather than cover.
- Engage/disengage radii differ (11 m / 14 m) so a player on the boundary does
  not flicker the state every frame.
- Fires only with a clear ray from its muzzle to the player's centre of mass.

**Player health**: `PlayerCombatant`, 100 HP, 2.5 s respawn. Kept out of `Player`,
which owns simulation and rendering and should not know what a hit point is.
While dead, movement input and firing are both suppressed — the intent is
blanked rather than the simulation skipped, so gravity and collision still run.

Measured end to end: bot engages at 4 m, fires every 0.85 s for 12 damage, takes
the player from 100 to 0 in nine rounds, player respawns at the arena spawn with
full health. With the elevated platform between them: **zero rounds fired, zero
damage**.

### Tests

| Suite | Count |
| ----- | ----- |
| `tests/unit/botBrain.test.ts` (new) | 12 |
| `tests/e2e/locomotion.spec.ts` (new) | 10 |
| `tests/e2e/sandbox.spec.ts` (new) | 12 |

Unit total 110, up from 98.

### Bugs found and fixed during this phase

- **Foot-grounding ran away to its clamp.** It added the measured error to the
  previous correction, but the mixer overwrites the pelvis every frame, so the
  measurement is already uncorrected and the error *is* the whole correction.
  Every clip now carries a pelvis track so there is always a clean base.
- **Moving targets could not be hit where they were drawn.** Their colliders were
  driven with `setNextKinematicTranslation` from the render loop, which is
  applied by the next fixed step — the mesh moved and the collider stayed at its
  spawn. Placed directly now, in the same call that moves the mesh.
- **`poseAngles.spine` had become meaningless.** It read the bone's local
  `rotation.x`, which is only interpretable when something writes it directly.
  Retargeted clips compose bind orientation with the authored one, so on the
  Quaternius rig a forward fold read as a *positive* local x. It now measures the
  spine→chest direction in character space, which is the same measurement on any
  rig. This is what the character-integration crouch-spine regression was really reporting.
- **The character-integration crouch-spine test now passes**, since the crouch clip exists.

### Known limitations

- **The bot does not patrol.** Unaware, it stands still. The brief allowed
  "IDLE/PATROL" and preferred simple deterministic behaviour; patrol routes would
  need waypoints the arena does not have.
- **No pathfinding.** The bot walks straight at the player and will press against
  a wall or the elevated platform if one is in the way. It cannot climb.
- **The bot has no character model or animation** — a capsule with a visor,
  self-made, in the same spirit as the training plates.
- **The bot's death is a lean, not an animation.**
- **Sprint's planted foot comes within 4 mm of the floor** at the extreme of the
  cycle. Nothing penetrates, but there is no margin left.
- Locomotion is generated, not authored by an animator. It reads correctly and
  the feet stay planted, but it is not production animation.
- One bot, one spawn point. Nothing here is networked, and none of it has been
  designed for a server to own yet.

---

## Interim work — Camera & Mouse-Look Stabilisation ✅

**Interim work, not a roadmap phase** (Q23). The developer's brief of 2026-08-11
called it "Phase 3.5". Nothing networked; no map work.

**Goal:** lock down third-person mouse-look before the environment and
multiplayer phases build on it. Specifically: unlimited, continuous horizontal
rotation with no snap at any angle.

### What was actually found

**No rendered camera discontinuity could be reproduced.** Driving the real
pointer-lock path — synthetic `mousemove` events carrying `movementX`, which is
exactly what a locked page receives — and unwrapping the camera heading frame by
frame gave, *before any change was made*:

| Sweep | Total swept | Worst single-frame deviation |
| ----- | ----------- | ---------------------------- |
| 400 events × 12 px | −603.5° | **0.000°** |

The barrel heading tracked it identically, also 0.000°. So the ±π seam, the
`atan2` conversion, degree/radian mixing and shortest-angle interpolation are all
ruled out as causes of a visible cut.

**What the old code did do:** `applyMouseDelta` wrapped yaw into [−π, π] on every
frame. That was invisible in the rendered image, because every consumer used it
through `sin`/`cos`, through `wrapAngle`-based deltas, or as a Three.js Euler —
all of which treat 7π and π identically. It was **not** invisible in the *value*:
the exposed `cameraYaw` jumped by 2π at the seam, which makes any raw difference
of two samples wrong, and would produce a real snap the moment anything damped or
interpolated that value.

So the wrap was a latent hazard rather than the reported symptom, and it has been
removed regardless, per the brief's explicit preference for an accumulated
representation.

**Two things that can be perceived as a cut and are not the camera:**

1. **The character's deadzone turn.** The legs hold still until the aim exceeds
   48° (aiming) or 85° (hip), then swing round at `maxTurnSpeed`. During a fast
   continuous rotation that reads as the body snapping. It is the intended model
   (§6 of the brief says to preserve it) and it is the body, not the view —
   measured at up to 4.8° in a frame while the camera's own step stayed at a
   constant 1.513°.
2. **Losing pointer lock.** Esc or a focus change drops the lock; held keys and
   the pending mouse delta are cleared and the overlay returns. The camera stops
   responding until the player clicks again, which looks like the view cutting
   out.

### Changed

`ThirdPersonCamera` now keeps horizontal yaw **unbounded**: it accumulates for as
long as the player keeps turning and is never wrapped, clamped or reset. The
rendered orientation, the boom direction and the shoulder offset all use that raw
value; `viewYaw` still returns the wrapped angle for gameplay consumers that want
a canonical one. Vertical pitch is unchanged — clamped, never wrapped.

Nothing else was touched: no change to the collision system, the shoulder
framing, the character rotation model, the weapon pose or the physics tick.

### Verified

Real Chrome, real Pointer Lock engaged on the canvas, real GPU:

| Case | Swept | Raw yaw span | Step | Worst deviation |
| ---- | ----- | ------------ | ---- | --------------- |
| 1 turn clockwise | −398.3° | −398.3° | −5.042° | **0.0000°** |
| 2 turns clockwise | −801.7° | −801.7° | −5.042° | **0.0000°** |
| 3 turns clockwise | −1205.0° | −1205.0° | −5.042° | **0.0000°** |
| 3 turns anticlockwise | +1205.0° | +1205.0° | +5.042° | **0.0000°** |
| Slow, 4 px/event | −60.0° | −60.0° | −0.504° | **0.0000°** |
| Fast, 120 px/event | −892.4° | −892.4° | −15.126° | **0.0000°** |

Swept total equals the raw yaw span in every row, which is the direct evidence
that the accumulator never wraps. The per-event step is identical at every
accumulated angle, so sensitivity does not drift. Repeated while walking,
sprinting, crouching, airborne, and aiming while firing — all 0.0000°.

After roughly eleven cumulative turns the camera sat at −3942.9°, still locked,
hand-to-grip error 0.0040 m / 0.0057 m, no console errors, 52–60 FPS.

### Tests

`tests/e2e/camera-look.spec.ts` — 17 tests: relative-movement-not-cursor-position,
turn direction, 360/720/1080 clockwise, 1080 anticlockwise, constant sensitivity
across turns, ±π crossing in both directions, rapid reversal, rotation while
walking/sprinting/crouching/airborne, pitch clamp, pitch sign after three turns,
weapon aim across 1080°, grip stability per stance, deadzone independence,
backpedal, strafe.

### Known limitations

- The yaw accumulator is a float64 and grows without bound. At a sustained fast
  spin it would take on the order of a decade of continuous play to reach a
  magnitude where its resolution matters, so this is noted rather than fixed —
  a fix would reintroduce the wrap this phase removed.
- Automated verification drives `movementX` directly. Chrome's own delivery of
  pointer-lock deltas, including any OS pointer acceleration, is browser-side and
  outside what these tests can exercise.
- The character's deadzone snap during fast rotation is unchanged, by
  instruction. If it turns out to be the thing that reads as a "cut", it is a
  tuning question for `aimYawLimit` / `hipYawLimit` / `maxTurnSpeed`, not a
  camera one.

---

## Interim work — Map 01 — Playable Combat Map ✅

**Interim work, not a roadmap phase** (Q23). The developer's brief of 2026-08-11
called it "Phase 4"; it is unrelated to the roadmap's Phase 4 (Networked
Movement). Nothing networked.

### The one architectural decision

Map 01 is **additive**, not a replacement. The Phase 1 grey-box arena and the
Phase 2 range are kept as a second map, `TRAINING`, because their stairs, ramp,
crouch gate, corridor and inside corner exist to exercise movement and camera and
roughly sixty regression tests assert against those exact coordinates. Replacing
them would have deleted that coverage to make room for scenery.

So there is now a **map registry**. `MAP01` is the game's default — a player
opening the game gets the designed arena. `?map=<id>` selects a map, and the
regression suites ask for `TRAINING` through one line in the test helper, leaving
every existing assertion untouched.

### Map 01 — "Substation"

48 × 40 m of playable floor, boundary walls 6 m. Compact on purpose: a larger
map reads as empty with one bot in it.

| Zone | Extent | Role |
| ---- | ------ | ---- |
| Entry / spawn band | z 10…18 | Four spawns, each behind cover |
| Central arena | x −16…16, z −8…8 | Three cover tiers, the main fight |
| Elevated deck | x −16…16, z −19…−9, y 3 | High ground, long sightline, railings with a firing gap |
| West route | x −24…−16.5 | Flank, medium and low cover |
| East route | x 16.5…24 | Flank, mirrored |

**Cover tiers**, sized against the character rather than by eye: low 1.0 m (below
the 1.15 m crouch height — crouch behind it, shoot over it standing), medium
2.0 m (breaks standing line of sight), full 3.2 m (blocks entirely).

**Elevation**: stairs east at x 13 (rise 0.30 m, tread 0.90 m) and a ramp west at
x −13 (3 m over 8 m, 20.6°). Both are inside the movement system's limits by
construction — rise under `stepHeight` 0.45, tread over the 0.68 m capsule
diameter, slope under the 50° limit.

**Sightlines**: the centre lane (x ∈ [−2, 2]) is left open from the deck to the
entry band — ~25 m, the map's one long shot. Two full-height pillars flank it, so
the long shot exists but is contested, and the side routes offer a longer safe
path. Crossing the middle is a choice.

**Spawns**: four, none facing another, each behind cover. How a real match picks
one is **OPEN** — it belongs with the game mode (`PROJECT.md` Q2/Q8). The local
player currently always takes the first, which is a development convenience.

**Targets**: seven, covering short, medium, long (down the lane), elevated,
behind-cover, flank and one moving.

**Collision**: `ArenaBox` always gets a collider, `DecorBox` never does. Beams,
light fittings, floor markings and pipework are decoration and are typed as such,
so no piece of scenery can be mistaken for cover or silently become an obstacle.

### Bugs found by building the map

- **Neither climb worked.** The route walls sat at x = ±12.5, straight across the
  foot of the stairs and the ramp — the capsule jammed against a wall and never
  reached the first tread. Moved outboard to ±16.5.
- **The stairs climbed to nowhere.** The deck was 18 m wide against climbs at
  x = ±13, so both topped out beside it. The deck is 32 m wide now, and both
  climbs land on it.

Both were found by walking the map under automation rather than by looking at
screenshots, which is the only reason they were found at all.

### Verified

- Stairs and ramp both reach the 3.02 m deck, walking and sprinting.
- All four spawns stand on open floor; the boundary holds.
- Camera holds 3.5 m in the open, compresses at cover, recovers, and never
  leaves the boundary or goes underground on the deck.
- Bot detects, engages and damages the player, and can be shot back.
- Targets damageable at short and long range; player death and respawn work.
- 55–60 FPS in real Chrome, 66–141 draw calls, ~30k triangles.
- No console errors anywhere.

### Tests

`tests/e2e/map01.spec.ts` — 15 tests: default map, clean load, spawn validity,
all four spawns, targets and bot present, stairs walk + sprint, ramp, traversal
with jump and crouch, boundary, camera in the open / at cover / at the boundary /
on the stairs, target engagement at two ranges, bot engagement both ways,
death and respawn, and a frame-rate/draw-call floor.

### Known limitations

- **The bot cannot climb.** It walks straight at the player, so it will not
  follow onto the deck and will press against cover between it and its target.
  Deliberate: this phase is told not to build navigation. It is placed in the
  open centre, which reaches the entry band and both route mouths.
- **One bot, one spawn.** Enough to exercise combat, not a populated map.
- Visual language is coherent grey-industrial with emissive fittings and floor
  markings, but it is still primitives — no meshes, no textures, no art pass.
- The map has no gameplay objective. Match size, mode and win condition remain
  **OPEN** (`PROJECT.md` Q1–Q3).
- `TRAINING` and `MAP01` share one world; there is no level streaming or
  unloading, because with two small maps there is nothing to stream.

---

## Phase 3 — Server Core & Transport ✅

**Goal:** A server that accepts connections, validates ruthlessly, and ticks.

**Formally completed 2026-12-19**, across four sessions. Every exit criterion below is
met, with the evidence beside it. Q13 was answered by the developer on
2026-12-19: **local-only** deployment, so TLS and a reverse proxy are not in
scope here and move to Phase 10.

**Scope**

- Node HTTP server + `ws`, room container, connection lifecycle.
- `shared/src/protocol` — encoders and decoders for `C_HELLO`, `C_INPUT`,
  `C_PING`, `C_LEAVE`, `S_WELCOME`, `S_REJECT`, `S_PONG`.
- Fixed-tick loop at `SIM_HZ`, monotonic clock, clamped catch-up.
- Full validation pipeline and every reason code from `NETWORK_PROTOCOL.md` §6–7.
- Per-type token-bucket rate limiting.

**Deferred-auth note (deliberate, not an oversight):** `C_HELLO` carries
`idToken` from Phase 3, but **verification against the Firebase Admin SDK lands
in Phase 7**. Until then the server runs in an explicit development auth mode
that accepts any non-empty token and assigns a throwaway identity. This mode is
gated behind `NULLPOINT_DEV_AUTH` (on unless set to `0`), is refused when the
server starts with `NODE_ENV=production`, and is removed as a valid path at
Phase 7. `REASON_AUTH_FAILED` exists and is exercised from Phase 3.

### Exit criteria — all met

- [x] **A client can connect, handshake, and receive `S_WELCOME`.**
      `netloop.test.ts` › connection lifecycle.
- [x] **Version mismatch, oversized frame, unknown id, bad length, reserved bits
      set, and rate-limit breach each produce the correct reason code and a clean
      close**, one integration test per code: `netloop.test.ts` (2, 3, 5) and
      `transport.test.ts` (6, 4, 7). `transport.test.ts` also covers 0, 1, 8, 9,
      10, 11 and 12, and 14 through the fail-safe test, so every code reachable
      in this phase is exercised. 13 (`KICKED`) has no kick feature yet. No client
      input produces 14 (`INTERNAL_ERROR`) — the fuzz tests assert exactly that.
- [x] **No malformed input can crash the server.** `session.test.ts` feeds 20 000
      seeded random frames, half after a handshake, plus 2 000 well-formed inputs
      carrying random fields: none throws, every close has a documented reason,
      none is `INTERNAL_ERROR`, every frame the server sends decodes, and no player
      leaks. `transport.test.ts` sends random bytes on 400 real connections, then
      admits a new player.
- [x] **Round-trip encode/decode unit tests exist for every implemented message
      type.** `protocol.test.ts`, 61 tests, including literal byte layouts.
- [x] **The tick loop holds `SIM_HZ` ±1 Hz over 60 seconds under an idle load.**
      As logic: `tickLoop.test.ts`, 60 simulated seconds of 1–30 ms jittered
      wake-ups, total within one tick of 3600 and every 1 s window within ±1 Hz.
      On real timers: `npm run test:soak` — **3644 ticks in 60.718 s =
      60.015 Hz**, all 60 one-second samples 59.10–60.85 Hz, 0 ms dropped, one
      connected player.
- [x] **The server exposes a health endpoint returning tick rate, room count and
      uptime.** `GET /health` on the game port. Covered by `transport.test.ts`,
      and checked against the real entry point (`npm run dev:server`): 59.92 Hz
      measured, 404 for other paths.

### Session A — Foundation ✅

*Directed 2026-08-11. Recorded until 2026-12-19 as "Phase 5 Session A"; renamed
per Q23.* Foundation only: no transport, no simulation.

#### Why this session existed

Inspection found two structural blockers, neither of which was a protocol
conflict:

1. `packages/server` was directory scaffolding — `.gitkeep` files, no
   `package.json`, not a workspace member.
2. **Map collision data lived in the client.** The authoritative server must
   build its own physics world from the map, but `ARCHITECTURE.md` forbids the
   server importing the client. The data had to move before any server work
   could begin.

`NETWORK_PROTOCOL.md` turned out to be complete and self-consistent, and
`shared/src/protocol/` was empty — so there was nothing to conflict with, and no
version bump or protocol invention was needed.

#### Delivered

**Gameplay geometry moved to `shared/src/map/`.** `MAP01` and `TRAINING` each
now have an authoritative half (collision boxes, spawns, bounds, metrics) in
shared and a presentation half (decoration, lighting, targets, bots) in the
client. Coordinates were moved by extracting the existing source text rather
than retyped, so they could not change in transit — and there is now exactly one
definition of each. `DecorBox` deliberately does not exist in shared at all: the
server cannot be handed decoration even by mistake.

**`packages/server` created** as a workspace member with `ws` 8.18.3 and
`@dimforge/rapier3d-compat` 0.20.0 — both already on `CLAUDE.md` §4's approved
list, and Rapier pinned to the same version the client uses so there is one
physics engine. It contains config loading, a pure map→collider conversion, and
an entry point that validates both maps and reports what a world would contain.
It runs:

```
MAP01: 39 colliders, 4 spawns — ready
TRAINING: 36 colliders, 1 spawns — ready
```

**Protocol v1 implemented** in `shared/src/protocol/` — all ten message types,
little-endian, with the documented validation order and reason codes. Decoding
never throws; every failure is a `DecodeFailure` value.

#### Verified

- **61 new protocol tests**: round trips (including boundary, zero, maximum and
  negative values, multi-byte UTF-8, the ±π yaw seam), every documented
  rejection, and **literal byte-layout comparisons** against the document's
  offset tables for all ten messages.
- Dependency direction checked mechanically: no `server → client` import, no
  `client → server`, and shared imports neither. The only matches for "Three" or
  "Rapier" in shared are comments.

### Session B — Transport and authoritative movement ✅

*Committed 2026-08-11 in `7bbd369`, but not recorded here at the time; recorded
retroactively on 2026-12-19 from the code and its tests.* It delivered most of
this phase's transport, plus some server-side Phase 4 scope ahead of order
(noted under Phase 4).

- **`GameServer`** (`net/gameServer.ts`): `ws` transport, connection lifecycle,
  idempotent teardown from close, error and rejection paths, `S_PLAYER_JOIN` /
  `S_PLAYER_LEAVE` broadcast, clean shutdown with `REASON_SERVER_SHUTDOWN`.
- **`Session`** (`net/session.ts`): per-connection protocol state, the §6.1 token
  buckets, the handshake under development auth, `S_PONG` echo. Transport-agnostic:
  bytes in, frames and a close decision out.
- **`Room`** (`rooms/Room.ts`): the fixed tick; at most one command per player per
  tick; commands at or below the last applied sequence dropped as redundant; the
  queue capped at 16 so a burst cannot bank movement; FULL snapshots at 20 Hz
  with a per-recipient `ackInputSequence`; round-robin spawns (temporary — Q2/Q8).
- **`ServerPlayer` / `ServerWorld`** (`sim/`): a Rapier kinematic capsule driven
  by the **shared** `stepCharacterMovement`, built from the shared map geometry.
  The character-controller settings match the client's exactly — every value
  comes from `PLAYER_CONFIG` — but the six configuration calls are written in
  both `server/src/sim/world.ts` and `client/src/physics/PhysicsWorld.ts`.
- **18 integration tests** (`tests/integration/netloop.test.ts`) over a real
  socket: lifecycle, authoritative movement, validation, snapshots, disconnect.

### Session C — Completion ✅

*Directed 2026-12-19.* Closed the remaining exit criteria and the gaps between
the code and `NETWORK_PROTOCOL.md`.

**Dependency clean-up.** `jolt-physics` 1.1.2 — installed into the client and
server workspaces, uncommitted, imported nowhere, and not on `CLAUDE.md` §4's
approved list — was uninstalled. The lockfile and both manifests are
byte-identical to their committed versions. Rapier remains the only physics
engine.

**Clock.** `Date.now()` is gone from the server. One injected `Clock`
(`sim/clock.ts`, default `performance.now()`) drives the tick loop, rate limits,
timeouts and wire timestamps. The accumulator moved into a pure, unit-tested
`TickLoop` that counts in ms·Hz units, so 60 Hz steps are exact
(`ARCHITECTURE.md` §5.2).

**Health endpoint.** The WebSocket server now attaches to a plain `node:http`
server on the same port, which answers `GET /health` with JSON — no new
dependency.

**Protocol conformance — four gaps found and fixed:**

1. **Validation ran out of the documented order.** The session fully decoded
   (length *and* fields) before checking the handshake and the rate limit, so a
   malformed frame before the handshake got `BAD_LENGTH` instead of §6's
   `PROTOCOL_ERROR`, and a flood of bad frames was never charged to its bucket.
   New `shared/src/protocol/preflight.ts` exposes the header-only checks, and the
   session now runs §6 steps 2–8 in order.
2. **No transport ceiling.** `ws` defaults to buffering 100 MiB per message, so
   one frame could cost that much memory before §6 step 2. Capped at 64 KiB;
   between 8 KiB and 64 KiB the documented `S_REJECT` + 4006 still applies,
   above it `ws` closes with 1009. Documented in `NETWORK_PROTOCOL.md` §6 as a
   clarification, with no version bump — nothing a conforming client sends or
   receives changed.
3. **No idle timeout.** §3's 10 s `REASON_TIMEOUT` was not implemented. It now
   is, and the handshake timeout moved from a `setTimeout` per connection to the
   same clock-judged check, so both are testable on injected time.
4. **`C_LEAVE` closed with 4000.** §3 and §4.4 specify the standard 1000.

Also: the handshake reports `SIM_HZ` / `SNAPSHOT_HZ` from the constants rather
than literal `60` / `20`, and the root `tsconfig.json` now includes
`packages/server/src` — previously only server files reachable from a test were
type-checked, so `index.ts` and `config/` never were.

**Tests added**

| Suite | Count | What |
| ----- | ----- | ---- |
| `tests/unit/tickLoop.test.ts` | 9 | Tick rate over 60 s, jitter, remainder carry, catch-up clamp, backwards clock |
| `tests/integration/session.test.ts` | 23 | Preflight checks, §6 order, every rate limit on injected time, fuzzing |
| `tests/integration/transport.test.ts` | 19 | Real sockets on a `ManualClock`: sizes, rate limits, reason codes, timeouts, socket fuzzing, health, shutdown |
| `tests/soak/tickRate.soak.test.ts` | 1 | 60 s real-time tick rate (`npm run test:soak`, not in the regular suites) |

Totals: **180 unit, 60 integration, 1 soak** — all passing. Typecheck clean.
Playwright was not run: the client is unchanged in this phase.

**Security review** (`security-reviewer` skill, static, against the trust
boundary): the validation path, compression setting, payload cap, bounded queues
and fuzz results were found sound. Nine findings were recorded and left for the
developer's decision; **Session D resolved them** — outcomes in the table
there.

### Session D — Security hardening ✅

*Directed 2026-12-19, approving every Session C finding.* Closes them, settles
Q1, and finishes the move of the older tests onto the injected clock.

**Q1 answered: 8 players per match.** `MAX_PLAYERS_PER_ROOM = 8` in
`shared/src/constants/sim.ts`. The session refuses the ninth *authenticated*
handshake with `REASON_ROOM_FULL` — capacity is checked after authentication,
so an anonymous client learns nothing — and `Room.addPlayer` throws as a
backstop. `MAX_FULL_SNAPSHOT_ENTITIES` (247), derived from the frame size, is the
wire format's own ceiling; a unit test holds the room limit beneath it.

**Encoder range validation.** `ByteWriter` now refuses any integer outside its
field's width, non-finite or float32-overflowing numbers, and strings over their
field's byte cap. The encoders also refuse a `fieldMask` bit with no value
behind it, NaN angles (which used to quantise to a plausible `0`) and any frame
over `MAX_FRAME_BYTES`. Domain rules stay the decoder's, so the 61 existing
protocol tests — some of which deliberately encode violations — pass unchanged.

**Safe defaults.** Loopback bind (`127.0.0.1`); development auth **opt-in**
(`--dev-auth`, which `npm run dev:server` passes, or `NULLPOINT_DEV_AUTH=1`);
LAN only through `NULLPOINT_HOST`; an exact-match `Origin` allowlist enforced in
the HTTP upgrade, before a WebSocket exists. `loadConfig` takes its environment
as a parameter, so these rules are unit-tested.

**Protocol (§4.2 ↔ §6.2).** Out-of-order input disconnects with
`REASON_INVALID_FIELD`: backwards within a message (already enforced by the
decoder) or a message whose newest sequence is older than one already received
(new). Overlap between messages — the documented redundancy — is still
accepted, so the existing replay test still holds. `NETWORK_PROTOCOL.md`
§4.2, §6.2 and §9 now agree; changelog entry, no version bump.

**`netloop` migrated to the injected clock.** Every real `sleep` became a clock
advance plus a wait for the snapshot that proves the server observed it. Input
is driven a snapshot interval at a time until acknowledged, so it no longer
matters when TCP delivers it. All 18 assertions are kept; one is now *stricter*
— the snapshot rate is exactly 20 per second of server time, where it used to
be a 12–28 band around a real timer. The suite runs in ~3.5 s instead of ~15 s.

**Final security review** — every Session C finding, re-checked:

| ID | Severity | Finding | Outcome |
| -- | -------- | ------- | ------- |
| SEC-1 | High | `ws` 8.18.3 advisories (fragment-flood and auto-pong memory exhaustion, uninitialised memory disclosure) | **Fixed.** `ws` 8.23.4, exact-pinned; manifest, lockfile and `node_modules` verified; `npm audit` no longer reports `ws` |
| SEC-2 | Medium | No room capacity; snapshot overflow at 248 entities, `u8` wrap at 256 | **Fixed.** Room limit 8 with `REASON_ROOM_FULL`; encoder refuses both conditions instead of emitting a bad frame |
| SEC-3 | Medium | Every interface, dev auth on by default, no `Origin` check | **Fixed.** Loopback default, opt-in dev auth, `Origin` allowlist (403), plus a `Host` check on loopback HTTP (421) against DNS rebinding |
| SEC-4 | Low | No connection cap; reconnecting resets per-connection rate limits | **Fixed (global).** 32 simultaneous sockets, refused with 503 at the upgrade. A per-IP cap was **not** added: every local test client shares 127.0.0.1, and for a loopback-only server the global cap bounds the same resource |
| SEC-5 | Low | Node's default HTTP timeouts | **Fixed.** 5 s headers, 10 s request |
| SEC-6 | Low | An exception in the tick ends the process | **Fixed.** Fail-safe: loop stops, players closed with 4014, upgrades 503, `/health` 503 `failed` |
| SEC-7 | Info | `S_REJECT.detail` vs. the `DecodeFailure` comment | **Fixed.** The comment was wrong; corrected. Details are server-written, byte-truncated to 256 |
| SEC-8 | Info | Display names come from client token text | **Fixed in Phase 4.** Sanitised by the server and again by the client; rendered only through canvas `fillText` and `textContent` (see Phase 4) |
| SEC-9 | Info | `vite` 8.2.1 critical (dev server) and transitive `source-map-js` high | **Fixed in Phase 4** with the developer's approval: Vite pinned to 8.4.4, nothing else upgraded (see Phase 4) |

Scanning: `npm audit`, a secrets sweep of tracked files (clean) and manual
review. Semgrep, gitleaks, trufflehog and trivy are not installed and were not
installed. No active testing beyond the project's own suites.

**Tests added in Session D**

| Suite | Count | What |
| ----- | ----- | ---- |
| `tests/unit/encoderLimits.test.ts` | 18 | Snapshot size boundaries (8, 247, 248, 255, 256), every writer's range, string byte caps, mask/field agreement |
| `tests/unit/serverConfig.test.ts` | 10 | Loopback default, opt-in dev auth, production refusal, LAN opt-in, origin and port parsing |
| `tests/integration/session.test.ts` | +8 | Cross-message sequence order, room capacity, auth-before-capacity, reject detail cap |
| `tests/integration/transport.test.ts` | +7 | Room full over the socket, `Origin` admit/refuse, DNS-rebinding guard, connection cap, fail-safe |

**Final totals: 208 unit, 75 integration, 1 soak — all passing.** Typecheck
clean; production build succeeds. Soak: 3643 ticks in 60.704 s =
**60.012 Hz**, every one-second sample 59.10–60.91 Hz, 0 ms dropped. The real
entry point was started both ways: by default it binds `127.0.0.1` and refuses
every handshake (`AUTH_FAILED`); with `--dev-auth` it admits clients and the dev
origin; both refuse a foreign `Origin` with 403. Playwright was not run — no
client code changed.

### Known limitations

- **The browser client does not connect.** `client/src/net/` is empty; that is
  Phase 4.
- **Spawn selection is round-robin**, a development stand-in (Q2/Q8).
- **One room per process**; room discovery is Q14.
- **Targets and bots remain client-side.** Whether they become server entities
  is a Phase 5 decision.
- **With development auth off there is no way in** until Firebase verification
  (Phase 7). Intended: admitting unverified players has to be asked for.
- **An `Origin`-less client is admitted.** Only browsers can be held to an
  origin; a native client can claim any. Identity (Phase 7) is the real gate.
- **The first simulation tick after start takes ~35–60 ms** (Rapier warm-up),
  visible as `worstTickMs` in `/health`. It never recurs and drops no time.
- **SEC-8 and SEC-9 remain open** (above).

---

## Phase 4 — Networked Movement ✅ *first playable multiplayer — formally complete 2026-12-21*

*Committed 2026-12-21 as `4207859` on branch `feat/phase4-networked-movement`,
which was cut from the Phase 3 commit `0d176fa`. Not pushed.* The commit's
verification ran typecheck, 330 unit and 119 integration tests, the build, `npm
audit` and the full browser suite. The browser suite surfaced two tests that
depended on frame rate rather than on the game:

- "stands with its feet on the ground" sampled the landing crossfade.
- The 420-frame movement soak ran out of its 45 s default at about 10 fps.

Both were fixed without changing an assertion, and every test the full run
failed or skipped passed when run alone.

**Goal:** Two browsers, one room, both players see each other move smoothly.
**This is the milestone that proves the project.**

**Started** 2026-12-19 on the developer's go-ahead, with four decisions: Vite
8.2.1 → 8.4.4 for SEC-9; SEC-8 mandatory in this phase; per-IP connection
limits deferred to Phase 10; Firebase authentication stays in Phase 7.

**Scope**

- `S_SNAPSHOT` with delta encoding, baselines and acknowledgement.
- `S_PLAYER_JOIN` / `S_PLAYER_LEAVE`.
- Client-side prediction of the local player; reconciliation replay on mismatch.
- Entity interpolation for remote players with a render-time delay buffer.
- Netgraph debug overlay: RTT, jitter, packet size, correction count and magnitude.
- Tuning pass on `SIM_HZ`, `SNAPSHOT_HZ`, `INPUT_HZ` and interpolation delay
  against measured behaviour. Position quantisation decided here (bumps
  `PROTOCOL_VERSION` if adopted).

### Exit criteria

- [x] **Two Playwright browser contexts join one room against a real server; each observes the other's movement within a bounded number of snapshots.** `multiplayer.spec.ts` "two browsers see each other move": alpha sees bravo move and bravo sees alpha, each a condition waited on in frames, never a fixed duration. Passed 2026-12-19.
- [x] **Local movement has no perceptible input latency.** **Accepted by the developer's two-browser playtest, 2026-12-21** — perception is not something a test can judge. Evidence: the local player moves on the tick a key is pressed, before the server has acknowledged anything; at 150 ms one-way latency the browser test sees the character move more than 0.5 m while at least 10 of its commands are still unacknowledged, so the motion cannot have come from the server. Passed 2026-12-19.
- [x] **Remote movement is smooth with no visible stutter or rubber-banding under normal local conditions.** **Accepted by the developer's two-browser playtest, 2026-12-21.** Evidence: remote players are interpolated 100 ms behind (one snapshot interval plus three times the measured arrival jitter, at most 250 ms), never extrapolated more than 100 ms, and never blended across a jump of more than 4 m. The browser tests check that remote players move and come to rest exactly where they stopped (within 5 cm); they do not measure smoothness — that is the playtest.
- [x] **Under 150 ms simulated latency and 5% simulated packet loss the game remains playable and self-corrects.** `multiplayer.spec.ts`, through a relay that delays and drops messages: a sprinting run of more than 6 m with real losses (more than 10 messages dropped), no delta the client could not apply, no reset, and every correction explained by a departure. 6 corrections against 31 departures in one run, 4 against 24 in the next. Passed 2026-12-19.
- [x] **Prediction corrections are rare and small in steady state; the netgraph proves it.** Not rare — **absent**: client and server agree to the bit (`ARCHITECTURE.md` §4.5). Eight players sprinting and turning, most of them along walls, make **0** corrections; one player running makes 0, with the worst error asserted below 0.1 mm. A forced misprediction is corrected within the next snapshots and drawn smoothly. The netgraph (F4) shows confirmations, corrections, resets, last and worst error, and the correction still being drawn.
- [x] **A client that misses a baseline recovers on the next `FULL` snapshot — tested.** `SnapshotReceiver` discards a delta whose baseline it never had and recovers on the next `FULL` (`tests/unit/netClient.test.ts`); the server falls back to `FULL` when acknowledgements stop, at least every 5 s, and when the baseline is gone or the players changed (`tests/unit/sharedNet.test.ts`, `tests/integration/room.test.ts`). Under 5 % loss the browser test sees no delta the client cannot apply at all, because the server only builds deltas against ticks the client acknowledged.
- [x] **Measured bandwidth is recorded in `NETWORK_PROTOCOL.md` §8, replacing the estimate.** Full room of 8, per client: `FULL` 283 B (5.53 KiB/s), everyone running 254 B (4.97 KiB/s), nobody moving 19 B (0.37 KiB/s); up ≈ 2.7 KiB/s.
- [x] **Any protocol change made during tuning is documented and the version bumped.** `PROTOCOL_VERSION` 2, then 3 for session resumption after the playtest; both in the changelog, `NETWORK_PROTOCOL.md` §10.

**Accepted 2026-12-21.** Two of the eight criteria were judgements of feel.
The developer played two browsers against a freshly restarted v3 server and
formally accepted the phase: movement, smoothness and the four playtest fixes.
Every exit criterion is now met.

**Tuning pass.** `SIM_HZ` 60, `SNAPSHOT_HZ` 20 and `INPUT_HZ` 60 are kept, as
is the 100 ms base interpolation delay: measured bandwidth is small, prediction
is exact, and remote players were never starved of snapshots in the tests. No
alternative rates were benchmarked, because nothing measured asked for a
change. Position quantisation was **not adopted** (`NETWORK_PROTOCOL.md` §1.2).

### Before implementation

- **Q1** resolved by the developer's 8-player maximum; already enforced.
- **The two character controllers compared.** Their settings were identical
  but written twice. They now come from one definition, `CHARACTER_CONTROLLER`
  in `shared/src/sim/characterMotor.ts`, applied on each side by the shared
  `configureCharacterController`. The movement tick around it,
  `advanceCharacter`, is shared too, so each side's Rapier adapter is a handful
  of one-line calls.
- **Questions raised:** Q24 (should players block each other?) and eight
  explicit assumptions, A-1 to A-8 (`PROJECT.md` §6). None blocks this phase.

### Delivered

- **Client network layer** (`client/src/net/`): connection and handshake,
  session lifecycle with reconnect policy, command stream with redundancy,
  snapshot receiver with baselines, predictor and local prediction, clock
  estimation and remote interpolation, rate meters (`ARCHITECTURE.md` §4.4).
- **In the game:** `?server=…&name=…` joins a server (loopback only); remote
  players with name tags; the netgraph (F4); a connection banner for
  connecting, reconnecting and disconnected, with the reason and the retry
  countdown.
- **Server:** delta snapshots against per-recipient baselines; the roster sent
  in order after the welcome; new players placed clear of each other, landed
  and held until their first command; starvation holding and catch-up; the
  movement world never stepped after build.
- **Shared:** protocol v2; `CHARACTER_CONTROLLER` and `advanceCharacter`;
  `f32` state rounding inside the tick; command ⇄ intent mapping used by both
  sides; display-name sanitising; delta encode and apply.
- **SEC-8.** Names are sanitised by the server — the one place a name is issued
  — and again by the client, then drawn only through canvas `fillText` (name
  tags) and `textContent` (netgraph roster, banner). A browser test joins as
  `<img src=x onerror=__xss=1>` and checks the other player sees exactly that
  text, no element is created, and nothing runs. Passed 2026-12-19.
- **SEC-9.** Vite pinned to 8.4.4 in the root `package.json`, the only
  manifest change. Every package the lockfile changed sits under `vite@8.4.4`
  (`npm ls`): `rolldown` 1.5.1 and its bindings, `postcss` 8.5.35 with
  `nanoid` and `source-map-js` 1.3.0 (the transitive advisory), `picomatch`,
  and one new package, `napi-windows-process-start-time`. `npm audit` reports
  0 vulnerabilities (2026-12-19, after every change in this phase).

### Found and fixed during the phase

Each started from a failing test.

| Symptom | Cause | Fix | Test |
| ------- | ----- | --- | ---- |
| Four 0.13 m corrections in a straight run | The client adopts `f32` snapshots, the server kept doubles; the controller's seam decisions amplified 1e-7 m | Position and velocity rounded to `f32` at the end of every tick, and once at spawn | `simParity.test.ts` |
| A 4 cm correction right after spawning | A Rapier world that has never stepped has no floor for scene queries | Both worlds step once when the map is built | "a freshly built world has a floor on its very first tick" |
| An occasional correction after spawning | The server idle-ticked a waiting player; idle ticks are not a fixed point | Land at join, then hold until the first command | `room.test.ts` "lands a new player … and holds them" |
| Idle snapshots of 148 B instead of 19 | Snap-to-ground made a standing capsule wobble by 0.1 mm | A grounded character asking for no horizontal motion keeps its height | `room.test.ts` "keeps a standing player exactly still" |
| Idle snapshots of 52 B instead of 19 | 8 players on 4 spawn points started inside each other and were pushed apart | Spawn placement (Assumption A-8) | `room.test.ts` "starts a full room with nobody inside anybody else" |
| 1–9 corrections per player, errors to 0.4 m, in a full room along walls | Rapier's controller depends on everything in its broad phase: other players' capsules (even far away or disabled) and the capsule's own past | Movement worlds never stepped after build; capsules synced only; players no longer collide (A-1) | `simParity.test.ts` "against a full room" — confirmed to fail with stepping restored |
| An integration test passing or failing by one snapshot | The harness advanced time before the server had read the frame's input | The harness waits for `commandsAccepted`, a new room diagnostic | `netclient.test.ts`, three clean runs |
| A browser on a loaded machine was disconnected while loading, then rejoined as a new player | The client connected first and built the game afterwards; building held the main thread past the 10 s idle timeout, so no ping went out | The client builds its map and starts its loop, then connects; the session refuses a welcome naming any other map (`NETWORK_PROTOCOL.md` §3, §5.1) | `netclient.test.ts` "does not join a server running a different map"; `multiplayer.spec.ts` |
| A client whose welcome had arrived closed the connection with `HandshakeTimeout`, then rejoined as a new player | The page stalled for over 5 s in its first frame (shader compiles on a software renderer); on waking, the overdue timer ran before the queued welcome | The client connects only after its first frame; a handshake timeout that runs more than 500 ms late waits 1 s more (`NETWORK_PROTOCOL.md` §3) | `netClient.test.ts` "does not blame the server for time the page itself was frozen", "still gives up on a silent server after a stall" |
| Browser tests saw 2–6 corrections where they demanded 0 | Not a parity fault. The test browsers drew at 4–8 fps (measured: median frame 250 ms for two pages at 960 × 540). Below 12 fps a client runs at most 5 ticks a frame, so it sends fewer than 60 commands a second and the server must simulate it idle; and one lost message from such a client loses commands for good (Q25) | The room counts its **departures** from a client's commands (idle runs, input gaps, queue overflows). The browser tests allow at most one correction per departure, which is exactly 0 when nothing departed. Test pages render at 480 × 270 | `room.test.ts`: 3 new tests and one extended; `multiplayer.spec.ts` |
| A client catching up after a stall was closed as a flooder (`REASON_RATE_LIMITED`, pings) | The bursts — 8 pings, 120 inputs — held 4 s and 2 s of normal traffic, while the idle timeout tolerates 10 s of silence | Bursts raised to 12 s of traffic: 24 pings, 720 inputs; sustained rates unchanged (`NETWORK_PROTOCOL.md` §6.1) | `session.test.ts` "accepts a whole idle window's traffic delivered at once" |

### Manual playtest fixes (2026-12-19)

The developer's first two-client playtest connected both browsers, and each saw
the other. It also found four problems, fixed here on the developer's
instruction without starting Phase 5. Each fix began from a test that failed
against the code before it.

**1. Remote players stood in a T-pose.**
- *Cause.* The character asset is bound in a T-pose, and the retargeter applied
  every authored rotation *to* the bind, so every generated clip kept the arms
  horizontal. The local player hid this, because its arms are posed onto the
  weapon's grips; remote players carry no weapon (A-4).
- *Fix.* `character/retarget.ts`: each arm chain carries a reference correction
  that swings its upper arm from the bind to straight down, shared by the
  forearm and hand. The upper arms are keyed in every clip. The existing
  clip/animation architecture is unchanged (`ARCHITECTURE.md` §4.6).
- *Tests.* `retarget.test.ts`, 12 tests, 10 of which fail against the old
  retargeter. A new browser test, "a remote player idles with their arms at
  their sides, and animates as they move", measured the old arms at 96.4° from
  straight down and now passes.

**2. A player's position reset when they switched browser tabs.**
- *Reproduced* in a real Chrome, two tabs, with Chrome's intensive timer
  throttling brought forward to 10 s:
  1. The hidden tab stopped drawing, so it stopped sending input.
  2. Its timer-driven ping stopped too.
  3. The server's 10 s idle timeout removed the player.
  4. The tab reconnected, still hidden, and was admitted as a **new player at
     a spawn**, 25 m from where it had stood.

  A frozen tab (`Page.setWebLifecycleState`) does the same.
- *Fix, in two parts (protocol v3, `NETWORK_PROTOCOL.md` §3, §3.1):*
  - (a) **Keep-alive independent of timers.** The client also pings from
    arriving snapshots when none has gone for a second; a browser still
    delivers a background tab's socket messages. The events queue keeps only
    the newest local state.
  - (b) **Session resumption.** A connection that ends without leaving — a
    lost link, or the idle timeout — *suspends* the player for 120 s instead
    of removing them. The client offers the token from its last welcome, kept
    in the tab's `sessionStorage`. It gets back the same player, in the
    server's state, with a fresh baseline and fresh sequences. Nothing queued
    on the old connection is applied, and nobody else sees a leave or a join.
    A page that closes, reloads or navigates away is still removed at once,
    from the browser's own `1001` close (A-10). The server stays
    authoritative: nothing the client reports about its position is used.
- *Tests:*
  - `resume.test.ts`: 10 tests against the real server — suspend and resume,
    the idle timeout, queued commands never applied, expiry, the 120 s grace,
    leaving, `1001`, a violation, a spent token, and a full room.
  - `netclient.test.ts`: "takes back its own player, where it stood, after
    the server gives up on a frozen page". It fails with resumption off.
  - `networkSession.test.ts`: 10 tests — the token across reconnects and
    reloads, keep-alive with frozen timers (and nothing extra with live ones),
    coalescing, and storage that fails.
  - `protocol.test.ts`: the v3 layouts, and the version-first rule.
  - `multiplayer.spec.ts`: "a page that stops running, as a frozen tab does,
    comes back as the same player, where it stood". It fails with resumption
    off.
- *Verified by hand in a real browser*, a scripted Chrome with two tabs and
  its own server:

  | Case | Result |
  | ---- | ------ |
  | Hidden 100 s, intensive throttling | Stayed player 1 on its one connection, position unchanged; it had been reset at about 10 s before the fix |
  | Frozen 15 s | Suspended, then resumed as player 1, **0.00 m** from where it stood; the other tab saw it throughout; it then walked 4.8 m |
  | Reload | Left at once, rejoined as a new player |
  | Tab closed | Left at once; the other tab saw nobody |

**3. The camera was unstable.**
- *Causes, measured on MAP01 routes:*
  - The boom was swept from a point already shifted 0.55 m towards the
    shoulder, and that shift was never swept itself. A wall at the right
    shoulder therefore stopped the boom at once: **0.00 m of boom, 1.37 m of
    lift**.
  - The anti-corner lift began whenever anything was within 2.4 m behind, so
    running past cover tilted the view.
  - The pivot followed vertically as tightly as horizontally, so every stair
    step jolted the view.
- *Fix* (`render/ThirdPersonCamera.ts`, `CAMERA_CONFIG`):
  - The shoulder offset is swept on its own: cut at once and eased back as a
    share of the offset wanted.
  - `comfortableDistance` is lowered from 2.4 m to 1.5 m.
  - The pivot follows vertically at 9 /s, at most 0.45 m behind; horizontal
    follow is unchanged.

  The design — boom, shoulder framing, aim blend, lift in real corners — is
  kept (A-12).
- *After:* with a wall on the right, the boom keeps its length and lift is 0;
  a strafe along the entry band never drops below 2.6 m, with lift 0.
- *Tests:*
  - `thirdPersonCamera.test.ts`: 9 tests against an analytic wall world —
    shoulder walls, pull-in and ease-out, lifting only when cornered, stair
    smoothing under 6 cm a frame, the fall cap, and the horizontal trail.
    6 fail against the old camera.
  - `map01.spec.ts`: two browser tests along real walls.

**4. The mouse was too sensitive, with no way to change it.**
- *Fix:*
  - Default 0.0022 → **0.0012 rad/px**.
  - Separate horizontal and vertical multipliers, 0.10–3.00×, on two sliders
    on the pause overlay. They apply at once and persist in `localStorage`
    (`settings/lookSettings.ts`).
  - Pointer lock asks for unadjusted (raw) movement where offered (A-11).

  No settings system was built; Phase 9's menu will absorb the sliders.
- *Tests:*
  - `lookSettings.test.ts`: 8 tests — parsing, clamping, per-axis fallback,
    storage that throws.
  - `look-settings.spec.ts`: 5 browser tests — the default, each axis applies
    at once, persists across a reload, a bad stored value is ignored, and
    using a slider does not start the game.
  - Existing browser tests that drag the mouse by a pixel count now derive it
    from the angle they meant (`pixelsFor`), so **no assertion changed**.

### Manual playtest: `BadLength` on joining (2026-12-20)

The browser showed *Disconnected — BadLength: type 0x1 declares 12 bytes,
frame is 28* after the server was believed to have been restarted.

- *Message:* type `0x01` is `C_HELLO`. The browser was showing the server's
  `S_REJECT` (reason 4) verbatim.
- *Cause:* **the server on port 8080 was still the process started at 19:18 on
  2026-12-19, before v3 was written.**
  - Its `/health` reported `protocolVersion: 2`, with 27 h of uptime.
  - Node loads the code once at startup; Vite reloads only the client. So the
    browser ran v3 against a v2 server.
  - The v3 hello for a 7-byte name is 1 + 2 + 2 + 7 + 16 = **28** bytes. v2's
    rule expects 5 + 7 = **12**, and it judged the length before the version.
- *Reproduced:* the current client's hello sent to that process over a real
  WebSocket got exactly this reply, then close 4004.
- *Code:* no change. v3 already checks the version before the length, in both
  the preflight and the decoder, so from v3 on a client on another version
  hears *protocol N, server speaks 3* (close 4002). The fix is restarting the
  server. `README.md` now says when, and how to check which version it runs.
- *Regression tests:*
  - `netloop.test.ts`: the real server answers a hello laid out by another
    version, older and shorter (v2) or newer and longer, with
    `VersionMismatch` and never admits it.
  - `protocol.test.ts`: the newer, longer case at the preflight.

  Both fail with the length check moved back ahead of the version. The newer
  case then gets *BadLength: type 0x1 declares 28 bytes, frame is 44*, close
  4004.

### Measured

- **Bandwidth** — see the exit criteria and `NETWORK_PROTOCOL.md` §8.
- **Prediction** — 0 corrections in every steady-state scenario tested: one
  player, a full room running along walls, and a client with a different
  capsule history from the server's.
- **Tests (2026-12-19, on the final code):** typecheck clean; unit 282/282;
  integration 107/107; Playwright 140/140 — the full run passed 136, and its
  one failure was the room-full test expecting the banner before the page had
  built its game, which the new join order makes impossible (it now waits for
  the game to run). The multiplayer spec then passed 8/8, as it had in the run
  before. The production build passes, and `npm audit` reports 0
  vulnerabilities. In the two multiplayer runs, corrections against
  departures were 0/100, 2/21, 6/31 and 0/0, then 2/51, 0/0, 4/24 and 0/0,
  every one within its bound and the strict 0/0 cases exact.
- **Tests after the playtest fixes (2026-12-19):** typecheck clean, unit
  329/329, integration 118/118. The production build passes, and `npm audit`
  reports 0 vulnerabilities.
  - *The full Playwright run* (149 tests, 39 min, on a machine heavily loaded
    by other work): **141 passed, 4 failed, 4 did not run.**
    - Two failures were 45 s timeouts on tests that wait a fixed number of
      frames (420, and 310), at 2–8 fps: the extended movement test, and the
      MAP01 east stairs.
    - One was the room-full test's 2.5 s observation window, which started
      late. Its trace shows the client correct throughout: refused, exactly
      5.0 s, refused, then joined on the next attempt after a slot opened.
    - One was a camera-look page that navigated mid-test. Its cause was not
      identified, because the trace was cleared by the next run.
    - The four that did not run follow the room-full test in the serial
      multiplayer spec.
  - *Re-run:* all eight passed — the three alone, and the multiplayer spec
    10/10. No assertion was changed.

### Tests added

| Suite | Count | What |
| ----- | ----- | ---- |
| `tests/unit/netClient.test.ts` | 39 | Reconnect policy, clock, snapshot receiver, command stream, predictor, interpolator, rate meter, connection, `?server=` parsing, netgraph text |
| `tests/unit/sharedNet.test.ts` | 24 | Name sanitising, command mapping, quaternions, `f32` rounding, delta snapshots, baseline rules |
| `tests/unit/spawnPlacement.test.ts` | 6 | The spawn-placement rule (A-8) |
| `tests/integration/simParity.test.ts` | 9 | Client and server agree to the bit: both maps, replay, catch-up, a full room along walls, the first tick |
| `tests/integration/room.test.ts` | 13 | Joining, holding, catch-up, standing still, snapshot baselines, departures from a client's commands |
| `tests/integration/netclient.test.ts` | 9 | The client's network modules against the real server: spawning, correction, two clients, hostile names, leaving, the 8-player limit, bandwidth, reconnecting, refusing another map |
| `tests/e2e/multiplayer.spec.ts` | 8 | Real browsers: seeing each other move, prediction ahead of the ack, 150 ms + 5 % loss, a corrected misprediction, the 8-player limit, leaving, reconnecting, a hostile name |
| *Playtest fixes:* `tests/unit/retarget.test.ts` | 12 | Arms hang at the sides on a T-pose bind; arms-down rigs untouched |
| `tests/unit/thirdPersonCamera.test.ts` | 9 | Shoulder sweep, lift only when cornered, vertical smoothing and its cap |
| `tests/unit/lookSettings.test.ts` | 8 | Look settings: parsing, clamping, storage |
| `tests/unit/networkSession.test.ts` | 10 | Resume token, keep-alive with throttled timers, coalescing, token storage |
| `tests/unit/protocol.test.ts` | +13 | v3 `C_HELLO` / `S_WELCOME`, version before length |
| `tests/integration/resume.test.ts` | 10 | Suspension and resumption against the real server |
| `tests/integration/netclient.test.ts` | +1 | A frozen page takes back its own player |
| `tests/e2e/multiplayer.spec.ts` | +2 | A remote player's idle arms; a page that stops running comes back as the same player |
| `tests/e2e/look-settings.spec.ts` | 5 | The sensitivity sliders |
| `tests/e2e/map01.spec.ts` | +2 | The camera along real walls |
| *`BadLength` on joining:* `tests/integration/netloop.test.ts` | +1 | The real server tells a client on another version so, whether that version's hello is shorter or longer |
| `tests/unit/protocol.test.ts` | +1 | A newer, longer hello is a version mismatch, not a bad length |

### Known limitations

- **Players pass through each other** (A-1). Whether they should block is Q24.
- **No combat over the network.** No bots or targets in networked play, the
  local weapon is cosmetic and remote players carry none (A-3, A-4) — Phase 5.
- **Joining is a URL** with a loopback-only `?server=` (A-2); match discovery
  is Q14.
- **Phase 5's hit detection** cannot use the movement world's broad phase,
  which holds no players (`ARCHITECTURE.md` §6).
- **Loss is modelled per message** in tests (A-7). Over real TCP, loss arrives
  as head-of-line delay, which the tests model as latency.
- **Five files are past the ~400-line smell in `CLAUDE.md` §5** (after the
  playtest fixes). Not split here, to keep this change to the phase:

  | File | Lines | Before this phase | Natural split |
  | ---- | ----- | ----------------- | ------------- |
  | `client/src/core/Game.ts` | 579 | 501 | The development-hook surface |
  | `client/src/net/NetworkSession.ts` | 544 | new | The diagnostics assembly, the heartbeat |
  | `server/src/net/gameServer.ts` | 566 | 488 | Admission and resumption |
  | `server/src/rooms/Room.ts` | 462 | 269 | Input queueing |
  | `client/src/render/ThirdPersonCamera.ts` | 403 | 338 | The collision sweeps |
- **Input redundancy is 3 commands, not 3 messages** (Q25). Below 60 fps one
  lost message can lose commands for good, each costing a correction.
- **The browser tests run on a software renderer.** Two test pages draw at
  about 4–8 fps on the development machine under load, so they exercise the
  departure path far more than a real client does. Strict zero-correction runs
  are the integration tests (8 players, 0 corrections) and any browser run
  with no departures, such as the reconnect test's (0 and 0).
- **MAP01 floor seams** still catch the capsule for a tick now and then (a
  momentary drop in measured speed) — a pre-existing hitch, unchanged here and
  now identical on client and server. *(Corrected and fixed 2026-12-23: it was
  not the seams. See Phase 6, Milestone 1.)*

**Playtest fixes — limitations**

- **Resumption lasts 120 s** (A-9). A tab frozen, discarded or offline for
  longer comes back as a new player at a spawn. A tab that is merely hidden is
  not affected: it stays connected however long it is hidden, because its
  pings ride on the snapshots.
- **A suspended player stands in the world, visible.** With combat (Phase 5) a
  suspended player becomes a target who cannot respond. The match rules
  (Phase 6) may want a shorter grace, or to hide them.
- **A reload is a new player** (A-10), and so is a duplicated tab. In
  development, a page thawed after a long freeze is also reloaded by Vite's
  live reload. That reload resumes when the server has already given up on the
  page, the usual case; if the game's connection were still open, the reload's
  `1001` would make it a new player. Production has no live reload.
- **The browser tests cannot freeze a page.** A Playwright page is always
  visible, and Chrome freezes only hidden pages: the freeze is accepted and the
  page's timers run on (measured). The test halts the page in the debugger
  instead, which is what the server sees of a frozen page. Real freezing and
  intensive throttling were verified by hand with a scripted Chrome (above).
- **The token is a bearer credential for up to 120 s**, crossing the loopback
  link in the clear until TLS (Phase 10). Phase 7 must bind a resume to the
  verified uid (A-9).
- **The client has no receive timeout of its own.** A connection that dies
  silently, with no close from either side, is noticed by the client only when
  the browser reports it closed; the server notices after its 10 s idle timeout
  and suspends the player.
- **Camera feel is the developer's to judge** (A-12). Stair smoothing is
  measured in unit tests; the software-rendered browser tests run too slowly to
  show it. In a pocket too tight for any distance, the camera still lifts, by
  design (*superseded 2026-12-23: it does not any more, Phase 5*).
- **Look settings are per browser**, not per account, and live only on the pause
  overlay. There is no invert-Y. Unadjusted movement is a Chromium feature;
  elsewhere the operating system's acceleration still applies.
- **Phase 5 note.** The client-side combatant can still teleport the local
  player to a spawn when it "respawns". In networked play nothing but the damage
  development hook can kill it, and the server corrects the position. Death
  and respawn become the server's in Phase 5, as `CLAUDE.md` §6 requires.

---

## Phase 5 — Combat ✅ *formally complete 2026-12-23; started 2026-12-21*

**Goal:** Shooting that is server-decided and feels fair to the shooter.

**Started** 2026-12-21 on the developer's explicit go-ahead, the same day
Phase 4 was accepted. Branch `feat/phase5-combat`, cut from the Phase 4 commit
`4207859` on `feat/phase4-networked-movement`. Neither branch is pushed, and
Phase 5 is committed only with the developer's approval for each milestone.

**Decided before starting** (`PROJECT.md` §6, Answered, 2026-12-21): one
hitscan assault rifle (Q4, Q5) — 30-round magazine, 120 reserve, 700 rounds a
minute, 2.1 s reload, 120 m range, falloff beyond 40 m; magazine and reserve,
no pickups (Q6); 100 health, no regeneration or pickups (Q7); head and body hit
zones, headshots ×2; lag compensation by rewind, at most 300 ms; a 3 s
server-authoritative respawn (interim, A-13; Q8 stays Phase 6's);
free-for-all damage and trade kills; bots and training targets single-player
only; new combat HUD elements only, in the style proposed for Phase 9.

**Scope**

- Protocol v4, specified first (`NETWORK_PROTOCOL.md` §4.2.2, §4.5, §5.3,
  §5.7): the `Reload` button, `C_SHOT`, the snapshot's `health` field, weapon
  flags and self block, `S_COMBAT`.
- Shared, pure combat modules: hitboxes, shot resolution, lag compensation,
  the button-to-weapon mapping — run by the server to decide and by the
  client to predict.
- Server: the weapon run per applied command, hit registration with rewind,
  damage, death and respawn, combat events.
- Client: weapon prediction and reconciliation; remote rifles, muzzle flashes
  and tracers; reload and death presentation; health, damage-direction, hit,
  kill and death-countdown HUD.
- Unchanged: Rapier, the static-only broad phase, movement prediction, the
  transport, the single-player sandbox.

**Exit criteria** — the six set in Phase 0, extended with the developer's
scenarios when the plan was approved (2026-12-21):

- [x] **1.** Hits are resolved **only** on the server. A modified client cannot report a hit, damage, ammunition or a death.
- [x] **2.** Fire rate, magazine, reserve and reload are enforced by the server. Holding Fire for 1 s yields at most `ceil(700 / 60)` = 12 shots; an empty magazine fires nothing; no shot fires during a reload.
- [x] **3.** Player 1 shoots Player 2: Player 2 loses exactly 25 per body hit and 50 per headshot within falloff range, and sees it on the health HUD and a damage-direction indicator. *`multiplayer-combat.spec.ts` "each player's hits land on the other": exactly one hit at its zone's damage, the victim's HUD number and arc; `combat.test.ts` 25/50 per zone. 2026-12-22.*
- [x] **4.** Player 2 shoots Player 1, with the same results. *The same test, the other way round.*
- [x] **5.** A wall or full-height cover between them stops every shot; the player behind it takes no damage. *"a wall between them stops every shot" (browser), and all 12 rounds of a second's fire at room level.*
- [x] **6.** The ammunition and reload state the HUD shows equal the server's, including after a reload and after a respawn. *"ammunition and reload stay in step with the server"; the kill test reads the ammunition HUD after the respawn refill.*
- [x] **7.** A frozen or suspended tab, a reconnect or a resume duplicates no shot, damage or ammunition. *"a frozen page comes back with no shot, damage or round duplicated" (browser); suspension and reports not carried to a new connection (integration).*
- [x] **8.** Malformed, oversized, out-of-range and flooding `C_SHOT` and `C_INPUT` traffic is refused with the documented reason; a shot report with no shot behind it is ignored.
- [x] **9.** Lag compensation verified: at 150 ms simulated latency, a shot on a running target that connects on the shooter's screen registers. The 300 ms rewind clamp is tested at, and 1 ms past, its boundary. *`combatClient.test.ts` (running target, 150 ms behind) and the clamp in `combat.test.ts`; in two real browsers through a 150 ms relay, 23 of 24 aimed taps that connected on the shooter's screen registered, over three runs; the one miss was not explained (Measured, below).*
- [x] **10.** Damage, death and the 3 s respawn round-trip in a two-browser Playwright test. *The kill test; measured 2.92–3.09 s from death screen to respawn.*
- [x] **11.** Every new message type has round-trip and malformed-input tests; `NETWORK_PROTOCOL.md` updated, `PROTOCOL_VERSION` bumped, changelog entry written.
- [x] **12.** Movement prediction parity is unchanged with combat running: 0 corrections in the 8-player parity test. The one correction expected at each respawn is documented. *`combatClient.test.ts` full room: no unexplained correction, one per respawn elsewhere, at most one per death (`NETWORK_PROTOCOL.md` §5.3).*

Every technical criterion had its evidence on 2026-12-22. What no test can judge was the
developer's to decide. Their first two-browser playtest (2026-12-23) found the camera and
the rifle hold wanting. Their second confirmed combat, movement and the hold, and asked
for better deaths and for blood. **They accepted Phase 5 on 2026-12-23**, with the
limitations below known and left as they are.

### Progress

- **Shared combat modules** — hitboxes (`combat/hitbox.ts`), shot resolution
  (`combat/shot.ts`), lag compensation (`combat/lagCompensation.ts`) and their
  constants (`constants/combat.ts`), with `hitbox.test.ts`,
  `shotResolution.test.ts` and `lagCompensation.test.ts`. The rewind is held to
  the client's own `EntityInterpolator`: same position, same crouch flag and,
  since the A-16 measurement, the same facing, at every playback time tried.
  Four deliberate defects were each caught by a test (no pivot-to-muzzle
  check, the crosshair ray starting at the camera, no wall check on the
  reported camera, the shooter not excluded).
- **Refactors, no behaviour change** — `Room`'s counters and spawn placement
  moved to `rooms/roomStats.ts` and `rooms/spawner.ts`; `Game.inspect()` and
  the debug readout to `core/gameInspection.ts`; the network session's public
  types to `net/sessionTypes.ts` (re-exported, so no importer changed).
  Checked with the server, parity and session suites and a browser subset.
- **Protocol v4 in code** — `protocol/constants.ts`, `messages.ts`,
  `preflight.ts` and `snapshotDelta.ts` (health in the delta contract);
  `codec.ts` now dispatches to `snapshotCodec.ts`, `combatCodec.ts` and
  `codecSupport.ts`. `combatProtocol.test.ts` covers every new field and
  message: round trips, the documented byte layouts and each malformed case.
  `protocol.test.ts` and `encoderLimits.test.ts` were updated from v3 to v4
  facts — the version, the Reload bit and `0xF800` mask, the 37-byte header
  and 35-byte entity — and none of their checks was removed.
- **Server combat** — `combat/CombatSystem.ts` (health, weapons, reports,
  death, respawn, events) and `combat/ShotResolver.ts`, driven by `Room`:
  each applied command runs its player's weapon after its movement, and a
  tick's shots are resolved once all of its commands are applied, against the
  players rewound through the snapshot record (`SnapshotHistory` now keeps
  each entry's server time). Walls come from `ServerWorld.castStaticRay`,
  which reads the static map only. Dead players' commands are applied with
  every button released (`sim/command.ts` `releasedCommand`, shared with the
  client's prediction to come). `C_SHOT` is accepted by `Session` with its
  own 30/s, 160-burst limit; `GameServer` sends each tick's `S_COMBAT` to
  exactly the players §5.7 names, ahead of the tick's snapshot.
- **Server tests** — `tests/integration/combat.test.ts` (room level, on a
  test range with and without a wall): 25 body / 50 head, a wall stopping all
  12 rounds of a second's fire, 700 rounds a minute, the empty magazine and
  the reload, discarded reports, death, blanked dead commands, the 3 s respawn
  to the tick, a same-tick trade, a moving target hit through the rewind and
  missed without it, the 300 ms clamp, and a suspension replaying nothing.
  `combatNet.test.ts` checks the recipients and the ordering over real
  sockets; `session.test.ts` gained `C_SHOT`'s handshake gate, length,
  field domains and rate limit. **Negative checks:** seven deliberate defects
  (no rewind, no clamp, walls ignored, no fire-rate cooldown, dead players
  moving, no headshot multiplier, a resume keeping the old reports) were each
  caught by a test, and every file was restored afterwards.
- **Measured** (at the time; the final figures are under *Final regression*,
  below) — unit 440/440, integration 135/135, typecheck clean, build
  passes, browser multiplayer 10/10 on v4. Snapshot bandwidth for 8 players:
  5.42 KiB/s per client while everyone runs, 6.19 KiB/s for a `FULL`
  (`NETWORK_PROTOCOL.md` §8.1), with no prediction corrections.

- **Client combat** (`ARCHITECTURE.md` §4.8):
  - *Weapon prediction.* `net/WeaponPrediction.ts` predicts the weapon from
    the self block. The local `WeaponSystem` now only presents shots.
  - *Shot reports.* `core/NetworkCombat.ts` draws each predicted shot's tracer
    and sends its `C_SHOT` ahead of the input that fires it. It also turns
    `S_COMBAT` into hit, kill and headshot markers, the health HUD, damage arcs
    and the death screen with its countdown.
  - *Event queue.* `net/SessionQueue.ts` bounds combat events while the loop is
    paused.
  - *Dead players.* Their movement is predicted released, as the server
    applies it.
  - *Remote players.* Each carries the rifle, with muzzle flash and tracer from
    `SHOT`, aim and reload stances, and a toppled pose at 0 health. The reload
    and death poses are procedural and interim.
  - *New HUD.* `ui/HealthHud.ts`, `ui/DamageIndicator.ts` and
    `ui/DeathOverlay.ts`, in the proposed Phase 9 tokens.
- **Client tests:**
  - `tests/integration/combatClient.test.ts` runs the real client modules
    against the real server. It covers:
    - a magazine and reload predicted with every shot reported;
    - a dead player predicted released;
    - a respawn on each tick of a snapshot interval;
    - a running target hit at 150 ms behind the server (criterion 9);
    - a full room of eight sprinting, crouching and firing at each other
      (criterion 12).
  - `tests/e2e/multiplayer-combat.spec.ts` runs two browsers against a real
    server: hits both ways with the health HUD and damage direction, a kill
    with the death screen and respawn, ammunition through a reload, a wall,
    and a frozen page.
  - Unit tests were added for the session's report ordering, the event queue,
    health interpolation, the Reload bit and the playback clock.
- **Found and fixed while testing the client half.** Each fix began with a
  test that failed without it:
  - *Weapon prediction never replayed.* Its replay needed the acknowledged
    command's own buttons, and dropped everything when they were missing: at
    the first snapshot, which acknowledges `0`, and from then on at every one.
    It only ever adopted the server's past. With no latency that is
    coincidentally right; with any latency it mispredicted shots, so their
    reports went unused and they were resolved unrewound. Each command now
    keeps the buttons it follows.
  - *Playback clock latched before the first snapshot.* It started from the
    page's own clock, and it never runs backwards. A page older than the
    server, for example after the server restarts, therefore drew others
    frozen ahead of the server, and lag compensation received future view
    times. This had been latent since Phase 4. Playback now starts with the
    first snapshot.
  - *A respawn did not land the player.* A dead player is still grounded, so
    the spawner's landing was skipped. Also, the capsule's collider was left at
    the corpse, in the corpse's shape, for the next solve. A respawn on a
    snapshot tick therefore cost a correction afterwards. Fixed in
    `ServerPlayer.respawnAt`. `combat.test.ts` gained "stands a respawned
    player on the floor, as a join does". It catches each half of the fix
    alone. The client test catches only the two together, as they were found:
    with either half in place, the landing loop leaves the server's state and
    collider agreeing before the snapshot goes out, so no client is corrected,
    and only where the player stands is wrong.
- **Found in the browser runs, all in the tests.**
  - *A click could fire a burst.* `clickOnce` pressed and released through
    two Playwright calls. Once the page stalled between them for 2.85 s, the
    automatic rifle fired six rounds and killed the target. A click is now
    pressed and released in one task of the page, through the game's own
    listeners, so the trigger is down for exactly one tick. The hit test now
    also requires exactly one hit, at the damage for its zone, instead of
    accepting 25 or 50.
  - *Weapon corrections were held to zero even when the room departed.* The
    test process, which also runs the server, was once starved so badly that
    the tick loop dropped 32.5 s, with 544 queue overflows. A correction then
    is the documented contract (`NETWORK_PROTOCOL.md` §5.3), not a fault. The
    weapon checks now follow Phase 4's rule: at most one correction per
    departure, which is exactly zero when nothing departs. The failure message
    reports the departures and the server's dropped time.
  - *Nothing tested the refill on respawn.* Every victim had a full rifle, so
    a respawn that refilled nothing would have passed. `combat.test.ts` now
    spends both counts before the death and checks the refill. The browser
    test does the same and reads the ammunition HUD after the respawn.
- **Hit volumes measured on the model (A-16).** Shift+F3 now draws every
  hittable player's volumes (`render/HitboxView.ts`).
  - *The measurement.* `tests/e2e/hitbox.spec.ts` measures the drawn
    character in four poses: standing, aiming, crouched and crouched aiming.
    It finds the head mesh from the skinned vertices the head bone drives
    (`character/bodyLandmarks.ts`), not from a joint.
  - *What it found.* The first sizes put the head over the feet. Standing,
    the drawn head's centre is 0.15 m ahead of the feet, so a shot from the
    side at the face could miss. Crouched, it is 0.23 m higher than the head
    sphere was and 0.32 m ahead, outside every volume: a shot at a crouched
    player's visible head missed.
  - *The fix (developer's choice, 2026-12-21).* The head sphere follows the
    facing. `HITBOX_CONFIG` gains `headForward` (0.15) and
    `crouchHeadForward` (0.32). The crouched head rises to 1.265 m and the
    crouched capsule to the chest joint (0.98 m). The rewind blends facing as
    the client draws it.
  - *No protocol change.* Facing was already in every snapshot.
  - *Tests first.* The new unit test, built from the measured head positions,
    failed before the change ("standing, from the side"). The other new tests:
    - a rewind-parity check on facing, across ±π;
    - an integration headshot on a side-on player, standing and crouched;
    - the Shift+F3 view in one browser and in two.
  - *Negative checks.* Each of these defects was caught, and each file was
    restored:
    - the rewind blending facing the long way;
    - the rewind not blending facing at all;
    - the head ignoring facing;
    - the server dropping the rewound facing;
    - the old crouched height.
  - *Values versus wiring.* The integration test aims at wherever the
    constants place the head, so it checks the wiring, not the values. The
    values are held by the unit fixtures and by the browser fit test, which
    measures the drawn model: putting the standing head back over the feet is
    caught by both (checked 2026-12-22).
- **Corrected:** the comment on `MAX_REWIND_MS` claimed 300 ms covered a
  ~400 ms round trip. A shot needs its whole round trip plus the
  interpolation delay plus a frame and the room's queue, so 300 ms covers
  roughly 150–180 ms (`ARCHITECTURE.md` §5.5).
- **Negative checks (client and respawn).** Fourteen deliberate defects were
  each caught by a test, and every file was restored byte for byte:
  - dead movement not released;
  - local states not coalesced across combat events;
  - combat events unbounded;
  - the queue's counter left behind;
  - input sent ahead of its reports;
  - reports carried to a new connection;
  - health blended;
  - Reload never sent;
  - the server's rewind disabled (caught by the 150 ms test);
  - the weapon replay discarded (caught at both levels);
  - playback started before the first snapshot;
  - a respawn left grounded, so never landed;
  - a respawn's collider left at the corpse (both caught by the landing test);
  - a respawn that restores health but not the rifle (caught only by the new
    refill test).

- **Hit volumes in motion (A-16, 2026-12-22).** The idle measurement left
  moving poses unchecked. Measured every rAF in the browser, the volumes were
  10–25 cm off the drawn head while running and sprinting: those clips lower
  the head and lean further.
  - *The fix.* A gait (`HitboxGait`: upright, run, sprint) places the head —
    run 1.555 m and 0.21 m ahead, sprint 1.49 m and 0.27 m — and lowers the
    capsule's top with it. The gait is the movement state of the speed the
    player actually **travelled** between the two states a rewind blends
    (`travelSpeed`), not the commanded velocity: a player sprinting into a
    wall is drawn upright, and the first version, from velocity, put their
    head 10–20 cm low. The client's interpolator computes the same speed for
    the remote it draws, and the rewind no longer reads velocity at all.
    *Superseded 2026-12-23:* the gait follows an eased stride, not the speed
    of the instant (*Where rounds land*, below).
  - *No protocol change*: positions were already in every snapshot.
  - *Tests first.* Unit fixtures from the measured heads (failed before the
    values), gait thresholds, rewind parity on gait over a winding path that
    visits all three gaits, an integration headshot on a sprinting player, and
    a browser test that samples the run and sprint clips frame by frame.
  - *Negative checks*, each caught, each file restored: gait from the nearer
    state's velocity; gait from the commanded velocity; the server dropping
    the gait (no hit); run and sprint values set back to standing (unit, and
    the browser: 11.4 cm and 15.9 cm median).
  - *Measured after the fix* — the head volume's centre against the drawn
    head mesh's, median (p95), cm: idle 0.8, aimed idle 0.4, walk 2.0, run 1.2
    (3.7), sprint 1.8 (7.1), aimed strafe 0.7, aimed walk 2.3, backpedal 1.3,
    running while turning 1.4 (6.9), crouch walk 1.5, crouched aimed walk 1.1,
    pressed against a wall 0.7–2.0. The body joints stay at least 16 cm
    inside the capsule throughout. Residuals are under *Known limitations*.
- **Shift+F3 is development-only (2026-12-22).** The production bundle
  contained the hit-volume view and its key. Its wireframes draw through walls,
  so in a player's build it would show where everyone hides. The key is now
  behind `import.meta.env.DEV`, and the built bundle was inspected: the
  branch is gone (and, since the F3 change below, so is F3's). The hint no longer lists Shift+F3; the
  README does, as development-only. No automated test covers a production
  build — Phase 10's "full suite against a production build" would.
- **The controls hint covered the health bar (2026-12-22).** Found in the
  two-browser screenshots: the hint and the Phase 5 health HUD shared the
  bottom-left corner at every size, and at 960 px the hint also ran under the
  ammunition. A browser test checks that the hint overlaps neither them nor the
  crosshair at 1280 × 720 and 960 × 540. It failed first (the hint at y
  672–708 over the health at 665–696), and the hint now sits above both.
- **A Phase 4 test updated for Phase 5's rifle.** `multiplayer.spec.ts`
  required a remote player's arms within 25° of hanging down — written when
  remote players carried nothing (A-4). They now carry the rifle, at about
  70° (screenshot-checked), so the test failed. It now requires what it was
  guarding: no T-pose (each arm under 80°), and the remote's arms within 10° of
  the local player's own rifle carry, idle and after walking (measured: left
  70.36° against 70.45°, right 12.79° against 12.87°). The assertion was
  replaced with a stricter one about the same thing, not loosened.
- **The victim's own character stayed standing while dead (2026-12-22).**
  Everyone else saw the body topple (`RemotePlayer`), but the local `Player`
  had no death state: `Game` blanked the dead player's movement and fire, and
  the render still drew them standing, rifle raised, behind the death panel.
  The topple now lives in `character/deathPose.ts`, shared by both, and the
  local rifle lowers as a remote one does — networked and in the single-player
  sandbox alike. The browser kill test failed first ("bravo respawned before
  their own character was seen to fall") and now requires the topple while
  dead and none after the respawn.
- **A respawn could land beside the killer (2026-12-22).** Round-robin
  (`Room.respawnCursor`) only avoided *overlapping* anyone: a killed player
  could be sent straight back to a spawn 2 m from the player who killed them,
  every time. Respawns now take the free spawn furthest from the nearest
  other player (`spawnPlacement.ts` `safestFirst`, server-side; A-13); joins
  keep round-robin (A-8). Test-first: a room-level test failed at 2.24 m from
  the killer and now finds the far spawn on two successive deaths; three unit
  tests cover the ordering. Reversing the sort was caught by both.
- **The F3 debug panel is development-only (2026-12-22).** It showed only the
  local player's own state — frame timing, renderer counts, own position and
  velocity, own ammunition, and the single-player bots and targets — so it
  leaked nothing about anyone else. But it is a temporary development panel,
  not the game's HUD, and it opened by default for every player. It now starts
  shown in `npm run dev` only; in a production build it stays hidden and F3
  does nothing (the built bundle's F3 handler is `preventDefault` alone). F3
  also hid only the readout, leaving an empty titled frame: `DebugHud` now
  owns the whole panel. A smoke test failed first ("Expected: hidden,
  Received: visible") and passes. F4's netgraph stays for players.
- **Bundle-size warning, investigated — deferred.** The single JS chunk is
  3.56 MB (1.31 MB gzip). From its source map: Rapier's compat build, whose
  WebAssembly is embedded as base64, is 2.79 MB (78 %); three.js 0.46 MB
  (13 %); NULLPOINT's own code 5 %, with 4 % unattributed (corrected
  2026-12-23: this said 1 %, from its largest modules alone). The character's PNG
  textures are ~12 MB, ten times the script download. Today's impact is a
  local, one-off load. Recommendation: no change now. In Phase 8, KTX2
  textures remove most of the download. At hosting (Phase 10), split three
  and Rapier into their own cached chunks (configuration only). Loading
  Rapier's WebAssembly as a separate file, so it streams and caches, would
  mean the non-compat package: a dependency change for approval. The warning
  stays visible; its limit was not raised.

### Final regression (2026-12-22)

- **Typecheck** clean. **Unit** 459/459. **Integration** 145/145. **Build**
  passes, with the 500 kB chunk warning explained above.
- **Full browser suite, after every change above**: **158 passed, 1 failed,
  0 skipped** of 159, 39.6 min, one worker. The failure is map01 "the player
  can cross the map" (3.24 m of 5 m), explained below. All
  six tests that had timed out in the earlier run passed, untouched: camera
  look 34–36 s, "an empty magazine prevents firing" 15.6 s, "a full combat
  loop" 31.4 s, "east stairs" 42 s.
- **The earlier full run, before these fixes**: 140 passed, 8 failed, 8 did
  not run, 49.9 min. Every one is accounted for:
  - *six 45 s timeouts* — camera look "rotates continuously while walking,
    sprinting, crouching and airborne", "is not inverted, and stays that way
    after full rotations", "holds the weapon through rotation in every
    stance"; combat "an empty magazine prevents firing", "a full combat loop
    runs without console errors"; map01 "the east stairs can be walked and
    sprinted up". Each passed alone (14–41 s), and all passed in the full run
    above. The frame rate was compared against the Phase 4 commit in
    alternating 15 s rounds: idle 11.8/12.0 fps (Phase 4) against 11.6/11.6,
    walking 9.6/9.8 against 9.5/9.5, the same draw calls. The machine was at
    99 % CPU, so this is load against tight budgets under SwiftShader, not a
    Phase 5 cost. No timeout was raised;
  - *map01 "the player can cross the map"* — the jump defect explained below;
  - *multiplayer "a remote player idles with their arms at their sides"* —
    obsolete since remote players carry the rifle; replaced as above;
  - *the 8 that did not run* — the rest of `multiplayer.spec.ts`, which runs
    serially, so Playwright skipped everything after the arm test: prediction
    before acknowledgement, 150 ms with 5 % loss, a misprediction smoothed,
    the room of 8, a leaver disappearing, a frozen tab, a server restart, a
    hostile name. All ran and passed afterwards (10/10, then in the full run).

### Measured in two browsers (2026-12-22)

Two real browser pages against the real server on the training map, through a
relay adding 75 ms each way for "150 ms RTT" (the shooter's link only).
Measured from the page's own `Date.now()` at the click (pressed and released
in one task), to the frame a per-frame recorder in each page saw the counter
change. One machine, one clock. **Every figure is quantised to that page's
frame, about 90 ms under SwiftShader**, so this is an upper bound for what a
GPU at 60 fps would show, not a measurement of it.

| | Clean link | 150 ms RTT |
| --- | --- | --- |
| Click → round fired (predicted) | 55–98 ms, one 370 ms frame stall | 70–188 ms |
| Click → hit marker | 131–232 ms | 300–482 ms |
| Click → victim's health and arc | 91–223 ms | 186–401 ms |
| Death screen → respawn (victim) | 2995–3021 ms | 2924–3085 ms |
| Respawn seen by the shooter, after the victim | 174–206 ms | 242–356 ms |
| Aimed taps on a walking/running target that registered | 8 of 8 | 9 of 9 |

- *Hit registration.* An in-page trigger tapped in the frame the drawn
  chest was within 15 cm of the crosshair ray (0–14.8 cm measured). Each
  server HIT was attributed to its tap. Aimed: hip spread (0.038 rad, ~23 cm at
  6 m) can miss a 28 cm body fairly. *Corrected 2026-12-23:* the table shows
  the last of five runs. Over every aimed run it was 21 of 21 on a clean link
  and 23 of 24 at 150 ms; the one miss, with the crosshair on the chest, was
  not explained. Two earlier runs from the hip gave 7 of 9 at 150 ms.
- *Corrections.* The shooter's movement: 0 in every run. The target's: 1–5,
  against 6–25 departures logged by the room (≤ 1 per departure, the Phase 4
  rule). Weapon corrections: 0.
- *Agreement.* Each player's own health, their HUD and the other's view of
  them agreed at every check; the predicted ammunition equalled the HUD and
  the server's shot count equalled the shooter's.
- *Frame pacing.* 9–12 fps, median 83–113 ms, p95 118–178 ms per page,
  SwiftShader at 480 × 270. At 150 ms, three of the five runs fell to 6.4–6.8 fps;
  the cause was not established. Not representative of a GPU. (Corrected
  2026-12-23: this said 960 × 540 and one run.)

### Presentation review (screenshots, 2026-12-22)

- *Reads clearly:* the health bar and number, the damage arc toward the
  attacker, the "Eliminated by NAME · Respawning in N" panel, the amber
  "RELOADING" ammunition and crosshair, the remote rifle and its muzzle
  flash, the toppled body on both the victim's and the shooter's screens, and
  the Shift+F3 volumes on a standing, sprinting and crouched player. The HUD
  corners stay clear of each other at 1920 × 1080, 1280 × 720 and 800 × 450.
- *Could not be judged from screenshots:* the 180 ms hit marker (a
  SwiftShader screenshot takes longer; it is verified by its counter), and a
  remote player's lowered reload stance — the target faced away from the
  shooter in every capture. Both are in the manual playtest.
- *Fixed today:* the victim's standing body, the F3 panel and its empty
  frame, the respawn beside the killer, the hint over the health bar (above).
- *Unfinished, recorded:*
  - the death and reload poses are procedural and interim (no clips);
  - the controls hint is a permanent panel; at 800 × 450 it wraps to two
    lines across the lower view. Moving it to the pause screen is a Phase 9
    HUD decision, left for the developer's playtest;
  - a player standing right behind you fills your view: the camera collides
    with the map only;
  - on the training map's single spawn, a respawn still lands 1.2–2.4 m from
    anyone standing on it — MAP01 has four.

### First two-browser playtest: the camera, the rifle hold and where rounds land (2026-12-23)

The developer played Phase 5 in two browsers and recorded it. Each player sees
the other, shots register, two headshots or four body shots kill, and death and
respawn work. The recording also showed two presentation problems: the camera
near walls (high priority), and how the characters hold their rifles. Checking
that the new hold had cost no accuracy then turned up six defects in where rounds
land. All of this was worked on and tested as below, and accepted with the phase. Two of
the fixes are in code the game server runs, so it has to be restarted for them.

"Before" is the checkpoint commit `1d8eff6`.

#### The camera near walls

*What was wrong.* Finding walls worked. What the camera did about them did not:

1. With less than 1.5 m of room, the "anti-corner lift" swung the camera overhead
   and tilted the view down with it.
2. The command still carried the player's own pitch. With their back to a wall,
   shots went 69° away from the crosshair.
3. Nothing hid the player's own body when the camera was up against it.
4. The boom shortened in the one frame a wall arrived in.
5. A wall on the right took the shoulder offset, which left the character's head
   under the crosshair.

*What it does now* is in `ARCHITECTURE.md` §4.2. Its values are assumption A-12.

*Measured* over 82 minutes of scripted play on MAP01, at 60 frames a second, with
the same input to both cameras:

| | Before | Now |
| --- | --- | --- |
| Moves of more than 0.25 m in one frame, per minute | 37.6 | 5.8 |
| More than 0.5 m, per minute | 12.5 | 0.23 |
| More than 1 m, per minute | 7.1 | 0.07 |
| Largest move in one frame | 3.56 m | 1.94 m |
| Largest once the input had been steady for 0.4 s | 3.56 m | 1.07 m |
| Nearest to a surface | 0.06 m | 0.22 m |
| View turned away from the aim, at worst | 96° | 0° |
| Time with the boom under 1.5 m | 12.4 % | 19.8 % |
| Closings that pause half-way, per minute | 1.3 | 5.8 |

In the browser, by how much of the screen the character covers:

| Standing | Before | Now |
| --- | --- | --- |
| Back to a wall or a pillar | 15.9 %, view 69° off the aim | 0 %, on the aim |
| In a corner, walls behind and on the right | 10.3 %, crosshair covered | 0 %, crosshair clear |
| Wall on the right | 1.1 %, crosshair covered | 1.1 %, crosshair clear |
| Crouched, back to 1 m cover | view 69° off the aim | 0.9 %, full 3.5 m boom |

*What still moves more than 0.5 m in one frame.* It happened 19 times in the 82
minutes, and every one is expected:

- 15 came within 0.22 s of a sudden change of input: a turn or a reversal that put
  a wall right behind the player.
- 2 were 0.5 m sideways. A wall's end appeared within half a metre of the right
  shoulder, and the shoulder offset went at once.
- 2 came while rounding a corner, one of them at a sprint.

At its limit of 12 m/s the camera needs 0.27 s to close the whole boom. Given less
warning than that, it either cuts or goes through the wall, and it cuts. The way to
provoke it is a fast turn beside a wall. Touching one, a 90° turn in 0.8 s moves it
0.39 m at most (2.01 m before) and a 180° turn in 0.5 s 1.34 m (3.01 m). From 1.5 m
away or more it stays within 0.56 m. Flicking the view up at 286°/s with a 2 m block
behind still cuts by 1.94 m.

*The situations the developer listed:*

| | Largest move in one frame | Before |
| --- | --- | --- |
| Looking all the way up and down at 115° a second, beside every kind of obstacle | 0.20 m | 2.5 m |
| 450 drops off the deck | 0.26 m | 2.78 m |
| 50 minutes of hugging walls, turning naturally | 1.51 m; over 0.5 m 0.8 times a minute | 3.52 m; 15.5 |

Backing into walls, corners, pillars, jumping beside cover, aiming near walls and
recovery are each covered by tests.

*Costs and limits:*

- The boom is short for more of the time, and sometimes closes in two steps (the
  table's last two rows). It closes early and opens late, which is the price of not
  cutting.
- With the camera 0.5–0.7 m away, the half-faded character still covers 8–12 % of
  the screen.
- Crouched behind 1 m cover, the camera sees over it and the muzzle does not, so
  the shot hits the cover. That is the rule in `ARCHITECTURE.md` §5.5, but nothing
  on screen says so.

*Tests.* `tests/integration/cameraCollision.test.ts` drives the real camera and
character over MAP01's real colliders at a fixed 60 Hz, without a browser: 32
tests, 28 of which fail on the previous camera (3 of those only because what they
test did not exist). Fourteen deliberate defects were each caught. Assertions that
required the old lift now require the opposite, a view within 0.001 rad of the aim
(`gameplay.spec.ts`, `map01.spec.ts`, `thirdPersonCamera.test.ts`).

#### The rifle hold

*What was wrong:*

- Both hands took the rifle's own orientation, with the wrist and not the palm on
  the grip. The left grip was inside the magazine, the stock was in the
  breastbone, and the fingers never closed.
- **The torso and head pitched the wrong way on the shipped character.** Aiming up
  turned the face *down*, and recoil threw the shoulders forward. The placeholder
  was right. The two browser tests of it read the bones' own numbers, which agreed
  with the mistake, so they passed. They now measure where the chest and face
  point; their thresholds are unchanged.

*What it does now* is in `ARCHITECTURE.md` §4.6, *Holding the rifle*. The model
file, the hit volumes, the damage and the protocol are unchanged.

Over all six stances and the whole vertical aiming range:

| | Before | Now |
| --- | --- | --- |
| Palm off its grip | 55–72 mm | 0 |
| Worst wrist bend | 100–120° | 79° |
| Elbow bent sideways | 81–86° | 0° |
| Head inside the rifle | at some angles | never |
| Face at a level aim, below level | 31–36° | 4° standing, 11° running, 12° crouched, 17° sprinting |
| Drawn head off its hit volume, looking far up or down | 13–20 cm | at most 6.5 cm |
| Cost per player per frame (Node) | 20 µs | 31 µs |

The character keeps their proportions: the pose turns joints and does nothing else,
which a test now holds it to.

*Limits.* Everyone still looks the same, and like a bodybuilder: that is the
model, and replacing it is Phase 8's. A palm sinks up to 24 mm into the rifle, the
fingers up to 14 mm, and the stock up to 27 mm into the shoulder. The skeleton has
no forearm twist joints, and the skin at the shoulder stretches 2.3–2.5 times at
worst (2.2 before, 1.9 in the bare model). The reload and death poses are still
interim.

*Tests.* `characterPose.test.ts` loads the shipped glTF in Node with the real
loader and measures palms, fingers, elbows, wrists, gaze, the barrel and the head
against its hit volume (12 tests); `armIK.test.ts` has 4. Eighteen deliberate
defects were each caught.

#### Where rounds land

The sizes of the hit volumes, the damage and the protocol are unchanged. Each defect
got a failing test first:

| Found | What it did | Now |
| ----- | ----------- | --- |
| Other players were not stood on the floor, only the local one | A sprinter was drawn floating. About half of the rounds aimed at the middle of their drawn head missed | Everyone is |
| The head volume followed the speed of the instant | For 0.1–0.2 s after every start, stop, turn or landing at a sprint it stood up, up to 23 cm from the head the shooter saw. Someone who dodged was harder to hit than they looked | It follows an eased stride, as the drawn body does |
| Every crouch pushed the player 33 mm into the floor (since Phase 4) | Drawn and hit that much too low | The capsule's collider moves with it at once |
| A landing at a run, a sprint or a crouch stood the character up first | The drawn head was 20 cm off for a third of a second | Only someone who comes down standing or walking plays the landing |
| A crouch in mid-air was drawn upright | Up to 45 cm off | Drawn crouched |
| Firing from a sprint left the rifle low across the body | The drawn muzzle was 83 cm from where the server fires, the barrel 41° off the shot | A shot brings the rifle up for half a second |

*Checked afterwards:*

| | Result |
| --- | --- |
| Two browsers, single aimed rounds at the middle of the other player's drawn head, in all eleven movement states | 337 of 348 did 50, 6 did 25, 5 missed |
| The same at the drawn chest | 68 of 68 did 25 |
| Where the shooter saw the other player, against where the server looked | position 0.1 cm apart on average, 1.7 cm at most; facing the same |
| The player's own drawn head against its volume, median | 1.0–2.3 cm, 5.3 cm at worst |
| The crosshair against the server's shot, at 29 rounds over MAP01 | direction within 0.002°, passing within 1 mm of the crosshair |

- *The crosshair.* Every one of the 29 rounds landed within the rifle's own spread.
  Four stopped at 1 m cover that the camera sees over and the muzzle does not.
- *The rounds that did not do 50.* All 11 were at someone running or sprinting, on
  the ground or jumping, who turned back about once a second. Nine were traced. In
  eight the target was changing pace, with the head volume 5–18 cm from the drawn
  head; two of those hit the back of someone facing away (*Limits*, below). In the
  ninth the two were 2.5 cm apart, and its facing was not recorded. The pages drew
  about 10 uneven frames a second; at a steady 15 or 60 the gap stays within 11 cm.
- *The same check before the stride fix*, at a player who runs, sprints and turns
  back: of 72 rounds, 54 did 50, 5 did 25 and 13 missed (18 %). After it, of 168:
  160, 5 and 3 (2 %).
- *The muzzle that is drawn against the one the server fires from*, at a level aim:
  13 cm aiming (17 before), 23 from the hip (18), 10 crouched (8), 24 crouched and
  aiming (29), 41 running (35), about 39 firing from a sprint (about 70). It is
  where the tracer starts on screen; what is hit is decided from the nominal one.

*Limits:*

- **Going into or out of a crouch**, the volume changes at once and the body takes
  about 0.1 s. A round at the drawn head can miss in between.
- **From behind, the top of the body starts just under the head**, so rounds a
  little low count as body hits. At 8 to 20 m from directly behind, that is up to
  16 % of rounds aimed at the exact middle of a standing player's head, and 27–40 %
  of a crouched one's.
- **Where someone looks is not sent**, only which way their body faces. The body
  follows the aim after up to 48° aiming and 85° from the hip, so a player who
  stands still and looks aside is seen pointing the rifle elsewhere. Sending it
  would change the protocol.
- **From the hip, the barrel follows only part of the pitch**, as before: 11° off
  the shot at a level aim.

*Tests.* `tests/integration/remoteCharacter.test.ts` (31) puts a player simulated by
the server's own code in front of a real `RemotePlayer`, and fires at what is drawn.
The stride has unit tests in `lagCompensation.test.ts`, whose rewind-parity path was
slowed so that it still visits all three gaits. Nine deliberate defects in the stride,
and two in raising the rifle, were each caught.

#### The red edges

Only networked play hid the damage vignette, so the single-player sandbox was tinted
red from the first frame. Fixed in the page's CSS. Confirmed in play with two
browsers: one flash for each hit taken, and none at full health, at 25 health, while
dead or after the respawn. The low-health bar works by itself. Two browser tests hold
it to that (`smoke.spec.ts`, `multiplayer-combat.spec.ts`).

#### Found, not fixed: movement

*The first two were fixed in Phase 6, Milestone 1, which also corrects the cause given here
for the second.*

These are in the movement code that the client and the server share, not in what the
playtest reported, so they wait for the developer's word:

- **A jump beside a wall can stop short.** `commitMovementResult`
  (`shared/src/sim/movement.ts`) ends a jump when Rapier returns less upward movement
  than was asked for, meant for ceilings. Sliding up a *wall*, Rapier comes back up to
  0.05 mm short, so the wall counts as a ceiling. Full-height jumps: 50 of 50 in the
  open, 12 of 50 against 1 m cover. Counting only a shortfall of 10 % or more gave 50
  of 50 everywhere in a scratch copy, with the movement and parity tests passing.
- **Running can stop dead for about half a second.** The push that holds a player to
  the ground is 33 mm a tick, more than the controller's 20 mm skin, so running dips
  the capsule into the floor, and now and then it catches. On MAP01 that is once in
  about two minutes of running, for 0.48 s on average and 0.78 s at worst. A jump frees
  it. The Phase 5 checkpoint does the same.
- **The deck can only be reached by jumping.** The 1 m railings run right across the
  top of the ramp and of the stairs, so walking up either ends against one. The layout
  is the developer's call.

#### Regression on the finished code

- **Typecheck** clean. **Unit** 481/481. **Integration** 210/210. **Build** passes,
  with the known 500 kB chunk warning and no development hooks in the bundle.
- **Full browser suite**, one worker, nothing else running: **160 passed, 2 failed,
  0 skipped** of 162, 38.6 min. All ten two-browser combat and hit-volume tests are
  among those that passed. The two that failed were then run alone three times:
  - *gameplay "sprint is faster than the default run"* (passed 2 of 3): a limitation
    of the test. It takes the first frame whose state is SPRINT, which starts at
    6.3 m/s, and requires more than 6.5. Someone speeding up from rest passes through
    exactly 6.417 m/s on the seventh tick, the value it failed with both times. The
    movement code is the checkpoint's. The test was left as it is.
  - *map01 "the player can cross the map"* (passed 1 of 3): the jump defect above, a
    real one, older than Phase 5.
- *map01 "the east stairs"*, which had run into its 45 s limit beside other work,
  passed in the suite and three times alone, in 42–44 s. It has little margin on this
  machine.

#### Manual check

Restart the game server (`Ctrl+C`, then `npm run dev:server`), and check that
`http://127.0.0.1:8080/health` shows a small `uptimeSeconds`. Reload both windows. Use
two windows, not two tabs of one: a hidden tab stops drawing.

*The camera (one window is enough):*

1. *Wall behind.* Walk backwards into a tall wall until you stop. The camera should
   close in over about half a second, the character fade away, and the view ahead stay
   exactly where you were aiming. Shoot: the mark should be under the crosshair. Look
   all the way up and down.
2. *Letting go.* Walk forward again. The camera should ease back out over about a
   second, without a jump.
3. *Corner.* Do both again with walls behind you and on your right.
4. *Pillars.* Strafe past one of the two tall pillars in the middle with the pillar
   behind you, slowly and at a run. The camera should close in before the pillar gets
   between you, and ease out after it.
5. *A pillar's edge.* Stand so the pillar just covers the camera, hold the right mouse
   button and make small corrections. The camera should not pump in and out.
6. *Low cover.* Crouch with your back to a 1 m block. The camera should stay at its
   full distance and look over it. Jump beside it.
7. *Heights.* Go up and down the ramp looking around, jump the railing, and drop off
   the open middle of the deck.
8. *Known limit.* Flick round so that a pillar lands right behind you. That may still
   cut once.

*Shooting each other (two windows):*

1. *Counts.* Two rounds to the head kill, or four to the body: standing, running,
   sprinting, crouching and jumping.
2. *Dodging.* One player sprints and keeps turning back; the other aims at the head. It
   should be hit where it is drawn.
3. *From a sprint.* Fire while sprinting, and watch from the other window: the rifle
   should come up, and the tracer leave it.
4. *The hold.* Look at the other player from the front and the side: standing, aiming,
   looking far up and down, sprinting, crouching.
5. *The screen's edges* should flash red when hit and at no other time, with little
   health left and after a respawn too.

To judge: is the camera too close for too much of the time, and is the fade distance
right? Do rounds land where they are aimed at someone who moves?

### Second two-browser playtest: deaths and blood (2026-12-23)

The developer played it in two browsers and confirmed: remote players move
correctly and are seen in both windows, being hit is shown correctly, the hold and
position of the weapon look considerably better, and basic combat works. Two things
were still wanted: a death that does not look like the normal pose, and blood.

**What was wrong with deaths.** The server's side was sound: it decides the death,
releases the dead player's buttons, times the respawn and tells everyone. The drawing
was at fault. The standing character was tipped over whole, still gripping its rifle.
New tests, run on that code, failed 12 times out of 13: it fell the same way wherever
the shot came from, was 9.5 cm under the floor in the first frame measured, jerked the
rifle 26 cm in one frame, and went on moving with the dead player's mouse.

**Deaths now** (`ARCHITECTURE.md` §4.8, *Death as drawn*). The body jolts, the knees
fold, and it falls the way the round was going, onto its back, or onto its face when
hit from behind. It lies still until the respawn, with the rifle on the floor under its
right hand. Every screen, the victim's own included, runs the same code: at rest, their
joints agree to within 2 cm. A respawned player stands exactly as a new one. No
ragdoll was needed.

**Blood** (`combat/BloodEffects.ts`). A few drops and a small puff where the server says
the round struck: 9 drops, gone within half a second; 26 and a larger puff for a kill,
gone within 0.9 s. The shooter, the victim and everyone else see it. A miss makes none,
and nothing is left on the ground.

**Protocol v5**, approved by the developer before it was built (`NETWORK_PROTOCOL.md`
§5.7, §10). The shooter was never told where their own round struck, and nobody was told
which way a killing round went. `HIT` gained the point and `DEATH` the direction. What
the server decides is unchanged. **The server and both pages must be restarted
together.**

**Checked:**

- Typecheck clean. Unit 492/492, integration 225/225 (11 and 15 of them new). Build
  passes, with no development hooks in it.
- 18 deliberate faults, one at a time: all caught, three only after the tests were
  tightened.
- Cost in script for eight other players: 0.60 ms a frame alive and aiming, 0.54 falling,
  0.53 lying. Blood with eight players firing and never missing: 0.03 ms a frame, two
  draw calls at rest and nine at most. Measured without a GPU: the cost on the
  developer's GTX 1650 has not been measured.
- Full browser suite, one worker, nothing else running: **161 passed, 1 failed** of 162,
  40.9 min. The failure is map01 "the player can cross the map" again, with 3.04 m
  travelled: the jump defect under *Found, not fixed*. The two-browser hit, kill and wall
  tests now also check the fall and the blood on both screens.
- Looked at: the real model through four kinds of death, and a real kill in two browsers.

**Limits:**

- The body lies level. On a ramp, on stairs or over an edge, part of it can hang in the
  air or go into the surface.
- In a gap shorter than the body, about 1.85 m, it can still reach into a wall.
- Blood on a *moving* player appears behind them. Measured and explained below.
- The single-player sandbox has the new death but no blood. Its bot and targets are
  dummies.

**Why blood trails a moving player** (investigated 2026-12-23; accepted as it is).
The server's point is right: it lies on the victim *as the shooter saw them*, about
0.1 s ago and more with latency. Every screen draws it at that spot in the world after
the victim has moved on. Measured with the real room, clocks and interpolation, 36 hits
a case, as the mean distance from where it belongs on the drawn body:

| Victim running (5.2 m/s) | 4 ms round trip | 80 ms | 150 ms |
| ------------------------ | --------------- | ----- | ------ |
| Shooter's screen | 0.10 m | 0.50 m | 0.85 m |
| Onlooker's screen | 0.61 m | 1.00 m | 1.36 m |
| Victim's own screen | 1.19 m | 1.95 m | 2.70 m |
| *Onlooker, if drawn on arrival* | *0.10 m* | *0.50 m* | *0.85 m* |

A sprint is about 1.6 times worse. Two remedies:

- *Timing alone:* draw the splash as soon as the event arrives. No protocol change. It
  helps onlookers as the last row shows, does nothing for the shooter, and puts the blood
  about 0.1 s before its tracer.
- *Recommended: place it on the body.* The server also sends who was hit and where the
  point was relative to their feet when it was struck. Each screen draws it at the
  victim's feet as drawn there, plus that offset, and ends the tracer there. It is still
  the server's hit. By construction the error goes at any latency, except a small one when
  the victim turns or crouches in between; this has not been built or measured. Needs protocol v6: `SHOT` 21 → 29
  bytes, `HIT` 20 → 26. At most 0.1 KiB/s more per firing player per recipient. **Not part
  of Phase 5**, and not to be built until the developer asks for it.

**To check by hand** (two windows, server restarted, both pages reloaded):

1. Kill the other player from the front, from behind, from a side, crouched, running and
   in the air. Watch both windows: same fall, same place.
2. While dead, move the mouse: the body must not move.
3. After the respawn: standing, rifle in both hands, moving and shooting as before.
4. Blood on a body hit, more on a kill, none on a miss. Does it ever get in the way of
   aiming?
5. Press F3 on your GTX 1650 and watch the frame rate during a fight.

### Known limitations (Phase 5)

Accepted with the phase. Nothing here is fixed.

- **Movement** (*Found, not fixed*, above): a jump beside a wall can stop short, and a run
  can stop dead for about half a second. *(Both fixed in Phase 6, Milestone 1.)* MAP01's
  deck can only be reached by jumping its railings, and MAP01 stays as it is.
- **Blood and the tracer's end trail a moving victim**, by 0.1 to 2.7 m at a run,
  depending on the screen and the latency; more at a sprint (*Why blood trails a moving
  player*, above).
- **A dead body lies level**, so on slopes and edges part of it can hang or sink in, and in
  a gap under about 1.85 m it can reach into a wall.
- The single-player sandbox shows no blood.
- A wall nobody could see coming, as in a flick into a pillar, can still cut the camera once.
- The frame rate on the developer's GTX 1650 has not been measured.
- Hit-volume residuals (A-16, brought up to date 2026-12-23): at most 6.5 cm in a
  held stance and 11 cm through a change of pace, a jump or a landing (up to 18 cm
  for a moment on a page drawing about 10 uneven frames a second). More only
  while **crouching down or standing up**, for about 0.1 s, and, on the player's own
  screen only, in an **unaimed strafe** (~9 cm: the head looks toward the camera
  while the body turns into the run). Those of the camera, the rifle hold and
  rounds from behind are listed with the playtest, above.
- A victim can be hit up to 300 ms after reaching cover; past ~150–180 ms
  round trip, a shooter must lead a moving target (`ARCHITECTURE.md` §5.5).
- A suspended (frozen-tab) player stays targetable (A-9).
- Spread is predictable by a modified client (A-14); the server trusts the
  reported camera within 6 m (A-15).
- Respawns judge distance, not line of sight, and there is no spawn
  protection (A-13; Q8, Phase 6).
- No automated test runs against a production build; the dev-only gating of
  `__NULLPOINT__`, F3 and Shift+F3 was verified by inspecting the bundle.

**Closure check (2026-12-23),** on the code as committed: typecheck clean, unit 492/492,
integration 225/225, build passes. The full browser suite's 161 of 162, above, was run on
this same code. `multiplayer-combat.spec.ts` and `map01.spec.ts` were run again: 23 of 24
passed. This time "the player can cross the map" passed, and "the east stairs can be
walked and sprinted up" ran into its 45 s limit. Alone, that test passed 2 of 3 times, and
3 of 3 with the limit raised for the run only; each run took 45 to 53 s. The player reaches the
deck; the software renderer is too slow for the limit. Both tests stay as they are, and
either can fail on this machine.

**Known, not Phase 5's:** `map01.spec.ts` "the player can cross the map" fails
on this machine at the Phase 4 commit too (3.0–3.9 m travelled against 5 m
required). *Corrected 2026-12-23:* this section used to blame a test that counts
frames on a slow renderer. That was never checked, and it is wrong. The jump
stops short against the 1 m block in its way: the movement defect under *Found,
not fixed*, above. In a replay of this route, 181 of 300 jumps did, at the
checkpoint and now alike. Depending on when it looks, the test then finds too low a
jump or too short a crossing. Whether it does depends on how many ticks came before the jump,
and so on the frame rate, which is why the test has passed at times. The test is
right and stays as it is.

---

## Phase 6 — World Foundation and Asset Pipeline 🔄 *(started 2026-12-23)*

Milestone 1 is complete and Milestone 2 built. The first slice of IRON VEIL is built and waits for review.

### What there is to build on

| Area | Today | What that means |
| ---- | ----- | --------------- |
| Map data | `shared/src/map`: `GameplayMap` holds bounds, spawns and solid `ArenaBox`es. MAP01 has 39 boxes and 4 spawns on 48 × 40 m; TRAINING has 36 boxes. | The server already needs nothing visual. Keep this. |
| Collision | Server and client build the same Rapier boxes from that one list, and prediction depends on the two being identical. | Collision stays authored boxes in shared code. No mesh colliders. |
| Drawing | `Arena` draws one mesh per box from the *same* list, in flat colours; `DecorBox` is visual only. | Models need a list of their own. This is the main structural change. |
| Lighting | One shadowed sun (2048², 52 m across), hemisphere and ambient; no environment map. | Metal looks wrong without an environment map. |
| Renderer | Draws at up to twice the screen's resolution, with `preserveDrawingBuffer` on for the tests. | Both cost frame time on a laptop. To be measured. |
| Pipeline | `tools/asset-pipeline` is empty. The character's 12 MB of PNGs ship as they are. | Built from scratch. |

### Decided (developer, 2026-12-23)

1. **This work is Phase 6.** Match Flow comes later, at a time to be decided. No other
   phase changes its number or scope.
2. **IRON VEIL is a new map. MAP01 stays unchanged**, for tests and regression. *One exception,
   approved the same day: its two route walls stand 10 cm further out (below).*
3. **The two movement defects are fixed first** (jumps cut short beside cover, runs that
   stop dead), as one focused movement task and nothing else.
4. **glTF-Transform is approved**, for development only. **`toktx` is not yet:** first its
   installation is documented and the texture memory it saves is measured.
5. **Starting design target:** industrial, about 70 × 55 m, subject to the grey-box
   playtest and to measured performance.
6. **Milestone 1 is accepted, and every performance budget stays as it is.** The two that
   MAP01 already strains are risks for Milestone 2, below.
7. **Milestone 2 puts first** Blender setup, Claude Code integration, the asset pipeline, the
   GLB/glTF workflow, the environment architecture and performance-conscious assets. **IRON VEIL
   is not built until the architecture and the pipeline have been reviewed and approved.**

### Milestones

The developer's six, set when the phase started (2026-12-23). They replace the M0–M6
of the plan; the work is the same. Each ends with the developer's review, and the next
waits for it.

| | Milestone | Done when |
| - | --------- | --------- |
| **1** | **Movement hardening and performance baseline** (was M0). The two movement fixes, test-first. A repeatable benchmark on MAP01, for one player and several. | Both defects have a failing test that now passes, and prediction parity still holds. The benchmark has been run on the developer's GTX 1650, and the budgets below are confirmed or changed by it |
| **2** | **World architecture and asset pipeline** (was M1 and M2). Shared data stays as it is; the client gets a list of placed models per map (`MapDressing`), instanced. The `toktx` report first: how it is installed, and measured texture memory with and without it, for the developer to decide. Then source → validate → optimise → runtime. | MAP01 and TRAINING look and play as before, every existing test passes unchanged, and a test proves that no visual model can create a collider. The same input gives the same output twice; each refusal (wrong scale or axis, over budget, uncredited) has a test |
| **3** | **Blender integration and GLB/glTF workflow** (from M2). | The character goes through the pipeline and looks the same |
| **4** | **Environment collision and rendering standards** (from M1 and M4). An F3 collision view; the materials and lighting of *Standards*, below. | The 5 cm rule of *Acceptance*, below, is a test |
| **5** | **IRON VEIL in grey boxes** (was M3). Layout, cover, routes, 8 or more spawns. Collision only. | Two-browser playtest accepted; every spawn is clear; every place meant to be reached is reached by a test walking there; prediction parity holds on it |
| **6** | **Progressive environment development and optimisation** (was M4 to M6). One finished corner of about 15 × 15 m first, then the kit and the whole map, then closure. | The developer accepts the look of the corner, and the budgets hold there on their laptop; then the checks below everywhere on the map; then full regression, playtest, documents. Only then is DEADLINE planned, then DUSTFALL, on the same kit rules |

*Since the developer's priorities of 2026-12-23, Milestone 2 also takes in the Blender setup and
the GLB/glTF workflow that the table lists under 3. What 3 keeps is its test: the character
goes through the pipeline and looks the same.*

### Milestone 1 — movement hardening and performance baseline ✅ *(accepted 2026-12-23)*

Branch `feat/phase6-world-foundation`, from `e461665`. Not committed.

#### The two movement defects ✅ fixed

Both were in the movement code the client and the server share, and so were both fixes.
No movement constant changed, and neither did the protocol.

**A jump beside a wall or cover was cut short.** `commitMovementResult` ends a jump when
Rapier returns less rise than was asked for, which is meant for ceilings. Sliding up a
wall, Rapier returns up to 0.46 mm less, and any shortfall over 0.01 mm counted. Now it
takes 1 mm (`CEILING_TOLERANCE`). A real ceiling still ends the jump at once.

**A run stopped dead.** Phase 5 blamed the 33 mm a tick that holds a player to the ground,
against the controller's 20 mm skin; older text blamed seams between floor boxes. Neither
was the cause: MAP01's floor is a single box, and a push of 2 mm still caught. A capsule at
rest sits exactly its skin above the floor, and there the contact normals Rapier computes
for a slightly downward move are unreliable. The capsule slid a few millimetres into the
floor each tick, and when a bad normal looked steeper than the 50° climb limit the floor
was taken for a wall and the whole move discarded. Most stops lasted a single tick, as a
hitch nobody had counted; the long ones were what players noticed.

A walking tick is now solved from 20 mm above where the capsule rests, with a 10 mm press,
and Rapier's own ground snap sets it down again (`moveOverGround` in
`shared/src/sim/characterMotor.ts`; `ARCHITECTURE.md` §4.5).

| Measured on the server's character | Before | After |
| - | - | - |
| Full-height jumps against 1 m cover, a wall, a corner (24 each, standing jump) | 16, 1, 0 | 24, 24, 24 |
| Stopped ticks with the way clear, 24 min on a 48 m floor | 1,699 | 0 |
| The same on MAP01 | 1,348 | 1 |
| Longest stop on MAP01, in another 20 min | 100 ticks | 2 ticks |
| Lowest the capsule sank, 48 m floor / MAP01 | 28 mm / 13 mm under the floor | 20 mm above / 1 mm under |
| Jump in the open: height, time in the air | 1.267 m, 38 ticks | 1.267 m, 38 ticks |
| Run and sprint off MAP01's deck: ticks in the air | 24, 21 | 24, 21 |
| Ground lost for a moment, 5,680 short runs from the same starts on MAP01 | 13 | 10 |
| Cost of one player's tick, mean | 26 µs | 21 µs |

What a player may notice:

- **A run covers its full distance.** It used to lose about 2 % to hitches on level
  ground, and more on the ramp: 1.25 s of running up it from the same start covers 5.85 m, not 5.08 m. Top speeds are unchanged.
- **The step limit is consistent.** It used to depend on the stride: 0.45 m was climbed on 31
  of 40 approaches and 0.49 m on 5. Now everything up to 0.46 m always is, and 0.49 m never.
  MAP01 has nothing between 0.3 m and 1 m to climb.

Tests, written first and seen to fail: `tests/integration/characterMovement.test.ts`, 23
cases, 15 of which failed on the old code. Running and sprinting on an open floor and on
MAP01, the floor's exact centre, jumps in four places and four ways, a real ceiling, walls
and corners, MAP01's ramp and stairs both ways, and the step limit. Every case drives the
server's character and the client's prediction together and requires the same state to the
bit on every tick. Five deliberate faults, one for each part of the fix, are all caught.

One existing test changed: `resume.test.ts` "keeps a dropped player…" had its resumed
player run on toward a cover box, with 1.06 m left where the test asks for more than 1 m.
Without the hitches the player gets 8 cm further first, and 0.98 m is left. It now runs back the
way it came. The 1 m is unchanged.

**What is left:**

- On MAP01, a sprint scraping along the ramp's or the stairs' side can still lose a tick
  or two.
- A walk pressed into the ramp's side can still ride up it 10 to 15 cm and drop off, as before.
- **A slit in MAP01 jams players, before the fix and after it.** Between the side of the east
  stairs (x = 15.5) and the north end of the route wall (x = 16.2) there is 0.70 m, and the
  capsule needs 0.72 m with its skin. Of 64 walks into it from either end 52 jammed, 51
  before. Nobody goes through a wall, the camera stays at least 0.26 m from every
  surface, and backing away with jumps freed all 32 tried within 0.8 s. But 4 of 32 who only
  held back were still held after 5 s (2 before). `tests/integration/map01Slit.test.ts` holds
  all of this. **Corrected since**: next section.
- The deck can still only be reached by jumping its railings.

#### The slit in MAP01 ✅ closed: both route walls 10 cm further out

The developer approved shortening both route walls by 2.4 m, provided that it opened no unintended
sightlines, took away no important cover and did not hurt the balance. **It does not meet that.**
It was tried in copies of the repository, beside another way: both walls at full length, moved
10 cm outward, with the blocks on top of them. **The developer chose the second, and it is in MAP01
now.** One constant holds it, `ROUTE_WALL_OUTSET` in `shared/src/map/map01.ts`; zero gives the
original map back. Nothing else moved: the other 35 boxes, the spawns and the walls' length are as they were.

| | Before | 2.4 m shorter | **10 cm outward (now)** |
| - | - | - | - |
| Gap beside the stairs / the ramp (a player needs 0.72 m) | 0.70 / 0.70 m | 1.18 / 1.27 m | 0.80 / 0.80 m |
| Walks jammed, east / west, of 48 each | 37 / 7 | 0 / 0 | 0 / 0 |
| Integration tests, the slit's two included | 259 of 261 | 261 of 261 | 261 of 261 |
| Pairs of places that see each other, of 538,841 before | | 24,046 new, none lost (+4.5 %) | 1,646 new, 520 lost (+0.2 %) |
| Share of the map that sees the most sheltered part of the east route (18, −1) | 18 % | **51 %** | 17 % |
| Places that see the spawn in each route | 214 | 243 | 212 |
| Spawns that see each other | none | none | none |

- Shortened, the walls let the arena and the deck fire into both side routes, and the longest new
  line is 50 m (the map's longest is 52 m). The routes are meant to be the longer, safer way
  round. They also gain an open way into the arena at their north end.
- Any shortening does most of this: ending the walls at z = 0 adds 3.7 %.
- Moved outward, the largest change anywhere is 5 points (40 % to 45 %), right at the entry end of the
  walls. Repeated on the real map with the grid shifted by half a metre: +0.4 % new, 0.2 % lost, and no spawn
  seen from more than one place more.
- Sight was tested on a 1 m grid of standing places, from 1.62 m to head and chest. It is geometry,
  not a playtest: the balance is the developer's to judge in play.
- Tests: the slit's two known failures pass and are ordinary tests now, with a new one for the width of
  both passages. The two camera tests that walk along this wall moved 10 cm with it, so that
  they still press against it.

#### Performance baseline ✅ measured on the GTX 1650, 2026-12-23

`npm run benchmark`. The procedure and the results are in [BENCHMARK.md](BENCHMARK.md).
The developer's run on the GTX 1650: 60 FPS at 1080p with 1, 2, 4 and 8 players, the display's
limit. With 8, the GPU took 1.8 ms a frame and the page's own code 5.5 ms. An earlier run on the
laptop's Intel Iris Xe (48.6 to 39.9 FPS) is kept apart.

Against the budgets below: GPU time and triangles have ample room. **The page's own code (p95
7.6 ms against 6) and draw calls (261 at most, against 300) are nearly spent before any
environment exists**, and the character textures take 860 MiB with 8 players against 150 MB,
because each player loads their own copy. MAP01 is a plain scene and nobody was shooting, so
this is not a forecast. **Decided at the review: the budgets stay as they are.**

#### Regression

- Typecheck clean. Unit 499/499. Integration 259/259, and two more known to fail, marked
  `todo`: the slit, above. Build passes, with no benchmark code and no development hooks in its
  JavaScript.
- **Full browser suite, one worker, on the finished code: 163 of 163, 35.4 min.** The run
  before it had 158 of 162. Each of its four failures was run five times on this code and on
  `e461665`, explained, and the test corrected: the camera test with the developer's approval, the
  other three for their review. The game's code is the same in both runs.

| Test | Before its correction: now / `e461665` | Since |
| ---- | -------------------------------------- | ----- |
| map01 "keeps its distance with a wall at the right shoulder" | 0 of 5 / 5 of 5 | **10 of 10** |
| map01 "the east stairs can be walked and sprinted up" | 3 of 5 / 4 of 5 | **10 of 10**, 17 to 29 s |
| map01 "targets can be engaged at short and long range" | 5 of 5 / 5 of 5 | **10 of 10** |
| camera-look "rotates continuously while walking, sprinting…" | 5 of 5 / 5 of 5 | Now two tests, **10 of 10** each, 16 to 22 s |

- **The camera test** walks 60 *frames* north beside the east route wall. On the software
  renderer that is up to 300 ticks, so it ran on into the slit, where the camera has always been
  cramped; before the fix the player usually stuck at the slit's mouth, and the test never saw
  it. It now judges the camera's distance on the stretch before the slit. The camera must still
  be more than 3 m back, and the player must now have walked more than 3 m, not 2. For the whole
  walk, slit included, the camera must stay clear of every surface. No camera or collision
  setting changed.
- **The stairs test** spent about 40 s of its 45 s limit drawing some 350 frames at about
  0.1 s each. The player is on the deck by frame 32 walking and 20 sprinting; the other
  200 or so were spent pushing against the railing. It now stops on reaching the deck. The height
  asked for, the 130 frames allowed and the time limit are the same.
- **The targets test** aims at the far target past one that slides across the lane, which
  covers it 10 % of the time on either version (640 frames each). It failed when it looked
  at that moment. It now allows up to 90 frames for the mover to pass; the target aimed at must
  still be the far one.
- **The rotation test** took 32 to 39 s of its 45 s limit alone, and ran past it once in the full
  run. It is split in two, running and sprinting, then crouched and airborne. Every check is
  kept; only an idle wait of 20 frames went.
- **`resume.test.ts`:** the resumed player still has to get more than 1 m away. Before the
  fix they had 1.06 m to a cover box, now 0.98 m; walking back they cover 2.40 m. In both
  cases the box stops them at the same place.

### Milestone 2 — world architecture and asset pipeline 🔄 *(started 2026-12-23)*

#### One set of character textures ✅

Every player used to load the model again, with seven images of their own. `CharacterLibrary` now
loads it once and makes each character from it: shared geometry and textures, but bones and
materials of their own, since each is posed alone and only the local player fades (`ARCHITECTURE.md` §4.6).

| With 8 players | Before | Now |
| - | - | - |
| Textures held | 75 | 24 |
| Character images on the card, by calculation | 859 MiB | 107 MiB |
| Textures each further player adds | 9 | 2: name tag, bone matrices |

- **A leak went with it.** A player who left freed their materials but never their textures, 107 MiB each
  time. Now everything goes, and a browser test counts it.
- Tests: `multiplayer.spec.ts` "players share one set of character textures, and leave nothing
  behind", seen to fail first (27 textures for three players; 6 allowed), and four in `sharedModel.test.ts`.
- **Still to be confirmed on the GTX 1650**, by repeating the benchmark. The 107 MiB left are within the
  budget of 150 MB. Since then 1024 textures have cut them to 27.5 MiB (below).

#### Blender ✅

- **Blender 5.2.6 LTS** in `D:\blender-5.2-lts`, the portable build from blender.org, its checksum and
  signature verified. Its settings stay in its own folder.
- The Blender 5.3 already in `D:\blender` was not touched.
- **Claude Code runs it without its window**: `npm run blender -- <script.py>`
  (`tools/blender/run.ts`). Factory settings every time, only a 5.2, and a failing script fails the
  command. No add-on and no MCP server.

- Checked with `tools/blender/check.py`: right sizes and axes in the GLB, the same bytes twice, a failing
  script and a Blender 5.3 both refused.

#### The second jump in mid-air, fixed ✅

The physics calls a character grounded when anything is close beneath the capsule. One rising past the edge of 1 m cover
was marked as standing for about four ticks, and a second press of jump then worked: 2.05 m instead of 1.39 m, about the
height of the medium cover. The new tests found the same on slopes of 35° and more and against a step.

- **The fix**: a character moving upwards is never on the ground, whatever the physics reports.
  One condition in `commitMovementResult` (`shared/src/sim/movement.ts`), run by server and client alike.
- **Failing test first**: 9 of the 17 new tests failed without it. `tests/integration/jumping.test.ts` presses jump on every
  tick in the open, beside cover of six heights, against walls, in a corner, at a step, on four slopes, under a ceiling
  and all over MAP01; and checks landing, and walking off an edge. On each tick the server's and the client's state must be
  identical.
- **Normal jumps are unchanged**: in the open, against a wall and at a step, every position of 180 jumps is the same as before, to
  the last digit. Beside cover, some differ by up to about 2 cm in height: a player passing the edge steers and brakes as
  in the air, no longer for a moment as if standing.
- No movement constant was changed. `map01.spec.ts` "the player can cross the map", which failed about half the time,
  passes 7 of 7, unchanged.

#### Profile, rifle and crate ✅

The [world and asset plan](docs/world-and-asset-plan.md) was approved with conditions on 2026-12-23 (its §8), and holds the
measurements.

- **Rifle**: 64 of 146 draw calls with 8 players. Merged into one mesh: 8 of 90, and it looks the same.
- **Pipeline**: `npm run assets` (`tools/asset-pipeline`), with glTF-Transform and Khronos's validator, both
  for development only. The game's build runs it and does not need Blender.
- **Crate**: from a Blender script to the training map, in place of `crate-tall`. No collision box changed.
- **Textures of those who stay**: a browser test now watches one player leave while two stay. No more than the leaver's own two
  textures are freed, and no image is uploaded again.
- **MAP01's walls**: with `ROUTE_WALL_OUTSET` at 0 the map is the original, exactly.

#### Character textures at 1024 ✅ *(accepted by the developer 2026-12-23)*

After the [KTX2 trial](docs/texture-compression.md), in which KTX2 failed the loading mark, the developer approved halving the five large
textures and keeping KTX2 out of the game.

- One shared set takes **27.5 MiB** on the GTX 1650, before 104.5; downloads **3.45 MiB**, before 11.8; loads in **105 ms**, before 238. All
  measured in the benchmark page, not in a match.
- `npm run assets` makes them; the originals are unchanged. Sharing and disposal code is unchanged, and its browser test passes.
- Checks: typecheck and build pass, the build from no built textures; unit 543/543; integration 291/291, run with
  nothing beside it.
- **Reproducible**: deleted and rebuilt twice, the five files and their manifest came back identical, byte for byte.

- **Full browser suite: 168 of 168** (2026-12-24, 38.4 min, no retries, with the correction below).
- The run before it: 166 of 167, 41.4 min. "Holds the weapon through rotation in every stance" ran past its 45 s limit by about
  1 s, on its last sweep; no check failed. It has taken 35 to 47 s in every full run on this machine, and the textures make no difference: 40.7 s on
  average with 1024 and 40.4 with 2048, four runs each. Like the rotation test in Milestone 1 it is now split in two, every check kept
  and the limit unchanged: 20 and 23 s. The whole camera file then passed, 19 of 19.
- "Is not inverted, and stays that way after full rotations" is the next closest to the limit: 37 to 43 s. Not changed.
- Logs, on this machine only: `tmp/integration-logs/` (`final-isolated.log`, `browser-full.log`, `camera-look-after.log`).

**The integration failures**

The first is explained and fixed. The second has a likely cause, not a proven one. Nothing points to the textures or the game.

- **"admits the local development client's origin": a race in the test, fixed.** A player whose client has gone is removed at the server's next
  wake-up, some 8 ms later, not with the socket. The test before fills the room; now and then the next client came first and was refused
  with reason 11, room full. It is older than Phase 6 (3 runs in 30 at `e461665`). With the server's timer slowed to 60 ms in a copy, the file
  failed 5 of 5 before the fix, here or at the same race one test earlier, and passes 5 of 5 after. The test now waits for the room to be empty. No
  assertion was loosened and the server is unchanged.
- **The 10 failures in one run: likely, not proven, that Windows ran out of temporary ports.** It has 16,384, and holds each for a while after its connection closes. This
  file opens hundreds of connections, and it was being repeated dozens of times beside the suite. Recreated: with some 16,600 held, 7 tests
  failed, all in this file, all `EADDRINUSE`. The names of the original 10 were not kept, so it cannot be shown that they were the same.
- **So: do not run `transport.test.ts` in a loop beside other tests.** A single run of the suite leaves some 560 ports held.

#### Checks, 2026-12-23

- Typecheck and build pass, the build from no built assets and without Blender. Unit 535/535, integration 291/291.
- Full browser suite: 165 of 166, 40.6 min. The failure was a mistake in a new test, "without its model the box is
  drawn as before": Vite had added a timestamp to the crate's address, so the test did not block it. Corrected, 3 of 3.
- **The full suite again, with that corrected: 166 of 166**, 40.2 min.
- `npm audit`: 0.

#### Next

**The architecture and the pipeline are accepted as built** (developer, 2026-12-23): the crate pipeline, texture sharing,
collision kept apart, export validation, and builds without Blender.

**The [texture compression trial](docs/texture-compression.md) is done** (2026-12-23, KTX-Software 4.4.2, benchmark page only). KTX2
fails one pass mark, loading: 603 ms against PNG's 245. PNG at half the size meets all four, and is now in the game. Posing the characters, the largest part of the script after three.js's own drawing, is
profiled ([report and proposal](docs/pose-performance.md), 2026-12-24): repeated matrix calculation is the cost, not the animation. The GTX 1650 benchmark was repeated and
approved as the baseline: with 8 players 59 % less graphics memory and 38 % fewer draw calls, from the shared textures, the 1024 textures and the merged rifle together.

**Proposed order.** Each step ends with something to look at.

1. **One shared set of character textures.** ✅ Above, and seen in the GTX 1650 benchmark.
2. **Where the script time goes**, with 8 players, and what a player's 17 draw calls are. ✅ Measured; the rifle is
   merged. Posing the characters is the largest part after three.js's own drawing, and is now 57 % cheaper.
3. **Environment architecture.** ✅ `MapDressing`: placed models in the client only, instanced,
   checked against the collision boxes in shared code.
4. **Blender and Claude Code.** ✅ Blender 5.2 LTS, supported until July 2028. Claude Code writes Python scripts, kept in
   the repository, and runs Blender without its window (`blender --background --python`). The same
   script gives the same model, it can be tested, and Blender is open only for as long as it runs.
   The alternative is a community MCP server that drives an open Blender: more direct, but it
   runs any Python it is sent without a sandbox, and needs Blender and the editor in memory together.
5. **The pipeline.** ✅ For models; textures come with the next step. Source → validate → optimise → runtime GLB, one asset at a time, with
   glTF-Transform. Refuses wrong scale or axis, anything over budget, anything uncredited.
6. **The `toktx` report**: written, with memory measured on the GTX 1650; the encoder's own trial is done, and KTX2 stays out for now.
   Khronos has replaced `toktx` with `ktx`.
7. **One test prop** ✅ through the whole chain, from script to game, on the training map. Then the
   review that IRON VEIL waits for.

**Posing made cheaper** (2026-12-24, both changes approved by the developer; [results](docs/pose-performance.md), §8). Foot grounding and the arm
solve no longer work out the same bone matrices again and again: 32 and 32 a character, from 202 and 352. With 8 players posing takes 0.59 ms a frame, from
1.39, and the page's p95 5.40 ms, from 6.30. Bones are identical to the last bit, for the living, the dying and the respawned, on both screens.
Unit 543/543, integration 305/305 (14 new), typecheck and build pass. Complete browser suite: 168 of 168 (38.8 min) on the second run; the first had one
failure, a round-trip reading over its limit, which 40 repeats with the old and new code did not bring back.

The developer accepted these results on 2026-12-24. Their own 8-player benchmark: 60 FPS, page's code 4.21 ms mean and 5.55 ms p95, from 4.87 and 6.30.

The developer then moved on to IRON VEIL, below. They have not reported on movement, weapon positioning, death and respawn separately.

### IRON VEIL, first slice 🔄 *(built 2026-12-24, waiting for the developer's review)*

**The order changed at the developer's request** (2026-12-24): a finished, playable slice of the industrial environment first, instead of
the whole map in grey boxes. It takes from Milestones 4, 5 and 6 what one slice needs. Three maps are planned on the same foundation: IRON VEIL, then
DEADLINE (urban) and DUSTFALL (desert outpost). The other two are not started. MAP01 is still the default.

**What there is to play**: 36 × 28 m, `?map=IRON_VEIL`. A yard with containers and cover, a raised dock with a ramp and steps, a
warehouse with a skylight and three open bays, an open container to walk through, six spawns. Chimney, silos and halls stand outside the walls as landmarks.

**What the next maps can use**: textured materials shared by name, a tint for each copy, finishes for floors and roofs, a painted sky that lights the
map, the Blender kit, 19 models, checks for textures in the pipeline, `--map` in the benchmark (`ARCHITECTURE.md` §8.5 and §9).

#### Checks, 2026-12-24

- Typecheck and production build pass. Unit 549/549, integration 356/356. `npm audit`: 0.
- Every model agrees with its boxes to 5 cm, and rounds stop where the model is seen. No box is left grey. Nothing without a
  box is within a player's reach.
- 12 routes are walked and sprinted, by client and server code together, identical to the bit. Nobody can climb out. No spawn is in sight of another.
- In the browser: the map loads whole and without errors; a player goes in through a door and is stopped by a wall and by a container; two
  players join one server, and the walls between them stop every round.
- Complete browser suite: **171 of 172**, 41.7 min. The failure, "sprint is faster than the default run" on TRAINING, was in the test and older than
  this work: it read the speed as soon as the state said SPRINT, which begins at 6.3 m/s, and wanted 6.5. It caught the one tick between, at 6.417 m/s, which
  is seven ticks of 0.917 from standing. It now waits for full speed, as its comment always said; no assertion was changed. Passes 5 of 5. The complete
  suite was not run again after this change to one test.

#### Measured

Automated, on the developer's GTX 1650, 8 players ([BENCHMARK.md](BENCHMARK.md) §4.4). It is not the developer's own run.

| | MAP01 | IRON VEIL | Budget |
| - | - | - | - |
| FPS: average / 1 % low | 60 / 60 | 60 / 60 | 60 |
| Page's own code, p95 | 5.3 to 5.5 ms | **6.8 to 7.0 ms** | 6 ms: **over** |
| GPU, mean | 2.8 to 2.9 ms | 4.6 ms | 12 ms |
| Draw calls, most | 153 | 187 | 300 |
| Triangles, mean | 231,000 | 296,000 | 900,000 |
| Map textures, by calculation | 0 | 84 MB | 250 MB |
| Map download | | 16 MiB: 15.4 of textures, 0.9 of models | 25 MB |
| Collision boxes | 39 | 82 | 250 |
| Server tick, mean of 3 runs | 0.431 ms | 0.433 ms | within 10 % |

Levels of detail were not made: at a third of the triangle budget they would save nothing that is short.

#### Known problems

- **The page's own code is over its budget**, and the slice is about a quarter of the planned map. No frame was late. The extra time is three.js submitting more
  draw calls. This has to be settled before the map grows. (Since settled without firing: below.)
- **A software renderer draws this map eight times slower than MAP01** (0.88 s a frame against 0.10 s at 1280 × 720); half of that is the sky's reflections. It
  matters for the browser tests only, which therefore use a small page and let both players join together.
- **Not judged yet:** whether players stand out well enough, in the warehouse's shade above all. The rule is 40 m; the slice's longest line is shorter.
- No fighting was measured, as on MAP01. (Since measured: below.)

### IRON VEIL after the developer's first review, 2026-12-24

They called the slice a solid visual foundation, too small for eight, and asked for a much larger, interconnected map, sparks on metal, and bullet marks that last and
are not square. In order:

1. **Performance of the slice.** ✅ Without firing. The scenery is merged by material and zone; characters out of view are not drawn, have a shadow material of
   their own and no separate shadow for eyes and eyebrows; shaders and textures are prepared while loading, which ends a stall of about a quarter of a second in play. p95
   5.3 to 5.9 ms, from 7.3 to 7.5; draw calls 81 from 150 ([BENCHMARK.md](BENCHMARK.md) §4.5). **With everyone firing it is over the budget**, 6.6 to 9.6 ms.
2. **Impact effects.** ✅ Sparks and a flash on metal, chips and dust on concrete, splinters on wood; irregular round marks on the visible surface, for 45 s, 512 at
   most. They apply to every map; MAP01's flat surfaces count as concrete. **Not yet seen by the developer in play.**
3. **The larger map.** ⏸ Proposed in [docs/iron-veil-expansion.md](docs/iron-veil-expansion.md). Not to be built until they approve it.

Known then, since put right (below): a shooter's own marks were predicted, and could be left on the wall behind a player they hit.

Checks on the final code: typecheck, production build, unit 563/563, integration 371/371. **Complete browser suite, first complete run: 168 passed, 4 failed, 1 did not run**, 1.1 h
against about 36 min on 2026-12-23. **Second complete run, same code, the same day: 173 of 173, 40.6 min, no retries**, one worker. The machine's processor was 88 % busy on
average, tests included, with 364 MB of memory free at the least. One green run is not yet stability.

Of the first run:

- Two camera tests ("survives rapid direction reversal", "is not inverted, and stays that way after full rotations") and "shows the hit marker on a damaging hit" ran
  out of their 45 s. In "a wall between them stops every shot" a player walked 2.4 m too far before any shot, which fits a key released late. The test after it was skipped.
- All five passed twice afterwards on the same code, with the machine quiet. The hit marker test took 11 to 12 s, against 84 s in the complete run.
- Three of the four were also run on the last commit, in turns with today's code: 21.0 and 22.7 s against 29.2 and 22.3; 36.3 and 38.3 against 42.2 and 39.7;
  10.5 and 12.6 against 11.9 and 11.1. The wall test could not be compared: the server refused the old copy's port.
- So today's code does not explain the failures. Other load on the machine is the likely cause, not a proven one: it was not recorded during the run.
- Corrected the same day: today's code does **not** load 2 s slower. To a finished picture on TRAINING it takes 2.66 s on average, as the last commit does; preparing
  shaders costs about 0.4 s of that. The camera test is slow because it draws some 340 frames at 1280 × 720, at 80 to 89 ms each on the software renderer.

**Developer's decision, 2026-12-24.** The expansion plan is approved as a design direction. The larger map is **not** to be built until: page code with 8 players firing is
below 6 ms at p95, or repeated evidence shows a limitation of the benchmark; the full browser suite is stable; bullet marks come from the server's confirmed result; and
neither IRON VEIL nor MAP01 has regressed. Substantial fixes are to be proposed before they are made. Measurements: [BENCHMARK.md](BENCHMARK.md) §4.6.

**Work on those conditions, 2026-12-24.** Waits for the developer's review.

| Condition | State |
| - | - |
| Firing p95 below 6 ms | ❌ **Not reliably.** 5.85, 6.37 and 6.00 ms in three valid runs; a fourth was not valid ([BENCHMARK.md](BENCHMARK.md) §4.7) |
| Stable browser suite | ❌ **Not yet.** 173/173, then 174/174, then with the bullet-mark change **170 passed, 3 failed, 1 not run** (45 min, no retries, one worker). The three files run again: 30/30 |
| Marks from the server's result | ✅ Every mark, the shooter's own included, lies where the server says the round struck |
| No regressions | ✅ In every automated check. Not yet played by the developer |

- **Other players' shots:** the drawn surface is found through an index of each model's triangles; the muzzle without updating the whole body; tracers in one draw,
  muzzle flashes in two. Old and new were drawn side by side and compared: no pixel differs in 18 views. Bones are the same to the last bit.
- **Benchmark:** `--shooting` now has all eight firing, not in step, checks its count of shots against the server's, and refuses to run past the ammunition.
- **Browser tests:** `camera-look` and `locomotion` run at 640 × 360, assertions and time limits untouched. Seven deliberate defects were tried: six caught, and one,
  a drawn body moved off its collision, missed at 1280 × 720 as well. No browser test in those two files looks for that.
- **Bullet marks:** the server sends a shooter their own `SHOT` too, by the developer's approval **as an exception that stays on version 5** (`NETWORK_PROTOCOL.md` §5.7).
  Flash, tracer and sparks come at once; the mark comes with the server's word, where it says. Rejected shots and player hits leave none, and a shot from a corrected position
  is marked where it really went. Tried in browsers with the client and the server of `e461665`, both ways round. A new page on an old server lacks its own marks, nothing else.
- **Drawing the scene was profiled, 2026-12-24; nothing of it is changed.** Proposed: skip characters' bones when drawing, and join the scenery into fewer meshes. In trial builds firing p95
  fell from 6.05 to 5.58 ms, all ten runs below 6. Waits for the developer's review: [docs/scene-rendering-performance.md](docs/scene-rendering-performance.md).
- **The three failures of 2026-12-24's last full run:**
  - *IRON VEIL loading, and MAP01's frame rate:* the development server reloaded the page during the test, in IRON VEIL's case several times. No source file changed. **What set it off is not known:**
    a listener on that server heard no reload during the 15 minutes of the second run.
  - *A frozen page coming back:* **a real fault, there since Phase 4, not mended.** A resume token is spent when the server accepts it. If the welcome then does not reach the client in time,
    the client has only the spent one, and joins as a new player: health, ammunition and place are lost. Shown directly on `ResumeTokens`. The mend is the developer's to approve.
  - The test not run was the one for confirmed bullet marks, skipped because the one before it failed. It passed in the second run.
- Checks after the bullet-mark change: typecheck, build, unit 579/579, integration 374/374, `npm audit` 0. Eight unit tests went with the client's own guess at the server's result,
  which the server's message replaces; six new ones cover the marks.

### Acceptance

- Anything that looks like cover stops a round, and nothing invisible does. A
  test compares each solid-looking model with its boxes, to within 5 cm.
- The server loads no visual data, and its tick time on IRON VEIL is within 10 %
  of MAP01's.
- Players stand out from the background at 40 m, in light and in shade.
- Every third-party asset is credited before it is committed. CC0 preferred.
- 60 fps on your GTX 1650 at 1080p, on the benchmark's path with 8 players
  fighting; no single frame over 33 ms after loading.

### Standards

| | |
| - | - |
| Scale | 1 unit = 1 m. Modules on a 2 m grid (1 m for trim), 3 m storeys, pivot at a floor corner |
| Cover | 1.0 m to crouch behind, 2.0 m to stand behind, 3.2 m full. Steps of 0.2 m, gaps of at least 1.2 m |
| Materials | Metal/roughness; a shared set of tiling textures and trim sheets; 512 pixels a metre; at most 20 materials a map |
| Light | One sun with shadows, an environment map, baked shading in the textures; at most 4 small lights without shadows |

### Budgets

Confirmed unchanged by the developer after Milestone 1, whose benchmark measured them on MAP01
only (`BENCHMARK.md` §5).

| Per frame, worst view | Budget |
| --------------------- | ------ |
| Frame time | 16.6 ms, of which 12 on the GPU and 6 in script |
| Draw calls, shadows included | 300: 150 for the world, 100 for shadows, 50 for players and effects |
| Triangles, shadows included | 900,000: 400,000 for the world, 230,000 for 8 players (14,300 each, drawn twice), the rest shadows |
| Texture memory | 400 MB: 250 for the map, 150 for characters and weapons |
| Collision boxes | 250 a map |
| Download, compressed | 25 MB a map, 40 MB for the first visit |

### Risks

- **Milestone 2: the game's own code is over its budget.** p95 7.6 ms against 6 with 8 players on
  the GTX 1650, before there is an environment and without shooting. Each extra player costs about
  0.44 ms. The mean, 5.5 ms, is still inside.
- **Milestone 2: character textures were far over theirs**, about 860 MiB with 8 players against
  150 MB. Shared since: 107 MiB by calculation, to be confirmed on the GTX 1650.
- **Finding the art.** Free industrial kits differ in style and scale. Milestone 6 finds
  that out on one corner, before a whole map depends on it.
- **Box-only collision.** Pipes and round tanks can only be approximated. Those a
  player can hide behind have to be boxy enough for the 5 cm rule.
- **A larger floor.** Rapier's contacts are less exact on a larger box. The movement
  fix was measured on floors up to 400 m: no stops, and at worst 2 mm into the floor.

---

## Match Flow ⛔ *(to be scheduled)*

This was Phase 6 until 2026-12-23. Where older text says "Phase 6" about game modes,
scoring, spawns or respawn rules, it means this section.

**Goal:** A match with a beginning, a score and an end.

**Blocked on:** **Q2** (game mode), **Q3** (length and win condition),
**Q8** (respawn rules), **Q14** (how players find a match).

**Scope**

- Message `0x88` defined and specified (version bump).
- Match state machine: warmup → active → ended → reset.
- Spawn point selection with enemy-proximity avoidance.
- Scoring, scoreboard UI, end-of-match summary.
- Room joining per Q14.

**Exit criteria**

- [ ] A full match runs start to finish and resets cleanly for another.
- [ ] Spawns never place a player inside geometry or in front of an enemy.
- [ ] Score is server-authoritative and consistent across all clients.
- [ ] Players joining mid-match are handled correctly.
- [ ] Match lifecycle is covered by a two-browser E2E test.

---

## Phase 7 — Firebase Identity & Persistence ⛔

**Goal:** Real identity and stats that survive a page reload.

**Blocked on:** **Q15** (which Firebase products), **Q16** (sign-in methods),
**Q17** (progression or display-only stats).

**Scope**

- Firebase Auth in the client; ID token sent in `C_HELLO`.
- **Firebase Admin SDK token verification on the server** — this replaces the
  Phase 3 development auth mode, which is removed as a valid path.
- Firestore profile and lifetime stats; batched, asynchronous, off-tick writes.
- Firestore security rules committed and reviewed.
- Display names sourced from the verified token only.

**Exit criteria**

- [ ] An unverified or expired token is refused with `REASON_AUTH_FAILED`.
- [ ] The development auth mode no longer admits a connection in production mode — tested.
- [ ] Stats persist across sessions and are written only by the server.
- [ ] No Firebase call occurs on the tick path — verified by inspection and by a profiling run.
- [ ] No Admin credential appears in the client bundle — verified by grepping the built output.
- [ ] Security rules deny all client writes to stat documents.

---

## Phase 8 — Assets & Content ⛔

**Goal:** The game stops looking like grey boxes.

**Blocked on:** **Q10** (art direction), **Q11** (map count and size),
**Q19** (third-party assets or self-made).

**Scope**

- `tools/asset-pipeline`: validate → optimise → pack, source to GLB/KTX2.
- Character model, rig and animation set (idle, walk, run, jump, aim, fire).
- Weapon models per the Q4 roster.
- Playable map(s) with authored collision separate from render geometry.
- Every third-party asset entered in `ASSET_CREDITS.md` **before** commit.

**Proposed direction — not decided** (recorded 2026-12-21 with the Phase 5
plan; Q10 and Q11 stay open until the developer answers them). Realistic
modern, starting with an **industrial** first map: MAP01 "Substation" evolved
into a decommissioned electrical substation and rail yard in late-afternoon
light — weathered concrete, galvanised steel, rust, safety markings,
transformer yards, containers. The layout, its 25 m centre lane and its cover
heights (1.0, 2.0, 3.2 m) are kept, because the parity, spawn and browser tests
assert them. Collision stays authored `ArenaBox` proxies in shared code;
**anything that looks like cover is cover, and nothing that is not may look
like it**. Later themes, in order: coastal military, modern urban, forest.
Tooling that would need approval: a KTX2 encoder and a glTF optimiser, as
development tools only.

**Character replacement: assessment and requirements** (2026-12-23, asked for by
the developer after the first two-browser playtest; a proposal, *not started*,
and Q10 still decides the look).

*Can the present skeleton carry proper animation?* Yes. Its 65 joints include
three spine joints, a neck, shoulder blades, three-joint fingers and toes, with
Unreal-style names, and its author lists it as compatible with his CC0 animation
library (not tried here). It is short of three things: forearm twist joints, clips
of its own, and arm length. Shoulder to wrist is 0.495 m, against about 0.6 m for a
person of 1.8 m. The bodybuilder look, and everyone looking alike, come from the
mesh and its single set of textures, not from the skeleton.

*The model:*

| Needs | Why |
| ----- | --- |
| A licence that allows use in the game **and** committing the source file; CC0 preferred | `CLAUDE.md` §8, Q19. This repository holds the sources, and some licences allow a built game but not passing on the raw files (Mixamo's, by Adobe's own forum) |
| GLB, front on +Z, 1.8 m tall, bound in a T- or A-pose | Loads without special cases |
| Pelvis, three spine joints, neck, head, shoulder blades, arms, three-joint fingers, legs, feet, toes | What the pose code and the clips drive |
| Forearm twist joints, and about 0.6 m from shoulder to wrist | What the present skeleton is short of |
| Head and trunk that fit the hit volumes: head 0.13 m in radius with its centre 1.64 m up, body 0.28 m in radius up to 1.58 m, standing | The volumes are gameplay (A-16). A helmet or backpack that sticks out of them can be seen but not hit. `hitbox.spec.ts` measures it; the posture is then fitted to the volumes |
| Opaque or alpha-tested materials | The character fades beside walls by dithering, which skips blended ones |
| A way to tell players apart: several outfits, or a tint mask | Everyone looks the same today. Team colours wait for Q2 |
| Triangles and textures within a budget to be set with Q21 | Today: 14,300 triangles, and 12 MB of PNG textures, ten times the script's download |

*The animation set*, all in place, since the simulation moves the player:

| Group | Clips |
| ----- | ----- |
| Moving without aiming (the body turns into the run) | idle; walk 2.0 m/s, run 5.2 m/s, sprint 8.0 m/s with start and stop; crouched idle and walk 1.7 m/s, enter and exit |
| Moving while aiming (the player strafes) | 8 directions, standing up to 2.9 m/s and crouched up to 0.9 m/s |
| In the air, on the spot | jump start, loop and land; 90° turns left and right |
| Rifle, upper body only | carry, aim up, level and down, sprint carry, fire, a 2.1 s reload |
| Reactions | hits from each side, laid over the rest; death by a body shot and by a headshot |

*Where it could come from* (looked up 2026-12-23):

- Quaternius's [Universal Animation Library](https://quaternius.com/packs/universalanimationlibrary.html)
  is CC0, with a free part and all 120+ clips from $9.99, and has an export
  without root motion. Its viewer lists 8-way walks, jogs and crouches, sprint and
  crouch transitions, jumps, 90° turns, hit reactions and two deaths. **Its gun
  clips are for a pistol only.** The rifle hold therefore stays procedural, as it is
  now, or is authored.
- These clips could be tried on the *present* character before any model is
  chosen.
- No CC0, rigged, tactical soldier turned up in a first search. The rigged ones
  found are paid, under licences that need reading one by one.

**Exit criteria**

- [ ] The pipeline runs from `assets/source/` to `assets/build/` reproducibly.
- [ ] The pipeline rejects assets with wrong scale, wrong forward axis or over-budget geometry.
- [ ] No built asset is committed; `assets/build/` is ignored.
- [ ] Character animation blends correctly with networked movement state.
- [ ] `ASSET_CREDITS.md` has an entry for every third-party asset, with license and date.
- [ ] Frame budget still met with real content loaded.

---

## Phase 9 — Polish ⛔

**Goal:** Game feel, audio, UI, performance.

**Blocked on:** **Q18** (audio scope and budget), **Q21** (performance target
and reference hardware).

**Scope**

- Web Audio: weapon, footstep, impact, UI sounds; positional audio.
- HUD, menus, settings (sensitivity, keybindings, quality).
- Game feel: hit-stop, screen shake, recoil, camera kick.
- Performance pass against a measured frame budget.

**HUD direction** (proposed 2026-12-21; the full redesign is this phase's).
Phase 5 builds only the new combat elements — health, damage direction, hit
and kill confirmation, the death countdown — in this style, so that Phase 9
restyles the rest to match rather than starting over: CSS custom properties
(foreground `#E8EEF2`, dim `#8A99A6`, accent `#4FD1C5`, warning `#F2B544`,
danger `#FF5D5D`, panels `rgba(10,14,18,.55)`), spacing in 4/8/12/16/24 px
with 24 px safe margins, a condensed sans with tabular numerals for counters,
short ease-out pops and ~1 s fades, `prefers-reduced-motion` respected. The F3
debug HUD and F4 netgraph keep their monospace style.

**Exit criteria**

- [ ] Settings persist and apply without a reload.
- [ ] Keybindings are rebindable and stored as data.
- [ ] A documented frame budget exists and is met on the target machine.
- [ ] No unbounded allocation in the frame loop — verified with a heap profile over a 10-minute session.
- [ ] Audio never blocks the main thread.

---

## Phase 10 — Hardening & Deployment ⛔

**Goal:** Friends can actually play it.

**Blocked on:** **Q13** (hosting target), **Q20** (browser support matrix).

**Scope**

- Full Playwright suite: join, play, shoot, score, disconnect, reconnect.
- Soak test at target player count.
- Deployment for client (static) and server (persistent process, per Q13).
- TLS, `wss://`, environment configuration, structured logging.

**Exit criteria**

- [ ] The full E2E suite passes against a production-mode build.
- [ ] A soak test at target player count runs without a memory or handle leak.
- [ ] Server survives abrupt client disconnects, reconnect storms and malformed traffic.
- [ ] The client bundle contains no debug hooks, no dev auth path and no secrets.
- [ ] Deployment is documented and reproducible from a clean checkout.
- [ ] The developer and at least one friend play a complete match remotely.

---

## Blocking summary

Questions are defined in `PROJECT.md` §6. Nothing below may be assumed.

| Phase | Blocked by |
| ----- | ---------- |
| 1 | ✅ complete — Q9, Q12 and Q19 were answered by the Phase 1 brief |
| 2 | ✅ complete |
| 3 | ✅ complete — Q13 answered (local only) on 2026-12-19 |
| 4 | ✅ complete — Q1 answered (8 players) on 2026-12-19; accepted 2026-12-21. Q24 (should players block each other?) raised, blocks nothing |
| 5 | ✅ complete — Q4–Q7 answered 2026-12-21; accepted 2026-12-23 |
| 6 | The developer's review of the texture compression report |
| Match Flow | Q2, Q3, Q8, Q14 |
| 7 | Q15, Q16, Q17 |
| 8 | Q10, Q11, Q19 |
| 9 | Q18, Q21 |
| 10 | Q13 (remote hosting target), Q20 |

---

## Decision log

Architectural decisions that shaped the plan. Detailed records go in `docs/adr/`.

| Date | Decision | Rationale |
| ---- | -------- | --------- |
| 2026-08-10 | Monorepo with a shared package | Client and server must run identical simulation and protocol code. |
| 2026-08-10 | Binary protocol, not JSON | Bandwidth and parse cost at 20 Hz × N players. |
| 2026-08-10 | WebSocket/TCP accepted despite head-of-line blocking | WebTransport/WebRTC cost outweighs the benefit for a hobby project. |
| 2026-08-10 | Kinematic character controller, not a dynamic body | Shooter movement needs authored feel, not emergent physics. |
| 2026-08-10 | Remote players interpolated, never predicted | Simpler and adequate; smoothness over freshness. |
| 2026-08-10 | Firebase excluded from the realtime loop | Latency and cost; WebSockets own gameplay traffic. |
| 2026-08-10 | Auth verification deferred to Phase 7 behind a gated dev mode | Transport can be built and tested before identity exists. |
| 2026-08-10 | Phase 1 redefined to include the playable prototype; Phase 2 retired | Developer's call. Phases 3–10 keep their numbers so cross-references stay valid. |
| 2026-08-10 | `shared` consumed via path alias rather than a built package | Removes a build step and keeps HMR across the package boundary. The one-way import rule is unaffected. |
| 2026-08-10 | Collision does not write back into horizontal velocity | Doing so starves the character controller's step-up logic, making stairs unclimbable. `measuredSpeed` carries the real speed to animation and the HUD instead. |
| 2026-08-10 | Stair treads sized to exceed the capsule diameter | A 0.55 m tread under a 0.68 m capsule cannot be stood on, and Rapier correctly refuses to autostep onto it. |
| 2026-08-10 | Weapon rules live in `shared/combat`, orchestration in the client | Phase 4 moves damage behind server authority; the rules must move without being rewritten. |
| 2026-08-10 | Camera orientation set from yaw/pitch, not `lookAt(pivot)` | With a shoulder offset, looking at the pivot makes the view direction depend on boom length, so aiming rotated the crosshair off target. |
| 2026-08-10 | Weapon mounts on the chest joint, not the hand | Hand mounting inherits the arm chain's rotation and needs a counter-transform that breaks whenever an arm angle changes. |
| 2026-08-10 | Recoil is a decaying view offset, not a write to the player's pitch | A burst climbs and settles by itself; writing it into pitch would permanently re-aim the player every burst. |
| 2026-08-10 | Arms are solved by IK onto grips on the weapon, not posed by hand | Placing the weapon first and solving the hands onto it makes the grip correct by construction; the reverse order can only ever be approximated by tuning. |
| 2026-08-10 | The legs turn on a deadzone, not toward the camera every frame | Rotating the whole character with the camera is what makes a third-person prototype feel like a turret. |
| 2026-08-10 | Character bones reached through a semantic map, never by name | Swapping the asset must not touch gameplay code, and a rig missing a required joint should fail loudly rather than pose a guessed one. |
| 2026-08-10 | The model's forward correction lives on a root group, not on bones | Rotating bones to face the character forward corrupts every pose written afterwards and cannot be undone when the asset is replaced. |
| 2026-08-10 | The character asset is used unmodified; adaptation happens at load | Keeps the CC0 source verifiable against its origin and keeps the adaptation reviewable as code. |
| 2026-08-10 | Elbow poles expressed in character space, not chest-local space | A pole written against a bone's own axes silently flips the elbow when an asset with a different forward axis is loaded. |
| 2026-08-10 | Locomotion authored in character space and retargeted per rig | A clip written as joint angles is welded to one skeleton's bind pose and axis conventions; the same numbers pose two rigs differently. |
| 2026-08-10 | Feet grounded by measurement, not by retuning clips per character | Joint angles do not know how long a character's legs are, and the alternative is redoing every clip for every future asset. |
| 2026-08-10 | Bot decisions in `shared/sim`, bot body in the client | Keeps the state machine unit-testable without a browser, and puts it where a server-side bot would run unchanged. |
| 2026-08-10 | Bot reuses the player's movement and damage code rather than its own | One set of combat rules; a bot with its own movement would drift out of agreement with the player's. |
| 2026-08-11 | Camera yaw accumulates unbounded; only gameplay consumers see a wrapped angle | Normalising is invisible in a still frame but puts a 2π step in the value, which any future interpolation of it would turn into a snap. |
| 2026-12-19 | `jolt-physics` uninstalled; Rapier remains the only physics engine | It was installed without approval, imported nowhere, and duplicated Rapier's role (`CLAUDE.md` §4). |
| 2026-12-19 | Roadmap Phases 1–10 are the only phase numbers; sessions subdivide a phase (Q23) | Two numbering schemes had made every phase reference ambiguous. |
| 2026-12-19 | `master` is the canonical branch (Q22) | It is the only branch and the remote's default; the rule was corrected, not the repository. |
| 2026-12-19 | The server reads one injected monotonic clock; `Date.now()` is not used | Wall-clock time can jump or run backwards; an injected clock makes timeouts, rate limits and the tick loop testable as logic. |
| 2026-12-19 | Tick accumulator counts ms·Hz, not milliseconds | 1000/60 ms is inexact in binary; scaling by the rate keeps step boundaries exact. |
| 2026-12-19 | §6 checks split into a header-only preflight and the full decode | The documented order interleaves per-connection checks between stateless ones; one decode call cannot honour it. |
| 2026-12-19 | Transport payload cap of 8 × `MAX_FRAME_BYTES`; above it, `ws` closes with 1009 | Bounds per-frame memory before parsing, while keeping the documented 4006 path for ordinary oversize frames. |
| 2026-12-19 | Health served by `node:http` on the game port | One port, no new dependency, and §7 already permits JSON for out-of-band diagnostics. |
| 2026-12-19 | Real-time tick-rate soak kept out of the regular suites | `CLAUDE.md` §9 bars wall-clock dependence in tests; the property is also proven as logic with an injected clock. |
| 2026-12-19 | Room limit 8 (Q1), checked after authentication, backstopped in `Room` | A capacity check before authentication would tell an anonymous client whether the room is full. |
| 2026-12-19 | Encoders throw on unrepresentable values; decoders still never throw | A sender bug should fail loudly at its source; silent wrapping produced well-formed-looking wrong frames. |
| 2026-12-19 | Loopback bind, opt-in dev auth, `Origin` allowlist at the upgrade | Every relaxation of the security boundary is now an explicit setting rather than a default. |
| 2026-12-19 | No per-IP connection cap | Local test clients all share 127.0.0.1; on a loopback-only server the global cap bounds the same resource. Revisit with remote hosting in Phase 10. |
| 2026-12-19 | A tick exception fails safe rather than ending the process | The world may be half-stepped, so it is not stepped again; the failure stays visible through `/health`. |
| 2026-12-19 | Out-of-order input disconnects; overlapping redundant input does not | Makes §4.2 agree with §6.2 while keeping the redundancy §4.2 is designed around. |
| 2026-12-19 | Vite 8.2.1 → 8.4.4 (SEC-9); no other dependency changed | Developer-approved. The only fix for the advisories; Vite is dev tooling. |
| 2026-12-19 | Per-IP connection limits deferred to Phase 10 | Developer's decision: the server listens on loopback by default. |
| 2026-12-19 | One controller configuration (`CHARACTER_CONTROLLER`), applied by a shared function on both sides | Prediction is only as good as the two controllers' agreement; written twice, they could drift. |
| 2026-12-19 | Movement worlds are indexed once at build and never stepped again; capsules are only synced | Rapier's character controller depends on everything in its broad phase, and only the static map can be identical on client and server. Buys bit-exact prediction; costs player-vs-player collision (Assumption A-1, Q24). |
| 2026-12-19 | Position and velocity rounded to `f32` inside every simulation tick | The wire carries `f32`; rounding inside the tick too makes an adopted snapshot exactly the server's state, where a 1e-7 m difference had grown into whole-tick corrections. |
| 2026-12-19 | New players are landed at join and held until their first command; starved players are held, not idled, for 15 ticks | The server's state at an acknowledged command must be the one the client predicted; idle ticks are not a fixed point. |
| 2026-12-19 | Protocol v2: `S_WELCOME.mapId`, `Walk` button bit, `Aim` acted on by movement | The client must build the server's map; walk and aim already existed in single-player movement and needed to reach the server. |
| 2026-12-19 | Position quantisation not adopted | Measured: ≈ 5 KiB/s per client in a full room. Nothing to save it for, and `f32` keeps snapshots exact. |
| 2026-12-19 | Player names sanitised on both sides and rendered only as text (SEC-8) | A name is text another player typed; the client must not depend on the server's goodwill. |
