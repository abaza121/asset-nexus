"""Versioned Blender .blend -> Unity FBX exporter for Asset Explorer.

Run only through BlenderToolchain with --background --factory-startup --disable-autoexec
and isolated user directories. The staged .blend is opened read-only, embedded scripts
are never executed, and outputs are written only to the owned output directory plus the
conversion manifest path.
"""
import argparse
import hashlib
import json
import os
import posixpath
import re
import sys

import bpy

EXPORTER_VERSION = "1.0.0"
PROFILE = "unity-fbx-v1"
SCHEMA_VERSION = 1
MAX_OUTPUT_FILES = 64
MAX_OUTPUT_BYTES = 150 * 1024 * 1024
MAX_TEXTURE_BYTES = 64 * 1024 * 1024
ALLOWED_TEXTURE_EXTS = {".png", ".jpg", ".jpeg", ".tga"}
IMAGE_FORMAT_EXTS = {"PNG": ".png", "JPEG": ".jpg", "TARGA": ".tga"}
EXPORTABLE_TYPES = {"MESH", "ARMATURE", "EMPTY"}
IGNORED_TYPES = {"CAMERA", "LIGHT"}
ROLE_ORDER = ("baseColor", "normal", "metallicSmoothness", "occlusion")


class ExportError(Exception):
    pass


def _fail(message):
    raise ExportError(message)


def _sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _safe_component(value, fallback):
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", value or "").strip("_")
    if not cleaned:
        cleaned = fallback
    return cleaned[:40]


def _normalize_bundle_relative(value, what):
    if not value:
        _fail(what + " path is empty.")
    normalized = value.replace("\\", "/")
    if normalized.startswith("/") or re.match(r"^[A-Za-z]:", normalized):
        _fail(what + " path must be relative: " + value)
    parts = normalized.split("/")
    for part in parts:
        if part in ("", ".", "..") or part.endswith(".") or part.endswith(" "):
            _fail(what + " path has an unsafe component: " + value)
        if any(ord(ch) < 32 or ch in '<>:"|?*' for ch in part):
            _fail(what + " path has an unsafe character: " + value)
    return normalized


def _path_within(path, root):
    path_norm = os.path.normcase(os.path.normpath(os.path.abspath(path)))
    root_norm = os.path.normcase(os.path.normpath(os.path.abspath(root)))
    return path_norm == root_norm or path_norm.startswith(root_norm + os.sep)


def _validate_companions(values):
    by_lower = {}
    by_basename = {}
    for value in values or []:
        relative = _normalize_bundle_relative(value, "Companion")
        lowered = relative.lower()
        if lowered in by_lower:
            _fail("Duplicate declared companion path: " + relative)
        ext = posixpath.splitext(relative)[1].lower()
        if ext not in ALLOWED_TEXTURE_EXTS:
            _fail("Unsupported declared companion type: " + relative)
        by_lower[lowered] = relative
        by_basename.setdefault(posixpath.basename(relative).lower(), []).append(relative)
    return by_lower, by_basename


def _normalize_external_reference(raw, blend_relative):
    if not raw:
        _fail("External image reference has no filepath.")
    normalized = raw.replace("\\", "/")
    blend_dir = posixpath.dirname(blend_relative)
    if normalized.startswith("//"):
        candidate = posixpath.normpath(posixpath.join(blend_dir, normalized[2:]))
        if candidate == ".." or candidate.startswith("../") or candidate.startswith("/"):
            _fail("External image reference escapes the .blend directory: " + raw)
        return _normalize_bundle_relative(candidate, "External image reference")
    if os.path.isabs(raw) or re.match(r"^[A-Za-z]:", raw):
        _fail("External image reference is not bundle-relative: " + raw)
    candidate = posixpath.normpath(posixpath.join(blend_dir, normalized))
    if candidate == ".." or candidate.startswith("../") or candidate.startswith("/"):
        _fail("External image reference escapes the .blend directory: " + raw)
    return _normalize_bundle_relative(candidate, "External image reference")


def _match_companion(bundle_relative, companions_by_lower, by_basename, raw):
    lowered = bundle_relative.lower()
    if lowered in companions_by_lower:
        return companions_by_lower[lowered]
    candidates = by_basename.get(posixpath.basename(bundle_relative).lower(), [])
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        _fail("Ambiguous declared companions for image reference '" + raw + "': " + ", ".join(sorted(candidates)))
    _fail("Missing declared image companion for reference: " + raw + " (expected " + bundle_relative + ")")


def _read_staged_file(bundle_root, relative):
    full = os.path.abspath(os.path.join(bundle_root, relative.replace("/", os.sep)))
    if not _path_within(full, bundle_root):
        _fail("Companion path escapes the bundle root: " + relative)
    current = full
    while current and os.path.abspath(current) != os.path.abspath(bundle_root):
        if os.path.islink(current):
            _fail("Linked companion paths are unsupported: " + relative)
        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    if not os.path.isfile(full):
        _fail("Declared companion file is missing: " + relative)
    size = os.path.getsize(full)
    if size > MAX_TEXTURE_BYTES:
        _fail("Texture exceeds the 64 MiB per-texture limit: " + relative)
    with open(full, "rb") as handle:
        data = handle.read()
    return data, posixpath.splitext(relative)[1].lower()


def _image_payload(image, bundle_root, blend_relative, companion_set, by_basename):
    name = getattr(image, "name", "<image>")
    packed = getattr(image, "packed_file", None)
    if packed is None:
        packed_files = getattr(image, "packed_files", None) or []
        for entry in packed_files:
            if getattr(entry, "packed_file", None) is not None:
                packed = entry.packed_file
                break
    if packed is not None:
        fmt = (getattr(image, "file_format", "") or "").upper()
        ext = IMAGE_FORMAT_EXTS.get(fmt)
        if ext is None:
            raw = getattr(image, "filepath", "") or ""
            raw_ext = posixpath.splitext(raw.replace("\\", "/"))[1].lower()
            if raw_ext not in ALLOWED_TEXTURE_EXTS:
                _fail("Unsupported packed image format for '" + name + "': " + (fmt or "unknown"))
            ext = raw_ext
        data = bytes(packed.data)
        if len(data) > MAX_TEXTURE_BYTES:
            _fail("Texture exceeds the 64 MiB per-texture limit: " + name)
        if ext == ".png" and not data.startswith(b"\x89PNG\r\n\x1a\n"):
            _fail("Packed PNG image is malformed: " + name)
        if ext in (".jpg", ".jpeg") and not data.startswith(b"\xff\xd8"):
            _fail("Packed JPEG image is malformed: " + name)
        return data, ext
    source = getattr(image, "source", "")
    if source != "FILE":
        _fail("Unsupported image source for '" + name + "': " + source)
    raw = getattr(image, "filepath", "") or ""
    bundle_relative = _normalize_external_reference(raw, blend_relative)
    companion = _match_companion(bundle_relative, companion_set, by_basename, raw)
    return _read_staged_file(bundle_root, companion)


def _trace_image(socket, allowed_intermediate, context):
    if socket is None or not socket.is_linked:
        return None
    found = []
    visited = set()

    def walk(node):
        if node is None or node in visited:
            return
        visited.add(node)
        if node.type == "TEX_IMAGE":
            if node.image is not None:
                found.append(node)
            return
        if node.type not in allowed_intermediate:
            _fail("Unsupported shader node '" + node.name + "' (" + node.type + ") feeding " + context + ".")
        for input_socket in node.inputs:
            if input_socket.is_linked:
                for link in input_socket.links:
                    walk(link.from_node)

    for link in socket.links:
        walk(link.from_node)
    if not found:
        return None
    distinct = []
    for node in found:
        if all(node.image != existing.image for existing in distinct):
            distinct.append(node)
    if len(distinct) > 1:
        _fail("Ambiguous texture inputs feeding " + context + ".")
    return distinct[0]


def _find_principled(material):
    if not getattr(material, "use_nodes", False) or material.node_tree is None:
        return None
    nodes = material.node_tree.nodes
    outputs = [node for node in nodes if node.type == "OUTPUT_MATERIAL"]
    for output in sorted(outputs, key=lambda node: 0 if getattr(node, "is_active_output", False) else 1):
        surface = output.inputs.get("Surface")
        if surface is not None and surface.is_linked:
            upstream = surface.links[0].from_node
            if upstream.type == "BSDF_PRINCIPLED":
                return upstream
    for node in nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    return None


def _find_occlusion_image(nodes, context):
    for node in nodes:
        if node.type == "GROUP" and node.node_tree is not None and node.node_tree.name in ("glTF Material Output", "glTF Settings"):
            socket = node.inputs.get("Occlusion")
            if socket is not None and socket.is_linked:
                return _trace_image(socket, set(), context)
    return None


def _classify_material(material):
    context = "material '" + material.name + "'"
    node_tree = getattr(material, "node_tree", None)
    nodes = list(node_tree.nodes) if node_tree is not None else []
    textured_nodes = [node for node in nodes if node.type == "TEX_IMAGE" and node.image is not None]
    if not getattr(material, "use_nodes", False) or node_tree is None:
        if textured_nodes:
            _fail("Material '" + material.name + "' has image textures but no supported node tree.")
        return {}
    bsdf = _find_principled(material)
    if bsdf is None:
        if textured_nodes:
            _fail("Material '" + material.name + "' does not use a supported Principled BSDF shader.")
        return {}
    used_nodes = set()
    maps = {}

    def assign(role, node):
        if node is not None:
            maps[role] = node
            used_nodes.add(node)

    assign("baseColor", _trace_image(bsdf.inputs.get("Base Color"), set(), context + " base color"))
    assign("normal", _trace_image(bsdf.inputs.get("Normal"), {"NORMAL_MAP"}, context + " normal"))
    metallic = _trace_image(bsdf.inputs.get("Metallic"), set(), context + " metallic")
    roughness = _trace_image(bsdf.inputs.get("Roughness"), set(), context + " roughness")
    if metallic is not None and roughness is not None:
        if metallic.image != roughness.image:
            _fail("Material '" + material.name + "' uses separate metallic and roughness images; only a shared packed metallic/smoothness image is supported.")
        maps["metallicSmoothness"] = metallic
        used_nodes.add(metallic)
        used_nodes.add(roughness)
    elif metallic is not None or roughness is not None:
        _fail("Material '" + material.name + "' must drive metallic and roughness from one shared packed image.")
    occlusion = _find_occlusion_image(nodes, context + " occlusion")
    assign("occlusion", occlusion)
    for node in textured_nodes:
        if node not in used_nodes:
            _fail("Unsupported texture map in material '" + material.name + "': image '" + (node.image.name if node.image else "?") + "'.")
    return maps


def _clear_unsupported_data():
    if len(bpy.data.libraries) > 0:
        _fail("External linked .blend libraries are unsupported: " + str(bpy.data.libraries[0].filepath))
    if len(bpy.data.texts) > 0:
        _fail("Embedded text/script datablocks are unsupported: " + bpy.data.texts[0].name)
    for kind, collection in (("sound", bpy.data.sounds), ("movieclip", bpy.data.movieclips), ("font", bpy.data.fonts)):
        for item in collection:
            raw = getattr(item, "filepath", "") or ""
            if raw and raw != "<builtin>":
                _fail("Unsupported external " + kind + " reference: " + raw)


def main():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    else:
        argv = []
    parser = argparse.ArgumentParser(prog="blend_export.py")
    parser.add_argument("--blend", required=True)
    parser.add_argument("--bundle-root", required=True)
    parser.add_argument("--blend-relative", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--companion", action="append", default=[])
    args = parser.parse_args(argv)

    blend_path = os.path.abspath(args.blend)
    bundle_root = os.path.abspath(args.bundle_root)
    blend_relative = _normalize_bundle_relative(args.blend_relative, "Blend")
    if not os.path.isfile(blend_path):
        _fail("Staged .blend file not found: " + blend_path)
    if not _path_within(blend_path, bundle_root):
        _fail("Staged .blend is outside the bundle root.")
    if not os.path.normcase(os.path.abspath(os.path.join(bundle_root, blend_relative.replace("/", os.sep)))) == os.path.normcase(blend_path):
        _fail("--blend does not match --bundle-root and --blend-relative.")
    output_dir = os.path.abspath(args.output_dir)
    if output_dir == bundle_root or _path_within(bundle_root, output_dir):
        _fail("Output directory must be outside the staged bundle.")
    if os.path.exists(output_dir) and os.listdir(output_dir):
        _fail("Output directory must be empty or new.")
    manifest_path = os.path.abspath(args.manifest)
    if _path_within(manifest_path, output_dir) or _path_within(manifest_path, bundle_root):
        _fail("Manifest path must be outside the output directory and staged bundle.")
    companion_set, by_basename = _validate_companions(args.companion)
    source_sha = _sha256_file(blend_path)
    source_size = os.path.getsize(blend_path)
    script_sha = _sha256_file(os.path.abspath(__file__))

    bpy.ops.wm.open_mainfile(filepath=blend_path, load_ui=False, use_scripts=False)
    if not os.path.isfile(blend_path):
        _fail("Staged .blend disappeared during export.")
    _clear_unsupported_data()
    scene = bpy.context.scene
    exportable = []
    mesh_objects = []
    for obj in scene.objects:
        if obj.type in EXPORTABLE_TYPES:
            exportable.append(obj)
            if obj.type == "MESH":
                if len(obj.data.uv_layers) == 0:
                    _fail("Mesh object '" + obj.name + "' has no UV map.")
                if len(obj.data.polygons) == 0:
                    _fail("Mesh object '" + obj.name + "' has no polygons.")
                mesh_objects.append(obj)
        elif obj.type in IGNORED_TYPES:
            continue
        else:
            _fail("Unsupported object type in .blend: " + obj.name + " (" + obj.type + ")")
    if not mesh_objects:
        _fail("No supported mesh geometry found in .blend.")

    materials = []
    seen_material = set()
    for obj in sorted(mesh_objects, key=lambda item: item.name):
        for material in obj.data.materials:
            if material is None or material.name in seen_material:
                continue
            seen_material.add(material.name)
            materials.append(material)
    materials.sort(key=lambda item: item.name)

    os.makedirs(output_dir, exist_ok=True)
    safe_ids = {}
    used_ids = set()
    for material in materials:
        base = _safe_component(material.name, "material")
        candidate = base
        suffix = 2
        while candidate.lower() in used_ids:
            candidate = base + "_" + str(suffix)
            suffix += 1
        used_ids.add(candidate.lower())
        safe_ids[material.name] = candidate

    outputs = []
    total_bytes = 0
    manifest_materials = []
    for material in materials:
        role_nodes = _classify_material(material)
        maps = {}
        for role in ROLE_ORDER:
            node = role_nodes.get(role)
            if node is None:
                continue
            data, ext = _image_payload(node.image, bundle_root, blend_relative, companion_set, by_basename)
            relative = "textures/" + safe_ids[material.name] + "_" + role + ext
            target = os.path.abspath(os.path.join(output_dir, relative.replace("/", os.sep)))
            if not _path_within(target, output_dir):
                _fail("Generated texture path escapes the output directory: " + relative)
            if os.path.exists(target):
                _fail("Generated texture path collision: " + relative)
            parent = os.path.dirname(target)
            if parent:
                os.makedirs(parent, exist_ok=True)
            with open(target, "wb") as handle:
                handle.write(data)
            total_bytes += len(data)
            if total_bytes > MAX_OUTPUT_BYTES:
                _fail("Generated outputs exceed the 150 MiB aggregate limit.")
            maps[role] = relative
            outputs.append({"path": relative, "kind": "texture", "sha256": hashlib.sha256(data).hexdigest(), "sizeBytes": len(data)})
        manifest_materials.append({"name": material.name, "maps": maps})
        if len(outputs) + 1 > MAX_OUTPUT_FILES:
            _fail("Generated outputs exceed the 64-file limit.")

    fbx_name = _safe_component(os.path.splitext(posixpath.basename(blend_relative))[0], "model") + ".fbx"
    if any(existing["path"].lower() == fbx_name.lower() for existing in outputs):
        _fail("Generated model path collides with a texture output: " + fbx_name)
    fbx_path = os.path.abspath(os.path.join(output_dir, fbx_name))
    for obj in scene.objects:
        obj.select_set(False)
    for obj in exportable:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = sorted(mesh_objects, key=lambda item: item.name)[0]
    if bpy.context.object is not None and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.export_scene.fbx(
        filepath=fbx_path,
        use_selection=True,
        object_types={"MESH", "ARMATURE", "EMPTY"},
        apply_scale_options="FBX_SCALE_ALL",
        apply_unit_scale=True,
        global_scale=1.0,
        axis_forward="-Z",
        axis_up="Y",
        use_space_transform=True,
        bake_space_transform=True,
        use_mesh_modifiers=True,
        use_mesh_modifiers_render=False,
        mesh_smooth_type="FACE",
        use_tspace=True,
        colors_type="SRGB",
        use_triangles=False,
        bake_anim=False,
        add_leaf_bones=False,
        path_mode="STRIP",
        embed_textures=False,
        use_metadata=False,
    )
    if not os.path.isfile(fbx_path) or os.path.getsize(fbx_path) == 0:
        _fail("FBX export did not produce a non-empty model file.")
    fbx_bytes = os.path.getsize(fbx_path)
    total_bytes += fbx_bytes
    if total_bytes > MAX_OUTPUT_BYTES:
        _fail("Generated outputs exceed the 150 MiB aggregate limit.")
    outputs.append({"path": fbx_name, "kind": "model", "sha256": _sha256_file(fbx_path), "sizeBytes": fbx_bytes})

    expected = {entry["path"].replace("\\", "/") for entry in outputs}
    actual = set()
    for root, directories, files in os.walk(output_dir):
        for directory in directories:
            full = os.path.join(root, directory)
            if os.path.islink(full):
                _fail("Linked output directory is unsupported: " + directory)
        for name in files:
            full = os.path.join(root, name)
            if os.path.islink(full):
                _fail("Linked output file is unsupported: " + name)
            relative = os.path.relpath(full, output_dir).replace("\\", "/")
            actual.add(relative)
    if actual != expected:
        extra = sorted(actual - expected)
        missing = sorted(expected - actual)
        _fail("Output inventory mismatch. Extra: " + str(extra) + " Missing: " + str(missing))
    if len(outputs) > MAX_OUTPUT_FILES:
        _fail("Generated outputs exceed the 64-file limit.")
    if _sha256_file(blend_path) != source_sha:
        _fail("Staged .blend changed during export.")

    outputs.sort(key=lambda entry: entry["path"])
    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "profile": PROFILE,
        "exporter": "blend_export.py",
        "exporterVersion": EXPORTER_VERSION,
        "scriptSha256": script_sha,
        "blenderVersion": bpy.app.version_string,
        "blenderVersionTuple": list(bpy.app.version),
        "source": {"relativePath": blend_relative, "sha256": source_sha, "sizeBytes": source_size},
        "primary": fbx_name,
        "outputs": outputs,
        "materials": manifest_materials,
    }
    manifest_parent = os.path.dirname(manifest_path)
    if manifest_parent:
        os.makedirs(manifest_parent, exist_ok=True)
    with open(manifest_path, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, indent=2, ensure_ascii=True)
        handle.write("\n")
    print("EXPORTED " + str(len(outputs)) + " outputs for " + blend_relative)


if __name__ == "__main__":
    try:
        main()
    except ExportError as error:
        print("ERROR: " + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        print("ERROR: unexpected export failure: " + repr(error), file=sys.stderr)
        sys.exit(1)
