"""Builds model.glb: a 20-foot container without its ends, to walk through. Its floor, two sides and roof are each a collision box.

    npm run blender -- assets/source/models/container-open/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, GREY, WHITE, Model  # noqa: E402

HALF_TURN = 3.141592653589793
BLUE = (0.045, 0.150, 0.270)
PLY = (0.260, 0.165, 0.085)

L, H, W = 6.06, 2.59, 2.44
WALL, FLOOR = 0.10, 0.15

m = Model(__file__, 16)
x, y = L / 2, W / 2
m.box((-x, -y, 0), (x, y, FLOOR - 0.02), BLUE)
m.box((-x + 0.02, -y + WALL, FLOOR - 0.02), (x - 0.02, y - WALL, FLOOR), PLY)
for end in (-1, 1):
    a = sorted((end * x, end * (x - 0.04)))
    m.box((a[0], -y + WALL, FLOOR - 0.02), (a[1], y - WALL, FLOOR + 0.003), GREY)
    m.box((a[0], -y, H - WALL), (a[1], y, H - 0.003), BLUE)
m.box((-x, -y, H - WALL + 0.02), (x, y, H), BLUE)
for i in range(9):
    at = -x + 0.55 + i * (L - 1.1) / 8
    m.box((at - 0.09, -y + WALL, H - WALL), (at + 0.09, y - WALL, H - WALL + 0.03), BLUE)
for sy in (-1, 1):
    b = sorted((sy * (y - 0.035), sy * (y - WALL + 0.035)))
    m.box((-x, b[0], FLOOR - 0.02), (x, b[1], H - WALL + 0.02), BLUE)
    high = H - WALL - FLOOR + 0.04
    out, inn = sy * (y - 0.003), sy * (y - WALL + 0.001)
    m.ribbed(L - 0.3, high, BLUE, (0, out, FLOOR - 0.02), 0 if sy < 0 else HALF_TURN, pitch=0.28, depth=0.031)
    m.ribbed(L - 0.3, high, BLUE, (0, inn, FLOOR - 0.02), HALF_TURN if sy < 0 else 0, pitch=0.28, depth=0.031)
    for end in (-1, 1):
        a = sorted((end * x, end * (x - 0.15)))
        c = sorted((sy * y, sy * (y - WALL)))
        m.box((a[0], c[0], FLOOR - 0.02), (a[1], c[1], H - WALL + 0.02), BLUE, cuts=(0.5,))
    m.text("NPLU 118302 9", 0.3, WHITE, (0, sy * (y + 0.001), 2.05), 0 if sy < 0 else HALF_TURN)

m.write()
