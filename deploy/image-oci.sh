#!/usr/bin/env bash
# Release image build (V8-3, ADR 0062): linux/amd64 and linux/arm64 with BuildKit SPDX
# SBOM and provenance attestations into a local OCI layout archive (nothing is pushed),
# the SBOM of each platform extracted from it, and SHA256SUMS over the archive and SBOMs.
# Output in .build/image/. Needs a builder that exports OCI with attestations: the
# docker-container driver (CI: setup-buildx-action), or BUILDX_BUILDER naming one.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/.build/image"
rm -rf "$out"; mkdir -p "$out"
docker buildx build -f deploy/Dockerfile --platform linux/amd64,linux/arm64 \
  --build-arg VERSION="$(git describe --tags --always --dirty | sed 's/^v//')" --sbom=true --provenance=mode=min \
  -o "type=oci,dest=$out/schoty-image-oci.tar" .
python3 - "$out" <<'PY'
import json, sys, tarfile
out = sys.argv[1]
oci = tarfile.open(f"{out}/schoty-image-oci.tar")
blob = lambda digest: json.load(oci.extractfile("blobs/" + digest.replace(":", "/")))
index = blob(json.load(oci.extractfile("index.json"))["manifests"][0]["digest"])
platforms = {m["digest"]: m["platform"] for m in index["manifests"] if m["platform"]["os"] != "unknown"}
written = set()
for m in index["manifests"]:
    ref = m.get("annotations", {}).get("vnd.docker.reference.digest")
    if ref not in platforms:
        continue
    for layer in blob(m["digest"])["layers"]:
        if layer.get("annotations", {}).get("in-toto.io/predicate-type") == "https://spdx.dev/Document":
            name = f"sbom-{platforms[ref]['os']}-{platforms[ref]['architecture']}.spdx.json"
            json.dump(blob(layer["digest"])["predicate"], open(f"{out}/{name}", "w"), indent=1)
            written.add(name)
if len(written) != len(platforms) or len(platforms) != 2:
    sys.exit(f"expected an SPDX SBOM for each of 2 platforms, got {sorted(written)}")
print("\n".join(sorted(written)))
PY
(cd "$out" && shasum -a 256 schoty-image-oci.tar sbom-*.spdx.json > SHA256SUMS && cat SHA256SUMS)
