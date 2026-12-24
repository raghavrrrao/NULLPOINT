# NETWORK_PROTOCOL.md — NULLPOINT

**`PROTOCOL_VERSION = 5`**

> **Status:** Handshake, ping and leave (Phase 3); input, delta snapshots, join
> and leave, session resumption (Phase 4) — implemented. Combat (Phase 5, v4):
> the `Reload` button, `C_SHOT`, the snapshot's `health` field, weapon flags and
> self block, and `S_COMBAT` — implemented in Phase 5; v5 adds where a hit
> landed and which way a killing round was going.
> The reserved ids `0x05` and `0x88` are not.
> **This document is normative.** Code follows it. If code and document disagree,
> the document is corrected in the same change that corrects the code.
> Message shapes that depend on undecided design are marked **OPEN** and
> **reserved** — their ids exist, their payloads do not.

---

## 1. Rules

1. Gameplay traffic uses **WebSockets only**. Firebase is never in the realtime
   loop.
2. All gameplay messages are **binary** (`ArrayBuffer`), **little-endian**.
   JSON is permitted only for pre-connection diagnostics.
3. **One WebSocket frame carries exactly one protocol message.** No batching of
   distinct message types into one frame. (Repeated *records* inside a single
   message — input commands, entities — are batching within a message and are
   allowed.)
4. Every message begins with a **1-byte type id**.
5. `PROTOCOL_VERSION` is bumped for **any** change to a payload layout, a field
   meaning, a message id, or an enum value. Changes are logged in §10. One
   approved exception, to who receives a message: `SHOT`, §5.7.
6. Unknown type id, bad length, or version mismatch → **clean close with a
   reason code**. Never a crash, never a partial read, never a best-effort parse.
7. The client is the source of **intent only**. It never reports its position,
   damage, hits, kills, or score. The one thing it reports beyond its buttons
   and look direction is how it was *aiming* a shot — where its camera was and
   what time it was seeing (`C_SHOT`, v4) — and the server bounds both (§4.5).

### 1.1 Notation

| Token | Meaning |
| ----- | ------- |
| `u8` `u16` `u32` | Unsigned little-endian integer |
| `i16` `i32` | Signed little-endian integer |
| `f32` | IEEE-754 single, little-endian |
| `str(n)` | `u16` byte length, then that many UTF-8 bytes |
| `[]` | Repeated record, count given by a preceding field |

Time on the wire is **milliseconds as integers**. Distance is **metres**,
angles **radians**, both in the Y-up right-handed frame defined in `CLAUDE.md`.

### 1.2 Quantisation

| Quantity | Encoding | Formula |
| -------- | -------- | ------- |
| Yaw | `u16` | `round(wrap(yaw) / (2π) * 65536) & 0xFFFF` |
| Pitch | `i16` | `round(clamp(pitch, −π/2, π/2) / (π/2) * 32767)` |
| Position | `f32` per axis | No quantisation |
| Velocity | `f32` per axis | No quantisation |
| Camera offset (`C_SHOT`, v4) | `i16` per axis | `round(metres × 1000)` — millimetres |

**Position and velocity stay `f32`** — decided in Phase 4 against measurement
(§8): a full room costs ≈ 5 KiB/s per client, which needs no squeezing, and the
simulation itself rounds position and velocity to `f32` at the end of every
tick, so a client adopting a snapshot holds *exactly* the server's state. A
fixed-point encoding would lose that and buy bytes nobody needs. Revisiting it
bumps `PROTOCOL_VERSION`.

---

## 2. Message ids

Ranges are fixed so direction is readable from the first byte.

| Range | Direction |
| ----- | --------- |
| `0x01`–`0x3F` | Client → Server |
| `0x80`–`0xBF` | Server → Client |
| all others | Invalid — disconnect |

### Client → Server

| Id | Name | Phase | Purpose |
| -- | ---- | ----- | ------- |
| `0x01` | `C_HELLO` | 3 | Handshake, version check, Firebase ID token |
| `0x02` | `C_INPUT` | 4 | Input commands + snapshot acknowledgement |
| `0x03` | `C_PING` | 3 | RTT probe |
| `0x04` | `C_LEAVE` | 3 | Voluntary, graceful disconnect |
| `0x05` | *reserved* | 6 | Match/loadout request — **OPEN (Q2, Q4)** |
| `0x06` | `C_SHOT` | 5 | Where the shooter's camera was and what time they saw, for one shot (v4) |

### Server → Client

| Id | Name | Phase | Purpose |
| -- | ---- | ----- | ------- |
| `0x81` | `S_WELCOME` | 3 | Handshake accepted, assigned identity |
| `0x82` | `S_REJECT` | 3 | Handshake refused, with reason |
| `0x83` | `S_SNAPSHOT` | 4 | Authoritative world state |
| `0x84` | `S_PONG` | 3 | RTT probe reply |
| `0x85` | `S_PLAYER_JOIN` | 4 | A player entered the room |
| `0x86` | `S_PLAYER_LEAVE` | 4 | A player left the room |
| `0x87` | `S_COMBAT` | 5 | Combat events: shot, hit, damaged, death, respawn (v4) |
| `0x88` | *reserved* | 6 | Match state (score, round, timer) — **OPEN (Q2, Q3)** |

Reserved ids are allocated so that adding them later does not renumber anything.
A reserved id received is treated as unknown → disconnect. `C_SHOT` took the
next free client id, `0x06`, leaving `0x05` reserved for the match request it
was set aside for.

---

## 3. Connection lifecycle

```
client                                            server
  │                                                  │
  │  WebSocket open (wss://)                         │
  ├─────────────────────────────────────────────────►│
  │                                                  │
  │  C_HELLO { version, idToken, resumeToken }       │
  ├─────────────────────────────────────────────────►│
  │                                   verify version │
  │                          verify token (Admin SDK)│
  │           resume a suspended player (§3.1), else │
  │                                  assign playerId │
  │  S_WELCOME { playerId, serverTime, tick, rates,  │
  │              mapId, flags, resumeToken }         │
  │◄─────────────────────────────────────────────────┤
  │        …or S_REJECT { reason } then close        │
  │  S_PLAYER_JOIN × every player, newcomer included │
  │◄─────────────────────────────────────────────────┤
  │                                                  │
  │  C_SHOT (one per predicted shot, before its input)►│
  │  C_INPUT  (≤ INPUT_HZ = 60)    ──────────────────►│
  │  S_COMBAT (as combat happens)  ◄──────────────────│
  │  S_SNAPSHOT (SNAPSHOT_HZ = 20) ◄──────────────────│
  │  C_PING / S_PONG               ◄─────────────────►│
  │                                                  │
  │  C_LEAVE ───────────────────────────────────────►│
  │                              close(1000, normal) │
```

Rules:

- `C_HELLO` **must** be the first message. Any other message before it →
  disconnect `REASON_PROTOCOL_ERROR`.
- A second `C_HELLO` on the same connection → disconnect `REASON_PROTOCOL_ERROR`.
- A connection that has not sent `C_HELLO` within **5000 ms** of opening is
  closed with `REASON_HANDSHAKE_TIMEOUT`.
- A connection sending nothing for **10000 ms** after handshake is closed with
  `REASON_TIMEOUT`. Its player is suspended, not removed (§3.1).
- The server may close at any time; the client must handle close without
  throwing and must not auto-reconnect in a tight loop.
- A room holds at most **`MAX_PLAYERS_PER_ROOM` = 8** players (Q1). A
  `C_HELLO` that passes authentication while the room is full is refused with
  `REASON_ROOM_FULL`. Capacity is checked *after* authentication, so an
  unauthenticated client learns nothing about the room.
- **Order after the welcome.** `S_WELCOME`, then one `S_PLAYER_JOIN` for every
  player in the room — the newcomer's own included, which is how it learns the
  name the server settled on (§5.5) — then snapshots. Everyone already present
  receives an `S_PLAYER_JOIN` for the newcomer. A connection still handshaking
  receives no room traffic.

**Client rules.** The browser client follows these; they are what "must not
auto-reconnect in a tight loop" means in practice.

- It gives up on a connection with no `S_WELCOME` **5000 ms** after it began
  connecting, and closes it. The time is the server's to answer in, so time
  the page itself was stalled does not count: a timeout that runs more than
  500 ms late waits 1000 ms more first, so a welcome that arrived meanwhile is
  read before the client gives up.
- It closes with `4000 + reasonCode` when the *server* breaks this document —
  an undecodable frame (the decoder's reason), a second `S_WELCOME`
  (`REASON_PROTOCOL_ERROR`), or an `S_WELCOME` whose `protocolVersion`,
  `simHz` or `snapshotHz` differs from its own (`REASON_VERSION_MISMATCH`).
- It does **not** reconnect after `REASON_NORMAL`, `REASON_VERSION_MISMATCH`,
  `REASON_AUTH_FAILED`, `REASON_KICKED` or any protocol violation (codes 1 and
  3–7): the same connection would fail the same way. Nor when any welcome —
  the first included — names a different `mapId` from the map it has built
  (§5.1); it leaves with `C_LEAVE` instead.
- It sends `C_PING` every `PING_INTERVAL_MS` (500 ms) from a timer, **and**
  whenever a snapshot arrives and no ping has gone for 1000 ms. A browser
  throttles a background tab's timers (Chrome: one wake-up a minute, for a tab
  hidden five minutes) but still delivers its socket's messages, so the
  snapshots keep a hidden tab inside the idle timeout. It is never more than
  the timer alone would send.
- It offers the latest resume token it holds in every `C_HELLO` (§3.1).
- It builds its world and draws its first frame **before** it connects.
  Building and compiling shaders can hold a browser's main thread for seconds,
  and a connected client that falls silent for the idle timeout is
  disconnected.
- After anything else — including a transport close with no reason, which is
  how a browser reports the HTTP refusals below — it retries with exponential
  backoff: 1 s, doubling to a 15 s cap, ±20 % jitter, reset once a connection
  reaches `S_WELCOME`. After `REASON_ROOM_FULL`, never sooner than 5 s.

**Admission before the protocol.** Two refusals happen in the HTTP upgrade,
before a WebSocket exists, so they carry no `S_REJECT` and no reason code:

| HTTP status | When |
| ----------- | ---- |
| `403` | The handshake carries an `Origin` header that is not on the server's allowlist (§6, below the table). |
| `503` | The server is at its connection ceiling, or has failed safe after an internal fault. |

A client treats `503` as "try again later" and `403` as a configuration error,
and auto-reconnects after neither in a tight loop.

### 3.1 Session resumption (v3)

A connection can end without its player meaning to leave. A browser throttles
or freezes a tab in the background, and either can outlast the idle timeout.
A laptop sleeps. A link drops. Resumption lets the same browser tab take its
player back where it stood, instead of joining again at a spawn. The server
stays authoritative throughout: what is resumed is the server's own state of
the player, never anything the client reports.

- **Token.** Every `S_WELCOME` carries a 16-byte `resumeToken`. It is drawn
  from a cryptographically secure generator, fresh on every welcome, and means
  something only to the server that issued it. The client offers the latest
  one it holds in `C_HELLO`'s `resumeToken`; all zeros means none.
- **Suspension.** Exactly two endings *suspend* the player instead of removing
  them: the transport closing with any code but `1001`, and `REASON_TIMEOUT`.
  A suspended player:
  - stays in the world as the server last simulated them;
  - is simulated with no input, so they stand where they stopped;
  - still counts towards `MAX_PLAYERS_PER_ROOM`;
  - is not announced: nobody is sent an `S_PLAYER_LEAVE`;
  - keeps their health, ammunition and weapon state (v4), and **can still be
    shot**, killed and respawned (`PROJECT.md` A-9). Their weapon does not run
    while they send nothing, so a reload in progress waits for them.

  Anything queued on the old connection is discarded — its commands and its
  shot reports alike — so nothing is ever replayed: no shot fires twice and no
  round is spent twice.
- **Removal at once.** Every other ending removes the player and sends
  `S_PLAYER_LEAVE`:
  - `C_LEAVE`;
  - a transport close with **`1001`**, "going away" (RFC 6455 §7.4.1). A
    browser sends this as its page closes, reloads or navigates away, even when
    the page sent nothing first;
  - any refusal of what the client sent (§6);
  - a socket error;
  - `REASON_SERVER_SHUTDOWN`.
- **Grace.** A player not resumed within **`RESUME_GRACE_MS` = 120 000 ms** is
  removed, and `S_PLAYER_LEAVE` is sent with `REASON_TIMEOUT`.
- **Resuming.** After authentication, a `C_HELLO` whose token names a
  suspended, unexpired player resumes that player. The offered token is spent.
  The `S_WELCOME` carries:
  - the same `playerId`;
  - the `RESUMED` flag;
  - a fresh token.

  The server's state of the player is untouched, and the client adopts it from
  the snapshots, as on any join. The new connection starts afresh:
  - its first snapshot is `FULL`;
  - its `C_INPUT` sequences are its own (§4.2), and `ackInputSequence` is 0
    until its first command;
  - its first command is read as if it followed one with no buttons held, so a
    trigger still held on the new connection is a fresh press (§4.2.2);
  - the player is held until that first command arrives.

  The resumer is sent `S_PLAYER_JOIN` for everyone, itself included, in §3's
  order; nobody else is sent anything. A resume is admitted into a full room,
  because the player already holds a place there.
- **No resume.** A token that is all zeros, unknown, expired, already spent,
  or names a player who is still connected joins a new player, exactly as if
  no token had been offered. It is never an error and never a rejection.
- **Client storage.** The browser client keeps the latest token in tab-scoped
  storage (`sessionStorage`), keyed by server URL. That way it survives a
  reload of the tab, and no other tab offers it. The client forgets the token
  once it has sent `C_LEAVE`, and when it gives up for good.

> **Phase 7:** with real identities, a resume must also match the verified
> uid of the player it names (`PROJECT.md` A-9). Until TLS (Phase 10), the
> token crosses the loopback link in the clear, as the development ID token
> does.

---

## 4. Client → Server messages

### 4.1 `C_HELLO` (`0x01`)

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x01` | |
| 1 | `u16` | `protocolVersion` | Must equal server's `PROTOCOL_VERSION` |
| 3 | `str(n)` | `idToken` | Firebase ID token (JWT), UTF-8. Max **4096** bytes |
| 5 + n | 16 bytes | `resumeToken` | From the latest `S_WELCOME` (v3, §3.1). All zeros = none |

Size `21 + n` bytes, so at least **21**. Anything shorter, or a length that does
not match the `idToken` length prefix → disconnect `REASON_BAD_LENGTH`. A
`protocolVersion` other than the server's is refused with
`REASON_VERSION_MISMATCH` **before** the length is judged (§6, step 6).

The server **verifies the token with the Firebase Admin SDK** before admitting
the connection. Until verification succeeds the connection has no identity and
no room. Display name and uid are taken from the verified token, never from a
client-supplied field.

> **OPEN (Q16):** which sign-in methods are permitted. If anonymous sign-in is
> allowed, the token is still a real, verified Firebase token — an empty
> `idToken` is never accepted.

**Phased implementation of verification.** The `idToken` field exists in the
wire format from Phase 3, but Firebase Admin SDK verification does not land
until **Phase 7** (`PROJECT_STATUS.md`). Between those phases the server runs an
explicit development auth mode that accepts a local dev token and assigns a
throwaway identity. In that mode the token text doubles as the *requested*
display name, so two local browsers can tell each other apart; it is untrusted
and the server sanitises it exactly as §5.5 describes. That mode is gated behind an environment flag, is refused
when the server starts in production mode, and ceases to be a valid path at
Phase 7. This is a scheduling decision, not a protocol variation: **the wire
format is identical in both modes**, and `REASON_AUTH_FAILED` is implemented and
exercised from Phase 3 onward.

### 4.2 `C_INPUT` (`0x02`)

The client produces one `InputCommand` per simulation tick (`INPUT_HZ` = 60)
and sends **at most one `C_INPUT` per rendered frame, and only when there is a
new command** — so at most 60 a second in steady state, fewer when frames are
slower than ticks. Each message carries every command made since the last one
plus up to **3** before them, **redundantly**, so a dropped message does not
create a gap the server must wait out; at most **8** in all.

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x02` | |
| 1 | `u32` | `ackSnapshotTick` | Newest snapshot tick received; `0` = none |
| 5 | `u8` | `commandCount` | **1–8**. Outside range → disconnect |
| 6 | `[]` | `commands` | `commandCount` × `InputCommand` (10 bytes each) |

Total size: `6 + commandCount * 10` bytes. A mismatch → disconnect.

**`InputCommand` (10 bytes)**

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u32` | `sequence` | Strictly increasing per connection |
| 4 | `u16` | `buttons` | Bitfield, §4.2.1 |
| 6 | `u16` | `yaw` | Quantised, §1.2 |
| 8 | `i16` | `pitch` | Quantised and clamped, §1.2 |

Commands are ordered oldest → newest. The server ignores any command whose
`sequence` is at or below the last one it applied — overlap between consecutive
messages is how the redundancy above works, so it is normal traffic, not an
error — and applies **one command per player per tick**. A player whose input
stopped arriving is *held*, not simulated, for up to **15 ticks** (250 ms); when
input resumes, the server applies **at most one extra** command per tick until
the held ticks are recovered. Past 15 ticks the player is simulated with no
input, so going quiet cannot keep anyone in the air.

**Out-of-order sequences disconnect** with `REASON_INVALID_FIELD` (§6.2):

- sequences that are not strictly increasing **within** a message, or
- a message whose newest `sequence` is **lower** than the newest already
  received on the connection.

Over an ordered transport a conforming client can trigger neither.

There is **no client timestamp** in an `InputCommand`. Timing is derived from
the server's own tick and the measured RTT — a client cannot claim when it acted.

#### 4.2.1 `buttons` bitfield

| Bit | Meaning |
| --- | ------- |
| 0 | Forward |
| 1 | Back |
| 2 | Left |
| 3 | Right |
| 4 | Jump |
| 5 | Crouch |
| 6 | Sprint |
| 7 | Fire — held while the trigger is down. Fires the weapon from v4 (§4.2.2) |
| 8 | Aim — acted on by movement since v2: the character turns to the aim and slows. From v4 it also narrows the weapon's spread |
| 9 | Walk — the walk modifier (v2; movement modes confirmed by Q9) |
| 10 | Reload — held while the reload key is down (v4, §4.2.2) |
| 11–15 | Reserved — **must be zero**. Non-zero → disconnect |

> **OPEN (Q9):** additional movement abilities (dash, slide, mantle) would each
> claim a bit here and bump `PROTOCOL_VERSION`.

#### 4.2.2 The weapon (v4)

The server runs every player's weapon — fire rate, magazine, reserve, reload —
with the shared rules (`stepWeapon`), **once per command it applies, after that
command's movement**, with `SIM_DT`. A command is the only thing that advances
a weapon: a held or idle tick (above) does not. The client predicts its own
weapon by running the same rules on the same commands, exactly as it predicts
movement, and is corrected from the snapshot's self block (§5.3).

- **Held, never pulsed.** Fire and Reload are held bits. The server derives a
  *press* — what starts a reload, or a semi-automatic shot — from a bit that is
  set in a command and clear in the one applied before it. A held bit
  survives a lost message, because the next one carries it too; a one-tick
  pulse would not.
- **Shots are the server's.** A shot exists only when the server's own weapon
  fires on a command it applies, and each command is applied once. A client
  cannot add a shot, spend a round, or skip a reload.
- **Dead players.** A dead player's commands are still applied and
  acknowledged, with every button treated as released; only the look
  direction is taken.
  Their weapon does not run.
- **Respawn** refills the magazine and the reserve, and clears any reload.
- **Predicting presses.** Because a press is an edge from the command applied
  before, a client replaying from the self block needs the buttons of the
  command before each one it replays. The acknowledged command's own buttons
  may be unavailable to it: a snapshot acknowledges `0` before the first
  command, and names the same command again when the server applied none in
  between. A client therefore keeps, with every command it has sent, the
  buttons of the command it sent before it.

There is still no client timestamp on a command. The one time a client reports
is the playback time it was drawing when it fired (`C_SHOT`), and the server
bounds what that can buy (§4.5).

### 4.3 `C_PING` (`0x03`)

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x03` | |
| 1 | `u32` | `clientTimeMs` | Client monotonic ms, truncated to 32 bits |

Size 5 bytes exactly. `clientTimeMs` is **echoed, never trusted** — it is used
only by the client to compute its own RTT.

### 4.4 `C_LEAVE` (`0x04`)

| Offset | Type | Field |
| ------ | ---- | ----- |
| 0 | `u8` | `type` = `0x04` |

Size 1 byte exactly. The server removes the player at once — no suspension
(§3.1) — and closes with code `1000`.

### 4.5 `C_SHOT` (`0x06`, v4)

What the server cannot know about one shot: where the shooter's camera was,
and what moment of the world they were looking at. The camera collides and
smooths on the client only, and other players are drawn there in the past
(`ARCHITECTURE.md` §4.4, §5.5). **It reports nothing about the outcome** — no target,
no hit, no damage. The server decides whether there was a shot at all, and what
it hit (§1, rule 7).

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x06` | |
| 1 | `u32` | `sequence` | The `InputCommand` whose application fires this shot |
| 5 | `u8` | `shotIndex` | Which shot of that command, from 0. **0–3** |
| 6 | `u32` | `viewTimeMs` | The server time the client was drawing other players at (its playback time, §5.3), integer ms |
| 10 | 3 × `i16` | `cameraOffset` | The camera's position minus the shooter's look pivot, **millimetres**, x then y then z. Its length must be at most **6000 mm** |

Size **16** bytes exactly.

The **look pivot** is the shooter's feet plus the camera pivot height
(1.62 m standing, 1.02 m crouched), using the server's own state after the
command `sequence`. A client computes the offset against its predicted state for
the same command, which is the same state unless it mispredicted.

**Order.** A client sends a shot's `C_SHOT` **before** the first `C_INPUT` that
carries its command, once, and only for a shot its prediction fired on a new
command — never for one found while replaying. The server keeps reports by
`(sequence, shotIndex)`, at most **16** per player, the oldest dropped first.

**When the command is applied**, each shot the server's weapon fires takes the
report with its sequence and index:

- **No report** — the client did not predict that shot. It is resolved with no
  rewind, from the nominal camera position (`shared/src/combat/shot.ts`).
- **A report with no shot** — the client predicted one that did not happen,
  e.g. it fired after it had died. It is discarded and counted; never an
  error. So is a report for a command already applied.
- The camera is **pulled in at walls**: if the map lies between the pivot and
  the reported camera, the camera is moved in front of it. A report can never
  place the camera behind geometry.
- `viewTimeMs` is **clamped** to the rewind window, `[now − 300 ms, now]`
  (`MAX_REWIND_MS`), and the other players are rewound to it by interpolating
  the server's recorded snapshots exactly as the client does. It has no domain
  of its own: a slow link legitimately reports an old time, so it is held to
  the window, never refused.

The shot itself always leaves from the server's nominal muzzle and must reach
its target unobstructed; the reported camera only decides where it was
*aimed*. A camera that sees round a corner the muzzle is behind gains nothing.

---

## 5. Server → Client messages

### 5.1 `S_WELCOME` (`0x81`)

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x81` | |
| 1 | `u16` | `protocolVersion` | Server's version |
| 3 | `u16` | `playerId` | Server-assigned. Authoritative identity |
| 5 | `u32` | `serverTimeMs` | For clock offset estimation |
| 9 | `u32` | `currentTick` | Server tick at send time |
| 13 | `u8` | `simHz` | `SIM_HZ` (60) |
| 14 | `u8` | `snapshotHz` | `SNAPSHOT_HZ` (20) |
| 15 | `str(n)` | `mapId` | The map the server simulates (v2). **1–32** bytes |
| 17 + n | `u8` | `flags` | v3. Bit 0 `RESUMED`: this welcome resumed a suspended player (§3.1). Bits 1–7 reserved, **must be zero** |
| 18 + n | 16 bytes | `resumeToken` | v3. Offered in the next `C_HELLO` to take this player back (§3.1) |

Size `34 + n` bytes, so at least **35**. A length that does not match the
`mapId` length prefix → disconnect `REASON_BAD_LENGTH`. As with `C_HELLO`, the
client checks `protocolVersion` before the length: a welcome from a server of
another version is laid out differently, and what the client must report is
`REASON_VERSION_MISMATCH`.

The client plays only on the map named by `mapId`: predicting against geometry
the server does not have would be wrong on every tick. The browser client builds
its map before connecting (§3), so a client that has built a different map, or
does not have this one, leaves without playing.

`playerId` is `1`–`65534`. `0` is reserved for "none"/"world"; `65535` is
reserved for "invalid". Ids are unique **within a room** and may be reused after
that player leaves.

### 5.2 `S_REJECT` (`0x82`)

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x82` | |
| 1 | `u16` | `reasonCode` | §7 |
| 3 | `str(n)` | `detail` | Human-readable, diagnostics only. Max **256** bytes |

The server sends `S_REJECT` then closes. `detail` is for the developer console;
the client must key its behaviour off `reasonCode`, never off the text.

### 5.3 `S_SNAPSHOT` (`0x83`)

The core message. Sent at `SNAPSHOT_HZ` (20).

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x83` | |
| 1 | `u32` | `tick` | Server tick this snapshot represents |
| 5 | `u32` | `serverTimeMs` | Server time at that tick |
| 9 | `u32` | `ackInputSequence` | Last `InputCommand.sequence` applied **for this client** |
| 13 | `u8` | `flags` | bit0 = `FULL` (baseline). Other bits reserved, zero |
| 14 | `u32` | `baselineTick` | Tick this delta is against. `0` when `FULL` |
| 18 | 18 bytes | `self` | The recipient's own weapon and respawn state (v4), below |
| 36 | `u8` | `entityCount` | |
| 37 | `[]` | `entities` | `entityCount` × `EntityState` |

`ackInputSequence` is what drives client reconciliation (`ARCHITECTURE.md` §4.4).
Its contract: **the recipient's own entity in this snapshot is its state
immediately after the command `ackInputSequence` was applied**, and after
nothing else. A player who has not yet sent a command has `ackInputSequence`
`0` and is held, unmoving, where they were placed on joining, so a client
starts predicting from exactly the state it was first told about. Two
exceptions move a player without a command, and their client corrects once
for each: §4.2's starvation window, and a **respawn** (v4), which places the
player at a spawn and lands them on the floor between two commands — no
correction if that is where they lay. A **death** (v4) moves nobody, but the
commands after it are applied released (§4.2.2), so a client told of it after
predicting some of those commands with their buttons corrects once more, if
the player was moving. Combat causes no other correction. **Health** is not a
command's result at all: it is the server's as of the snapshot's tick.

**`self` (18 bytes, v4).** The recipient's own weapon after the command
`ackInputSequence` — the same moment as their entity — so their client can
predict ammunition and reloads exactly as it predicts movement. Never delta
encoded: it is in every snapshot, `FULL` or not.

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `magazine` | Rounds in the magazine |
| 1 | `u16` | `reserve` | Rounds held outside it |
| 3 | `u8` | `weaponState` | 0 idle, 1 firing, 2 reloading, 3 empty. Others → `REASON_INVALID_FIELD` |
| 4 | `f32` | `cooldown` | Seconds until the next shot is allowed; may be negative (carried overshoot) |
| 8 | `f32` | `reloadRemaining` | Seconds left in a reload, `0` when not reloading |
| 12 | `u32` | `shotCounter` | Shots the weapon has fired since the player joined. Seeds each shot's spread |
| 16 | `u16` | `respawnMs` | Time until the server respawns this player, ms; `0` while alive |

`cooldown` and `reloadRemaining` are carried at `f32` because the weapon itself
rounds them to `f32` after every command, on both sides — as movement does
position — so the client adopts *exactly* the server's weapon.

Every snapshot carries **every** player in the room, the recipient included.

**Baselines.** Chosen per recipient. A `FULL` snapshot is sent to a client:

- until it has acknowledged a snapshot — so on joining;
- whenever its newest acknowledgement is more than **1000 ms** old;
- at least once every **5 seconds** regardless;
- whenever the server no longer holds the acknowledged tick's state;
- whenever the set of players differs from the baseline's — a delta can only
  describe players the baseline has, so a join or a leave goes out as `FULL`.

Otherwise the snapshot is a delta against the client's newest acknowledged
tick. A client that receives a delta whose `baselineTick` it no longer holds
**discards it and waits** for the next `FULL` — it never guesses. It also
discards any snapshot older than the newest it has applied.

**`EntityState` (variable length)**

| Type | Field | Notes |
| ---- | ----- | ----- |
| `u16` | `playerId` | |
| `u16` | `fieldMask` | Which fields follow, in ascending bit order |

Fields, always serialised in ascending bit order, present only if their bit is set:

| Bit | Field | Type | Size | Phase |
| --- | ----- | ---- | ---- | ----- |
| 0 | `position` | 3 × `f32` | 12 | 4 |
| 1 | `velocity` | 3 × `f32` | 12 | 4 |
| 2 | `yaw` | `u16` | 2 | 4 |
| 3 | `pitch` | `i16` | 2 | 4 |
| 4 | `stateFlags` | `u8` | 1 | 4 |
| 5 | `health` | `u16` | 2 | 5 (v4). **0–100** (`MAX_HEALTH`); `0` is dead. Above 100 → `REASON_INVALID_FIELD` |
| 6–15 | reserved | — | — | must be zero |

In a `FULL` snapshot every implemented bit — 0 to 5 — is set. In a delta, only
changed fields are set; a player with no changes is omitted from the entity list
entirely.

Every player's health is sent to everyone: a remote client needs it to draw a
death, and the server's rewind needs the same record (§4.5).

**`stateFlags` (bit 4)**

| Bit | Meaning |
| --- | ------- |
| 0 | Grounded |
| 1 | Crouched |
| 2 | Sprinting |
| 3 | Reloading (v4) — the weapon is mid-reload. For drawing other players |
| 4 | Aiming (v4) — Aim was held in the last command applied. For drawing other players |
| 5–7 | Reserved, zero |

> **OPEN:** entity kinds other than players (projectiles, pickups) are not in
> v1. Adding them requires an entity-type discriminator and a version bump.
> Depends on **Q5, Q6**.

### 5.4 `S_PONG` (`0x84`)

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x84` | |
| 1 | `u32` | `clientTimeMs` | Echoed verbatim from `C_PING` |
| 5 | `u32` | `serverTimeMs` | Server time at send |

Size 9 bytes exactly. `RTT = clientNow − clientTimeMs`.

### 5.5 `S_PLAYER_JOIN` (`0x85`)

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x85` | |
| 1 | `u16` | `playerId` | |
| 3 | `str(n)` | `displayName` | From the **verified** token. Max **32** bytes |

Sent for every player present when a client joins — the client itself included,
in the order §3 gives — and for each player that joins afterwards.

**`displayName` is untrusted text, and clients render it as text** (SEC-8). The
server issues every name, and sanitises it first: Unicode NFC; control,
invisible and bidirectional-override characters removed; runs of whitespace
collapsed to one space and the ends trimmed; truncated to 32 bytes at a
character boundary. A name with nothing printable left becomes
`player-<playerId>`. Markup characters such as `<` survive as text — sanitising
is not escaping — so a client **never** interprets a name as HTML: the browser
client draws it with canvas `fillText` and DOM `textContent`, and sanitises it
again on receipt. Until Phase 7 the requested name is the development token
(§4.1).

### 5.6 `S_PLAYER_LEAVE` (`0x86`)

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x86` | |
| 1 | `u16` | `playerId` | |
| 3 | `u16` | `reasonCode` | §7 |

Size 5 bytes exactly.

### 5.7 `S_COMBAT` (`0x87`, v4; `HIT` and `DEATH` extended in v5)

One combat event the server decided. Sent after the tick that produced it, and
before that tick's snapshot when one is due. Every field is the server's.

| Offset | Type | Field | Notes |
| ------ | ---- | ----- | ----- |
| 0 | `u8` | `type` = `0x87` | |
| 1 | `u8` | `kind` | **1–5**, below. Anything else → `REASON_INVALID_FIELD` |
| 2 | — | payload | By `kind`; each kind has one exact size |

| Kind | Name | Sent to | Payload | Size |
| ---- | ---- | ------- | ------- | ---- |
| 1 | `SHOT` | everyone, the shooter included (since 2026-12-24, below) | `shooterId` `u16`, `serverTimeMs` `u32` (the tick it was fired on), `end` 3 × `f32` (where it stopped), `outcome` `u8` (0 nothing in range, 1 the map, 2 a player) | **21** |
| 2 | `HIT` | the shooter | `victimId` `u16`, `damage` `u16`, `zone` `u8` (1 body, 2 head), `flags` `u8` (bit 0 `KILLED`; bits 1–7 zero), `point` 3 × `f32` (v5: where the round struck) | **20** |
| 3 | `DAMAGED` | the victim | `attackerId` `u16`, `damage` `u16`, `zone` `u8`, `health` `u16` (left after it, 0–100), `attackerPosition` 3 × `f32` (their feet when they fired) | **21** |
| 4 | `DEATH` | everyone | `victimId` `u16`, `killerId` `u16`, `flags` `u8` (bit 0 `HEADSHOT`; bits 1–7 zero), `respawnMs` `u16`, `shotYaw` `u16` (v5: the yaw the killing round was fired along, quantised, §1.2) | **11** |
| 5 | `RESPAWN` | everyone | `playerId` `u16`, `position` 3 × `f32` (feet), `yaw` `u16` (quantised, §1.2) | **18** |

Player ids are `1`–`65534` (§5.1); `0` or `65535` → `REASON_INVALID_FIELD`.

- **`SHOT`** lets the others draw a remote player's muzzle flash and tracer.
  `serverTimeMs` lets a client play it when its playback time (§5.3) reaches
  the shot, so the flash comes from where the shooter is drawn.
- **`SHOT` to its shooter** (2026-12-24, version 5 kept by the developer's
  approval, `CLAUDE.md` §7) is the only word a shooter has of where their round
  stopped. A client has drawn its own shot already when it fired — flash,
  tracer, sparks — so it takes one thing from it, at once and not at the
  playback time: with `outcome` 1 it marks the map at `end`. It marks nothing it
  only predicted, so a shot the server never fired, one that struck a player, and
  one fired from a position since corrected cannot leave a false mark.
  **Mixed versions:** a client from before ignores a `SHOT` with its own id. A
  client from after, on a server from before, is sent none, and only lacks the
  marks of its own shots.
- **`HIT`** is the only source of the shooter's hit marker. A client never
  shows one for a hit it only predicted. `point` (v5) is the `end` everyone
  else gets in the same shot's `SHOT`. It was added while a shooter was sent no
  `SHOT` of their own, and stays the only source of their hit effect.
  Like `end`, it lies on the victim as the shooter saw them (§4.5).
- **`DAMAGED`** drives the victim's damage indicator, which points at
  `attackerPosition`.
- **`DEATH`**: `respawnMs` is `RESPAWN_DELAY_MS` (3000). A tick's damage is
  applied in the order its shots were fired; the killer is the player whose
  damage took the victim's health to 0. `shotYaw` (v5) is for drawing only:
  every client drops the body the same way, along the shot. A client that joins
  or resumes while someone is already dead has had no `DEATH`, and draws them
  fallen backward.
- **Order.** For one shot, `SHOT` comes before the `HIT`, `DAMAGED` and `DEATH`
  it caused, so a `DEATH` whose `killerId` is the last `SHOT`'s shooter says
  that round was the lethal one.
- **`RESPAWN`** is sent when the player is placed. Their health and
  ammunition are full again from that moment; the snapshots carry it.

Shots are resolved tick by tick: every shot fired on a tick is resolved
against the world as it stood, then all of their damage is applied, so two
players who shoot each other on the same tick can both die (a trade).

---

## 6. Validation

Applied **in this order**, before any field is interpreted:

| # | Check | Failure |
| - | ----- | ------- |
| 1 | Frame is binary, not text | `REASON_PROTOCOL_ERROR` |
| 2 | Frame length ≤ `MAX_FRAME_BYTES` (**8192**) | `REASON_MESSAGE_TOO_LARGE` |
| 3 | Frame length ≥ 1 | `REASON_PROTOCOL_ERROR` |
| 4 | Type id is a known **client → server** id | `REASON_UNKNOWN_MESSAGE` |
| 5 | Handshake completed, unless type is `C_HELLO` | `REASON_PROTOCOL_ERROR` |
| 6 | Frame length matches the type's declared size | `REASON_BAD_LENGTH` |
| 7 | Rate limit for this type not exceeded | `REASON_RATE_LIMITED` |
| 8 | Every field within its documented domain | `REASON_INVALID_FIELD` |

Every failure is a **clean close** — send `S_REJECT` where the connection is
still usable, then `close(4000 + reasonCode)`. Never throw out of the read path.
Never process a partially validated message.

**Version before length (step 6, v3).** A `C_HELLO` whose `protocolVersion`
(offset 1) is not the server's is not judged by this version's length rule: its
layout is another version's, so its length means nothing here. It goes straight
on to the version check and is refused with `REASON_VERSION_MISMATCH`, which is
what an outdated client needs to hear, rather than `REASON_BAD_LENGTH`.

**Transport ceiling (below step 2).** A WebSocket implementation assembles a
whole message before it can be inspected, so a server also sets a hard transport
limit to bound the memory one frame can cost. NULLPOINT's server uses
**8 × `MAX_FRAME_BYTES` (65 536 bytes)**. A frame above `MAX_FRAME_BYTES` but
within that ceiling reaches step 2 and gets `S_REJECT` + `4006` as above. A
frame above the ceiling is refused by the transport while it is still being
read and closed with the standard WebSocket code **`1009`** ("message too
big"), with no `S_REJECT`, because the frame never becomes a message. A client
must treat `1009` exactly as it treats `4006`. No conforming client can produce
either, since it never builds a frame over `MAX_FRAME_BYTES`.

**Browser origin (before step 1).** A browser always sends `Origin` on a
WebSocket handshake, and page script cannot change or remove it. The server
admits a handshake only if its `Origin` is absent (not a browser) or exactly
matches an entry on its allowlist — by default the local development client,
`http://localhost:5173` and `http://127.0.0.1:5173`, and `vite preview` on
port 4173. Anything else, including `null`, is refused with HTTP `403` (§3).

### 6.1 Rate limits

Token bucket per connection, per message type. Initial values:

| Type | Sustained | Burst |
| ---- | --------- | ----- |
| `C_HELLO` | 1 per connection | 1 |
| `C_INPUT` | 90 / s | 720 |
| `C_PING` | 4 / s | 24 |
| `C_LEAVE` | 1 per connection | 1 |
| `C_SHOT` | 30 / s | 160 (v4) |

The sustained rates sit above what the client sends — at most 60 `C_INPUT`
(§4.2), 2 `C_PING` (`PING_INTERVAL_MS` 500) and 11.7 `C_SHOT` (700 rounds a
minute) a second — so that jitter is never mistaken for a flood. A client that
sends `C_SHOT` faster than its weapon can fire gains nothing even inside the
limit: a report with no shot behind it is discarded (§4.5).

Each burst is **12 s** of that traffic: the 10 s idle timeout and a fifth more.
The server lets a connection be silent for up to that timeout, so it must also
accept that much traffic arriving at once — after a stall at either end, or
bunching in transit — or a client it was willing to wait for is closed as a
flooder the moment it catches up. Phase 4 found exactly that with the original
bursts (120 and 8): a browser that was held up for a few seconds was closed with
`REASON_RATE_LIMITED` once its pings arrived together. A flood is still
refused once its burst is spent: one sending input at 120 Hz in 24 s.

### 6.2 Field domains

| Field | Domain |
| ----- | ------ |
| `protocolVersion` | must equal server's |
| `idToken` length | 1 – 4096 |
| `resumeToken` | any 16 bytes. Never rejected: one that resumes nothing joins a new player (§3.1) |
| `S_WELCOME` `flags` | bits 1–7 zero; checked by the client (`REASON_INVALID_FIELD`) |
| `commandCount` | 1 – 8 |
| `buttons` | bits 11–15 must be zero (v4; bits 10–15 in v2–v3) |
| `sequence` | strictly increasing within a message; a message's newest `sequence` ≥ the newest already received on the connection (overlap with earlier messages is allowed and ignored, §4.2) |
| `ackSnapshotTick` | ≤ server's current tick |
| `pitch` | −32767 – 32767 (decodes to ±π/2) |
| `C_SHOT` `shotIndex` | 0 – 3 |
| `C_SHOT` `cameraOffset` | length ≤ 6000 mm (`CAMERA_REPORT_MAX_REACH`, 6 m) |
| `C_SHOT` `sequence`, `viewTimeMs` | any value: a stale report is discarded and a view time is clamped to the rewind window (§4.5), neither refused |

Checked by the client on what the server sends (`REASON_INVALID_FIELD`):

| Field | Domain |
| ----- | ------ |
| `S_SNAPSHOT` `self.weaponState` | 0 – 3 |
| `S_SNAPSHOT` `self.cooldown`, `self.reloadRemaining` | finite (not NaN, not ±∞) |
| `S_COMBAT` `HIT.point` | finite (not NaN, not ±∞) (v5) |
| entity `health`; `S_COMBAT` `health` | 0 – 100 |
| `S_COMBAT` `kind` | 1 – 5 |
| `S_COMBAT` `zone` | 1 – 2 |
| `S_COMBAT` `outcome` | 0 – 2 |
| `S_COMBAT` `flags` | bits 1–7 zero |
| `S_COMBAT` player ids | 1 – 65534 |

Out-of-domain values are **rejected, not clamped**, on the server's read path.
Clamping is for values the server itself derives; a client sending an
out-of-domain field is a protocol violation. A client clamps what it is about
to send instead: it shortens a camera offset to just under 6 m before
quantising it, so rounding cannot carry it over.

---

## 7. Reason codes

`u16`. WebSocket close code is `4000 + reasonCode` (inside the 4000–4999
application range).

| Code | Name | Meaning |
| ---- | ---- | ------- |
| 0 | `REASON_NORMAL` | Graceful close |
| 1 | `REASON_PROTOCOL_ERROR` | Message out of sequence or malformed framing |
| 2 | `REASON_VERSION_MISMATCH` | `protocolVersion` differs from server |
| 3 | `REASON_UNKNOWN_MESSAGE` | Unrecognised or wrong-direction type id |
| 4 | `REASON_BAD_LENGTH` | Length does not match the type |
| 5 | `REASON_INVALID_FIELD` | A field outside its documented domain |
| 6 | `REASON_MESSAGE_TOO_LARGE` | Frame over `MAX_FRAME_BYTES` |
| 7 | `REASON_RATE_LIMITED` | Token bucket exhausted |
| 8 | `REASON_AUTH_FAILED` | Firebase ID token missing, invalid or expired |
| 9 | `REASON_HANDSHAKE_TIMEOUT` | No `C_HELLO` within 5000 ms |
| 10 | `REASON_TIMEOUT` | No traffic within 10000 ms — the player is suspended (§3.1). In `S_PLAYER_LEAVE`: a suspended player was not resumed within the grace |
| 11 | `REASON_ROOM_FULL` | Room at capacity — `MAX_PLAYERS_PER_ROOM` (8) players |
| 12 | `REASON_SERVER_SHUTDOWN` | Server stopping |
| 13 | `REASON_KICKED` | Removed by the server |
| 14 | `REASON_INTERNAL_ERROR` | Server fault; not the client's doing |

On `REASON_VERSION_MISMATCH` the client must show "update / reload required" and
must **not** reconnect automatically.

---

## 8. Bandwidth

**Measured** in Phase 4, replacing the earlier estimate: 8 clients in one room
on MAP01 against the real server (`tests/integration/netclient.test.ts`,
"measures snapshot bandwidth"), per client, payload bytes before WebSocket
framing. KiB = 1024 bytes.

Full player entity: `2 + 2 + 12 + 12 + 2 + 2 + 1` = **33 bytes**.
Snapshot header: **19 bytes**. A snapshot carries every player *including the
recipient* (§5.3), so a room of *N* sends *N* entities, not *N* − 1 — the
earlier estimate undercounted by one.

| Case (8 players) | Bytes / snapshot | Down at 20 Hz |
| ---------------- | ---------------- | ------------- |
| `FULL` (worst case) | 19 + 8×33 = **283** | **5.53 KiB/s** |
| Delta, everyone running and turning | **254** (mean) | **4.97 KiB/s** |
| Delta, nobody moving | **19** (header only) | **0.37 KiB/s** |

While everyone was moving, no `FULL` snapshot was needed (0 % of snapshots):
they come only on joins, leaves, a stale acknowledgement and the 5 s refresh.
Movement changes position, velocity and yaw every tick, so a moving player's
delta entity is 30 of the 33 bytes; delta encoding pays for itself on players
who stand still, not on players who run.

Up: `6 + 4×10` = **46 bytes** per `C_INPUT` in steady state (one new command
and three redundant ones) at 60 a second ≈ **2.7 KiB/s**, plus `C_PING` at
5 bytes twice a second.

A room holds at most **8** players (Q1), so the `FULL` row is the ceiling.

The wire format caps a FULL snapshot at a number of entities which any future
room limit must stay under (`MAX_FULL_SNAPSHOT_ENTITIES` in
`shared/src/protocol/constants.ts`): **247** in v3, `floor((8192 − 19) / 33)`.

### 8.1 v4 (Phase 5)

The table above was measured on v3. v4 adds, by construction:

- **Snapshot header 37 bytes** (19 + the 18-byte `self` block), and a **full
  entity of 35 bytes** (33 + `health`). An 8-player `FULL` is
  37 + 8 × 35 = **317 bytes**, 6.19 KiB/s at 20 Hz. The entity cap becomes
  `floor((8192 − 37) / 35)` = **233**.
- A delta pays the 18 `self` bytes always, and 2 bytes per player whose health
  changed. Health changes only when someone is hit or respawns, so the moving
  delta grows by about the header. **Measured** (2026-12-21, the same test as
  above, on v4, per client):

  | Case (8 players) | Bytes / snapshot | Down at 20 Hz |
  | ---------------- | ---------------- | ------------- |
  | `FULL` (worst case) | 37 + 8×35 = **317** | **6.19 KiB/s** |
  | Delta, everyone running and turning | **277.8** (mean) | **5.42 KiB/s** |
  | Delta, nobody moving | **37** (header and `self`) | **0.72 KiB/s** |

  No `FULL` was needed while everyone was moving (0 %), and no client's
  prediction was corrected.
- `S_COMBAT`: a player firing continuously sends every client, their own included, one 21-byte
  `SHOT` per round, 11.7 a second — about 0.24 KiB/s per firing player per
  recipient. `HIT`, `DAMAGED`, `DEATH` and `RESPAWN` are a few a second at
  most.
- Up: one 16-byte `C_SHOT` per round, about 0.18 KiB/s while firing.

### 8.2 v5 (Phase 5)

By construction: 12 bytes more per `HIT`, to the shooter only — at most 11.7 a
second, 0.14 KiB/s while every round lands — and 2 more per `DEATH`. Snapshots
are unchanged.

---

## 9. Testing requirements

Binding, per `CLAUDE.md` §9:

- **Every message type has a round-trip encode/decode test** — encode a known
  value, decode it, assert structural equality.
- Every message type has a **malformed input** test: truncated by one byte,
  over-long by one byte, wrong type id, reserved bits set.
- `MAX_FRAME_BYTES` + 1 is rejected without allocating a parse buffer.
- Quantisation round-trip: yaw and pitch survive encode → decode within the
  documented precision, at the boundaries (`0`, `±π`, `±π/2`) and across wrap.
- Delta/baseline: a client that misses the baseline and receives only deltas
  recovers correctly on the next `FULL`.
- Sequence handling: duplicate, replayed and overlapping `sequence` values are
  ignored without corrupting state; out-of-order ones (§4.2) disconnect with
  `REASON_INVALID_FIELD`.
- Encoding refuses what the wire cannot represent: a value outside its field's
  width, a non-finite number, a string over its byte cap, a `fieldMask` bit
  with no value, a frame over `MAX_FRAME_BYTES`.
- Every reason code is reachable and produces a clean close in an integration
  test.
- Resumption (§3.1): a dropped or silent player is suspended, unannounced, and
  resumed with the same id and the server's state; queued commands are never
  applied; expiry, `C_LEAVE`, a `1001` close, a violation and a spent token
  each end or refuse it as §3.1 says.
- Combat (v4): `C_SHOT` and every `S_COMBAT` kind round-trip, and each is
  refused truncated, over-long, with an unknown kind, out-of-domain fields and
  reserved bits set. Against a real server: the fire rate, magazine and reload
  hold however a client floods `C_INPUT` and `C_SHOT`; a report with no shot is
  discarded; walls stop shots; a shot resolved at the reported view time hits
  what the shooter saw, and the rewind holds at exactly `MAX_REWIND_MS`; death
  and respawn; and a suspended, resumed player fires no shot twice. With two
  real browsers: one player shoots the other and both screens show it.

---

## 10. Changelog

| Version | Date | Change |
| ------- | ---- | ------ |
| 1 | 2026-08-10 | Initial specification. Handshake, input, snapshot, ping, join/leave. Combat (`0x87`) and match state (`0x88`) reserved, not defined. |
| 1 *(clarification)* | 2026-12-19 | §6: documented the server's transport ceiling (65 536 bytes) and the `1009` close above it. **No version bump.** Nothing a conforming client sends or receives changes: no id, layout, field width, size limit or reason code changed, and a frame that large was already a protocol violation. Recorded so the document matches the server's behaviour (`CLAUDE.md` §7). |
| 1 *(clarification)* | 2026-12-19 | §3, §4.2, §6, §6.2, §7, §8, §9: **room capacity 8** (Q1) with `REASON_ROOM_FULL` after authentication; HTTP-level refusals (`403` origin, `503` capacity/failure); §4.2 brought into line with §6.2 — out-of-order sequences disconnect, and the cross-message rule is stated precisely (overlap allowed, going backwards not); encoder representability rules. **No version bump:** no id, layout, field width or size limit changed, `REASON_ROOM_FULL` already existed, §6.2 already called out-of-order sequences a violation, and no conforming client's traffic is affected. |
| **2** | 2026-12-19 | **Phase 4.** Wire changes, hence the bump: **`S_WELCOME` gains `mapId`** (`str(n)`, 1–32 bytes, offset 15; size `17 + n`, minimum 18) so a client never plays on a map the server is not running; **`buttons` bit 9 is `Walk`**, reserved bits are now 10–15; **bit 8 `Aim` is acted on by movement** (a meaning change). Clarifications, none of which change a byte: §1.2 position quantisation decided against, with the reason; §3 message order after the welcome and the browser client's timeout, abort and reconnect rules; §4.1 development-token display names; §4.2 send cadence (≤ 1 per frame, new commands + 3 redundant, max 8), holding and catch-up; §5.3 what `ackInputSequence` guarantees, the recipient included in every snapshot, `FULL` when the player set changes or the baseline is gone; §5.5 name sanitisation and text-only rendering (SEC-8); §6.1 rate limits checked against the client, and their bursts raised to cover the idle timeout (`C_INPUT` 120 → 720, `C_PING` 8 → 24; server policy, no byte changes); §3 and §5.1 the client builds its map and draws a frame before connecting, refuses a welcome naming any other map, and does not count time its own page was stalled against the handshake timeout; §8 measured. |
| **3** | 2026-12-19 | **Phase 4, session resumption** (§3.1) — manual playtesting found a player switching browser tabs reset to a spawn: the background tab's timers were throttled, the idle timeout closed it, and its reconnect joined a new player. Wire changes, hence the bump: **`C_HELLO` gains `resumeToken`** (16 bytes after `idToken`; size `21 + n`, minimum 21); **`S_WELCOME` gains `flags`** (bit 0 `RESUMED`, bits 1–7 reserved) **and `resumeToken`** (size `34 + n`, minimum 35); the transport closing (other than `1001`) or `REASON_TIMEOUT` now **suspends** the player for 120 s instead of removing them (a meaning change). Rules: §6 step 6 refuses another version's `C_HELLO` with `REASON_VERSION_MISMATCH` before judging its length, and the client checks a welcome's version before its length, so a v2 peer hears the right reason; §3 the client sends a ping from arriving snapshots when its timers are throttled. |
| **4** | 2026-12-21 | **Phase 5, combat** — server-authoritative hitscan, health, ammunition, death and respawn (`PROJECT.md` Q4–Q7). Wire changes, hence the bump: **`buttons` bit 10 is `Reload`**, reserved bits are now 11–15, and **bit 7 `Fire` is acted on** (a meaning change; §4.2.2); new **`C_SHOT` (`0x06`, 16 bytes)** reporting a shot's camera offset and view time (§4.5); **`S_SNAPSHOT` gains an 18-byte `self` block** at offset 18 (header 19 → 37 bytes), **entity `health` (bit 5) is active** and set in every `FULL` (full entity 33 → 35 bytes), **`stateFlags` bits 3 `Reloading` and 4 `Aiming`**; new **`S_COMBAT` (`0x87`)** with kinds `SHOT`, `HIT`, `DAMAGED`, `DEATH` and `RESPAWN` (§5.7). Rules: the weapon steps once per applied command and never on held or idle ticks; dead players' buttons are ignored; a respawn is a second exception to the `ackInputSequence` contract; a suspended player keeps their combat state and can be shot; §6.1 `C_SHOT` rate limit (30/s, burst 160); §6.2 the new domains, client-side checks included; §8.1 v4 sizes, computed. Also: a blank line inside this table, which split it in two, removed. |
| **5** | 2026-12-23 | **Phase 5, death and hit effects** — asked for in the first two-browser playtest. Wire changes, hence the bump: **`HIT` gains `point`** (3 × `f32`; 8 → 20 bytes), the server's own hit position, because the shooter is sent no `SHOT` for their own round and a client must not invent one; **`DEATH` gains `shotYaw`** (`u16`; 9 → 11 bytes), so every client drops the body the same way (§5.7). Clarification: the order of the events one shot causes. Nothing the server decides changes: hits, damage, death and respawn are resolved exactly as in v4. |
| 5 *(exception)* | 2026-12-24 | §5.7: **`SHOT` is sent to its shooter as well.** Bullet marks are to lie where the server says a round struck, and a shooter was never told. **No version bump, by the developer's explicit approval** (`CLAUDE.md` §7): no id, layout, size, field meaning or enum value changed, only who receives the message. Compatible both ways, and tried both ways with the client and server of `e461665`. |

Every future entry states what changed and why. A protocol change without an
entry here is an incomplete change.
