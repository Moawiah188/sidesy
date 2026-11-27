"""Package only runtime assets; never ship test dependencies or local reports."""

import json
from pathlib import Path
import zipfile


ROOT = Path(__file__).resolve().parent.parent
manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
name = f"sidesy-optimized-{manifest['version']}"
output = ROOT / "dist"
unpacked = output / name
files = [
    "manifest.json",
    "constants.js",
    "background.js",
    "LICENSE.txt",
    "scripts/comments.js",
    "scripts/styles.css",
    "images/sidesy-128.png",
    "images/close.svg",
]
for directory in ("popup", "images/shortcut-icons"):
    files.extend(path.relative_to(ROOT).as_posix() for path in sorted((ROOT / directory).rglob("*")) if path.is_file())

output.mkdir(exist_ok=True)
with zipfile.ZipFile(output / f"{name}.zip", "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for relative in files:
        source = ROOT / relative
        archive.write(source, relative)
        target = unpacked / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.read_bytes())

print(f"ZIP: {output / (name + '.zip')}")
print(f"Load unpacked: {unpacked}")
