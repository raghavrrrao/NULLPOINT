"""Builds model.glb: the plant's name on a board, for the front of the warehouse.

    npm run blender -- assets/source/models/sign-iron-veil/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, DARK, LAMP, WHITE, YELLOW, Model  # noqa: E402

m = Model(__file__, 26)
m.ground = None
m.box((-3.5, -0.03, 0), (3.5, 0.04, 1.1), DARK)
m.box((-3.5, -0.036, 0), (3.5, -0.03, 0.08), YELLOW)
m.box((-3.5, -0.036, 1.02), (3.5, -0.03, 1.1), YELLOW)
m.text("IRON VEIL", 0.86, (1, 1, 1), (-0.55, -0.04, 0.55), material=LAMP)
m.text("LOADING", 0.3, WHITE, (2.55, -0.038, 0.71))
m.text("DOCK 04", 0.3, YELLOW, (2.55, -0.038, 0.39))

m.write()
