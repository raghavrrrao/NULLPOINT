"""Builds model.glb: a factory hall with a saw-tooth roof, seen over the walls.

    npm run blender -- assets/source/models/hall/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import DARK, GREY, SHEET, SLATE, Model  # noqa: E402

m = Model(__file__, 29)
m.ground = (0.0, 6.0)
m.box((-20, -7.8, 0), (20, 8, 9.5), SLATE, SHEET, cuts=(3, 6))
teeth = 5
w = 40 / teeth
for i in range(teeth):
    x = -20 + i * w
    m.prism(((x, 9.5), (x + w, 9.5), (x + w, 13)), -7.8, 8, SLATE, SHEET, spread=0.06)
    # The upright side of each is glass.
    m.box((x + w - 0.01, -7.5, 9.8), (x + w - 0.0, 7.5, 12.6), DARK) if i < teeth - 1 else None
for i in range(10):
    m.box((-19 + i * 4, -8, 5.6), (-16.6 + i * 4, -7.9, 7.4), DARK)
    m.box((-19.1 + i * 4, -8, 5.45), (-16.5 + i * 4, -7.86, 5.6), GREY)
for i in range(11):
    m.box((-20 + i * 3.98, -8, 0), (-19.8 + i * 3.98, -7.9, 9.5), GREY)

m.write()
