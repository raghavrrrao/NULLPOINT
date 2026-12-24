# BENCHMARK.md — NULLPOINT

How the game's performance is measured, and what was measured. Results from different
machines are kept apart, and a software-rendered run is never compared with a graphics
card.

---

## 1. Running it

About five and a half minutes, on the machine whose performance is in question.

1. Plug the laptop in, choose the *Best performance* power mode, and let it cool for a few
   minutes.
2. Close other programs, including other browser windows, the editor, and any game or
   development server.
3. In a terminal, in the repository: `npm run benchmark`. It builds the client, then
   prints an address.
4. Open that address in Chrome. **The page names the GPU Chrome is using: check it before
   going on.** On a laptop with two, Windows often gives Chrome the Intel one. To change it:
   Windows Settings → System → Display → Graphics → add or choose Google Chrome → Options →
   *High performance*. Then close every Chrome window, end any Chrome still in Task
   Manager, and open the address again.
5. Press **F11** for full screen, then click **Start**.
6. Leave the mouse, keyboard and window alone. The player runs by itself, and the page
   reloads for each player count. At the end it shows the report.
7. Run it three times. Compare the three before believing any one.

Reports are saved in `tmp/benchmark/results/` as `.md` and `.json`, with every raw sample
in the `.json`. That folder is not committed: copy the report worth keeping into §4.

| Option | Default | |
| ------ | ------- | - |
| `--players` | `1,2,4,8` | Player counts, one after another |
| `--seconds` | `60` | Measured time for each |
| `--warmup` | `10` | Time running before measuring: shaders compile and models load |
| `--port` | `5190` | |
| `--map` | `MAP01` | Or `IRON_VEIL`. Every baseline in §4 is MAP01 |
| `--shooting` | off | Everyone fires and reloads throughout, each player 4 ticks after the one before. Needs `--seconds 20` or less: after that the ammunition runs out |

Options go after `--`: `npm run benchmark -- --players 1,8`.

## 2. What it runs

- **The client as a player gets it:** a production build, minified, with no development
  tools. The benchmark's own code is added by a separate build mode and is in no other
  build.
- **MAP01 unless `--map` says otherwise, networked.** A real server on the same machine. One player is the page's; the
  rest are scripted connections, which run but do not draw.
- **A fixed course** through the open lanes, past the cover and to the platform's edge,
  at a sprint. The page presses the game's own keys and turns its own camera. Half
  of the other players run it the other way round, so they cross the view.
- **No shooting,** and no effects, unless `--shooting` is given.

The server and the scripted players share the processor with the browser, so the CPU
figures of the whole machine include them.

## 3. What the figures mean

| Figure | Meaning |
| ------ | ------- |
| FPS, average | Frames over time. Capped by the display: 60 on a 60 Hz screen, however fast the machine is |
| FPS, 1 % low | The rate of the slowest hundredth of the frames: how a stutter feels |
| Page's own code | Time each frame spends in the game's script: simulation, networking, issuing draws |
| Processor speed | The same sum, timed ten times a second between frames. About 0.22 ms at full speed on the GTX 1650 laptop; longer means that the processor is running slower, or is wanted elsewhere. Windows reports the nominal 3,187 MHz whatever the load, so no frequency is given |
| Shots | With `--shooting`: how many each player fired by the server's word, and how many the page fired or showed. **If a player hardly fires, or the two differ, the run is not valid** |
| GPU time | Time the graphics card spends on each frame |
| Draw calls, triangles | For one frame, the shadow pass included |
| Geometries / textures held | Objects the game holds on the GPU. A count that grows from one run to the next is a leak |
| JavaScript heap | Chrome rounds it, so small changes do not show |
| Whole machine | Everything running, not only the game |
| NVIDIA … | From `nvidia-smi`, the whole card, once a second |

**When the FPS is at the display's limit, page time and GPU time show the headroom.** The
two run side by side, so whichever is larger limits the frame rate: 8 ms on the GPU
could reach about 120 FPS.

A run is marked *not valid* when a player did not appear, the window was hidden, or the
player got stuck.

## 4. Results

### 4.0 Current hardware baseline — GTX 1650, after Milestone 2's optimisations

The developer's run, 2026-12-23 18:36 UTC, approved as the baseline from now on. The same laptop, browser, window and course
as 4.1; `e461665` with Milestone 2's uncommitted changes. All four counts valid. One run.

| | 1 player | 2 players | 4 players | 8 players | 8 players in 4.1 |
| - | - | - | - | - | - |
| FPS, average | 60.0 | 60.0 | 60.0 | 60.0 | 60.0 |
| FPS, 1 % low | 58.9 | 59.0 | 59.0 | **58.9** | 55.9 |
| Frame time, ms: p95 / p99 / max | 16.8 / 17.0 / 17.0 | 16.8 / 16.9 / 17.0 | 16.8 / 16.9 / 17.6 | 16.8 / 16.9 / 17.7 | 16.8 / 16.9 / 50.1 |
| Page's own code, ms: mean / p95 / p99 / max | 2.15 / 2.97 / 3.33 / 6.05 | 2.54 / 3.45 / 3.91 / 4.67 | 3.69 / 4.77 / 5.42 / 7.17 | **4.87 / 6.30** / 7.31 / 9.45 | 5.51 / 7.59 / 8.67 / 10.97 |
| GPU time, ms: mean / p95 / p99 / max | 1.28 / 2.23 / 2.53 / 4.92 | 1.45 / 2.41 / 2.83 / 6.49 | 1.56 / 2.63 / 3.01 / 6.33 | **1.68** / 2.83 / 4.66 / 8.23 | 1.80 / 2.87 / 15.54 / 19.23 |
| Draw calls: mean / max | 77 / 91 | 84 / 99 | 101 / 117 | **133 / 153** | 213 / 261 |
| Triangles: mean | 29,658 | 58,406 | 115,987 | 231,131 | 231,037 |
| Geometries / textures held | 38 / 12 | 39 / 14 | 41 / 18 | 45 / 26 | 122 / 75 |
| JavaScript heap, MiB: mean / max | 25 / 29 | 30 / 47 | 36 / 46 | 36 / 62 | 51 / 67 |
| Whole machine, CPU: mean / max | 19 / 35 % | 22 / 77 % | 22 / 45 % | 23 / 60 % | 26 / 53 % |
| NVIDIA memory in use, MiB: mean | 616 | 603 | 595 | **595** | 1,452 |

**This is the combined effect of three changes**, not of any one: characters share one set of textures, that set is 1024 instead of
2048, and the rifle is one mesh.

- **Graphics memory: 59 % less with 8 players, and no longer growing with them.** Before, each further player took 111 MiB; now none
  can be seen above the counter's noise of about 20 MiB. The flat line comes from sharing. Halving saves once, whatever the player count: 77 MiB on the
  benchmark page. The one-player figures fell by 62 MiB, near that; other programs are in both.
- **Draw calls: 38 % less.** Each further player costs 8, before 17. That is the rifle.
- **The page's own code: 12 % less on average, 17 % at p95.** Each further player costs 0.39 ms, before 0.44. The machine's variation from run to run is not
  known, with one run of each, so the smaller differences should not be leaned on.
- **Frame times:** no slow frame; the 50 ms frame and the 15 ms GPU frames of 4.1 did not come back. Their cause was never found, so neither is it known that
  they are cured.

### 4.1 First hardware baseline — Lenovo laptop, NVIDIA GTX 1650

The developer's run, 2026-12-23 08:50 UTC, `e461665` with Milestone 1's uncommitted changes.
GTX 1650 4 GB (Direct3D 11), i5-11320H, 7.8 GiB of memory, Windows 11, Chrome 159,
1920 × 1080, 60 s for each count. All four counts valid.

| | 1 player | 2 players | 4 players | 8 players |
| - | - | - | - | - |
| FPS, average | 60.0 | 60.0 | 60.0 | 60.0 |
| FPS, 1 % low | 59.0 | 59.0 | 58.9 | 55.9 |
| Frame time, ms: p50 / p95 / p99 / max | 16.7 / 16.8 / 16.9 / 17.1 | 16.7 / 16.8 / 16.9 / 17.4 | 16.7 / 16.8 / 16.9 / 17.8 | 16.7 / 16.8 / 16.9 / 50.1 |
| Page's own code, ms: mean / p95 / p99 / max | 2.42 / 3.08 / 3.43 / 6.33 | 2.90 / 3.71 / 4.12 / 5.02 | 3.78 / 5.03 / 5.77 / 7.62 | 5.51 / 7.59 / 8.67 / 10.97 |
| GPU time, ms: mean / p95 / p99 / max | 1.38 / 2.33 / 2.67 / 6.23 | 1.44 / 2.43 / 2.82 / 6.78 | 1.56 / 2.68 / 3.20 / 7.11 | 1.80 / 2.87 / 15.54 / 19.23 |
| Draw calls: mean / max | 91 / 104 | 106 / 127 | 145 / 173 | 213 / 261 |
| Triangles: mean | 29,657 | 58,403 | 115,989 | 231,037 |
| Geometries / textures held | 45 / 12 | 56 / 21 | 78 / 39 | 122 / 75 |
| JavaScript heap, MiB: mean / max | 27 / 32 | 28 / 36 | 49 / 64 | 51 / 67 |
| Whole machine, CPU: mean / max | 18 / 36 % | 19 / 41 % | 23 / 73 % | 26 / 53 % |
| Whole machine, memory in use, MiB: mean / max | 6,845 / 6,912 | 6,823 / 6,909 | 7,043 / 7,225 | 7,050 / 7,245 |
| NVIDIA GPU: mean / max | 29 / 42 % | 29 / 38 % | 29 / 38 % | 30 / 35 % |
| NVIDIA memory in use, MiB | 678 | 781 | 1,008 | 1,452 |
| NVIDIA clock, MHz: mean | 859 | 886 | 913 | 1,001 |

- **60 FPS is the display's limit**, not the machine's. The times show the headroom (§5).
- One frame in the 8-player minute took 50 ms; no other in the four minutes missed a refresh.
- With 8 players, 48 of 3,597 frames report 11 to 19 ms of GPU time, evenly spaced about
  0.9 s apart, and none at lower counts. The cause is not known. No refresh was missed, except
  possibly the one above.
- One run. §1 asks for three; two more would show how much it varies.
- **It was made before two changes of the same day:** character textures are shared now, and MAP01's
  route walls stand 10 cm further out. Superseded by 4.0.

### 4.2 The same laptop on its integrated GPU: Intel Iris Xe

The developer's run, 2026-12-23, `e461665` with Milestone 1's uncommitted changes. Chrome 159,
1920 × 1080, 60 s for each count. **Not a measurement of the GTX 1650**, which stayed idle:
0 to 1 % on average, at 300 MHz.

| | 1 player | 2 players | 4 players | 8 players |
| - | - | - | - | - |
| FPS, average | 48.6 | 46.9 | 43.1 | 39.9 |
| FPS, 1 % low | 27.5 | 27.1 | 23.5 | 21.4 |
| Frames slower than 60 Hz | 23.3 % | 28.0 % | 38.6 % | 49.5 % |
| Frame time, ms: p50 / p95 / p99 / max | 16.9 / 33.5 / 33.9 / 50.8 | 17.0 / 33.6 / 34.0 / 49.7 | 17.1 / 33.8 / 34.4 / 67.2 | 17.4 / 33.9 / 34.6 / 50.6 |
| Page's own code, ms: mean / p95 | 11.1 / 16.3 | 12.4 / 17.6 | 16.3 / 22.9 | 17.6 / 23.9 |
| GPU time, ms: mean / p95 | 9.7 / 10.8 | 10.0 / 11.2 | 10.8 / 12.3 | 12.2 / 14.3 |
| Draw calls: mean / max | 91 / 105 | 109 / 128 | 144 / 174 | 217 / 266 |
| Triangles: mean | 29,655 | 58,430 | 115,970 | 231,088 |
| JavaScript heap, MiB: mean / max | 27 / 31 | 32 / 39 | 35 / 47 | 42 / 58 |
| Whole machine, CPU: mean | 83 % | 85 % | 90 % | 84 % |
| Whole machine, memory in use, MiB: mean | 6,913 | 7,020 | 7,216 | 7,398 |

- The page's own code took about three times as long as on the GTX 1650, and the machine was
  far busier: 84 % against 26 % with 8 players. Memory was as full in both runs, so that is not
  the reason. Which programs were running, and how much the integrated GPU itself slows the
  processor beside it, was not measured.

### 4.3 Software renderer — not a graphics card

Headless Chromium drawing on the CPU (SwiftShader), 1280 × 720, 12 s for each count,
2026-12-23. It shows that the benchmark works. The frame rates and times mean nothing for
any graphics card. The draw calls and triangles come from the scene and the view, not the
renderer, so they are a first indication of what the course draws.

| | 1 player | 4 players |
| - | - | - |
| Draw calls: mean / max | 90 / 105 | 144 / 181 |
| Triangles: mean / max | 29,654 / 29,822 | 115,974 / 116,396 |
| Geometries / textures held | 45 / 12 | 78 / 39 |
| FPS, average *(software)* | 9.8 | 8.9 |

---

### 4.4 IRON VEIL's first slice beside MAP01 — GTX 1650, automated

2026-12-24, on the developer's laptop but **not the developer's run**: the benchmark's own page, driven by a script in a Chromium without a
window, 1920 × 1080, 8 players, 15 s measured after 6 s. In the order MAP01, IRON VEIL, IRON VEIL, MAP01. Compare the two maps here, not these with 4.0.

| 8 players | MAP01, two runs | IRON VEIL, two runs | Budget |
| - | - | - | - |
| FPS: average / 1 % low | 60.0 / 60.0, both | 60.0 / 60.0, both | 60 |
| Page's own code, ms: mean | 3.51, 3.68 | 4.69, 4.52 | |
| Page's own code, ms: p95 | 5.33, 5.52 | **6.95, 6.78** | 6: **over** |
| GPU time, ms: mean / p95 | 2.81 / 4.85, 2.88 / 4.83 | 4.59 / 5.78, 4.59 / 5.90 | 12 |
| Draw calls: mean / max | 132 / 153, both | 147 / 186, 148 / 187 | 300 |
| Triangles: mean | 231,111 | 295,642, 295,999 | 900,000 |
| NVIDIA memory in use, all programs, MiB: mean | 954, 975 | 1,151, 1,149 | |

- **The page's own code is over its budget at p95**, by 0.8 to 0.95 ms. No frame was late for it. A profile puts nearly all of the difference in
  three.js submitting more draw calls and materials, not in the game's code.
- About 185 MiB more on the card. The textures are 84 MB of it by calculation.

### 4.5 IRON VEIL after the drawing was made cheaper, and with everyone firing — GTX 1650, automated

2026-12-24, as 4.4: a script's runs, **not the developer's**. The laptop was in use by other programs, whose load and whose effect on the clocks changed
from run to run; every run is listed, in its order.

| 8 players, IRON VEIL | Page's own code, ms: mean / p95 | Draw calls: mean / max |
| - | - | - |
| Before, 12 s | 4.26 / 7.31, 4.68 / 7.50 | 150 / 186 |
| **After, 15 s** | 3.30 / **5.84**, 3.41 / **5.30**, 3.33 / **5.92**, 2.95 / **5.25** | 81 / 114 |
| After, everyone firing, impact effects on | 3.53 / **6.60**, 3.84 / **7.01**, 4.49 / **9.64** | 86 / 141 |
| After, everyone firing, impact effects switched off | 4.44 / **8.95**, 4.41 / **9.02** | 87 / 133 |

- **Without firing it is inside the 6 ms budget, with little to spare.** GPU time 3.3 to 4.2 ms mean, JavaScript heap 30 to 36 MiB.
- **Corrected in 4.6:** in these runs the measured player never fired, only the other seven, and the page was *not* waiting for the processor.
- **With everyone firing it is over the budget.** This was never measured before `--shooting`, on any map. The impact effects are not the reason: with and
  without them cannot be told apart in this noise, and a profile put them at 0.16 ms a frame before they were made cheaper. 59.5 to 60.0 FPS; 0 to 0.8 % of frames
  were late. The longest took 13 to 52 ms, and in a profile their time was in functions that need microseconds: the page was waiting for the processor,
  which it shares here with the server and seven scripted players.
- Two earlier runs with firing, on builds before the last changes, read 14.55 and 17.06 ms at p95. They are not explained beyond the machine's load.
- With the limit of 512 bullet marks reached, neither GPU time nor the heap grew measurably.
- MAP01 without firing, one run, before the floor markings were merged: 2.86 / 4.74 ms.

### 4.6 Where the time goes when everyone fires — GTX 1650, automated

2026-12-24, by a script and **not the developer's runs**. IRON VEIL, 1920 × 1080, 8 players, 9 to 10 s a run, three runs of each condition with the order changed
every round. The production build and the project's own recorder, with the server, the scripted players and Chrome in separate processes. Each frame was timed by the
clock and by the processor time it used. The server counted the shots.

| Condition | Page code p95, ms, each run | Mean | p99 | Draws: mean / max | GPU: mean / p95 | Frames late |
| - | - | - | - | - | - | - |
| Standing, no firing ¹ | 4.62, 5.41, 4.44 | 3.03 | 7.00 | 81 / 81 | 4.62 / 5.17 | 0 % |
| Moving ¹ | 5.09, **6.89**, 5.35 | 3.50 | 8.91 | 80 / 111 | 4.56 / 6.05 | 0.1 % |
| Moving, looking down as when firing | 5.20, 3.83, 4.64 | 2.83 | 5.24 | 79 / 111 | 5.13 / 6.05 | 0 % |
| The same, only the measured player firing | 5.72, 5.52, 5.31 | 3.45 | 6.62 | 81 / 113 | 5.13 / 6.07 | 0.1 % |
| **Everyone firing** | **6.92, 6.54, 6.17** | 3.83 | 8.16 | 85 / 135 | 4.92 / 5.98 | 0.1 % |
| Everyone firing, impact effects off | **7.00**, 5.69, 5.40 | 3.84 | 7.85 | 85 / 125 | 4.96 / 5.85 | 0.8 % |
| Everyone firing, the others not in step | **7.84, 6.69**, 4.50 | 4.03 | 7.77 | 89 / 136 | 4.98 / 7.28 | 0.8 % |
| The same, with a busy low-priority program running | 4.25, 4.04, 4.07 | 2.84 | 5.21 | 94 / 131 | 5.23 / 5.98 | 0 % |

¹ From an earlier set the same hour.

| Processor use | Moving, looking down | Everyone firing |
| - | - | - |
| Server tick, ms: mean / p95 | 0.39 / 0.79 | 0.59 / 1.33 |
| Server, % of one logical processor | 10 | 11 |
| Seven scripted players together, % | 4 | 5 |
| The page, % | 31 | 45 |
| Chrome's graphics process, % | 23 | 37 |
| Whole machine, % | 28 | 32 |

**1. Not the server, the scripted players or a wait for the processor.** Server and players together use about 16 % of one of eight logical processors. The processor
time of a frame is the same as its clock time, to 0.06 ms on average. Section 4.5 said the opposite, wrongly.

**2. Much of the p95 is the processor's speed.** The same small calculation, timed in every frame, takes 0.22 ms at best and up to 0.8 ms. Frame time follows
it: correlation 0.57 to 0.90 in four runs. Given a busy low-priority program beside it, the calculation stays near 0.24 ms and **page code gets faster**: everyone firing
fell from 6.72, 7.19 and 6.12 ms to 5.62, 4.88 and 4.09 (seven firing), and from 7.84, 6.69 and 4.50 to 4.25, 4.04 and 4.07 (all eight, not in step). Competition for the
processor would make it slower. The likely reason is that Windows slows a lightly loaded processor. The clock itself could not be read: Windows' counter showed exactly
100 % throughout.

**3. Firing also costs real work, mostly in showing the other players' shots.** At equal processor speed, the slowest 7 % of frames:

| ms | Moving, looking down | Everyone firing |
| - | - | - |
| Other players: posing and showing their shots | 0.62 | 1.35 |
| Drawing | 2.04 | 2.13 to 2.56 |
| Own weapon and prediction | 0.21 | 0.30 to 0.59 |
| Network messages | 0.02 | 0.05 |
| Upkeep of impact effects | 0.01 | 0.07 |

One shown shot costs about 0.2 ms. The two largest parts are finding the drawn surface it struck, which tries every triangle of the model, and updating every bone of the
shooter to find the muzzle.

**4. The benchmark has two faults of its own.** With `--shooting` the measured player does not fire: the game's first click captures the mouse, which a browser refuses
a script. And the seven others fire on the same tick, so that up to seven shots land in one frame. The figures above are from a copy with both put right. *The project's
own option was corrected later the same day: 4.7.*

**The budget is still exceeded** as the benchmark stands. It was met in every run where the processor kept its speed.

### 4.7 After other players' shots were made cheaper — GTX 1650, automated

2026-12-24, by a script and **not the developer's runs**, 1920 × 1080, 8 players, 20 s a run, with `npm run benchmark -- --shooting` as corrected: all eight fire, not in
step, and the page's count of shots is checked against the server's, player by player.

| Run | Page code, ms: mean / p95 / p99 | Processor speed, ms: p50 | Draws: mean / max | GPU: mean / p95 | Shots: server / page |
| - | - | - | - | - | - |
| IRON VEIL, firing, 1 | 3.67 / **5.85** / 7.12 | 0.54 | 84 / 120 | 5.10 / 5.53 | 952 / 952 |
| IRON VEIL, firing, 2: *not valid* ¹ | 3.70 / 5.97 / 7.22 | 0.41 | 84 / 120 | 4.77 / 5.89 | 937 / 921 |
| IRON VEIL, firing, 3 | 4.03 / **6.37** / 7.65 | 0.98 | 88 / 121 | 5.21 / 5.79 | 962 / 962 |
| IRON VEIL, firing, 4 | 3.77 / **6.00** / 7.30 | 0.80 | 92 / 110 | 5.28 / 5.78 | 935 / 935 |
| MAP01, firing | 3.78 / 5.51 / 6.48 | 1.04 | 106 / 132 | 2.81 / 4.81 | 851 / 851 |
| IRON VEIL, not firing | 3.54 / 5.25 / 6.12 | 0.92 | 82 / 114 | 4.76 / 6.02 | – |
| MAP01, not firing | 3.09 / 4.67 / 5.89 | 0.54 | 100 / 130 | 2.58 / 4.17 | – |

¹ The page stood still for 1.05 s, 0.12 s of it in the game's own code. The game does not show shots more than a second old, so 16 were missing.

**The budget is not reliably met: 5.85, 6.37 and 6.00 ms.** Between 3.9 and 7.0 % of the frames took longer than 6 ms. 59.8 to 59.9 FPS.

Three more runs, of 40 s, are left out: the ammunition ran out halfway. They read 6.09, 6.00 and 7.05.

**Before and after,** the two builds in turns, three runs each of 18 s, a fixed calculation timed in every frame. "Full speed" is the frames where it took no more than a
fifth longer than at best.

| Page code, ms | Before | After |
| - | - | - |
| p95 of each run | 7.80, 7.42, 6.51 | 6.48, 7.57, 6.32 |
| All frames: mean / p95 | 4.13 / 7.26 | 4.00 / 6.90 |
| At full speed: mean / p95 | 3.12 / 5.51 | 3.04 / 5.12 |
| Other players, posing and shots: mean / p95 | 0.95 / 1.91 | 0.88 / 1.61 |
| Most draw calls | 138 | 121 |

- **The two causes named in 4.6 are gone.** Profiled, finding the surface takes 0.02 ms a frame and the muzzle 0.01. The whole gain is a few tenths of a millisecond.
- **Impact effects and tracers no longer cost anything measurable.** With them switched off p95 was 6.08 and 6.34 ms, with them 6.20 and 6.22. Uploading their buffers in other ways
  changed nothing either, and was not kept.
- **What is left is drawing the scene,** 2.0 to 2.3 ms of about 4: in a profile the shadow pass is about a third of it, and updating the matrices of objects about a quarter.
- **And the processor's speed.** In about a third of the frames it ran at less than half its speed; there p95 was 7.59 ms, against 5.12 at full speed. With a busy low-priority
  program beside the game that fell to 1 % of the frames, and p95 to 6.47, 6.11 and 6.37. That is how this laptop runs a light load, for a player as for the benchmark, so it does
  not excuse the figure.

## 5. What is left for a real environment

Read from 4.0, with 8 players. **MAP01 is 39 plain boxes in flat colours.** This says what is
free today, not what a finished map will cost: textures, materials, an environment map and
overlapping surfaces are all still to come, and fighting was not measured.

| | Used now | Limit | Verdict |
| - | -------- | ----- | ------- |
| GPU time | 1.7 ms mean, 2.8 ms p95 | 12 ms budget | **Ample.** About 9 ms free, on a card running at a reduced clock |
| Page's own code | 4.9 ms mean, 6.3 ms p95 | 6 ms budget, 16.7 ms a frame | **Tight.** Near the budget before the environment exists. Each extra player costs 0.39 ms |
| Draw calls | 133 mean, 153 max | 300 budget | Half used. Each extra player costs about 8, shadows included |
| Triangles | 231,000 | 900,000 budget | Ample |
| Graphics memory | 595 MiB, all programs | 4,096 MiB | Ample |
| System memory | 6.8 of 7.8 GiB, all programs | 7.8 GiB | **The real constraint**, §6 |

- **The environment has to be cheap in draw calls**, by instancing and merging, more than in
  triangles or shading.

The budgets stay as they are (developer, 2026-12-23). Where the page's own code spends its time:
[docs/pose-performance.md](docs/pose-performance.md).

## 6. Working within 8 GB

Windows, Chrome, the editor and the game already fill memory. Blender lists 8 GB as its minimum
and 32 GB as recommended ([requirements](https://www.blender.org/download/requirements/)), so
it will run, but not beside everything else. Proposed rules:

1. **One heavy program at a time.** Model with the browser, game and tests closed. Export,
   close Blender, then look at it in the game.
2. **One `.blend` file for each module** — a wall, a stair, a crate — never the whole map. The
   map is assembled from the placement list in the game.
3. **Textures of 1024, and 2048 only for shared tiling sets.** 2048 uncompressed takes 21 MiB on
   the card, 1024 a quarter of that. No 4K sources, no sculpting in the millions of polygons;
   detail comes from downloaded tiling materials and normal maps.
4. **The pipeline converts one asset at a time**, from the command line, and skips what has not
   changed.
5. **Compressed textures (KTX2) matter here.** They stay compressed on the card: 8 bits a pixel in
   the higher-quality mode, a quarter of today's 32. The [trial](docs/texture-compression.md) confirms the memory, but loading is
   slower than PNG. The character uses 1024 PNGs instead (developer, 2026-12-23).
6. **Benchmarks and full test runs** with Blender and the editor closed.

A memory upgrade would ease all of this more than any rule. Windows reports a single 8 GB
module; whether this laptop has a free slot is worth looking up.
