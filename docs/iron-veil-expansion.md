# IRON VEIL: expansion plan

**Status: approved as a design direction, 2026-12-24. Not approved to build**: the developer's conditions are in `PROJECT_STATUS.md`. Nothing of it is built; the playable slice is unchanged.

![Proposed layout](images/iron-veil-expansion.png)

## 1. Size: 56 × 44 m

Near the 55 × 45 m asked for, and made of the 4 m wall pieces that exist. The map grows 10 m east and west, 10 m
north and 6 m south, so **everything in today's slice keeps its coordinates** and the yard ends up in the middle.

| | Today | Proposed |
| - | - | - |
| Ground | 1,008 m² | 2,464 m² |
| For each of 8 players | 126 m² | 308 m² |
| End to end at a sprint, straight | 4.5 s | 7 s |

## 2. The areas, and how they join

| | Area | What is in it | Ways in |
| - | - | - | - |
| – | **Yard** (today) | As now | 1 from the utility yard, 3 from the pipe alley, 2 from the cooling yard, 2 from the maze side, all along the dock |
| – | **Warehouse** (today) | As now; its back wall opens in three places and its west wall in one | 2 from the yard, 3 from the high hall, 1 from the court, 1 from the lane |
| 1 | **Truck court**, west | Dock 1 m high, two trucks, ramp at one end, steps at the other | 2 from the utility yard, 1 from each hall |
| 2 | **High hall**, north | 7 m high. Three storage racks, a machine, a walkway along the north wall | 3 from the warehouse, 1 from the court, 1 from the maze, and a door on the walkway |
| 3 | **Container maze**, north-east | Today's open container and lane, and eight container places more: two more to walk through, two more stacks | High hall, warehouse, yard, cooling yard, and the roofs |
| 4 | **Utility yard**, south-west | Two transformers, tank, generator | Court (2), yard, pipe alley |
| 5 | **Pipe route**, south and east | Walkway 2.56 m up, with an alley under it. Three stairs and a bridge to a container roof | Utility yard, alley, east lane, container roofs |
| 6 | **Cooling yard**, south-east | Cooling unit, tank, generator, transformer | Yard (2), alley (2), maze (2) |

**Three routes** cross the map, and meet at the court, the yard and the maze:

- **North:** court, high hall, maze. Close range, indoors.
- **Centre:** court, utility yard, yard, east lane. Medium range.
- **South:** utility yard, up the pipe route, container roofs. Fast and high, but open on both sides.

**High places are for crossing, not for holding.** The walkways have no railing to hide behind, only four upright valve cabinets that
hide one player each. Each can be reached from at least two sides, and a player can jump off anywhere.

### What changes in today's slice

17 of its 82 boxes: the ground slab grows, and **16 wall pieces open up** (dashed red): three in the warehouse's back wall become
loading bays, one in its side wall does too, and twelve of the yard's outer wall go. Nothing else is moved or removed.

## 3. Checked on a prototype

The layout was built as collision boxes outside the repository and tried on the game's own server physics. These are measurements of that
prototype. How it plays is for a playtest to say.

| Check | Result |
| - | - |
| Collision boxes | 244 of 250. **Little room left** |
| Stairs, 0.32 m steps | All five climbed and descended, running and sprinting. Steps of 0.4 m were tried and **stop a player**, so are not used |
| Climbing out | No way found, with a generous jump. A walkway at 3.2 m did allow it, which is why it is at 2.56 m |
| Gaps that could wedge a player | None |
| Dead ends | None over 20 m² when any 2.8 m wide spot is blocked. The largest is the end of the roof bridge, where a player can jump down |
| Lines of sight, standing | Half under 5 m, nine in ten under 18 m. Longest 51 m on the ground and 57 m from the walkway: narrow diagonals |
| How much of the map can be seen from one place | On the ground 15 % on average, 31 % at most. From the walkways 15 % and 24 %: **height gives no overview** |
| Spawns | 10 (6 today), at least 7 m apart, none in sight of another |
| Movement cost on the processor | No more than on today's maps, within the noise |

## 4. Models

**Used again:** wall-concrete, wall-cladding, dock-bay, dock-steps, container, container-open, crate, pallet-stack, concrete-block, cabinet, generator, machine,
pipe-run, roof-truss, lamp-hanging, and everything outside the walls. All five texture sets; no new textures.

**New, 11:** 8 m walls in concrete and in cladding, upper cladding strip, steel stair, walkway piece with supports, storage rack, box truck,
transformer, skid tank, cooling unit, valve cabinet. The upper door is made of the wall pieces.

Eight-metre walls because of the box limit: with 4 m pieces the map had 284 boxes.

## 5. Risks

| Risk | What is done about it |
| - | - |
| **Performance.** About 2.4 times the ground | The page's code is brought inside its budget first (step 1). Then measured after every step, and stopped if a budget breaks |
| **Boxes: 244 of 250** | Small props are added as decoration out of reach, or not at all. The limit is not raised |
| **The long diagonals** | Checked again with the finished models. A signboard or a truck in the line if they decide fights |
| **Camera** in the maze (lanes from 1.3 m) and under walkways (2.36 m) | The camera tests are run there before any model is made |
| **Ten spawns are not enough by themselves**: a player can come round a corner onto one | Choosing the spawn farthest from enemies is a server change. Not proposed here; to be judged in the playtest |
| **More to find one's way in** | Each area has its colour and a landmark: chimney north, silos west, halls south and east |

## 6. Steps

Each ends playable, tested and measured, and waits for review.

| | Step | Done when |
| - | - | - |
| 1 | Page code inside 6 ms on today's slice | Measured before and after. **Done without firing (5.3 to 5.9 ms); over with everyone firing (6.6 to 9.6 ms)** |
| 2 | Impact effects by material | Tested, seen in the game, cost measured. **Built and tested; awaits the developer's look in play** |
| 3 | **After approval of this plan:** the whole layout as collision, plain boxes in the new areas | Tests of today's slice extended to it. **Two-browser playtest: the layout is changed here, while that is cheap** |
| 4 | High hall and warehouse openings, finished | Models agree with boxes to 5 cm; 8-player benchmark in budget |
| 5 | Truck court and utility yard | The same |
| 6 | Container maze | The same |
| 7 | Pipe route and cooling yard | The same |
| 8 | The whole map: 8 players moving and shooting, marks and sparks at their limit; full browser suite | Every budget met, or reported |
