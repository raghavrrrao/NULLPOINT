"""Builds model.glb: a 20-foot shipping container, shut. White: each copy is given its own colour.

    npm run blender -- assets/source/models/container/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, GREY, WHITE, Model  # noqa: E402

HALF_TURN = 3.141592653589793

L, H, W = 6.06, 2.59, 2.44
POST = 0.16
RAIL = 0.14

m = Model(__file__, 15)
x, y = L / 2, W / 2
m.box((-x + 0.07, -y + 0.06, 0.03), (x - 0.07, y - 0.06, H - 0.06), GREY)
for sx in (-1, 1):
    for sy in (-1, 1):
        a, b = sorted((sx * x, sx * (x - POST))), sorted((sy * y, sy * (y - POST)))
        m.box((a[0], b[0], 0), (a[1], b[1], H), WHITE, cuts=(0.5,))
        # The castings that a crane or another container takes hold of.
        for z in (0.001, H - 0.119):
            a2, b2 = sorted((sx * x, sx * (x - 0.18))), sorted((sy * y, sy * (y - 0.17)))
            m.box((a2[0], b2[0], z), (a2[1], b2[1], z + 0.118), GREY, bevel=0.01)
for sy in (-1, 1):
    b = sorted((sy * y, sy * (y - 0.06)))
    m.box((-x + POST, b[0], 0), (x - POST, b[1], RAIL), WHITE)
    m.box((-x + POST, b[0], H - 0.09), (x - POST, b[1], H), WHITE)
    m.ribbed(L - 2 * POST, H - RAIL - 0.09, WHITE, (0, sy * (y - 0.006), RAIL), 0 if sy < 0 else HALF_TURN, pitch=0.28, depth=0.034)
# The roof, a little lower than its rails.
m.box((-x + POST, -y + 0.05, H - 0.05), (x - POST, y - 0.05, H - 0.012), WHITE)
for i in range(9):
    at = -x + 0.55 + i * (L - 1.1) / 8
    m.box((at - 0.09, -y + 0.12, H - 0.02), (at + 0.09, y - 0.12, H - 0.003), WHITE)
# The blind end, then the doors with their bars.
m.ribbed(W - 2 * POST, H - 0.2, WHITE, (-x + 0.006, 0, 0.1), -HALF_TURN / 2, pitch=0.28, depth=0.034)
m.box((-x, -y + POST, 0), (-x + 0.05, y - POST, 0.1), WHITE)
m.box((-x, -y + POST, H - 0.1), (-x + 0.05, y - POST, H), WHITE)
for side in (-1, 1):
    a = sorted((side * 0.012, side * (y - POST)))
    m.box((x - 0.06, a[0], 0.1), (x - 0.028, a[1], H - 0.1), WHITE, cuts=(0.5,))
    for i in range(2):
        at = side * (0.3 + i * 0.46)
        m.cylinder(0.018, (x - 0.02, at, 0.06), (x - 0.02, at, H - 0.06), GREY, sides=8)
        m.box((x - 0.03, at - 0.05, 0.95), (x - 0.003, at + 0.05, 1.07), GREY)
        m.box((x - 0.022, min(at, at - side * 0.3), 1.0), (x - 0.006, max(at, at - side * 0.3), 1.03), GREY)
m.box((x - 0.05, -y + POST, 0), (x, y - POST, 0.1), WHITE)
m.box((x - 0.05, -y + POST, H - 0.1), (x, y - POST, H), WHITE)
# The rubber between the doors.
m.box((x - 0.06, -0.013, 0.1), (x - 0.034, 0.013, H - 0.1), BLACK)
m.text("NPLU 204817 3", 0.16, BLACK, (x - 0.026, 0.56, 2.28), HALF_TURN / 2)
m.text("22G1", 0.13, BLACK, (x - 0.026, 0.56, 2.08), HALF_TURN / 2)

m.write()
