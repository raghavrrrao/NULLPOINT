"""Builds model.glb: 4 m of pipes on brackets, for high on a wall. Its back is flat, at +Y.

    npm run blender -- assets/source/models/pipe-run/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import DARK, GREY, RED, WHITE, YELLOW, Model  # noqa: E402

m = Model(__file__, 25)
m.ground = None
for z, r, rgb in ((0.12, 0.10, WHITE), (0.38, 0.07, YELLOW), (0.58, 0.05, RED)):
    m.cylinder(r, (-2, 0.02, z), (2, 0.02, z), rgb, sides=14)
    for x in (-1.98, 1.98):
        m.cylinder(r + 0.022, (x - 0.02, 0.02, z), (x + 0.02, 0.02, z), GREY, sides=14)
for x in (-1.2, 1.2):
    m.box((x - 0.03, 0.14, 0), (x + 0.03, 0.18, 0.7), DARK)
    m.box((x - 0.03, -0.18, 0), (x + 0.03, 0.14, 0.02), DARK)
    m.box((x - 0.03, -0.06, 0.24), (x + 0.03, 0.14, 0.31), DARK)
    m.box((x - 0.03, -0.04, 0.455), (x + 0.03, 0.14, 0.53), DARK)

m.write()
