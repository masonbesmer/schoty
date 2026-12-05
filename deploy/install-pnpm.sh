#!/bin/sh
# Installs the pnpm pinned by "packageManager" in ./package.json, after checking the
# tarball against the sha512 recorded there. Run from the repository root.
set -eu
pm=$(node -p 'require("./package.json").packageManager')
version=${pm#pnpm@}
version=${version%%+*}
hash=${pm##*+sha512.}
if [ "$hash" = "$pm" ]; then
  echo "install-pnpm: packageManager has no +sha512 hash: $pm" >&2
  exit 1
fi
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
npm pack --silent --pack-destination "$dir" "pnpm@$version" >/dev/null
echo "$hash  $dir/pnpm-$version.tgz" | sha512sum -c -
npm install -g "$dir/pnpm-$version.tgz"
