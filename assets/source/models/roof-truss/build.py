"""Builds model.glb: a steel truss that spans the warehouse from front to back, under its roof.

    npm run blender -- assets/source/models/roof-truss/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import GREY, Model  # noqa: E402

SPAN, H, B = 12.0, 0.7, 0.1

m = Model(__file__, 23)
m.ground = None
for z0, z1 in ((0, 0.1), (H - 0.1, H)):
    m.box((-B, -SPAN / 2, z0), (B, SPAN / 2, z0 + 0.02), GREY)
    m.box((-B, -SPAN / 2, z1 - 0.02), (B, SPAN / 2, z1), GREY)
    m.box((-0.012, -SPAN / 2, z0 + 0.02), (0.012, SPAN / 2, z1 - 0.02), GREY)
bays = 10
step = SPAN / bays
for i in range(bays):
    a, b = -SPAN / 2 + i * step, -SPAN / 2 + (i + 1) * step
    a, b = max(a, -SPAN / 2 + 0.03), min(b, SPAN / 2 - 0.03)
    low, high = (0.08, H - 0.08) if i % 2 == 0 else (H - 0.08, 0.08)
    m.cylinder(0.028, (0, a, low), (0, b, high), GREY, sides=6)
    m.box((-0.03, b - 0.03, 0.06), (0.03, b + 0.03, H - 0.06), GREY) if i < bays - 1 else None

m.write()
