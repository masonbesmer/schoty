#!/bin/sh
# Generates unique instance secrets in ./secrets (or $1). Never overwrites existing files.
# The directory is 0700 (only you can open it); files are 0644 so the container users
# (postgres, nonroot) can read them through the bind mount.
set -eu
dir="${1:-./secrets}"
umask 077
mkdir -p "$dir"
chmod 700 "$dir"
gen() { [ -s "$dir/$1" ] && { echo "keep    $dir/$1"; return; }; sh -c "$2" > "$dir/$1"; chmod 644 "$dir/$1"; echo "created $dir/$1"; }
gen db_owner_password "openssl rand -base64 33 | tr -d '/+=\n'"
gen db_app_password   "openssl rand -base64 33 | tr -d '/+=\n'"
gen master_key        "openssl rand -base64 32"
gen metrics_token     "openssl rand -base64 33 | tr -d '/+=\n'"
echo "Back up $dir/master_key separately from database backups: it is required to restore encrypted integration secrets."
