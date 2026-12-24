"""Builds model.glb: a cast block, 2 m long and 1 m high: low cover.

    npm run blender -- assets/source/models/concrete-block/build.py
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
from kit import BLACK, CONCRETE, DARK, PLAIN, YELLOW, Model  # noqa: E402

m = Model(__file__, 18)
m.box((-1, -0.4, 0), (1, 0.4, 0.985), PLAIN, CONCRETE, bevel=0.01, cuts=(0.3, 0.6))
# The studs that the next block would sit on, and the loops it is lifted by.
for x in (-0.5, 0.5):
    m.box((x - 0.28, -0.22, 0.95), (x + 0.28, 0.22, 1.0), PLAIN, CONCRETE, bevel=0.01)
    m.box((x - 0.05, -0.05, 0.99), (x + 0.05, 0.05, 1.001), DARK)
# Paint across the front and the back, worn off at the ends.
for y in (-1, 1):
    for i in range(6):
        a = -0.84 + i * 0.28
        b = sorted((y * 0.4, y * 0.4015))
        m.box((a, b[0], 0.62), (a + 0.28, b[1], 0.80), YELLOW if i % 2 == 0 else BLACK)

m.write()
