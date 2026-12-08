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
# Text that a permissive match must not hide: copyleft, source-available and BSD-4 terms.
DENY = ("gnu general public", "gnu lesser", "affero", "server side public license",
        "business source license", "commons clause", "elastic license", "advertising materials")
MPL_SECONDARY = ('"secondary license" means either the gnu general public license, version 2.0, '
                 "the gnu lesser general public license, version 2.1, the gnu affero general public "
                 "license, version 3.0, or any later versions of those licenses.")


def run(cmd, cwd=ROOT, env=None):
    try:
        return subprocess.run(cmd, cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout
    except subprocess.CalledProcessError as e:
        print(f"{' '.join(cmd)}: exit {e.returncode}\n{e.stderr}", file=sys.stderr)
        sys.exit(1)


def classify(directory):
    """SPDX ids for the license texts at the top of directory (all files, AND-joined).
    Text naming a denied license makes the file UNKNOWN, whatever else it matches."""
    ids = []
    for name in sorted(os.listdir(directory)):
        path = os.path.join(directory, name)
        if not LICENSE_FILE.match(name) or not os.path.isfile(path):
            continue
        with open(path, encoding="utf-8", errors="replace") as f:
            t = " ".join(f.read().lower().split())
        # MPL-2.0's own definition names the GNU licenses; only that sentence is exempt.
        t = t.replace(MPL_SECONDARY, "")
        found = [f"UNKNOWN ({name}: {d})" for d in DENY if d in t] or match(t)
        ids += [i for i in found or ["UNKNOWN (" + name + ")"] if i not in ids]
    return " AND ".join(ids) or "UNKNOWN (no license file)"


def match(t):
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
    return found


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
    # License fixed: GOROOT layouts differ (Homebrew's has no LICENSE); https://go.dev/LICENSE.
    goversion = run(["go", "env", "GOVERSION"]).strip().removeprefix("go")
    rows = [("Go standard library", goversion, "BSD-3-Clause", "https://go.dev/LICENSE")]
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
    """SPDX expression check: parentheses group, AND binds tighter than OR. Anything else
    (WITH, lowercase operators, malformed or UNKNOWN text) is not allowed."""
    tokens = re.findall(r"[()]|[^\s()]+", expr)

    def any_of(i):
        v, i = all_of(i)
        while i < len(tokens) and tokens[i] == "OR":
            w, i = all_of(i + 1)
            v = v or w
        return v, i

    def all_of(i):
        v, i = atom(i)
        while i < len(tokens) and tokens[i] == "AND":
            w, i = atom(i + 1)
            v = v and w
        return v, i

    def atom(i):
        if i >= len(tokens) or tokens[i] in ("AND", "OR", ")"):
            raise ValueError(expr)
        if tokens[i] != "(":
            return tokens[i] in ALLOWED, i + 1
        v, i = any_of(i + 1)
        if i >= len(tokens) or tokens[i] != ")":
            raise ValueError(expr)
        return v, i + 1

    try:
        v, i = any_of(0)
    except ValueError:
        return False
    return v and i == len(tokens)


SECTIONS = [
    ("Server image (`apps/server/cmd/server`, linux/amd64 and linux/arm64)",
     "Not listed: the runtime base image `gcr.io/distroless/static-debian13` (Debian packages "
     "such as base-files, ca-certificates, netbase and tzdata, under their own licenses); "
     "the image's SPDX SBOM from `task image-oci` lists them.",
     lambda: go_rows("apps/server", "./cmd/server")),
    ("Web app bundle (`@schoty/web` and its workspace packages, embedded in the server image)",
     None,
     lambda: npm_rows("@schoty/web...")),
    ("iOS rich-text editor bundle (`@schoty/editor`, `apps/ios/Resources/Editor`)",
     None,
     lambda: npm_rows("@schoty/editor...")),
    ("iOS app and widgets (Swift packages of `packages/sdk-swift`)",
     None,
     lambda: swift_rows("packages/sdk-swift")),
    ("Reference agent adapter (`apps/agent`)",
     None,
     lambda: go_rows("apps/agent", ".")),
]


def main():
    lines = ["# Third-party licenses", "",
             "Generated by `task licenses` (`scripts/licenses.py`); do not edit by hand. "
             "Lists the third-party code shipped in each Schoty component. "
             "`task check-licenses` fails if this file is stale or a license is not one of: "
             + ", ".join(sorted(ALLOWED)) + "."]
    bad = []
    for title, note, rows in SECTIONS:
        lines += ["", "## " + title] + (["", note] if note else []) + ["", "| Name | Version | License | Source |", "|---|---|---|---|"]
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
