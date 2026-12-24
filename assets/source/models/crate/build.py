"""Builds model.glb: a wooden shipping crate, a 1.5 m cube.

    npm run blender -- assets/source/models/crate/build.py

Made of closed boxes: a core set back from the edges, planks on it, a frame round
them and a brace across each side. The wood is in the vertex colours, so the whole
crate is one mesh with one material. No randomness that is not seeded: the same
Blender writes the same bytes.
"""

import pathlib
import random

import bmesh
import bpy
from mathutils import Matrix, Vector

OUT = pathlib.Path(__file__).with_name("model.glb")
SIZE = 1.5
HALF = SIZE / 2
FRAME = 0.13  # width of a frame beam, m
INSET = 0.035  # how far the planks sit behind the frame, m
PLANKS = 6
GAP = 0.012  # between planks, m
BEVEL = 0.008

# Linear RGB.
PLANK = (0.300, 0.170, 0.075)
BEAM = (0.190, 0.100, 0.042)
CORE = (0.035, 0.020, 0.010)
PLATE = (0.420, 0.310, 0.060)

random.seed(7)
bpy.ops.wm.read_factory_settings(use_empty=True)
mesh = bmesh.new()
colour = mesh.loops.layers.float_color.new("Color")


def shade(rgb, spread):
    k = 1 + random.uniform(-spread, spread)
    return (rgb[0] * k, rgb[1] * k, rgb[2] * k, 1.0)


def add_box(size, matrix, rgb, spread=0.0, bevel=0.0):
    """A box of `size` about its own centre, placed by `matrix`, in one colour."""
    part = bmesh.new()
    bmesh.ops.create_cube(part, size=1)
    bmesh.ops.scale(part, vec=Vector(size), verts=part.verts)
    if bevel > 0:
        bmesh.ops.bevel(part, geom=part.edges[:], offset=bevel, segments=1, affect="EDGES")
    layer = part.loops.layers.float_color.new("Color")
    tint = shade(rgb, spread)
    for face in part.faces:
        for loop in face.loops:
            loop[layer] = tint
    part.transform(matrix)
    piece = bpy.data.meshes.new("piece")
    part.to_mesh(piece)
    part.free()
    mesh.from_mesh(piece)
    bpy.data.meshes.remove(piece)


# Worked out about the crate's own centre, then stood on the floor at the end.
inner = SIZE - 2 * INSET
add_box((inner - 0.02,) * 3, Matrix(), CORE)

# The six sides, each as the turn that brings +Z to face outwards.
SIDES = {
    "top": Matrix(),
    "bottom": Matrix.Rotation(3.141592653589793, 4, "X"),
    "front": Matrix.Rotation(1.5707963267948966, 4, "X"),
    "back": Matrix.Rotation(3.141592653589793, 4, "Z") @ Matrix.Rotation(1.5707963267948966, 4, "X"),
    "right": Matrix.Rotation(1.5707963267948966, 4, "Z") @ Matrix.Rotation(1.5707963267948966, 4, "X"),
    "left": Matrix.Rotation(-1.5707963267948966, 4, "Z") @ Matrix.Rotation(1.5707963267948966, 4, "X"),
}
opening = SIZE - 2 * FRAME
pitch = opening / PLANKS
for name, turn in SIDES.items():
    for i in range(PLANKS):
        x = -opening / 2 + pitch * (i + 0.5)
        add_box((pitch - GAP, opening, 0.03), turn @ Matrix.Translation((x, 0, HALF - INSET - 0.015)), PLANK, 0.22)
    if name not in ("top", "bottom"):
        # Corner to corner of the opening, just behind the frame's face.
        brace = Matrix.Translation((0, 0, HALF - 0.006 - 0.0145)) @ Matrix.Rotation(0.7853981633974483, 4, "Z")
        add_box((opening * 1.4142 - FRAME * 0.9, FRAME * 0.8, 0.029), turn @ brace, BEAM, 0.1)

# The frame: four uprights the full height, and rails between them.
for sx in (-1, 1):
    for sy in (-1, 1):
        at = Matrix.Translation((sx * (HALF - FRAME / 2), sy * (HALF - FRAME / 2), 0))
        add_box((FRAME, FRAME, SIZE), at, BEAM, 0.12, BEVEL)
for sz in (-1, 1):
    z = sz * (HALF - FRAME / 2)
    for s in (-1, 1):
        side = s * (HALF - FRAME / 2)
        add_box((opening, FRAME, FRAME), Matrix.Translation((0, side, z)), BEAM, 0.12, BEVEL)
        add_box((FRAME, opening, FRAME), Matrix.Translation((side, 0, z)), BEAM, 0.12, BEVEL)

# A plate on the front alone, high on its left: it shows which way a crate faces.
plate = Matrix.Translation((-0.32, 0.38, HALF - 0.004 - 0.01))
add_box((0.34, 0.2, 0.02), SIDES["front"] @ plate, PLATE)

mesh.transform(Matrix.Translation((0, 0, HALF)))
data = bpy.data.meshes.new("crate")
mesh.to_mesh(data)
mesh.free()
# The exporter takes the layer marked for rendering, not the active one.
data.color_attributes.render_color_index = data.color_attributes.find("Color")

# Its name alone counts: the game has one copy of each material (mapMaterials.ts).
material = bpy.data.materials.new("painted")
data.materials.append(material)
crate = bpy.data.objects.new("crate", data)
bpy.context.scene.collection.objects.link(crate)

bpy.ops.export_scene.gltf(
    filepath=str(OUT),
    export_format="GLB",
    export_yup=True,
    export_texcoords=False,
    # One colour layer. All of them would add a second that the game never reads.
    export_vertex_color="ACTIVE",
    export_all_vertex_colors=False,
    export_animations=False,
    export_skins=False,
    export_morph=False,
)
print(f"wrote {OUT.name}: {len(data.vertices)} vertices, with Blender {bpy.app.version_string}")
