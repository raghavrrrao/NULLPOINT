"""Builds model.glb: three silos with their walkway, outside the walls: the way to tell west.

    npm run blender -- assets/source/models/silo-group/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import DARK, GREY, SHEET, WHITE, YELLOW, Model  # noqa: E402

m = Model(__file__, 28)
m.ground = (0.0, 8.0)
R = 4.0
for i in range(3):
    x = -8 + i * 8
    for k in range(4):
        z = 2 + k * 4.2
        m.cylinder(R - 0.08, (x, 0, z), (x, 0, z + 4.2), WHITE, SHEET, sides=24, spread=0.08)
        m.cylinder(R, (x, 0, z), (x, 0, z + 0.16), GREY, sides=24)
    m.cylinder(R - 0.08, (x, 0, 18.8), (x, 0, 21.4), GREY, SHEET, sides=24, top=0.7)
    m.cylinder(R - 0.3, (x, 0, 0), (x, 0, 2), DARK, sides=24)
    m.cylinder(0.7, (x, 0, 21.4), (x, 0, 22.2), DARK, sides=12)
m.box((-12, -0.7, 22.2), (12, 0.7, 22.4), GREY)
for y in (-0.7, 0.66):
    for z in (22.9, 23.4):
        m.box((-12, y, z), (12, y + 0.04, z + 0.05), YELLOW)
    for i in range(13):
        m.box((-12 + i * 1.98, y, 22.4), (-11.95 + i * 1.98, y + 0.04, 23.4), YELLOW)
m.box((-1.4, -1.2, 22.4), (1.4, 1.2, 24), WHITE)
m.box((3.0, -4.3, 0), (5.0, -3.4, 18), GREY)
m.box((-1.0, 3.4, 0), (1.0, 4.3, 18), GREY)

m.write()
