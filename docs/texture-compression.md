# Texture compression: research and measurement plan

**Status: decided 2026-12-23. The game loads the five large textures at 1024 × 1024 (§8), accepted by the developer; KTX2 stays out of it.** Each figure is marked **measured** (this laptop, GTX 1650), **published** (the source says it) or
**estimated**.

## 1. In short

- **KTX2 fails one of the four pass marks: loading.** Every KTX2 case loads slower than today's PNG; plain UASTC takes 603 ms
  against 245. It meets the other three: memory, looks at 5 m, download (all measured).
- **PNG at half the size meets all four**: 27.8 MiB on the card, 118 ms, 6.3 MiB to download, and no difference seen at 5 m.
- **Two of the five large textures are worn only by the eyebrows.** `MI_Hair_1` is on one mesh of 984 triangles, 12 cm wide. They
  take about two fifths of the memory.
- **Done: the character's textures are halved, in the game** (§8). KTX2 for maps is to be measured when a map has textures:
  there its fourfold saving matters more.

The results are in §7. Sections 2 to 6 are the research from before the trial, corrected where it found otherwise.

## 2. What the formats are

**KTX2** is the file. **Basis Universal** is what is in it: a picture that the browser turns into whatever
compressed format the card reads, without ever unpacking it. A PNG is always unpacked, so it takes four bytes a pixel on the card
however small the file was.

| | ETC1S | UASTC |
| - | - | - |
| Quality (published) | Low to medium; poor for normal maps | High, close to BC7 |
| File (published) | About a JPEG | 1 to 2 times a JPEG, with Zstandard |
| Meant for (published) | Colour | Normals, roughness and metalness; detailed colour |
| **On this card** | BC7, 1 byte a pixel | BC7, 1 byte a pixel |

**On the GTX 1650 both take the same memory.** Chrome there offers BC7 but not ETC2 (measured), and three.js 0.185
then chooses BC7 for both (read in its loader). So ETC1S saves download only, and costs quality.

## 3. Measured: memory and time

One character's seven textures: five of 2048 × 2048, two of 256 × 256, with mipmaps. `npm run benchmark:textures`; three rounds, which agreed
to 0.1 MiB.

| | On the card | By calculation | Unpacking the PNG | Upload | PNG files |
| - | - | - | - | - | - |
| **PNG, as now** | **113.3 MiB** | 107.3 | 189 ms | 139 ms | 11.8 MiB |
| PNG, halved to 1024 | 29.3 | 27.3 | 79 ms | 32 ms | 5.7 |
| **BC7, as from KTX2** | **27.5** | 26.8 | none | 71 ms | – |
| BC7, halved to 1024 | 7.5 | 6.8 | none | 18 ms | – |
| BC1 (three.js would not choose it here) | 14.0 | 13.4 | none | 41 ms | – |

- **The BC7 rows hold noise, not the pictures.** The trial (§7) has since measured the same with real files: 27.3 MiB.
- Every player shares one set, so this is the whole cost for characters. Their budget is 150 MB.
- **Halving the pictures saves nearly as much, with no new tool.** Scaled down and up again, they keep 45.7 to 49.7 dB
  on the two colour maps, 47.7 on the body's normals, 39.5 on its roughness and 37.0 on the hair's normals (measured).
  Above about 40 is hard to see. The two methods can be combined.

**What it means for a map** (estimated from the above): its 250 MB hold three or four full sets of 2048 colour, normal and
roughness as PNG, and about 15 as KTX2. **That is the reason to do it**; the character already fits.

## 4. Download

| | Size | |
| - | - | - |
| The seven PNG files | 11.8 MiB | measured |
| The same as UASTC, before Zstandard | 26.8 MiB | calculated |
| As UASTC with Zstandard | 15.2 MiB | measured |
| With ETC1S for the colour maps | 11.1 MiB | measured |
| three.js's transcoder, once a visitor | 0.21 MiB with Brotli, 0.25 with gzip | measured |

WebP would shrink the download (the five large ones: 1.2 MiB at quality 90, measured) but takes as much on the card as PNG.
The first visit's budget is 40 MB, so memory matters more here than download.

## 5. Installing the encoder on Windows 11

| | KTX-Software 4.4.2 (recommended) | 5.0.0-rc2 |
| - | - | - |
| Released | 2025-10-04, the latest stable | 2026-08-17, a prerelease |
| File | `KTX-Software-4.4.2-Windows-x64.exe`, 6.4 MB | `…-5.0.0-rc2-Windows-x64.exe`, 7.8 MB |
| Published SHA-256 | `1f323b0fec19794f5e6c0425a61d4b1da396872a10be862d105f4f4b2d2957fe` | on its release page |
| `toktx` | Deprecated, not installed unless chosen | Removed |
| `ktx` | Yes | Yes, with some options renamed |

- **There is an installer only**, no zip for Windows. By default it installs `ktx` and its library.
- **Installed 2026-12-23** to `D:\ktx-software-4.4.2`, from Khronos's GitHub release. Its SHA-256 is the published one, and
  its signature is valid: The Khronos Group Inc.
- **No administrator rights were needed.** The installer asks for them, but completes without when started with
  `__COMPAT_LAYER=RunAsInvoker` and `/S /D=…`. PATH did not change. It left one entry in the user's list of installed programs, for removal.
- Licence: mostly Apache 2.0, with other open-source parts. It stays a development tool; nothing of it ships.
- Encoding a 2048 picture takes 121 MiB of memory as UASTC and 416 as ETC1S (measured).

Not chosen: `gltfpack` (rewrites the whole model too, which our pipeline already does), glTF-Transform's command line
(some 20 more packages, and it calls the same `ktx`), Basis's own `basisu` (its page offers source code, not a Windows program).

## 6. Fitting it to what we have

**Blender 5.2.6.** Nothing changes: it exports PNG, and compression comes after. Its exporter has a "KTX2 Compression" option, but
that only calls a separately installed `gltfpack` (read in its code). Keep PNG originals: compressed files are not for editing.

**The pipeline.**

1. PNG originals in `assets/source/textures/`, as now.
2. A script runs `ktx create` on each. **The `.ktx2` is committed, as `model.glb` is**, so that building the game needs neither
   `ktx` nor Blender.
3. Textures stay with the shared materials, outside the models. Map models change in nothing.
4. The character's glTF points at PNG files. Its licensed source stays as it is; the script writes a copy that uses
   `KHR_texture_basisu`. The glTF-Transform package that writes that is already installed.
5. New refusals: sides that are not multiples of 4 (the standard's rule) or powers of 2, colour marked as data or the
   reverse, missing mipmaps, over budget.

To be checked: that Khronos's validator accepts the result.

**The game.** `KTX2Loader` and its transcoder are part of the installed `three`, so **no new runtime dependency**. It needs:

- `detectSupport(renderer)` before anything loads. Today the character loads before the renderer exists, so `Game.create` changes order.
- The two transcoder files served from our own address, in development and in the build.
- `GLTFLoader.setKTX2Loader(...)`, and `dispose()` at the end: it starts background workers.
- Mipmaps in the file, since a compressed texture cannot have them made at load.
- Normal maps stored as plain RGB. `ktx`'s `--normal-mode` packs two channels, which three.js would misread.
- If a file fails to load, the PNG as a fallback, or the grey material. To be decided with the results.

**Browsers.** A browser without BC7 gets another format its card has, or, failing all, unpacked pixels: right to look at, with no saving.

## 7. The trial

`npm run benchmark:ktx2`, in `tools/benchmark/textureTrial`: its own page with three.js's own loaders, on the GTX 1650, Chromium through
Direct3D 11. Files go to `tmp/`. The seven PNG originals are unchanged (checksums compared).

### Results, all measured

| Case | On the card | Download | First load | Later load | Longest pause | Encoding |
| - | - | - | - | - | - | - |
| **A** PNG 2048, today | 104.5 MiB | 11.8 MiB | 245 ms (224–253) | 218 ms | 122 ms | – |
| **B** PNG 1024 | 27.8 | 6.3 | 118 (109–121) | 88 | 47 | – |
| **C** UASTC | 27.3 | 15.2 | 603 (541–618) | 368 | 54 | 55 s |
| **D** ETC1S colour, UASTC data | 27.3 | 11.1 | 486 (481–729) | 256 | 54 | 71 s* |
| **E** UASTC 1024 | 7.3 | 4.6 | 375 (295–580) | 116 | 26 | 21 s* |
| **F** UASTC with RDO | 27.3 | 11.0 | 586 (543–622) | 336 | 49 | 201 s* |

- *On the card*: what one more set adds, from `nvidia-smi`; median of eight fresh browsers. A first attempt counted the page's own buffers as
  textures (C read 54 MiB), so the reading was changed to the increase from one set to five.
- *First load*: from asking for the files to all seven being on the card, in a fresh browser, starting the transcoder included;
  median and range of four. *Later load*: a second set, transcoder running; median of eight.
- **Files came from this laptop, so network time is not in it.** Over a network the larger files of C would add to its delay.
- *Longest pause*: the page not responding while loading; median of four.
- *Encoding*: all seven, one thread. *Three other encodes ran beside it; alone it is quicker (C: 68 s beside others, 55 alone). On eight
  threads C takes 20.5 s and gives the same pixels (compared on one picture); the file differs, since it records the setting.
- F was added before the first run: UASTC's optional pass for smaller files.
- `ktx validate --gltf-basisu` accepts every file.

| Against the PNG | B | C | D | E | F |
| - | - | - | - | - | - |
| Body colour | 47.4 dB | 57.1 | 42.5 | 46.4 | 52.4 |
| Eyebrow colour | 45.1 | 56.6 | 42.8 | 44.6 | 51.3 |
| Eye colour | same | 52.9 | 40.4 | 52.9 | 48.2 |
| Roughness | 38.8 | 56.0 | 56.0 | 38.6 | 50.5 |
| Body normals, mean / worst 1 % | 0.38° / 3.0° | 0.27° / 1.4° | as C | 0.55° / 3.7° | 0.61° / 2.7° |
| Eyebrow normals, mean / worst 1 % | 0.99° / 14.2° | 0.24° / 1.8° | as C | 1.16° / 15.3° | 0.49° / 3.1° |

**In rendered views**, the game's character and light at 1920 × 1080, against A:

| Largest change of a pixel, of 255 | B | C | D | E | F |
| - | - | - | - | - | - |
| Whole body at 5 m | 2 | 12 | 19 | 12 | 16 |
| Face at 1 m | 25 | 21 | 41 | 35 | 21 |
| Face at 0.5 m | 30 | 21 | 22 | 34 | 23 |

At 5 m, 12 pixels of C differ by more than 8 levels, 217 of D and none of B. **I see no difference at 5 m, nor at 0.5 m in any case.**
That is one look by Claude, not the developer's judgement: the pictures are in `tmp/benchmark/textures/pictures`. In
`sheet-5m-unlabelled.png` the order is E, C, A, B.

### Pass marks

| | Memory ≤ 30 MiB | Nothing noticeable at 5 m | Loads no slower than PNG | Download ≤ 1.5 × PNG (17.7 MiB) | |
| - | - | - | - | - | - |
| **B** PNG 1024 | 27.8 ✔ | ✔ | 118 ms ✔ | 6.3 ✔ | **Passes** |
| **C** UASTC | 27.3 ✔ | ✔ | **603 ms ✘** | 15.2 ✔ | **Fails** |
| **D** ETC1S colour | 27.3 ✔ | ✔ | **486 ms ✘** | 11.1 ✔ | **Fails** |
| **E** UASTC 1024 | 7.3 ✔ | ✔ | **375 ms ✘** | 4.6 ✔ | **Fails** |
| **F** UASTC with RDO | 27.3 ✔ | ✔ | **586 ms ✘** | 11.0 ✔ | **Fails** |

The plan's other two marks, colour at 40 dB and normals within 2° on average, are met by all. Its limit on pauses after play has started was
not tested: these textures load before play.

**Why it is slow:** the pictures are transcoded on the processor. Starting the transcoder adds to the first load: C's second
load is 235 ms quicker, and still slower than PNG's. Only E's second load beats PNG's.

### What was not measured

- The game itself with these textures, and other computers.
- Loading over a network.
- Hair against the light, as planned: the character has none.

## 8. What the game does now

Approved by the developer 2026-12-23: 1024 × 1024 PNG for the five large textures, KTX2 not in the game.

- **`npm run assets` makes them** from the originals in `assets/source/textures/`, which are only read, into `assets/build/textures/`. Plain
  Node, no new dependency. `dev`, `build` and the benchmarks run it first; it adds some 5 s.
- **Each pixel is the mean of four**, colours in linear light, as the card makes its own first smaller level.
- **Reproducible**: the same bytes twice, and `assets/manifest/character-textures.json` holds a checksum of each picture's pixels that a unit test
  compares.
- The two eye textures, 256 × 256, are used as supplied.

Measured on the GTX 1650 with the files the game loads, one shared set:

| | Originals | In the game now |
| - | - | - |
| On the card, what one more set adds (`benchmark:ktx2 -- load AG`) | 104.5 MiB | **27.5** (27.5–27.8) |
| On the card, second method (`benchmark:textures`) | 113.5 | **29.5** |
| Download | 11.8 MiB | **3.45** |
| First load (median and range of four) | 238 ms (230–366) | **105** (98–239) |
| Later load (median and range of eight) | 227 ms (192–276) | **66** (62–71) |
| Longest pause | 121 ms | **46** |

The methods differ by 2 MiB; by calculation it is 27.3. These are the benchmark pages: the game with 8 players has yet to be measured on the card.
The files are smaller than case B's because the browser wrote those less tightly.

**Appearance**, the game's own character against one wearing the originals, at 1920 × 1080:

| | Largest change of a pixel, of 255 | Pixels over 8 levels |
| - | - | - |
| Body at 5 m | 2 | 0 |
| Body at 2 m | 8 | 0 |
| Face at 1 m | 26 | 17 |
| Face at 0.5 m | 30 | 145 |

- Side by side, Claude sees no difference at 5 m, and at 0.5 m enlarged four times the finest strands of the eyebrows are slightly softer.
- **Materials and UVs are right**: the game's character is the same, to the last pixel in all five views, as one given each file by
  the name of its material.
- Browser test `character-textures.spec.ts`: the game fetches exactly these seven files, once each.

**Open: KTX2 for maps.** Measure again with the first textured map. The loading mark would have to be met, or changed by the developer.

## Sources

- KTX-Software [4.4.2](https://github.com/KhronosGroup/KTX-Software/releases/tag/v4.4.2),
  [5.0.0-rc2](https://github.com/KhronosGroup/KTX-Software/releases/tag/v5.0.0-rc2),
  [tools](https://github.khronos.org/KTX-Software/ktxtools/index.html),
  [`ktx create`](https://github.khronos.org/KTX-Software/ktxtools/ktx_create.html),
  [licence](https://github.com/KhronosGroup/KTX-Software/blob/main/LICENSE.md)
- [KHR_texture_basisu](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_texture_basisu/README.md),
  [KTX artist guide](https://github.com/KhronosGroup/3D-Formats-Guidelines/blob/main/KTXArtistGuide.md)
- [Choosing texture formats for WebGL](https://www.donmccurdy.com/2024/02/11/web-texture-formats/), by glTF-Transform's author
- [three.js KTX2Loader](https://threejs.org/docs/pages/KTX2Loader.html),
  [Basis Universal](https://github.com/BinomialLLC/basis_universal),
  [glTF-Transform's use of `ktx`](https://unpkg.com/@gltf-transform/cli@4.5.1/src/transforms/toktx.ts)
