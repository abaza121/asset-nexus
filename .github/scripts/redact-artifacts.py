"""Overwrite every 64-hex string in CI artifacts before they are uploaded.

Fixture tokens are raw 64-hex secrets, and Playwright traces and failure logs record them in request
headers and form fills. SHA-256 values look the same and are overwritten too. The replacement keeps
the length, so zip entries and text files stay readable.
"""
import pathlib
import re
import sys
import zipfile

SECRET = re.compile(rb"(?<![0-9a-fA-F])[0-9a-f]{64}(?![0-9a-fA-F])")


def redact(data):
    return SECRET.subn(b"x" * 64, data)


def redact_zip(path):
    total = 0
    temporary = path.with_name(path.name + ".redacting")
    with zipfile.ZipFile(path) as source, zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as target:
        for entry in source.infolist():
            data, count = redact(source.read(entry))
            total += count
            target.writestr(entry.filename, data)
    temporary.replace(path)
    return total


def main(folders):
    files = 0
    replaced = 0
    for folder in folders:
        for path in sorted(pathlib.Path(folder).rglob("*")):
            if not path.is_file():
                continue
            if path.suffix.lower() == ".zip":
                replaced += redact_zip(path)
            else:
                data, count = redact(path.read_bytes())
                if count:
                    path.write_bytes(data)
                replaced += count
            files += 1
    print(f"Redacted {replaced} 64-hex strings in {files} files.")


if __name__ == "__main__":
    main(sys.argv[1:])
