#!/usr/bin/env python3
"""Writes THIRD_PARTY_LICENSES.md: every third-party dependency shipped in the server
image, the web bundle, the iOS editor bundle, the iOS app and the reference agent, with
its license. Exits 1, naming them, if any license is not in ALLOWED (the file is still
written so the finding is visible). Needs the Go module cache, node_modules and the
Swift package checkouts; missing Swift checkouts are cloned into .build/licenses."""
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "THIRD_PARTY_LICENSES.md")
# Apache-2.0-compatible permissive licenses (MPL-2.0: file-level copyleft, fine for use).
ALLOWED = {"MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Apache-2.0", "MPL-2.0",
           "0BSD", "CC0-1.0", "Unlicense"}
LICENSE_FILE = re.compile(r"^(LICEN[CS]E|COPYING)", re.I)


def run(cmd, cwd=ROOT, env=None):
    return subprocess.run(cmd, cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout


def classify(directory):
    """SPDX ids for the license texts at the top of directory (all files, AND-joined)."""
    ids = []
    for name in sorted(os.listdir(directory)):
        path = os.path.join(directory, name)
        if not LICENSE_FILE.match(name) or not os.path.isfile(path):
            continue
        t = " ".join(open(path, encoding="utf-8", errors="replace").read().lower().split())
        found = []
        if "apache license" in t and "version 2.0" in t:
            found.append("Apache-2.0")
        if "mozilla public license" in t and "2.0" in t:
            found.append("MPL-2.0")
        if "permission is hereby granted, free of charge" in t:
            found.append("MIT")
        if re.search(r"permission to use, copy, modify, (and/or|and) distribute this software for any purpose", t):
            found.append("ISC" if "provided that the above copyright notice" in t else "0BSD")
        if "redistribution and use in source and binary forms" in t:
            found.append("BSD-3-Clause" if "endorse or promote" in t else "BSD-2-Clause")
        if "free and unencumbered software released into the public domain" in t:
            found.append("Unlicense")
        if "cc0" in t and "creative commons" in t:
            found.append("CC0-1.0")
        ids += [i for i in found or ["UNKNOWN (" + name + ")"] if i not in ids]
    return " AND ".join(ids) or "UNKNOWN (no license file)"


def go_rows(moddir, pkg):
    mods = {}
    for goarch in ("amd64", "arm64"):
        env = dict(os.environ, GOOS="linux", GOARCH=goarch, CGO_ENABLED="0")
        out = run(["go", "list", "-deps", "-f",
                   "{{with .Module}}{{if not .Main}}{{with .Replace}}{{.Path}} {{.Version}} {{.Dir}}"
                   "{{else}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}{{end}}", pkg],
                  cwd=os.path.join(ROOT, moddir), env=env)
        for line in out.split("\n"):
            if line:
                path, version, d = line.split(" ", 2)
                mods[(path, version)] = d
    # Fixed: GOROOT layouts differ (Homebrew's has no LICENSE); https://go.dev/LICENSE.
    gomod = json.loads(run(["go", "mod", "edit", "-json"], cwd=os.path.join(ROOT, moddir)))
    rows = [("Go standard library", gomod["Go"], "BSD-3-Clause", "https://go.dev/LICENSE")]
    rows += [(p, v, classify(d), f"https://pkg.go.dev/{p}@{v}") for (p, v), d in sorted(mods.items())]
    return rows


def npm_rows(selector):
    data = json.loads(run(["pnpm", "--filter", selector, "licenses", "list", "--prod", "--json"]))
    rows = set()
    for license_id, pkgs in data.items():
        for p in pkgs:
            for v in p["versions"]:
                rows.add((p["name"], v, license_id, f"https://www.npmjs.com/package/{p['name']}/v/{v}"))
    return sorted(rows)


def swift_rows(package):
    pins = json.load(open(os.path.join(ROOT, package, "Package.resolved")))["pins"]
    rows = []
    for pin in sorted(pins, key=lambda p: p["identity"]):
        version = pin["state"]["version"]
        d = os.path.join(ROOT, package, ".build", "checkouts", pin["identity"])
        if not os.path.isdir(d):
            d = os.path.join(ROOT, ".build", "licenses", "swift", f"{pin['identity']}-{version}")
            if not os.path.isdir(d):
                run(["git", "clone", "--quiet", "--depth", "1", "--branch", version, pin["location"], d])
        rows.append((pin["identity"], version, classify(d), pin["location"]))
    return rows


def allowed(expr):
    expr = expr.strip("()")
    if " OR " in expr:
        return any(allowed(e) for e in expr.split(" OR "))
    return all(e.strip("()") in ALLOWED for e in expr.split(" AND "))


SECTIONS = [
    ("Server image (`apps/server/cmd/server`, linux/amd64 and linux/arm64)",
     lambda: go_rows("apps/server", "./cmd/server")),
    ("Web app bundle (`@schoty/web` and its workspace packages, embedded in the server image)",
     lambda: npm_rows("@schoty/web...")),
    ("iOS rich-text editor bundle (`@schoty/editor`, `apps/ios/Resources/Editor`)",
     lambda: npm_rows("@schoty/editor...")),
    ("iOS app and widgets (Swift packages of `packages/sdk-swift`)",
     lambda: swift_rows("packages/sdk-swift")),
    ("Reference agent adapter (`apps/agent`)",
     lambda: go_rows("apps/agent", ".")),
]


def main():
    lines = ["# Third-party licenses", "",
             "Generated by `make licenses` (`scripts/licenses.py`); do not edit by hand. "
             "Lists the third-party code shipped in each Schoty component. "
             "`make check-licenses` fails if this file is stale or a license is not one of: "
             + ", ".join(sorted(ALLOWED)) + "."]
    bad = []
    for title, rows in SECTIONS:
        lines += ["", "## " + title, "", "| Name | Version | License | Source |", "|---|---|---|---|"]
        for name, version, lic, url in rows():
            lines.append(f"| {name} | {version} | {lic} | {url} |")
            if not allowed(lic):
                bad.append(f"{name} {version}: {lic}")
    with open(OUT, "w") as f:
        f.write("\n".join(lines) + "\n")
    if bad:
        print("licenses not allowed:\n  " + "\n  ".join(sorted(set(bad))), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
