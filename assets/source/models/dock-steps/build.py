"""Builds model.glb: three steps down from a 1 m dock, toward the front. Each is a collision box.

    npm run blender -- assets/source/models/dock-steps/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import CONCRETE, PLAIN, YELLOW, Model  # noqa: E402

W, TREAD, RISE = 3.0, 0.9, 0.25

m = Model(__file__, 17)
for i in range(3):
    high = 0.75 - i * RISE
    back = 1.35 - i * TREAD
    m.box((-W / 2, back - TREAD, 0), (W / 2, back, high), PLAIN, CONCRETE, spread=0.05)
    m.box((-W / 2 + 0.02, back - TREAD - 0.003, high - 0.05), (W / 2 - 0.02, back - TREAD + 0.07, high + 0.003), YELLOW)

m.write()
