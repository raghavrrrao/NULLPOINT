"""Builds model.glb: a machining centre, 2.2 m high, the thing to find in the warehouse.

    npm run blender -- assets/source/models/machine/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, DARK, GREY, LAMP, RED, WHITE, YELLOW, Model  # noqa: E402

HALF_TURN = 3.141592653589793
BLUE = (0.040, 0.120, 0.220)

m = Model(__file__, 20)
m.box((-1.7, -0.9, 0), (1.7, 0.9, 0.14), BLACK)
m.box((-1.68, -0.87, 0.14), (1.68, 0.87, 2.2), WHITE, bevel=0.015, cuts=(0.7,))
# Posts out to the corners of the box it stands for: without them a round would stop just beside it.
for x in (-1.7, 1.7 - 0.07):
    for y in (-0.9, 0.9 - 0.07):
        m.box((x, y, 0.14), (x + 0.07, y + 0.07, 2.2), GREY, cuts=(0.6,))
for side in (0, HALF_TURN):
    s = -1 if side == 0 else 1

    def panel(x0, x1, z0, z1, out, rgb, material="painted-steel"):
        """A panel on this face, `out` m proud of the housing, mirrored on the other side by the half turn."""
        a, b = sorted((-s * x0, -s * x1)), sorted((s * 0.865, s * (0.87 + out)))
        m.box((a[0], b[0], z0), (a[1], b[1], z1), rgb, material)

    panel(-1.66, 1.66, 0.16, 0.62, 0.012, BLUE)
    for i in range(16):
        panel(-1.6 + i * 0.2, -1.6 + i * 0.2 + 0.1, 0.17, 0.25, 0.015, YELLOW)
    # The sliding door and its window, lit from inside.
    panel(-1.2, 0.5, 0.7, 2.0, 0.014, GREY)
    panel(-0.95, 0.25, 1.05, 1.85, 0.018, DARK)
    panel(-0.88, 0.18, 1.70, 1.76, 0.021, (1, 1, 1), LAMP)
    panel(0.34, 0.4, 1.1, 1.7, 0.028, BLACK)
    # The controls.
    panel(0.75, 1.5, 0.95, 1.95, 0.02, DARK)
    panel(0.85, 1.4, 1.5, 1.86, 0.024, BLUE)
    for i in range(5):
        for k in range(2):
            panel(0.87 + i * 0.11, 0.94 + i * 0.11, 1.18 + k * 0.12, 1.25 + k * 0.12, 0.027, WHITE)
    panel(0.87, 0.97, 1.02, 1.12, 0.03, RED)
    m.text("IV-7", 0.2, WHITE, (0.0, s * 0.8835, 0.4), side)
for s in (-1, 1):
    a = sorted((s * 1.68, s * 1.692))
    for k in range(9):
        m.box((a[0], -0.5, 0.9 + k * 0.12), (a[1], 0.5, 0.96 + k * 0.12), DARK)

m.write()
