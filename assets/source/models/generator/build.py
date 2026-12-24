"""Builds model.glb: a generator in its housing, 2 m high: cover to stand behind.

    npm run blender -- assets/source/models/generator/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, DARK, GREY, RED, WHITE, YELLOW, Model  # noqa: E402

HALF_TURN = 3.141592653589793
GREEN = (0.060, 0.170, 0.115)

m = Model(__file__, 19)
m.box((-1.5, -0.7, 0), (1.5, 0.7, 0.16), BLACK)
m.box((-1.47, -0.665, 0.16), (1.47, 0.665, 1.94), GREEN, bevel=0.008, cuts=(0.6,))
m.box((-1.5, -0.7, 1.94), (1.5, 0.7, 2.0), GREEN, bevel=0.015)
# Posts out to the corners of the box it stands for: without them a round would stop just beside it.
for x in (-1.5, 1.5 - 0.07):
    for y in (-0.7, 0.7 - 0.07):
        m.box((x, y, 0.16), (x + 0.07, y + 0.07, 1.94), GREEN, cuts=(0.6,))
for side in (0, HALF_TURN):
    s = -1 if side == 0 else 1
    face = s * 0.665
    # Doors: two with louvres and one with the switches, on both sides alike.
    for i, x in enumerate((-0.95, 0.0, 0.95)):
        b = sorted((face, face + s * 0.018))
        m.box((x - 0.44, b[0], 0.28), (x + 0.44, b[1], 1.84), GREEN, spread=0.08, cuts=(0.6,))
        front = face + s * 0.018
        if i != 1:
            for k in range(11):
                c = sorted((front, front + s * 0.014))
                m.box((x - 0.34, c[0], 0.62 + k * 0.1), (x + 0.34, c[1], 0.68 + k * 0.1), DARK)
        else:
            c = sorted((front, front + s * 0.012))
            m.box((x - 0.26, c[0], 1.1), (x + 0.26, c[1], 1.62), DARK)
            m.box((x - 0.2, front + s * 0.012 - 0.002, 1.4), (x + 0.02, front + s * 0.012 + 0.002, 1.55), WHITE)
            m.cylinder(0.05, (x + 0.14, front, 1.3), (x + 0.14, front + s * 0.016, 1.3), RED, sides=12)
            m.box((x - 0.26, front - 0.002, 0.7), (x + 0.26, front + 0.002, 0.95), YELLOW)
            m.text("DANGER 415 V", 0.07, BLACK, (x, front + s * 0.004, 0.825), side)
        m.box((x + 0.34, min(front, front + s * 0.016), 1.0), (x + 0.38, max(front, front + s * 0.016), 1.14), BLACK)
for s in (-1, 1):
    # The radiator end and the air intake.
    for k in range(13):
        a = sorted((s * 1.47, s * 1.488))
        m.box((a[0], -0.52, 0.34 + k * 0.115), (a[1], 0.52, 0.41 + k * 0.115), DARK)

m.write()
