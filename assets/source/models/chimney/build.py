"""Builds model.glb: a banded factory chimney, far outside the walls: the way to tell north.

    npm run blender -- assets/source/models/chimney/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import CONCRETE, DARK, PLAIN, RED, WHITE, Model  # noqa: E402

m = Model(__file__, 27)
m.ground = (0.0, 12.0)
H, FOOT, TOP = 46.0, 3.5, 2.1
bands = 23
for i in range(bands):
    z0, z1 = H * i / bands, H * (i + 1) / bands
    r0, r1 = FOOT + (TOP - FOOT) * i / bands, FOOT + (TOP - FOOT) * (i + 1) / bands
    rgb = PLAIN if i < 13 else (RED if i % 4 < 2 else WHITE)
    m.cylinder(r0, (0, 0, z0), (0, 0, z1), rgb, CONCRETE, sides=20, top=r1)

m.write()
