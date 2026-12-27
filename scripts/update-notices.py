#!/usr/bin/env python3
"""Collects the licenses of everything Marvite includes into ui/notices.txt, which the About window shows.

Run it after changing Cargo.toml, Cargo.lock or a library in ui/vendor/:

    scripts/update-notices.py           # writes ui/notices.txt
    scripts/update-notices.py --check   # fails if the file is out of date or a license is not on the list below

Rust packages are found with cargo, for the Linux build. The JavaScript libraries' licenses are in ui/vendor/.
"""

import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "ui/notices.txt"
TARGET = "x86_64-unknown-linux-gnu"
RULE = "=" * 80

# Licenses that can be combined with GPL-3.0. One of the choices in an "OR" is enough.
COMPATIBLE = {
    "0BSD", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "BSL-1.0", "BlueOak-1.0.0",
    "CC0-1.0", "ISC", "LGPL-2.1-or-later", "MIT", "MIT-0", "MPL-2.0", "Unicode-3.0", "Unlicense", "Zlib",
}  # fmt: skip

MIT = """Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE."""

# Published without a license file; a package of the same authors has the text.
SAME_LICENSE_AS = {"alloc-stdlib": "alloc-no-stdlib", "selectors": "cssparser", "tauri-plugin": "tauri", "libappindicator-sys": "tauri"}


def compatible(expression):
    """Whether an SPDX expression (or cargo's old "A/B" form) allows use in a GPL-3.0 program."""
    tokens = re.findall(r"\(|\)|[^\s()]+", expression.replace("/", " OR "))
    joined = []
    for t in tokens:
        if joined and (t == "WITH" or joined[-1].endswith(" WITH")):
            joined[-1] += " " + t
        else:
            joined.append(t)

    def either(i):
        value, i = both(i)
        while i < len(joined) and joined[i] == "OR":
            other, i = both(i + 1)
            value = value or other
        return value, i

    def both(i):
        value, i = one(i)
        while i < len(joined) and joined[i] == "AND":
            other, i = one(i + 1)
            value = value and other
        return value, i

    def one(i):
        if joined[i] == "(":
            value, i = either(i + 1)
            return value, i + 1
        return joined[i] in COMPATIBLE, i + 1

    return either(0)[0]


def cargo(*args):
    return subprocess.run(["cargo", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def rust_packages():
    """The packages that end up in the program, without tools that only run while building."""
    tree = cargo("tree", "-p", "marvite", "-e", "normal", "--target", TARGET, "--prefix", "none", "--locked", "--format", "{p}")
    used = {tuple(line.split()[:2]) for line in tree.splitlines() if line.strip()}
    meta = json.loads(cargo("metadata", "--format-version", "1", "--locked", "--filter-platform", TARGET))
    found = [p for p in meta["packages"] if (p["name"], "v" + p["version"]) in used and p["name"] != "marvite"]
    return sorted(found, key=lambda p: (p["name"], p["version"]))


def read(path):
    text = path.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n").replace("\f", "\n")
    return "\n".join(line.rstrip() for line in text.splitlines()).strip("\n")


def license_texts(package):
    folder = pathlib.Path(package["manifest_path"]).parent
    files = sorted(
        f for f in folder.iterdir() if f.is_file() and re.match(r"(licen[sc]e|copying|copyright|notice|unlicense)", f.name, re.I)
    )
    mit = [f for f in files if re.search(r"mit", f.name, re.I)]
    # MIT is enough where a package offers a choice.
    if mit and re.search(r"\bOR\b|/", package["license"]) and " AND " not in package["license"]:
        files = mit + [f for f in files if re.match(r"notice", f.name, re.I)]
    return [read(f) for f in files]


def rust_section():
    packages = rust_packages()
    by_name = {p["name"]: p for p in packages}
    groups = {}
    problems = []
    for p in packages:
        label = f"{p['name']} {p['version']}"
        if not p["license"] or not compatible(p["license"]):
            problems.append(f"{label}: {p['license']}")
            continue
        texts = license_texts(p)
        if not texts and p["name"] in SAME_LICENSE_AS:
            texts = license_texts(by_name[SAME_LICENSE_AS[p["name"]]])
        if not texts and re.search(r"\bMIT\b", p["license"]):
            who = ", ".join(re.sub(r"\s*<[^>]*>", "", a) for a in p["authors"]) or f"the {p['name']} authors"
            texts = [f"Copyright (c) {who}\n\n{MIT}"]
        if not texts:
            problems.append(f"{label}: no license text found")
        home = p["repository"] or p["homepage"] or f"https://crates.io/crates/{p['name']}"
        for text in texts:
            groups.setdefault(text, []).append(f"{label} ({p['license']}) {home}")
    if problems:
        sys.exit("These need a look before a release:\n  " + "\n  ".join(problems))
    groups.setdefault(f"Copyright (c) The Rust Project Contributors\n\n{MIT}", []).append(
        "The Rust standard library (MIT OR Apache-2.0) https://github.com/rust-lang/rust"
    )
    parts = ["\n".join(names) + "\n\n" + text for text, names in sorted(groups.items(), key=lambda g: g[1][0].lower())]
    return parts, len(packages)


def build():
    rust, count = rust_section()
    vendor = ROOT / "ui/vendor"
    sections = [
        "Marvite includes the software listed here, under the licenses that follow each entry.\n\n"
        "The AppImage also carries WebKitGTK, GTK and other libraries of the Linux\n"
        "distribution it was built on. Their licenses are inside it, in usr/share/doc/, and\n"
        "their source code is available from that distribution.",
        "JAVASCRIPT LIBRARIES",
        read(vendor / "LICENSES.txt"),
        "PRETTIER AND ITS PLUGINS",
        read(vendor / "prettier/LICENSES.txt"),
        read(vendor / "prettier/THIRD-PARTY-NOTICES.md"),
        "US ENGLISH DICTIONARY",
        read(ROOT / "src-tauri/dictionaries/en_US.LICENSE.txt"),
        "RUST PACKAGES",
        *rust,
    ]
    return f"\n\n{RULE}\n\n".join(sections) + "\n", count


def main():
    text, count = build()
    if "--check" in sys.argv[1:]:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            sys.exit("ui/notices.txt is out of date; run scripts/update-notices.py")
        print(f"ui/notices.txt is up to date ({count} Rust packages)")
        return
    OUT.write_text(text, encoding="utf-8")
    print(f"Wrote ui/notices.txt: {count} Rust packages, {len(text) // 1024} KB")


main()
