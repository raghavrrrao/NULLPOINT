"""Builds model.glb: a 4 m piece of the wall round a yard: cast panels between two half posts, under a coping.

    npm run blender -- assets/source/models/wall-concrete/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import CONCRETE, DARK, PLAIN, Model  # noqa: E402

W, H, T = 4.0, 4.5, 0.15
POST = 0.14
COPING = 0.16
PANELS = 4

m = Model(__file__, 12)
m.box((-W / 2, -T, 0), (-W / 2 + POST, T, H - COPING), PLAIN, CONCRETE, spread=0.05, cuts=(0.5,))
m.box((W / 2 - POST, -T, 0), (W / 2, T, H - COPING), PLAIN, CONCRETE, spread=0.05, cuts=(0.5,))
height = (H - COPING) / PANELS
m.box((-W / 2 + POST, -T + 0.045, 0), (W / 2 - POST, T - 0.045, H - COPING), DARK, CONCRETE)
for i in range(PANELS):
    m.box(
        (-W / 2 + POST + 0.004, -T + 0.028, i * height + 0.012),
        (W / 2 - POST - 0.004, T - 0.028, (i + 1) * height - 0.012),
        PLAIN, CONCRETE, bevel=0.012, spread=0.09, cuts=(0.5,) if i == 0 else (),
    )
m.box((-W / 2, -T, H - COPING), (W / 2, T, H), PLAIN, CONCRETE, spread=0.03)

m.write()
