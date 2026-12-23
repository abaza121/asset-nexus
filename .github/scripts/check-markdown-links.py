#!/usr/bin/env python3
"""Check relative Markdown links against files on disk without fetching anything."""
import os
import posixpath
import re
import subprocess
import sys
from urllib.parse import unquote

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CODE_RE = re.compile(r"```[\s\S]*?```|`[^`\n]*`")
LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
IMG_RE = re.compile(r"<img[^>]+src=[\"']([^\"']+)[\"']", re.I)


def tracked_markdown():
    output = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.md"],
        cwd=ROOT,
    )
    return sorted({p for p in output.decode("utf-8").split("\0") if p})


def exists_case_sensitive(relative_path):
    if relative_path.startswith("/"):
        return os.path.exists(relative_path)
    target = os.path.normpath(os.path.join(ROOT, relative_path))
    rel = os.path.relpath(target, ROOT).replace("\\", "/")
    if rel.startswith("../"):
        return False
    current = ROOT
    for part in rel.split("/"):
        if part in ("", "."):
            continue
        if not os.path.isdir(current) or part not in os.listdir(current):
            return False
        current = os.path.join(current, part)
    return os.path.exists(current)


def main():
    broken = []
    for path in tracked_markdown():
        text = open(os.path.join(ROOT, path), encoding="utf-8", errors="replace").read()
        masked = CODE_RE.sub(lambda m: " " * len(m.group(0)), text)
        for line_no, line in enumerate(masked.splitlines(), 1):
            for match in list(LINK_RE.finditer(line)) + list(IMG_RE.finditer(line)):
                target = match.group(1).strip()
                if target.startswith(("http://", "https://", "mailto:", "#", "data:", "/")):
                    continue
                target = unquote(target.split("#", 1)[0].split("?", 1)[0])
                if not target:
                    continue
                base = os.path.dirname(path).replace("\\", "/")
                resolved = posixpath.normpath(posixpath.join(base, target))
                if not exists_case_sensitive(resolved):
                    broken.append((path, line_no, target, resolved))
    if broken:
        for path, line_no, target, resolved in broken:
            print(f"{path}:{line_no}: broken relative link {target} -> {resolved}")
        print(f"{len(broken)} broken relative link(s).")
        return 1
    print(f"All relative links in {len(tracked_markdown())} Markdown files resolve.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
