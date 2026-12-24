"""Builds model.glb: a strip lamp on two rods, for under a roof.

    npm run blender -- assets/source/models/lamp-hanging/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import GREY, LAMP, Model  # noqa: E402

m = Model(__file__, 24)
m.ground = None
m.box((-0.65, -0.15, 0.05), (0.65, 0.15, 0.14), GREY)
m.box((-0.6, -0.11, 0), (0.6, 0.11, 0.05), (1, 1, 1), LAMP)
for x in (-0.5, 0.5):
    m.cylinder(0.01, (x, 0, 0.14), (x, 0, 0.5), GREY, sides=6)

m.write()
