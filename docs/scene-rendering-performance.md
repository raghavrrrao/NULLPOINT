# Drawing the scene: where the time goes, and what is proposed

**Status: a proposal, 2026-12-24. Nothing here is built; it waits for the developer's review.** Every figure is **measured** unless marked **estimated**.

## 1. In short

- **Drawing is the largest part of the page's own code**: about 2.4 of 4.1 ms a frame, with eight players firing in IRON VEIL.
- **The cost is processor time spent issuing and searching for draws, not the graphics card.** The card needs about 5 of its 16.7 ms.
- **Proposed: two small changes.** Skip the characters' bones when looking for things to draw, and join the scenery into fewer meshes.
- **In trial builds, p95 fell from 6.05 to 5.58 ms.** All ten runs with the changes were below 6 ms, the worst 5.81. Without them three of ten were.
- **The picture is the same.** In frozen frames at most 75 of 2,073,600 pixels differ. Drawing the unchanged scene twice differs by up to 48.

## 2. How it was measured

- This laptop's GTX 1650, 1920 × 1080, IRON VEIL, eight players firing, 18 s a run. The production build with timers added, in a scratch folder. The game's rendering code was not changed.
- **Within one run**, the scene switched between variants every six frames, with the unchanged scene on both sides of each. The laptop's speed drifts, and this lets both share the
  same moment. 16 runs, about 200 blocks a variant.
- **Whole runs**, for the final figure: the changes on for good, no timers inside drawing, ten runs with and ten without, in alternating order.
- The timers raise the within-run figures (p95 6.52 unchanged, against 6.05 in whole runs). Compare only within a table.
- These are automated runs, not the developer's own browser.

## 3. What is in the scene

| | Things in the tree | Draws a frame, main picture | Draws a frame, shadows |
| - | -: | -: | -: |
| Scenery (never moves) | 40 | 29 | 19 |
| Characters (bodies, eyes, brows) | about 640 | 13 | 8 |
| Rifles | in the above | 4 | 8 |
| Effects and name tags | about 28 | 10 | 0 |
| **Together** | **745** | **56** | **35** |

Of the 745, 655 belong to the eight characters, and about 520 of those are bones, which cannot be drawn.

## 4. What each part costs

### 4.1 By part, ms a frame

| Part | Average | Slowest 7 % of frames |
| - | -: | -: |
| All of drawing | 2.47 | 4.02 |
| – shadow pass, whole | 0.83 | 1.26 |
| – – draws: characters / rifles / scenery | 0.21 / 0.07 / 0.14 | 0.33 / 0.12 / 0.20 |
| – – the rest: walking the tree, choosing materials, timers | 0.41 | 0.61 |
| – main draws: scenery / characters / effects / rifles / tags | 0.29 / 0.28 / 0.13 / 0.05 / 0.03 | 0.50 / 0.52 / 0.22 / 0.10 / 0.05 |
| – final matrices: characters / scenery / effects | 0.29 / 0.04 / 0.02 | 0.46 / 0.06 / 0.02 |
| – bone matrices for the card | 0.13 | 0.18 |

### 4.2 Shadows

- **The shadow map is redrawn every frame**, 2048 × 2048, including the 19 scenery draws that never change by themselves. It follows the player, so it cannot simply be drawn once.
- **Casting costs** 0.44 ms a frame [0.37 to 0.52] and 0.5 ms of the card's time. That is the most any change to shadows could save, and it would mean having none.
- **Receiving costs the processor nothing measurable**, and about 0.5 ms of the card's time, which is not short.

### 4.3 What moves and what does not

- Scenery is 48 of 91 draws, though it never moves. It is split by material, by whether it gives cover, and into 20 m squares, so that squares out of view are skipped. On a map this small
  that saves the card nothing measurable and costs the processor draws.
- Its matrices are already left alone: 0.04 ms a frame.
- **The characters' final matrices (0.29 ms) are not repeated work.** 84 % of the other players' bone matrices still change in that step, so it cannot be skipped.

## 5. What was tried

Change against the unchanged scene, with the 95 % interval.

| Trial | Drawing, ms a frame | p95 of the page's code, ms | Verdict |
| - | -: | -: | - |
| No shadows at all (a limit, not an option) | −0.44 [−0.52, −0.37] | −0.74 [−0.90, −0.53] | |
| **A. Skip bones when drawing** | −0.10 [−0.19, −0.02] | −0.34 [−0.56, −0.16] | **Proposed** |
| Join scenery for shadows only: 19 draws to 2 | −0.07 [−0.16, +0.02] | −0.04 [−0.25, +0.19] | Not enough alone |
| **B. Join scenery for both**: about 34 draws fewer | −0.16 [−0.24, −0.07] | −0.20 [−0.47, −0.01] | **Proposed** |
| Draw all rifles as one (instancing) | +0.09 [+0.01, +0.17] | −0.02 [−0.27, +0.15] | Rejected: no gain |
| A, B and rifles together | −0.38 [−0.46, −0.31] | −0.56 [−0.81, −0.37] | Rifles add nothing alone |

Also tried in a shorter series, too noisy for exact figures: shadows redrawn every second frame gained about as much as B, and **would make characters' shadows lag behind them**. Not proposed.
Turning off receiving, and freezing the scenery's matrices, gained nothing.

**Whole runs, A and B on for good:**

| | p95 of each run, ms | Average p95 | Average frame | Draws, average / most |
| - | - | -: | -: | -: |
| Now | 5.97 6.25 5.97 6.16 6.00 6.03 6.06 5.77 6.06 6.26 | 6.05 | 3.95 | 92 / 121 |
| With A and B | 5.27 5.61 5.65 5.81 5.72 5.64 5.46 5.57 5.62 5.48 | **5.58** | **3.66** | 60 / 81 |

The chance of a difference this large by luck is below 1 in 1,000.

## 6. The proposal

### A. Skip bones when looking for things to draw

Three.js walks the whole tree twice a frame, once for shadows and once for the picture, asking of every bone whether it can be drawn. Marking a bone invisible ends that walk at once. The
body still follows its bones, because three.js does not look at that mark when bending a body.

- Only branches holding nothing drawable are marked. The path to the hand that carries the rifle stays as it is.
- Where: once, when a character is built, in `packages/client/src/character/`. A few lines and a unit test.
- Risk: something attached later to a marked bone would not be seen. The test would name the rule.

### B. Join the scenery into fewer meshes

- One mesh a material for the picture, in place of one for each material, square and kind. One more, positions only, for shadows, with the faces the shadow pass draws today.
- Where: `packages/client/src/world/MapDressing.ts`, and the few map boxes that cast shadows in `Arena.ts`. Collision is not touched.
- Cost: about 1 to 2 MB more graphics memory (**estimated**).
- **For the larger map** the size of the squares has to be measured again. Joining everything is right for this map's size and may not be for 56 × 44 m.
- MAP01 has no such scenery, so its picture meshes stay as they are. Its joined shadows have **not been tried**.

### Order, and how it would be judged

1. A, then B, each with pictures before and after and the full tests.
2. The official benchmark, three valid firing runs on each map, all below 6 ms at p95. Then the developer's own run.

## 7. What this does not promise

- **The room is about 0.4 ms**, not large. When the laptop runs its processor slowly, single frames will still take more than 6 ms; the budget is on p95.
- The trial is a prototype. The finished change should do the same, and has to be measured again.
- The next largest part is posing the other players and showing their shots, 0.8 ms a frame. It is not drawing, so it is left out here.
