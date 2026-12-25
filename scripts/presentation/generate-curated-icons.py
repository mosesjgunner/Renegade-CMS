"""Extract a fixed, licensed path-only subset from the pinned upstream tarball.

Run from the repo root with the exact @tabler/icons@3.62.0 tar.gz. No network
or extraction of arbitrary archive members; reject unfamiliar SVG constructs.
"""
import hashlib
import json
import re
import sys
import subprocess
import tarfile
import xml.etree.ElementTree as ET
from pathlib import Path

SOURCE = "https://registry.npmjs.org/@tabler/icons/-/icons-3.62.0.tgz"
TARBALL_SHA = "f29993e2339f7ab57936494bcd9b9c498e00d5a81936f17e51c42cde1c542016"
NAMES = {
    "briefcase": "Briefcase",
    "building-store": "Storefront",
    "shopping-cart": "Shopping cart",
    "world": "Globe",
    "book": "Book",
    "microphone": "Microphone",
    "camera": "Camera",
    "video": "Video",
    "device-mobile": "Mobile device",
    "code": "Code",
    "chart-bar": "Bar chart",
    "settings": "Settings",
}
NS = "{http://www.w3.org/2000/svg}"
PATH = re.compile(r"[MmZzLlHhVvCcSsQqTtAa0-9eE+.,\s-]{1,2048}", re.ASCII)
sha = lambda b: hashlib.sha256(b).hexdigest()

def read(archive, name, limit):
    item = archive.getmember(name)
    if not item.isfile() or item.size > limit:
        raise ValueError(f"Invalid source member: {name}")
    with archive.extractfile(item) as stream:
        return stream.read(limit + 1)

def extract_paths(raw, name):
    # No entities, declarations, raw markup children, scripts, foreign content,
    # links, style, external references, transforms, or user-defined attributes.
    if not raw.isascii() or b"<!" in raw or b"<?" in raw:
        raise ValueError("Unsupported SVG declaration")
    root = ET.fromstring(raw)
    expected = {
        "width": "24", "height": "24", "viewBox": "0 0 24 24",
        "fill": "none", "stroke": "currentColor", "stroke-width": "2",
        "stroke-linecap": "round", "stroke-linejoin": "round",
        "class": f"icon icon-tabler icons-tabler-outline icon-tabler-{name}",
    }
    if root.tag != NS + "svg" or root.attrib != expected or (root.text or "").strip():
        raise ValueError("Unexpected SVG root")
    paths = []
    for child in root:
        if child.tag != NS + "path" or len(child) or (child.text or "").strip() or (child.tail or "").strip():
            raise ValueError("Only plain paths allowed")
        if child.attrib == {"stroke": "none", "d": "M0 0h24v24H0z", "fill": "none"}:
            continue
        if set(child.attrib) != {"d"} or not PATH.fullmatch(child.attrib["d"]):
            raise ValueError("Unsafe path")
        paths.append(child.attrib["d"])
    if not 1 <= len(paths) <= 32:
        raise ValueError("Unexpected path count")
    return paths

def main():
    tarball = Path(sys.argv[1])
    if sha(tarball.read_bytes()) != TARBALL_SHA:
        raise ValueError("Unexpected archive hash")
    catalog = {}
    with tarfile.open(tarball, "r:gz") as archive:
        meta = json.loads(read(archive, "package/package.json", 16384))
        if (meta["name"], meta["version"], meta["license"]) != ("@tabler/icons", "3.62.0", "MIT"):
            raise ValueError("Wrong package or license")
        notice = read(archive, "package/LICENSE", 8192)
        if not notice.startswith(b"MIT License") or b"Copyright" not in notice:
            raise ValueError("Missing MIT notice")
        # Preserve exact notice bytes; no raw SVG is distributed.
        for name, label in NAMES.items():
            path = f"package/icons/outline/{name}.svg"
            raw = read(archive, path, 8192)
            paths = extract_paths(raw, name)
            catalog[f"tabler-{name}"] = {"label": label, "source": path, "sourceSha256": sha(raw), "paths": paths}
    assets = Path("src/modules/presentation/tabler-icon-catalog.json")
    notices = Path("public/icons/licenses")
    notices.mkdir(parents=True, exist_ok=True)
    assets.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n")
    subprocess.run(["node_modules/.bin/prettier", "--write", str(assets)], check=True)
    (notices / "tabler-MIT.txt").write_bytes(notice)
    manifest = {
        "version": 1, "package": "@tabler/icons@3.62.0", "source": SOURCE,
        "tarballSha256": TARBALL_SHA, "license": "MIT",
        "notice": "tabler-MIT.txt", "noticeSha256": sha(notice),
        "catalog": str(assets), "catalogSha256": sha(assets.read_bytes()),
        "transformation": "Exact d attributes only; inert canvas path and source class removed; rendered as inline React SVG.",
        "reproduce": "python3 scripts/presentation/generate-curated-icons.py tabler-icons-3.62.0.tgz",
        "icons": [{"id": key, "source": row["source"], "sourceSha256": row["sourceSha256"]} for key, row in catalog.items()],
    }
    (notices / "tabler.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    subprocess.run(["node_modules/.bin/prettier", "--write", str(notices / "tabler.json")], check=True)

def self_test():
    good = b'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon icon-tabler icons-tabler-outline icon-tabler-book"><path d="M1 2L3 4" /></svg>'
    assert extract_paths(good, "book") == ["M1 2L3 4"]
    hostile = [
        good.replace(b"/></svg>", b"/><script>alert(1)</script></svg>"),
        good.replace(b"/></svg>", b"/><foreignObject /></svg>"),
        good.replace(b'd="M1 2L3 4"', b'd="M1 2L3 4" onload="evil()"'),
        good.replace(b'd="M1 2L3 4"', b'd="M1 2L3 4" href="https://evil.test"'),
        good.replace(b'd="M1 2L3 4"', b'd="url(https://evil.test)"'),
        good.replace(b'd="M1 2L3 4"', b'd="' + b'M1 2' * 800 + b'"'),
        good.replace(b'fill="none"', b'fill="url(https://evil.test)"', 1),
        good.replace(b'<svg', b'<!DOCTYPE svg><svg', 1),
        good.replace(b'icon-tabler-book', b'icon-tabler-brand-fake', 1),
    ]
    for raw in hostile:
        try:
            extract_paths(raw, "book")
        except ValueError:
            continue
        raise AssertionError("Unsafe source accepted")
    print("10 curated icon extractor checks passed")

if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    else:
        main()
