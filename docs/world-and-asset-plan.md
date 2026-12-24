# World architecture and asset pipeline

**Status: approved by the developer on 2026-12-23, with conditions (§8). Built as far as the test
prop, a crate, and accepted as built the same day.** What exists is described in
`ARCHITECTURE.md` §8.5 and §9. Marked **later** below: agreed, but not built. *Since 2026-12-24 the first slice of IRON VEIL is
built on it, with textured materials and a sky.*

## 1. The aim

Maps that look finished, on a GTX 1650 with 4 GB and a laptop with 8 GB, without touching how
the game plays. The server must not notice.

Two budgets are nearly spent before there is any environment (8 players, MAP01, GTX 1650):

| | Used | Budget |
| - | - | - |
| Page's own code, p95 | 7.6 ms | 6 ms |
| Draw calls, worst | 261 | 300 |

GPU time and triangles have ample room. So the design saves **draw calls and script**, and spends
triangles freely.

## 2. World architecture

### What stays

`GameplayMap` in `shared/src/map`: bounds, spawns and solid boxes. It is still the only thing that
collides, on the server and in prediction. No mesh colliders, no change to movement or shots.

### What is new: placed models, in the client only

A map's list of placed models. It says which boxes each solid-looking model stands for:

```ts
interface Placement {
  readonly model: string;                 // a slug in the asset manifest
  readonly position: readonly [number, number, number];
  readonly yaw: number;                   // quarter turns for anything solid
  readonly covers: readonly string[];     // names of ArenaBoxes; empty for decoration
}
// MapDefinition.placements: readonly Placement[]
```

**Later:** `environment`, the light that all metal reflects. Nothing metal is placed yet.

- **A box that a model covers is no longer drawn**, and still collides. A box nobody covers is
  drawn grey, as today. So a map can be dressed piece by piece, and always plays.
- **A test holds model and box together, to 5 cm**, from the sizes the pipeline records. Anything
  solid that covers no box fails. Another fires 400 rounds at each covered box, and none may stop
  more than 5 cm from what is seen.
- A dressing cannot create a collider: the code that builds it is never given the physics world, and a
  test counts the colliders with and without it.
- If a model does not load, its boxes are drawn grey and the round goes on.

### Drawing it

- **One merged mesh for each material and zone** of about 20 × 20 m, whatever models it came from. This was one
  `InstancedMesh` for each model until 2026-12-24; script time follows the number of draw calls, and it was over its budget
  (`BENCHMARK.md` §4.5). Without zones, a material used across the map would never be culled.
- **Few materials, shared by name.** A model names its material ("concrete-a"); the client holds
  one copy of each, with its textures; `painted` has none and takes its colours from
  the model's vertices. Models carry no textures of their own. This is the same
  rule that has just taken character textures from eight copies to one.
- Decoration casts no shadow. One sun, as now.
- Everything is loaded before the player joins, so nothing hitches in play.

Not chosen: one merged mesh a map (cheapest to draw, but slow to change and never culled), and
three.js's `BatchedMesh` (culls each piece, at a cost in script, where the budget is short). It
is the fallback if zones are not enough.

## 3. Asset pipeline

```
 a Blender script  ──►  model.glb  ──►  check  ──►  optimise  ──►  assets/build/<slug>.glb
 (or a .blend, or       (committed)                               (not committed)
  a downloaded model)                                     └────►  assets/manifest/<slug>.json
                                                                  (committed: sizes, triangles)
```

Each asset has a folder, `assets/source/models/<slug>/`, with `build.py`, the `model.glb` it
makes, and `asset.json`: solid or decoration, its size, its budget, and its entry in
`ASSET_CREDITS.md`.

**The exported `model.glb` is committed as a source file.** Then building the game needs only
Node; Blender is needed only to change a model.

| Command | Does |
| - | - |
| `npm run blender -- <script.py>` | Runs Blender without its window. **Works today** |
| `npm run assets` | Checks and optimises, one asset at a time. `dev`, `build` and `benchmark` run it first |
| `npm run assets -- --check` | Checks only |

**An asset is refused, with the reason, if:**

- its size differs from `asset.json` by more than 1 cm (this catches wrong scale and wrong axes);
- its origin is not at the middle of its foot (**later**, for wall and floor pieces: a floor corner);
- it has a scale or rotation left on a node, normals missing, or a material name nobody knows;
- it has textures, a skeleton or an animation, or vertex data that nothing reads;
- its material takes colours from the vertices and they are missing, or all white;
- it is over its budget of triangles;
- Khronos's validator finds an error or a warning, before or after optimising;
- a downloaded one has no entry in `ASSET_CREDITS.md`.

Each has a test, and one test builds the same asset twice and compares the bytes.

**Optimising:** weld, remove what is unused, and store positions compactly (`KHR_mesh_quantization`,
which three.js reads without a decoder). No Draco: it needs a decoder at runtime and saves
download only, not memory.

**Axes.** Blender's front (−Y) arrives as glTF's +Z. The game's forward is −Z, so the client turns
a placed model half round once, at its root, as it does the character.

## 4. Textures

*Built 2026-12-24 for IRON VEIL: five tiling sets of 1024 × 1024 JPEGs, 84 MB on the card by calculation. Not compressed on the card.*

Measured since: [texture-compression.md](texture-compression.md). KTX2 takes a quarter of the memory but loads slower than PNG, so it is not
adopted yet, and the character uses 1024 PNGs; `ktx` replaces `toktx`. What follows is the earlier plan.

Uncompressed, a 2048 × 2048 texture takes 21 MB on the card, 1024 a quarter of that. The map's
budget is 250 MB: about 11 of the large ones.

- Surfaces: 1024 by default, 2048 only for the few tiling sets that cover most of the map.
- `toktx` compresses them and they stay compressed on the card. The higher-quality mode should take
  a quarter of the memory. **To be measured, not assumed**, on the character's and on one concrete set: memory
  on the card, file size, loading time, and pictures side by side.
- Reading them uses three.js's own loader and a decoder file from the `three` package. No new
  dependency, but it is more to download; the report will say how much.

## 5. Working in 8 GB

- One heavy program at a time. Scripts first: Blender starts without its window in 185 MB.
- Interactive Blender: Eevee, Solid view while modelling, textures at half size, one prop a file.
- Close Blender before starting the game, and the game before a benchmark.

## 6. The test prop: a crate ✅

It stands for `crate-tall` on the training map (`npm run dev`, then `?map=TRAINING`), a 1.5 m box right
of the way ahead from the start. No collision box changed. MAP01 has no models.

| Step | Result |
| - | - |
| `build.py` in Blender 5.2, no window | `model.glb`, 74.7 kB, the same bytes on every run |
| Khronos validator and the checks | Passes; 1,032 triangles of 1,600 allowed |
| Optimised | 41.0 kB |
| In three.js | Its size to 1 mm |
| In the game | One draw call and one for its shadow, as the grey box had |
| Against its box | Within 5 cm on every side, and wherever a round stops |

**What it taught.** The first export came out white: Blender had put a blank layer where the
colours belong. Every check passed, and only a picture showed it. The pipeline now refuses
that. So a new model is looked at in the game before it is called done.

## 7. The profile

GTX 1650, MAP01, one page and seven idle players; the development build, so the times are for comparison
with each other, not with `BENCHMARK.md`.

| Draw calls, shadows included | Before | Rifle merged |
| - | - | - |
| Rifles | **64** | 8 |
| Bodies | 48 | 48 |
| Map | 32 | 32 |
| The rest | 2 | 2 |
| **All** | **146** | **90** |

- **The rifle is now one mesh**, its colours in the vertices. Beside the old one, a pixel differs by half a level
  of 255 on average, and by 9 at most. One player is at most 9 draw calls, where it was 23.
- **It does little for script time**: about 0.2 ms of 2.9 a frame, near the difference between
  two runs. So draw calls are not what makes the script slow.
- **Characters are**: 0.9 ms a frame for the seven others, posing arms, feet and skeletons. That is
  the next place to look.
- **Bodies are drawn even out of view**, 24 calls for 8 players wherever the camera looks. Worth a proposal later.

## 8. Decisions, 2026-12-23

1. **Architecture and pipeline: approved in principle.** Collision stays the server's, and models stay
   apart from the `ArenaBox`es.
2. **Exported GLB files are committed.** Source and generated files stay clearly apart, and a
   build never needs Blender.
3. **glTF-Transform**: approved, for development only. 4.5.1. It brings the image library `sharp`; 37 MB
   in `node_modules`, nothing in the game.
4. **Khronos's glTF validator**: approved, for development only. 2.0.0-dev.3.10, the newest there is.
5. **The rifle**: merge only if a profile shows it worthwhile and it looks and behaves the same. §7.
6. **The crate** as the test prop. Nothing beyond it before the developer has seen this.
