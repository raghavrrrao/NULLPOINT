"""Builds model.glb: the loading bay of dock-bay with its door rolled down.

    npm run blender -- assets/source/models/dock-bay-shut/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, DARK, GREY, SHEET, SLATE, WHITE, YELLOW, Model  # noqa: E402

W, H, T = 4.0, 4.5, 0.15
CLEAR, TOP = 3.2, 3.3
SLATS = 22

m = Model(__file__, 14)
# The frame: two posts, their lower half striped, and the head that the door rolls up into.
for side in (-1, 1):
    inner, outer = side * CLEAR / 2, side * W / 2
    x0, x1 = min(inner, outer), max(inner, outer)
    for i in range(6):
        m.box((x0, -T, i * 0.2), (x1, T, (i + 1) * 0.2), YELLOW if i % 2 == 0 else BLACK)
    m.box((x0, -T, 1.2), (x1, T, TOP), GREY)
m.box((-W / 2, -T + 0.042, TOP), (W / 2, T - 0.042, H - 0.12), DARK)
for y in (-T, T):
    front = sorted((y, y * 0.7))
    m.box((-W / 2, front[0], TOP), (W / 2, front[1], TOP + 0.5), GREY)
m.ribbed(W, H - 0.62 - TOP, SLATE, (0, -T * 0.95, TOP + 0.5), cuts=(), material=SHEET)
m.ribbed(W, H - 0.62 - TOP, SLATE, (0, T * 0.95, TOP + 0.5), 3.141592653589793, cuts=(), material=SHEET)
m.box((-W / 2, -T, H - 0.12), (W / 2, T, H), GREY)
for x in (-W / 2, W / 2 - 0.05):
    m.box((x, -T, TOP + 0.5), (x + 0.05, T, H - 0.12), GREY)

for i in range(SLATS):
    z = i * TOP / SLATS
    m.box((-CLEAR / 2, -T + 0.035, z), (CLEAR / 2, T - 0.035, z + TOP / SLATS), WHITE, bevel=0.012, spread=0.04)
m.box((-CLEAR / 2, -T + 0.02, 0), (CLEAR / 2, T - 0.02, 0.12), BLACK)
m.text("3", 1.1, YELLOW, (0, -T + 0.031, 1.9))
m.text("3", 1.1, YELLOW, (0, T - 0.031, 1.9), 3.141592653589793)

m.write()
