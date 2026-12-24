"""Shows that Blender, its Python and its glTF exporter work here.

Exports a block 1 m wide, 2 m tall and 3 m long, with its front marked, to
tmp/blender/check.glb. The three sizes differ so that a wrong axis or scale shows.
"""

import pathlib

import bpy

OUT = pathlib.Path(__file__).resolve().parents[2] / "tmp" / "blender" / "check.glb"

bpy.ops.wm.read_factory_settings(use_empty=True)

# Blender is Z-up with the front of a model on -Y; the exporter turns that into
# glTF's Y-up with the front on +Z.
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 1))
block = bpy.context.object
block.name = "check-block"
block.scale = (1, 3, 2)
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(0, -1.6, 1))
front = bpy.context.object
front.name = "check-front"
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

OUT.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(filepath=str(OUT), export_format="GLB", export_yup=True)
print(f"wrote {OUT} with Blender {bpy.app.version_string}")
