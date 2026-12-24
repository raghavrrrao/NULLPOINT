"""Builds model.glb: a 4 m piece of warehouse wall, corrugated steel over a concrete foot, the same on both sides.

    npm run blender -- assets/source/models/wall-cladding/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import CONCRETE, DARK, GREY, PLAIN, SHEET, SLATE, Model  # noqa: E402

W, H, T = 4.0, 4.5, 0.15
FOOT = 0.8

m = Model(__file__, 11)
m.box((-W / 2, -T, 0), (W / 2, T, FOOT), PLAIN, CONCRETE, cuts=(0.4,))
# The sheets hang on this, behind their folds.
m.box((-W / 2, -T + 0.042, FOOT), (W / 2, T - 0.042, H - 0.12), DARK)
for side in (0, 3.141592653589793):
    y = -T if side == 0 else T
    m.ribbed(W, H - 0.12 - FOOT, SLATE, (0, y * 0.95, FOOT), side, cuts=(), material=SHEET)
    lip = sorted((y, y * 0.7))
    m.box((-W / 2, lip[0], FOOT), (W / 2, lip[1], FOOT + 0.05), GREY)
    m.box((-W / 2, lip[0], 2.7), (W / 2, lip[1], 2.78), GREY)
m.box((-W / 2, -T, H - 0.12), (W / 2, T, H), GREY)
# The joints to its neighbours.
for x in (-W / 2, W / 2 - 0.05):
    m.box((x, -T, FOOT), (x + 0.05, T, H - 0.12), GREY)

m.write()
