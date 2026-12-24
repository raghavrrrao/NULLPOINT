"""Builds model.glb: cartons strapped to a pallet, 1 m high: low cover indoors.

    npm run blender -- assets/source/models/pallet-stack/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import PAINTED, Model  # noqa: E402

WOOD = (0.270, 0.170, 0.085)
CARD = (0.400, 0.265, 0.145)
TAPE = (0.560, 0.430, 0.270)
STRAP = (0.030, 0.045, 0.080)
SHADE = (0.030, 0.022, 0.015)

m = Model(__file__, 21)
m.ground = (0.0, 0.3)
# All one dark block behind the gaps: it stops a round, so nothing is to be seen through it.
m.box((-0.565, -0.565, 0.002), (0.565, 0.565, 0.99), SHADE, PAINTED)
for i in range(3):
    at = -0.55 + i * 0.55
    m.box((-0.6, at - 0.05, 0), (0.6, at + 0.05, 0.12), WOOD, PAINTED, spread=0.15)
    m.box((at - 0.05, -0.6, 0.022), (at + 0.05, 0.6, 0.118), WOOD, PAINTED, spread=0.15)
for i in range(7):
    at = -0.54 + i * 0.18
    m.box((at - 0.06, -0.6, 0.12), (at + 0.06, 0.6, 0.142), WOOD, PAINTED, spread=0.2)
rows = 3
high = (1.0 - 0.142) / rows
for k in range(rows):
    z = 0.142 + k * high
    for i in range(3):
        for j in range(2):
            # Turned from one row to the next, as cartons are stacked to hold.
            a, b = (-0.58 + i * 0.3867, -0.58 + j * 0.58), (-0.58 + (i + 1) * 0.3867, -0.58 + (j + 1) * 0.58)
            if k % 2 == 1:
                a, b = (a[1], a[0]), (b[1], b[0])
            m.box((a[0] + 0.004, a[1] + 0.004, z + 0.002), (b[0] - 0.004, b[1] - 0.004, z + high), CARD, PAINTED, bevel=0.01, spread=0.14)
for s in (-1, 1):
    for at in (-0.3, 0.3):
        a = sorted((s * 0.578, s * 0.584))
        m.box((a[0], at - 0.012, 0.142), (a[1], at + 0.012, 1.0), STRAP, PAINTED)
        m.box((at - 0.012, a[0], 0.142), (at + 0.012, a[1], 1.0), STRAP, PAINTED)

m.write()
