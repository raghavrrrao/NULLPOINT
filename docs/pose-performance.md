# Character posing: where the time went, and what was changed

**Status: both changes approved and made, 2026-12-24; the results (§8) wait for the developer's review.** Each figure is
marked **measured** or **estimated**. Sections 1 to 6 are the profile and proposal from before the change.

## 1. In short

- **Posing eight characters takes 1.0 to 1.5 ms a frame**, about a third of the page's own code, and about 0.18 ms for each
  further player (measured).
- **The cause is repeated work, not the animation.** Solving one character's arms recalculates 352 bone matrices, and
  grounding their feet 202, on a skeleton of 69 nodes. The animation clips themselves are cheap, 0.15 ms for eight.
- **Proposed: two changes** that calculate each matrix once where it is now calculated many times. In a trial they cut posing by 43 %
  and the page's slow frames (p95) by 0.8 ms, 12 %, with every bone in exactly the same place (measured).
- **Not proposed:** a third change, which brought nothing measurable, and anything that would alter how characters move.
- Posing is not the largest part. Three.js's own drawing is, at 1.4 to 1.9 ms, and this proposal does not touch it.

## 2. How it was measured

- `npm run benchmark:pose`: this laptop's GTX 1650, Chromium without a window, MAP01, the benchmark's own course, 12 s a run
  after 4 s of warming up, nothing else heavy running. The code is not minified, so that its parts can be named.
- **These are not the baseline's figures.** `BENCHMARK.md` §4.0 is the developer's own browser: 4.87 ms mean, 6.30 ms p95 with 8 players. Here
  the same scene took 4.13 and 6.42. Compare columns within this document only.
- Parts are timed by wrapping the game's methods from outside. Each part's time leaves out the parts it calls.
- **The laptop's speed drifts.** The same eight-player run gave 1.39 and 1.67 ms of posing in one session, and 0.96 to 1.10 in
  the next. So the trials in §5 were run in turns, three times each, and only differences larger than the spread are claimed.

## 3. Cost by part and by number of players

Milliseconds a frame, measured, average of two runs.

| Part | 1 player | 2 | 4 | 8 | Each further player |
| - | -: | -: | -: | -: | -: |
| Arm solve (`weaponHold.ts`, `armIK.ts`) | 0.12 | 0.25 | 0.45 | 0.73 | 0.087 |
| Foot grounding (`footGrounding.ts`) | 0.09 | 0.17 | 0.32 | 0.54 | 0.064 |
| Animation clips (three.js mixer) | 0.04 | 0.07 | 0.10 | 0.15 | 0.016 |
| Placing the weapon (`weaponPose.ts`) | 0.02 | 0.04 | 0.05 | 0.08 | 0.009 |
| Torso (`torsoPose.ts`) | 0.01 | 0.02 | 0.02 | 0.03 | 0.003 |
| **Posing, together** | **0.28** | **0.54** | **0.94** | **1.53** | **0.18** |
| Three.js drawing | 1.00 | 1.24 | 1.47 | 1.74 | 0.106 |
| Final matrices of the whole scene | 0.12 | 0.16 | 0.20 | 0.30 | 0.026 |
| Bone matrices for the card | 0.01 | 0.02 | 0.06 | 0.10 | 0.013 |
| Interpolating the others | 0 | 0.01 | 0.02 | 0.04 | 0.005 |
| Game tick, network, rest of the frame | 0.68 | 0.69 | 0.68 | 0.62 | none |
| **All of the page's code** | **2.14** | **2.73** | **3.42** | **4.40** | **0.32** |

Posing is a seventh of the page's code with one player and a third with eight. It is over half of what each further player costs.

## 4. The cause

To ask three.js where a bone is, the code calls `getWorldPosition`, `getWorldQuaternion` or `worldToLocal`. Each of them first
recalculates every bone from the character's root down to that one. The arm solve asks many times in a row, and nothing above
the shoulders has moved between one question and the next.

| Matrices calculated a frame, 8 players (measured) | Now | A character | With both changes | A character |
| - | -: | -: | -: | -: |
| Arm solve | 2,816 | 352 | 752 | 94 |
| Foot grounding | 1,616 | 202 | 256 | 32 |
| Placing the weapon | 208 | 26 | 208 | 26 |
| Final matrices of the whole scene | 823 | – | 823 | – |
| **Together** | **5,463** | | **2,039** | **−63 %** |

- **Foot grounding** refreshes the whole skeleton before it measures the feet and again after it moves the pelvis. Measuring
  a foot already refreshes what is above that foot.
- **An independent check agrees.** Chrome's own profiler puts three.js's three matrix functions first, third and fourth among the
  page's functions: 0.97 ms of 2.92, in one run. The other entry among them is the browser's own work.

## 5. Proposal

**A. Foot grounding: drop the two whole-skeleton refreshes.** In `footGrounding.ts` only.

**B. Arm solve: work out what is above the shoulders once per solve**, and read the stored result afterwards. In `weaponHold.ts`
and `armIK.ts`.

**Expected benefit**, from a trial version laid over the game from outside, three runs each in turns (measured):

| 8 players, ms a frame | Now | A | A and B |
| - | -: | -: | -: |
| Foot grounding | 0.39 | 0.09 | 0.09 |
| Arm solve | 0.44 | 0.61 (see below) | 0.25 |
| **Posing, together** (range) | **1.03** (0.96–1.10) | 0.95 (0.82–1.18) | **0.59** (0.55–0.64) |
| Page's code, p95, without the timers (range) | **6.42** (6.39–6.45) | 5.81 (5.73–5.85) | **5.65** (5.39–5.78) |
| Page's code, mean, without the timers (range) | 4.13 (4.04–4.25) | 3.84 (3.68–3.98) | 3.80 (3.37–4.20) |

- **The p95 and posing gains of A and B together are clear**: the ranges do not overlap. The gain in the mean, 0.3 ms, is about as large as the
  spread, so it is likely but not shown.
- A does not touch the arm solve. Its 0.61 is the laptop's drift, and shows how far a single figure here can be off.
- **Estimated** for the developer's benchmark: 0.4 to 0.8 ms off the 6.30 ms p95. It is not a promise of more frames: the game already
  holds 60. It is room for the environment, under a budget of 6 ms.

**The poses do not change.** `tools/benchmark/poseProfile/parity.ts` compares every object of the shipped character over 3,240
poses, 4.1 million numbers: none differs, not in the last bit. A deliberate change of 0.002 % in one damping rate was caught,
in 1.7 million of them.

### Risks

| Risk | Guard |
| - | - |
| Other code may rely on foot grounding having refreshed the skeleton, and would read a position one frame old | Check every reader between grounding and drawing; parity test; the existing browser tests |
| A bone above the shoulders is moved during the solve one day, and the stored result is wrong | The parity test stays in the suite; a comment says what the solve may move |
| **Falling and dead bodies are not in the parity check**, nor is a character that moves between frames | Add both to it before changing anything |
| The final code differs from the trial, which switches methods off from outside, so the gain may differ too | Measure again, by the criteria below |

Movement, the server, the protocol and the hitboxes are not touched: the server does not run this code.

### Acceptance criteria

1. **Same poses**: 0 numbers different from the present code, over the 3,240 poses plus death and a moving character. The check becomes a
   test in the unit suite, and is shown to fail on a deliberate change.
2. **Less work**: at most 100 matrices a character in the arm solve (now 352) and 35 in foot grounding (now 202). A count does not depend
   on the machine, so this is a test too.
3. **Less time**, 8 players, old and new in turns, at least three runs each: posing at least 30 % lower, and p95 at least
   0.4 ms lower, with ranges that do not overlap.
4. **Nothing else moves**: unit, integration and complete browser suites pass, with no existing test changed. Weapon alignment and hitbox tests are among
   them.
5. **On the developer's machine**: `npm run benchmark -- --players 8` shows no metric worse than §4.0 beyond the usual variation, and the
   characters look the same to the developer.

If a criterion fails, the result is reported and the change is not kept on the strength of the others.

## 6. Looked at, and not proposed

- **Letting the 40 finger bones keep their matrices.** 240 fewer matrices a frame with 8 players and identical poses, but no gain in time: p95 5.56
  against 5.65, mean 3.80 both. Not worth a special case.
- **Posing distant or unseen characters less often.** It could save more, but it changes animation: shadows of characters out of view, and
  steps at a distance. It would need the developer's approval as a change of behaviour.
- **Three.js's drawing**, the largest part. It follows the number of draw calls, about 8 a player. Worth its own profile later; not
  part of this proposal.

## 7. Repeating it

```
npm run benchmark:pose -- time:1 time:2 time:4 time:8       # cost by part
npm run benchmark:pose -- count:8:before count:8            # matrices, before and after
npm run benchmark:pose -- off:8:before off:8 off:8 off:8:before
node --experimental-strip-types tools/benchmark/poseProfile/parity.ts
```

`before` builds the page with the posing code of `e461665`, read from Git, and everything else as it is now. The trial version of §5 is
gone: the real change replaced it. Reports go to `tmp/benchmark/pose/`, which is not committed.

## 8. Results of the change

**What changed**, in three files and nowhere else: `footGrounding.ts` no longer refreshes the whole skeleton; `weaponHold.ts` works out the
chest and the weapon once at the start of a solve and reads them from there; `armIK.ts` takes the chest as its caller left it.

**Work** (measured; the same on every machine)

| Matrices calculated | Before | After | |
| - | -: | -: | -: |
| Arm solve, a character | 352 | 32 | −91 % |
| Foot grounding, a character | 202 | 32 | −84 % |
| Placing the weapon, a character | 26 | 26 | |
| All of a frame, 8 players | 5,468 | 1,548 | −72 % |

The arm solve does better than the trial's 94: the trial could only stop the walk at the chest, and the real code does not walk at all.

**Time** with 8 players, ms a frame (measured; GTX 1650, before and after in turns, four runs each, 12 s a run, same page otherwise)

| | Before (range) | After (range) | |
| - | -: | -: | -: |
| Arm solve | 0.65 (0.59–0.70) | 0.20 (0.16–0.23) | −70 % |
| Foot grounding | 0.49 (0.47–0.52) | 0.11 (0.10–0.12) | −78 % |
| **Posing, together** | **1.39** (1.30–1.47) | **0.59** (0.52–0.66) | **−57 %** |
| Page's code, mean, without the timers | 3.96 (3.87–4.13) | 3.57 (3.45–3.63) | −10 % |
| Page's code, p95, without the timers | 6.30 (6.23–6.35) | 5.40 (5.27–5.52) | −14 % |

No range overlaps. Frames stay at 16.7 ms: the game already held 60.

**The page gains less than posing does**: 0.4 ms of the 0.8. The parts that were not touched measured 6 to 27 % slower after the change, though
the count shows them doing the same work. The likely reason, not proven, is the processor lowering its clock when it has less to do.

**The poses are the same, to the last bit**: 8,148 poses and 8.6 million numbers compared with the code of `e461665`, none different. Besides the
settled stances, on the shipped model and the placeholder, that now covers whole lives of the local and of a remote player: walking, sprinting, jumping,
creeping, aiming, reloading, dying from three sides, lying, respawning elsewhere and running on.

**Tests**: `tests/integration/poseRegression.test.ts`, 14, written before the change. Twelve passed on the old code and the two that limit the
number of matrices failed.

- Every bone against fingerprints recorded from the old code, and six characters posed in turns against each of them alone.
- The local and the remote player in the same state agree to within a nanometre, and in every living frame both hands of both are on the rifle.
- Five deliberate mistakes, such as a shoulder blade not brought up to date or a grounding kept across a respawn, each failed at least eight of them.
- The fingerprints have to be recorded anew after a change that is *meant* to move something, such as a new clip.

| Criterion (§5) | Result |
| - | - |
| 1. Same poses | Met |
| 2. At most 100 and 35 matrices | Met: 32 and 32 |
| 3. Posing 30 % and p95 0.4 ms lower, no overlap | Met: 57 % and 0.9 ms |
| 4. All suites pass, no existing test changed | Met on the second complete browser run: 168 of 168. The first had one failure, below |
| 5. The developer's own benchmark and eyes | Benchmark done, below. Visual check open |

**The developer's own benchmark** (measured; 2026-12-24 03:02 UTC, GTX 1650, their Chrome, 8 players, 60 s), beside the baseline of `BENCHMARK.md` §4.0:

| 8 players | Baseline | After | |
| - | -: | -: | -: |
| Page's code, mean, ms | 4.87 | 4.21 | −14 % |
| Page's code, p95, ms | 6.30 | 5.55 | −12 % |
| Page's code, p99 / max, ms | 7.31 / 9.45 | 6.38 / 7.56 | −13 / −20 % |
| GPU time, mean / p95, ms | 1.68 / 2.83 | 1.65 / 2.86 | |
| FPS, average / 1 % low | 60.0 / 58.9 | 60.0 / 58.5 | |
| Frames slower than 60 Hz; longest frame, ms | 0.0 %; 17.7 | 0.1 %; 19.3 | |
| Draw calls, mean / max | 133 / 153 | 133 / 153 | |
| NVIDIA memory, MiB | 595 | 605 | |

The 0.75 ms off the p95 is within the 0.4 to 0.8 estimated in advance. It is one run of each, on different days, and the baseline's came after runs with 1, 2 and 4
players, so it supports the measurement in turns above and does not replace it. The slightly lower 1 % low is a few frames out of about 3,600; its cause
is not known. The 10 MiB are within the counter's noise.

**The first browser run failed one test**: 159 passed, 1 failed, 8 after it in the same file were not run. "Prediction moves the player before the server
has acknowledged anything" simulates a round trip of 300 ms and read 735, over its limit of 600. Repeated in turns, it passed 20 of 20 with the new code (at most
358 ms) and 20 of 20 with the old (at most 505), so nothing points to this change. Likely, not proven: the page stalled while loading, and the first
reading counts in full. Neither the test nor its limit was changed, so it can happen again.
