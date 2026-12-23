"""Read-only Blender .blend inspection for Asset Explorer.

Run only through BlenderToolchain with --background --factory-startup --disable-autoexec
and isolated user directories. This script never saves or modifies the .blend file and
never executes embedded text, drivers or scripts.
"""
import argparse
import json
import os
import sys

import bpy


def _abspath(value):
    if not value:
        return ""
    try:
        resolved = bpy.path.abspath(value)
    except Exception:
        resolved = value
    return os.path.normpath(os.path.abspath(resolved))


def _image_kind(image):
    packed = getattr(image, "packed_file", None) is not None
    if not packed:
        packed_files = getattr(image, "packed_files", None)
        if packed_files:
            for entry in packed_files:
                if getattr(entry, "packed_file", None) is not None:
                    packed = True
                    break
    if packed:
        return "packed"
    source = getattr(image, "source", "")
    if source == "FILE":
        return "external" if getattr(image, "filepath", "") else "unsupported"
    if source in ("VIEWER", "GENERATED", "RENDER_RESULT", "COMPOSITING"):
        return "generated"
    return "unsupported"


def inspect_blend(blend_path):
    bpy.ops.wm.open_mainfile(filepath=blend_path, load_ui=False, use_scripts=False)
    images = []
    for image in bpy.data.images:
        kind = _image_kind(image)
        raw = getattr(image, "filepath", "") or ""
        resolved = _abspath(raw) if kind in ("external", "unsupported") and raw else ""
        exists = bool(resolved) and os.path.isfile(resolved)
        images.append({
            "name": getattr(image, "name", ""),
            "kind": kind,
            "source": getattr(image, "source", ""),
            "filepathRaw": raw,
            "filepathResolved": resolved,
            "exists": exists,
            "fileFormat": getattr(image, "file_format", ""),
            "width": int(getattr(image, "size", [0, 0])[0]),
            "height": int(getattr(image, "size", [0, 0])[1]),
        })
    libraries = []
    for library in bpy.data.libraries:
        raw = getattr(library, "filepath", "") or ""
        libraries.append({"filepathRaw": raw, "filepathResolved": _abspath(raw) if raw else ""})
    texts = []
    for text in bpy.data.texts:
        texts.append({"name": getattr(text, "name", ""), "useModule": bool(getattr(text, "use_module", False)), "inMemory": bool(getattr(text, "is_in_memory", True))})
    external_media = []
    for kind, collection in (("sound", bpy.data.sounds), ("movieclip", bpy.data.movieclips), ("font", bpy.data.fonts)):
        for item in collection:
            raw = getattr(item, "filepath", "") or ""
            if not raw or raw == "<builtin>":
                continue
            external_media.append({"kind": kind, "name": getattr(item, "name", ""), "filepathRaw": raw, "filepathResolved": _abspath(raw)})
    materials = []
    for material in bpy.data.materials:
        materials.append({
            "name": getattr(material, "name", ""),
            "useNodes": bool(getattr(material, "use_nodes", False)),
            "users": int(getattr(material, "users", 0)),
        })
    return {
        "schemaVersion": 1,
        "blenderVersion": bpy.app.version_string,
        "blenderVersionTuple": list(bpy.app.version),
        "blend": {
            "filepath": os.path.abspath(blend_path),
            "sizeBytes": os.path.getsize(blend_path),
        },
        "libraries": libraries,
        "texts": texts,
        "externalMedia": external_media,
        "images": images,
        "materials": materials,
    }


def main():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    else:
        argv = []
    parser = argparse.ArgumentParser(prog="blend_inspect.py")
    parser.add_argument("--blend", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    blend_path = os.path.abspath(args.blend)
    if not os.path.isfile(blend_path):
        raise FileNotFoundError("Blend file not found: " + blend_path)
    report = inspect_blend(blend_path)
    out_path = os.path.abspath(args.out)
    parent = os.path.dirname(out_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2, ensure_ascii=True)
        handle.write("\n")


if __name__ == "__main__":
    main()
