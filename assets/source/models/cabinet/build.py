"""Builds model.glb: an electrical cabinet on a concrete foot, 2.2 m high: cover to stand behind.

    npm run blender -- assets/source/models/cabinet/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, CONCRETE, DARK, GREY, PLAIN, YELLOW, Model  # noqa: E402

HALF_TURN = 3.141592653589793

m = Model(__file__, 22)
m.box((-0.9, -0.45, 0), (0.9, 0.45, 0.2), PLAIN, CONCRETE)
m.box((-0.875, -0.415, 0.2), (0.875, 0.415, 2.12), GREY, bevel=0.015, cuts=(0.7,))
m.box((-0.9, -0.45, 2.12), (0.9, 0.45, 2.2), GREY, bevel=0.015)
# Posts out to the corners of the box it stands for: without them a round would stop just beside it.
for x in (-0.9, 0.9 - 0.07):
    for y in (-0.45, 0.45 - 0.07):
        m.box((x, y, 0.2), (x + 0.07, y + 0.07, 2.12), GREY, cuts=(0.6,))
for side in (0, HALF_TURN):
    s = -1 if side == 0 else 1
    for x in (-0.43, 0.43):
        b = sorted((s * 0.415, s * 0.432))
        m.box((x - 0.4, b[0], 0.28), (x + 0.4, b[1], 2.04), GREY, spread=0.07, cuts=(0.7,))
        c = sorted((s * 0.432, s * 0.444))
        for k in range(5):
            for z in (0.42, 1.68):
                m.box((x - 0.28, c[0], z + k * 0.055), (x + 0.28, c[1], z + k * 0.055 + 0.03), DARK)
        m.box((x - 0.2, c[0], 1.16), (x + 0.2, c[0] + 0.004 if s > 0 else c[1], 1.46), YELLOW)
        m.text("!", 0.26, BLACK, (x, s * 0.446, 1.31), side)
    m.box((-0.045, min(s * 0.432, s * 0.447), 1.0), (-0.02, max(s * 0.432, s * 0.447), 1.24), BLACK)

m.write()
