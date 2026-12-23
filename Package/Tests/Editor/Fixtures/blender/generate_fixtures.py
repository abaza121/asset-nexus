"""Generates the committed .blend fixtures for Asset Explorer tests.

Run with a supported Blender executable, for example:
  blender.exe --background --factory-startup --disable-autoexec --python generate_fixtures.py -- <output-dir>
The generated fixtures use Blender 5.0-compatible data so both 5.0 and 5.2 can open them.
"""
import os
import sys

import bpy


def _reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def _write_png(path, width, height, rgba):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    image = bpy.data.images.new("__fixture_tmp", width=width, height=height, alpha=True)
    pixels = []
    for _ in range(width * height):
        pixels.extend(rgba)
    image.pixels[:] = pixels
    image.filepath_raw = path
    image.file_format = "PNG"
    image.save()
    return image


def _load_image(name, path, packed):
    image = bpy.data.images.load(path, check_existing=False)
    image.name = name
    if packed:
        image.pack()
    return image


def _box_mesh(name, size_x, size_y, size_z):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.0))
    obj = bpy.context.object
    obj.name = name
    obj.data.name = name + "Mesh"
    obj.scale = (size_x, size_y, size_z)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.02)
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


def _material(name, base_image, normal_image=None, metallic_image=None):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
        output = nodes.get("Material Output") or nodes.new("ShaderNodeOutputMaterial")
        links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])
    base = nodes.new("ShaderNodeTexImage")
    base.name = "BaseColorImage"
    base.image = base_image
    links.new(base.outputs["Color"], bsdf.inputs["Base Color"])
    if normal_image is not None:
        normal_tex = nodes.new("ShaderNodeTexImage")
        normal_tex.name = "NormalImage"
        normal_tex.image = normal_image
        normal_map = nodes.new("ShaderNodeNormalMap")
        normal_map.name = "NormalMap"
        links.new(normal_tex.outputs["Color"], normal_map.inputs["Color"])
        links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
    if metallic_image is not None:
        metal_tex = nodes.new("ShaderNodeTexImage")
        metal_tex.name = "MetallicSmoothnessImage"
        metal_tex.image = metallic_image
        links.new(metal_tex.outputs["Color"], bsdf.inputs["Metallic"])
        links.new(metal_tex.outputs["Alpha"], bsdf.inputs["Roughness"])
    return material


def _finish(material, object_name="FixtureBox", size=(2.0, 1.0, 0.5)):
    obj = _box_mesh(object_name, size[0], size[1], size[2])
    obj.data.materials.append(material)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)


def _save(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if os.path.exists(path):
        os.remove(path)
    bpy.ops.wm.save_as_mainfile(filepath=path, check_existing=False)
    # Blender may create a .blend1 backup on overwrite; keep the source tree clean.
    backup = path + "1"
    if os.path.exists(backup):
        os.remove(backup)


def generate_packed(output_dir):
    _reset()
    work = os.path.join(output_dir, "_generated_textures_packed")
    base_path = os.path.join(work, "base_color.png")
    normal_path = os.path.join(work, "normal_map.png")
    metal_path = os.path.join(work, "metallic_smoothness.png")
    _write_png(base_path, 8, 8, (0.9, 0.15, 0.1, 1.0))
    _write_png(normal_path, 8, 8, (0.5, 0.5, 1.0, 1.0))
    _write_png(metal_path, 8, 8, (0.5, 0.0, 0.0, 0.25))
    for image in list(bpy.data.images):
        bpy.data.images.remove(image)
    base = _load_image("base_color.png", base_path, packed=True)
    normal = _load_image("normal_map.png", normal_path, packed=True)
    metal = _load_image("metallic_smoothness.png", metal_path, packed=True)
    material = _material("FixtureMaterial", base, normal, metal)
    _finish(material)
    _save(os.path.join(output_dir, "basic-textured.blend"))
    for image in list(bpy.data.images):
        bpy.data.images.remove(image)


def generate_external(output_dir):
    _reset()
    folder = os.path.join(output_dir, "external-textured")
    textures = os.path.join(folder, "textures")
    base_path = os.path.join(textures, "base_color.png")
    _write_png(base_path, 8, 8, (0.9, 0.15, 0.1, 1.0))
    for image in list(bpy.data.images):
        bpy.data.images.remove(image)
    base = _load_image("base_color.png", base_path, packed=False)
    base.filepath = "//textures/base_color.png"
    material = _material("ExternalMaterial", base)
    _finish(material, object_name="ExternalBox")
    _save(os.path.join(folder, "external-textured.blend"))
    for image in list(bpy.data.images):
        bpy.data.images.remove(image)
    work = os.path.join(output_dir, "_generated_textures_packed")
    if os.path.isdir(work):
        for name in os.listdir(work):
            os.remove(os.path.join(work, name))
        os.rmdir(work)


def main():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    else:
        argv = []
    script_dir = os.path.dirname(os.path.abspath(__file__))
    output_dir = os.path.abspath(argv[0]) if argv else script_dir
    generate_packed(output_dir)
    generate_external(output_dir)
    print("Generated fixtures in " + output_dir)


if __name__ == "__main__":
    main()
