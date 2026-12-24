# PROJECT.md — NULLPOINT

> **Status:** In development. A playable single-player third-person combat
> prototype exists, and the authoritative server core — Phase 3, Server Core &
> Transport — was formally completed on 2026-12-19. Phase 4, Networked
> Movement, was formally accepted on 2026-12-21: browsers join the server,
> predict their own movement and see each other move. Phase 5, Combat, was
> formally accepted on 2026-12-23: the server decides every hit, death and
> respawn. See `PROJECT_STATUS.md`.
> Design decisions marked **OPEN** are undecided and must not be assumed.

---

## 1. What NULLPOINT is

NULLPOINT is a **browser-based, third-person, multiplayer shooter**.

It runs in a desktop browser with no install and no plugin. Players load a URL,
join a session, and control a character from an over-the-shoulder third-person
camera. The game is authoritative-server multiplayer: a Node.js process owns the
simulation and clients render it.

It is built for **personal entertainment** — a project made to be enjoyed and to
be interesting to build. It is not a commercial product and has no revenue,
marketing, or launch goal.

---

## 2. Confirmed requirements

These come directly from the developer and are not open to reinterpretation.

| # | Requirement |
| - | ----------- |
| R1 | Third-person perspective |
| R2 | Multiplayer |
| R3 | Runs in the browser, no install |
| R4 | Shooter |
| R5 | Built for personal entertainment |
| R6 | TypeScript throughout |
| R7 | Three.js for rendering |
| R8 | Rapier for physics |
| R9 | Node.js game server |
| R10 | WebSockets for realtime transport |
| R11 | Firebase for identity and persistence |
| R12 | GLB/glTF for 3D assets |
| R13 | Playwright for end-to-end testing |
| R14 | Git for version control |

Everything not in this table is either derived in `ARCHITECTURE.md` as a
technical consequence, or is **OPEN** and listed in §6.

---

## 3. Design pillars

Pillars are the tie-breakers when two designs are both defensible.

1. **Readable combat.** A player must always be able to tell what killed them
   and why. Clarity beats spectacle.
2. **It feels good before it looks good.** Movement, camera and shooting feel are
   tuned before any art passes.
3. **Server truth, client comfort.** The server decides. The client hides latency
   well enough that the decision feels immediate.
4. **Instant to enter.** From URL to in-game in seconds. No launcher, no lobby
   ceremony, no mandatory account creation.
5. **Small and finishable.** A narrow game that is complete beats a broad game
   that is perpetually half-built.

---

## 4. Scope

### In scope

- Third-person character control: move, look, sprint, jump, crouch, aim.
- Over-the-shoulder camera with aim-down-sights framing and collision handling.
- Hitscan weapons — one assault rifle for now (Q4, Q5, answered in §6).
- Server-authoritative shooting with lag compensation.
- Health, damage, death and respawn.
- Multiple players in a shared match on a shared map.
- Firebase identity, player profile, and persistent lifetime statistics.
- A small number of hand-built maps.
- Desktop browser support.

### Explicitly out of scope

Listed so they are never quietly added:

- Mobile and touch controls.
- Console or native builds.
- Voice chat.
- Monetisation, cosmetics economy, battle pass, loot boxes.
- Ranked matchmaking, ELO, leaderboards beyond personal stats.
- Anti-cheat beyond ordinary server authority and input validation.
- Destructible or player-built environments.
- Vehicles.
- Large player counts (battle-royale scale).
- Localisation.
- User-generated content.

### Non-goals

- **Not** a competitive esport. No frame-perfect netcode guarantees.
- **Not** infinitely scalable. A handful of concurrent matches is success.
- **Not** a game engine. Nothing is generalised for reuse in other projects.

---

## 5. Target experience

- **Platform:** desktop browser, mouse and keyboard. *(Follows from R3 and the
  exclusion of mobile in §4.)*
- **Required capabilities:** WebGL2 and WebAssembly. *(Technical consequence of
  R7 and R8 — Three.js and Rapier need them. Not a preference.)*

The following two are **ASSUMPTIONS, not confirmed requirements.** They are
written down here so they are visible and can be corrected, per `CLAUDE.md` §3.

- **ASSUMPTION — browser support:** current Chromium-based browsers are the
  development target; Firefox and Safari are best-effort. *Not specified by the
  developer.* See **Q20**.
- **ASSUMPTION — performance target:** 60 FPS at 1080p on a mid-range discrete
  GPU. *A placeholder figure, not a measured budget and not a stated
  requirement.* See **Q21**.
- **ASSUMPTION — session shape:** drop in, play a short match, drop out. This
  follows from design pillar 4 and the out-of-scope list, but match length is
  formally **Q3**.

---

## 6. OPEN questions

**These are unresolved. Do not assume an answer, do not build against a guess.**
Each must be decided by the developer before the phase that depends on it.

### Game design

| ID | Question | Blocks phase |
| -- | -------- | ------------ |
| Q2 | Game mode(s)? Free-for-all deathmatch, team deathmatch, objective? | Match Flow |
| Q3 | Match length and win condition? Score limit, time limit, rounds? | Match Flow |
| Q8 | Respawn rules — instant, timed, wave-based? Phase 5 uses an interim timed respawn (A-13). | Match Flow |
| Q9 | Movement abilities beyond walk/sprint/jump/crouch (dash, slide, mantle)? | Phase 2 |
| Q10 | Art direction — realistic, stylised, low-poly, sci-fi, contemporary? *In part (2026-12-23):* the first new map, IRON VEIL, is industrial. | Phase 8 |
| Q11 | Number and size of maps at first playable build? *In part (2026-12-23):* IRON VEIL is a new map beside MAP01, with a design target of 70 × 55 m, subject to grey-box testing and measured performance. Three maps are planned (2026-12-24): IRON VEIL, industrial; DEADLINE, an urban district; DUSTFALL, a desert outpost. | Phase 8 |
| Q12 | Does the character have a visible body and animation set from the start, or is a capsule acceptable through Phase 5? | Phase 2 |

### Technical / operational

| ID | Question | Blocks phase |
| -- | -------- | ------------ |
| Q13 | *Answered for Phase 3 (local only — see Answered).* Where does the server run **for remote play**? (VPS, container host) Firebase Hosting **cannot** host it — it serves static files only. | Phase 10 |
| Q14 | How do players find a match — a fixed server URL, a room code, or a server list? | Match Flow |
| Q15 | Which Firebase products are in use? Auth and Firestore are assumed necessary; Hosting, Storage and Analytics are undecided. | Phase 7 |
| Q16 | Which sign-in methods? (anonymous, Google, email/password) | Phase 7 |
| Q17 | Is there any persistent progression, or are stats display-only? | Phase 7 |
| Q18 | Is a dedicated audio pass in scope, and is there an audio asset budget? | Phase 9 |
| Q19 | Are third-party (free/CC) assets acceptable, or is all art to be self-made? | Phase 8 |
| Q20 | Which browsers must be supported, and to what standard? §5 currently *assumes* Chromium-first, Firefox/Safari best-effort. | Phase 10 |
| Q21 | What is the performance target, and on what reference hardware? §5 currently *assumes* 60 FPS at 1080p on a mid-range discrete GPU. | Phase 9 |
| Q24 | Should players physically block each other? Today they pass through each other (Assumption A-1). Blocking is possible, but it would be a contact rule written in shared code, and it would mispredict for as long as two players touch, because a client sees the others where they were ~100 ms ago. | — (raised in Phase 4; nothing blocked) |
| Q25 | Should input redundancy repeat the last 3 *messages'* commands instead of the last 3 *commands*? At 60 fps they are the same. Below that, a message carries several new commands (up to 5), so one lost message loses some for good and costs a correction. Repeating three messages' worth fits the existing 8-command limit down to 30 fps (2 new commands a message); below that it must choose what to drop. It changes the client's send rule (`NETWORK_PROTOCOL.md` §4.2) but no byte of the wire format. | — (raised in Phase 4; nothing blocked — it matters only on a slow or overloaded machine over a lossy link) |

### Assumptions (Phase 4)

Made to finish Phase 4 without deciding anything the developer has not. Each
is **an assumption, not a decision**: it stands until the developer confirms or
replaces it.

| ID | Assumption | Why, and what would change it |
| -- | ---------- | ----------------------------- |
| A-1 | **Players do not collide with each other.** They pass through one another; walls and floors still collide. | Bit-exact prediction requires Rapier's broad phase to hold the static map and nothing else on both sides (`ARCHITECTURE.md` §4.5); a player capsule in it, anywhere, perturbs everyone's movement. Before Phase 4, players blocked each other only as a side effect of sharing one world. Q24 asks whether blocking is wanted. |
| A-2 | Joining a server is a URL: `?server=ws://…&name=…`. `?server=` accepts only `localhost`, `127.0.0.1` and `[::1]`. | Interim, for local play (Q13). Loopback only, so a crafted link cannot send a player's token to someone else's server. Does **not** decide Q14 (how players find a match). |
| A-3 | Networked play has **no bots and no training targets**. | *Decided 2026-12-21 — see Answered, "Bots and targets".* They are client-side and not authoritative. |
| A-4 | Remote players are drawn **without a weapon**, and the local weapon is cosmetic in networked play. | *Superseded by Phase 5 (2026-12-21):* every player carries the rifle and the server decides every shot. |
| A-5 | Positions and velocities stay `f32` on the wire. | Measured bandwidth needs no fixed-point encoding (`NETWORK_PROTOCOL.md` §1.2, §8). |
| A-6 | In development auth, the token doubles as the requested display name, sanitised by the server. | Until Firebase supplies verified names in Phase 7 (`NETWORK_PROTOCOL.md` §4.1, §5.5). |
| A-7 | Tests model packet loss **per message**: a relay drops a seeded fraction of `C_INPUT`, `C_PING`, `S_SNAPSHOT` and `S_PONG`, keeping order, and never the handshake or join/leave. | WebSocket runs over TCP, which neither loses nor reorders; real loss arrives as delay. Dropping whole messages is a harsher stand-in that exercises the same recovery paths — input redundancy, holding, baselines. |
| A-8 | A joining player gets the next free spawn point in round-robin order, else a clear spot 1.2 m or 2.4 m around one; never inside a wall or another player. | Physics needs only that no two players start overlapping — MAP01 has 4 spawns and a room holds 8. Which spawn a player *should* get is a game-mode rule (Q2, Q8, Phase 6). |
| A-9 | **A player whose connection ends without leaving is held for 120 s** (`RESUME_GRACE_MS`). Their client can resume them, with the same player id and the server's state of them (`NETWORK_PROTOCOL.md` §3.1). While held they stand where they stopped, are visible to everyone, and keep their place in the 8-player room. | Added after the Phase 4 playtest. A tab switched away from was reset to a spawn: its throttled timers let the idle timeout close it, and it rejoined as a new player. 120 s covers a tab left in the background while the player does something else, without leaving an absent player standing in a match for long. In combat (Phase 5) a held player is a target who cannot respond; Phase 6's match rules may want a shorter grace, or to hide held players. **Phase 7 must bind a resume to the verified uid**, so a token alone can never take over another account's player. |
| A-10 | **Closing, reloading or navigating away from the page leaves at once.** The page rejoins as a new player at a spawn, and a held player is never left standing for the grace. A *duplicated* tab, which copies `sessionStorage` and so the token, joins as a new player while the original is connected. | The server tells a closed page from a lost connection by the browser's own `1001` close (RFC 6455), which Chromium sends for a closed tab, a reload, a navigation and a closed context (measured). A link that drops without one is held (A-9). Resuming across a deliberate reload as well would leave every closed tab standing in the room for 120 s. |
| A-11 | **Look sensitivity defaults to 0.0012 rad/px**, about 5,200 px for a full turn, down from 0.0022. Each axis has its own multiplier, 0.10–3.00× in steps of 0.05, kept per browser in `localStorage`. | The developer found 0.0022 too fast and asked for a lower default with separate horizontal and vertical settings, without a settings system. Phase 9's settings menu will absorb the two sliders. |
| A-12 | **Camera near walls** (2026-12-23, after the first two-browser playtest). A wall only moves the camera and never turns the view. The camera closes in over 0.5 s on a wall it can see coming, at no more than 12 m/s. It rises by up to 0.4 m (0.6 m crouched) where that saves it from coming closer. When an edge clears it waits until the player has moved 0.75 m or turned 0.15 rad, or 0.6 s, then eases back, 90 % of the way in about 0.6 s. The player's own character fades from 0.7 m to 0.35 m of the camera. Kept from the Phase 4 playtest: the pivot follows vertically at 9 /s, at most 0.45 m behind, and a wall at the shoulder shortens the shoulder offset rather than the boom. | The playtest found the camera too close, unstable and full of the character beside walls. Part of the cause was the lift this row used to set, from 1.5 m of boom; it is gone. Each value is a feel judgement for the developer to confirm (`ARCHITECTURE.md` §4.2). |

### Assumptions (Phase 5)

Made while building what the developer decided on 2026-12-21 (Answered,
below). As above, each stands until the developer confirms or replaces it.

| ID | Assumption | Why, and what would change it |
| -- | ---------- | ----------------------------- |
| A-13 | **Interim respawn:** a dead player is respawned by the server **3 s** after dying, at the free spawn point **furthest from the nearest other player** (horizontal distance; ties in round-robin order; else a clear spot beside one, as A-8), with full health and ammunition and no spawn protection. | The developer chose a timed 3 s respawn at a server spawn for Phase 5. Round-robin alone could send a killed player straight back beside their killer (found 2026-12-22: 2.2 m in a test, 1.2 m in a browser run), so the respawn ranks spawns by distance; joins keep A-8. Line of sight is not judged, and a one-spawn map or a full room can still place a player near someone. Spawn protection, teams and anything smarter are match rules: Q8 in Phase 6. |
| A-14 | **Spread is predictable.** Each shot's spread comes from a hash of the shooter's id and their shot count, so the shooter's client can draw the same tracer the server traces. | Without it, the predicted tracer would disagree with the real shot on every hip-fired round. The cost: a modified client can compute and cancel its own spread. Acceptable for a game with no anti-cheat goal (§4); a server-secret seed would close it, at the price of tracers the client cannot predict. |
| A-15 | **The client reports where its camera was** for each shot (`C_SHOT`). The server bounds it to 6 m from the shooter, pulls it in front of walls, and fires the shot itself from its own muzzle. | The camera collides and smooths on the client only, so the server cannot reconstruct the aim point the crosshair showed. A false report can only change where a shot was aimed — which yaw and pitch already decide — never where it leaves from or what it can pass through. |
| A-16 | **Hitboxes are a head sphere and a body capsule, measured on the drawn model.** The capsule stands over the feet; the head sphere sits ahead of them along the body's facing, where the drawn head is — the rifle carry leans the upper body forward, a crouch further. Measured 2026-12-21 (`tests/e2e/hitbox.spec.ts`): head mesh 0.25 m tall; its centre at 1.64 m and 0.15 m ahead standing or aiming, and 1.27 m and 0.32 m ahead crouched, aiming or not. The run and sprint clips lean further and lower the head: 1.555 m and 0.21 m ahead running, 1.49 m and 0.27 m sprinting (2026-12-22); the capsule's top drops with the head. Which applies is the movement state (`resolveMovementState`) of the player's *stride*: the speed they actually travelled between recorded states, not the commanded speed, so a player sprinting into a wall keeps the upright head they are drawn with; nothing in the air; and eased over 0.18 s, as the drawn body is, so turning back at a sprint does not stand the head up (2026-12-23). The volumes are the fixed side: the character's posture is fitted to them, and every player drawn is stood on the floor, remote ones too (2026-12-23). Damage is in whole hit points. | Position, facing and the crouch flag are in every snapshot, and the travelled speed follows from the positions, so a rewind needs no animation pose and no wire change. The first sizes, over the feet, missed the drawn head entirely when crouched; the developer chose to follow the lean. Measured residual (head volume vs drawn head), against a head 13 cm in radius: in a held stance, at most 4 cm within 30° of a level aim and 6.5 cm at the ends of the vertical range; through a change of pace, a jump or a landing, at most 11 cm drawn steadily at 15 or 60 frames a second, and up to 18 cm for a moment on a page drawing about 10 uneven ones. Exceptions: an unaimed strafe (~9 cm: the head looks toward the camera while the body turns into the run) and idle turning (up to 6 cm), both on the player's own screen only; and going into or out of a crouch, where the volume changes at once and the body takes about 0.1 s. Arms and the rifle count as body. Shift+F3 draws the volumes, in development builds only. |
| A-17 | **A weapon only runs on commands.** It never runs on a tick the server holds or idles a player, so a reload in progress waits while a client sends nothing. | Holding or idling is the server standing in for missing input; running the weapon there would put it out of step with the client's prediction on every late packet. |

### Answered

| ID | Date | Decision |
| -- | ---- | -------- |
| Q9 | 2026-08-10 | Movement is walk, run, sprint, jump and crouch only. Sliding is explicitly deferred; dash and mantle are not in scope. Decided by the Phase 1 brief. |
| Q12 | 2026-08-10 | A **visible humanoid is required from the first playable build** — a capsule is not acceptable as the player representation. A clearly-marked placeholder may stand in until a licensed rigged asset is supplied. |
| Q19 | 2026-08-10 | Third-party assets **are** acceptable provided the licence permits this use; CC0 is preferred (Quaternius, Poly Pizza, Mixamo-compatible). Licence-unclear assets remain banned (`CLAUDE.md` §8). |
| Q1 | 2026-12-19 | **At most 8 players per match.** Enforced server-side as `MAX_PLAYERS_PER_ROOM`; the ninth is refused with `REASON_ROOM_FULL`. The wire format's own ceiling is 247. |
| Q13 | 2026-12-19 | **Local-only for now.** The server runs on the developer's machine; TLS, `wss://` and a hosting target are deferred to Phase 10, where the remote-hosting half of Q13 stays open. |
| Q22 | 2026-12-19 | **`master` is canonical.** It is the repository's only branch, the remote's default (`origin/HEAD → master`), and what `origin/master` tracks. `CLAUDE.md` §10 was corrected; no branch was renamed and the remote was not changed. |
| Q4 | 2026-12-21 | **One weapon: the assault rifle.** 30-round magazine, 120 in reserve, 700 rounds a minute, 2.1 s reload, 120 m range, damage falling off beyond 40 m (`ASSAULT_RIFLE`). A roster is not in scope for Phase 5. |
| Q5 | 2026-12-21 | **Hitscan.** No projectiles. |
| Q6 | 2026-12-21 | **Magazine and reserve with reloading; no pickups.** Both refill on respawn. |
| Q7 | 2026-12-21 | **100 health, no regeneration, no health pickups.** |
| Phase 5 combat rules | 2026-12-21 | **Head and body hit zones, headshots ×2. Lag compensation by rewind, at most 300 ms. Free-for-all damage** — anyone can damage anyone else, nobody themselves — until Q2 decides teams. **Trade kills allowed**: shots fired on the same tick all land. A **3 s server-authoritative respawn** (A-13). New HUD elements for combat only — health, damage direction, hit and kill confirmation, the death countdown — in the style proposed for Phase 9. Approved with the plan, unless the developer objects: suspended players stay targetable (A-9); the client reports its camera (A-15); no spawn protection; hitbox sizes measured from the model (A-16). |
| Next phase | 2026-12-23 | **Phase 6 is World Foundation and Asset Pipeline**; Match Flow, formerly Phase 6, is to be scheduled later. MAP01 stays unchanged for testing (since then, by approval, its two route walls stand 10 cm further out). The two known movement defects are fixed before large map work. **glTF-Transform** is approved as a development-only tool; `toktx` only after its installation is documented and its memory saving measured. |
| Death and hit effects | 2026-12-23 | **Protocol v5**: the shooter is told where their round struck, and everyone which way a killing round went, both for drawing only. No client-decided death, no invented hit positions, no lasting blood. |
| Bots and targets | 2026-12-21 | **Single-player only.** Bots and training targets stay in the local sandbox and never join networked play (was A-3). |
| Q23 | 2026-12-19 | **The roadmap's Phases 1–10 are the only phase numbers.** Work the developer's briefs called "Phase 3", "3B", "3.5" and "4" (character, locomotion, camera, Map 01) is recorded as *interim work* between Phases 2 and 3, not as phases. "Sessions" are subdivisions of a phase: the former "Phase 5 Session A/B" were Phase 3 Sessions A/B. |

---

## 7. Risks

| Risk | Why it matters | Current mitigation |
| ---- | -------------- | ------------------ |
| Netcode complexity | Prediction, reconciliation and lag compensation are where hobby shooters die. | Phase it: replication before prediction, prediction before lag compensation. Build the debug tooling in Phase 4, not later. |
| Physics divergence | Client-predicted and server-authoritative Rapier states can drift. | One shared, fixed-timestep simulation module. Never fork movement logic. |
| Lag-compensation fairness | Rewinding to what the shooter saw means a victim can be hit just after reaching cover. | The rewind is clamped to 300 ms, and shots are resolved by the same interpolation the shooter's client drew with, so the trade-off is bounded and consistent. |
| Browser performance ceiling | WebGL2 + WASM physics on a main thread is a real budget. | Measure from Phase 2 onward. Keep the art budget deliberately low. |
| Asset acquisition | Art is the usual stall point for a solo developer. | Placeholder-first. Grey-box everything. Q19 decides sourcing early. |
| Scope creep | A shooter invites endless features. | The out-of-scope list in §4 is binding. |
| Solo bandwidth | One developer, personal project, finite evenings. | Small phases with hard exit criteria; a playable build as early as Phase 4. |

---

## 8. Definition of success

NULLPOINT succeeds when the developer and a few friends can open a URL, land in
the same match, and have a genuinely fun ten minutes — with movement that feels
good, shooting that feels fair, and no visible desync.

Anything beyond that is optional.
