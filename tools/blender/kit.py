"""What the map models' build.py scripts share.

    import pathlib, sys
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[4] / "tools/blender"))
    from kit import Model

A Model is put together from closed pieces, each in one of the game's materials
(mapMaterials.ts) and one colour, then written beside its script as model.glb.
Blender's axes: X right, Y away, Z up, and the front faces -Y. Texture coordinates
are in metres, so a texture has the same size on every model. Nothing is random
unless seeded: the same Blender writes the same bytes.
"""

import math
import pathlib
import random

import bmesh
import bpy
from mathutils import Matrix, Vector

STEEL = "painted-steel"
SHEET = "sheet-steel"
CONCRETE = "concrete"
LAMP = "lamp"
PAINTED = "painted"

# Linear RGB. Steel's texture is a worn near-white, concrete's a mid grey.
WHITE = (0.80, 0.80, 0.78)
GREY = (0.40, 0.42, 0.43)
DARK = (0.055, 0.060, 0.065)
SLATE = (0.270, 0.370, 0.420)
YELLOW = (0.83, 0.47, 0.03)
BLACK = (0.022, 0.022, 0.024)
RED = (0.50, 0.045, 0.030)
PLAIN = (1.0, 0.98, 0.95)  # concrete as its texture has it


class Model:
    def __init__(self, script, seed=1):
        self.out = pathlib.Path(script).with_name("model.glb")
        self.name = self.out.parent.name
        self.random = random.Random(seed)
        self.parts = {}
        # Where the dirt starts and how far up it reaches, m; None for a clean model.
        self.ground = (0.0, 0.55)
        bpy.ops.wm.read_factory_settings(use_empty=True)

    def _mesh(self, material):
        if material not in self.parts:
            mesh = bmesh.new()
            mesh.loops.layers.float_color.new("Color")
            mesh.loops.layers.uv.new("UVMap")
            self.parts[material] = mesh
        return self.parts[material]

    def _add(self, piece, material, rgb, spread, matrix):
        """Moves a finished piece into the model: colours it, dirties its foot, lays out its texture."""
        piece.transform(matrix)
        if matrix.determinant() < 0:
            bmesh.ops.reverse_faces(piece, faces=piece.faces[:])
        piece.normal_update()
        colours = piece.loops.layers.float_color.new("Color")
        uvs = piece.loops.layers.uv.new("UVMap")
        shade = 1 + self.random.uniform(-spread, spread)
        # Each piece from its own place in the texture, so that neighbours never match.
        du, dv = self.random.uniform(0, 4), self.random.uniform(0, 4)
        for face in piece.faces:
            n = [abs(v) for v in face.normal]
            for loop in face.loops:
                x, y, z = loop.vert.co
                if n[2] >= n[0] and n[2] >= n[1]:
                    u, v = x, y
                elif n[0] >= n[1]:
                    u, v = y, z
                else:
                    u, v = x, z
                loop[uvs].uv = (u + du, v + dv)
                k = shade
                if self.ground is not None:
                    foot, reach = self.ground
                    k *= 0.55 + 0.45 * min(1.0, max(0.0, (z - foot) / reach))
                loop[colours] = (min(1, rgb[0] * k), min(1, rgb[1] * k), min(1, rgb[2] * k), 1.0)
        data = bpy.data.meshes.new("piece")
        piece.to_mesh(data)
        piece.free()
        self._mesh(material).from_mesh(data)
        bpy.data.meshes.remove(data)

    def box(self, low, high, rgb, material=STEEL, bevel=0.0, spread=0.0, cuts=(), turn=None):
        """A box from corner to corner. `cuts` are heights to split it at, for the dirt to fade over; `turn` is about its middle."""
        size = Vector(high) - Vector(low)
        middle = (Vector(high) + Vector(low)) / 2
        assert min(size) > 0, f"{self.name}: a flat box, {low} to {high}"
        piece = bmesh.new()
        bmesh.ops.create_cube(piece, size=1)
        bmesh.ops.scale(piece, vec=size, verts=piece.verts)
        if bevel > 0:
            bmesh.ops.bevel(piece, geom=piece.edges[:], offset=bevel, segments=1, affect="EDGES")
        for z in cuts:
            geometry = piece.verts[:] + piece.edges[:] + piece.faces[:]
            bmesh.ops.bisect_plane(piece, geom=geometry, plane_co=(0, 0, z - middle.z), plane_no=(0, 0, 1))
        self._add(piece, material, rgb, spread, Matrix.Translation(middle) @ (turn or Matrix()))

    def ribbed(self, length, height, rgb, at, turn=0.0, pitch=0.25, depth=0.03, spread=0.0, cuts=(0.5,), material=STEEL):
        """A corrugated sheet, seen from -Y: `length` along X from its middle, standing at `at`, its crests at y = at.y."""
        ribs = max(1, round(length / pitch))
        pitch = length / ribs
        line = []
        for i in range(ribs):
            x = -length / 2 + i * pitch
            line += [(x, depth), (x + pitch * 0.30, depth), (x + pitch * 0.42, 0.0), (x + pitch * 0.88, 0.0)]
        line.append((length / 2, depth))
        rows = [0.0, *[c for c in cuts if 0 < c < height], height]
        piece = bmesh.new()
        grid = [[piece.verts.new((x, y, z)) for x, y in line] for z in rows]
        for lower, upper in zip(grid, grid[1:]):
            for i in range(len(line) - 1):
                piece.faces.new((lower[i], lower[i + 1], upper[i + 1], upper[i]))
        self._add(piece, material, rgb, spread, Matrix.Translation(at) @ Matrix.Rotation(turn, 4, "Z"))

    def prism(self, outline, front, back, rgb, material=STEEL, spread=0.0):
        """A solid with this outline, (x, z) counter-clockwise as seen from -Y, from y = `front` to y = `back`."""
        piece = bmesh.new()
        near = [piece.verts.new((x, front, z)) for x, z in outline]
        far = [piece.verts.new((x, back, z)) for x, z in outline]
        piece.faces.new(near)
        piece.faces.new(reversed(far))
        for i in range(len(outline)):
            k = (i + 1) % len(outline)
            piece.faces.new((near[k], near[i], far[i], far[k]))
        self._add(piece, material, rgb, spread, Matrix())

    def cylinder(self, radius, low, high, rgb, material=STEEL, sides=16, top=None, spread=0.0, smooth=True):
        """A cylinder, or a cone to radius `top`, between two points. Closed at both ends."""
        a, b = Vector(low), Vector(high)
        piece = bmesh.new()
        bmesh.ops.create_cone(
            piece, cap_ends=True, segments=sides, radius1=radius, radius2=radius if top is None else top, depth=(b - a).length
        )
        if smooth:
            for face in piece.faces:
                face.smooth = len(face.verts) == 4
        turn = Vector((0, 0, 1)).rotation_difference(b - a).to_matrix().to_4x4()
        self._add(piece, material, rgb, spread, Matrix.Translation((a + b) / 2) @ turn)

    def text(self, words, size, rgb, at, turn=0.0, material=STEEL):
        """Flat lettering facing -Y before its turn, its middle at `at`. Stand it a few millimetres off what it is painted on."""
        curve = bpy.data.curves.new("text", "FONT")
        curve.body = words
        curve.size = size
        curve.resolution_u = 2
        curve.align_x = "CENTER"
        curve.align_y = "CENTER"
        item = bpy.data.objects.new("text", curve)
        bpy.context.scene.collection.objects.link(item)
        data = bpy.data.meshes.new_from_object(item.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        piece = bmesh.new()
        piece.from_mesh(data)
        # Lettering comes with texture coordinates of its own.
        for layer in piece.loops.layers.uv.values():
            piece.loops.layers.uv.remove(layer)
        bmesh.ops.triangulate(piece, faces=piece.faces[:])
        bpy.data.objects.remove(item)
        bpy.data.meshes.remove(data)
        self._add(piece, material, rgb, 0, Matrix.Translation(at) @ Matrix.Rotation(turn, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X"))

    def write(self):
        for name, mesh in sorted(self.parts.items()):
            data = bpy.data.meshes.new(f"{self.name}-{name}")
            mesh.to_mesh(data)
            mesh.free()
            # The exporter takes the layer marked for rendering, not the active one.
            data.color_attributes.render_color_index = data.color_attributes.find("Color")
            data.materials.append(bpy.data.materials.new(name))
            # What the game's material does not read must not be in the file (checkModel.ts).
            if name in (PAINTED, LAMP):
                data.uv_layers.remove(data.uv_layers["UVMap"])
            if name == LAMP:
                data.color_attributes.remove(data.color_attributes["Color"])
            bpy.context.scene.collection.objects.link(bpy.data.objects.new(data.name, data))
        bpy.ops.export_scene.gltf(
            filepath=str(self.out),
            export_format="GLB",
            export_yup=True,
            export_texcoords=True,
            # One colour layer. All of them would add a second that the game never reads.
            export_vertex_color="ACTIVE",
            export_all_vertex_colors=False,
            export_animations=False,
            export_skins=False,
            export_morph=False,
        )
        print(f"wrote {self.name}/{self.out.name}, with Blender {bpy.app.version_string}")
