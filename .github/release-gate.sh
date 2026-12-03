#!/bin/sh
# Release gate for pull requests into main (see AGENTS.md "Branches").
# usage: release-gate.sh <head branch> <head repo> <base repo> <head sha> <develop ref>
# Passes only when the PR comes from a release/* branch of this repository whose every
# commit is already in develop, so main never receives code that develop lacks.
set -eu
head_ref=$1 head_repo=$2 base_repo=$3 head_sha=$4 develop=$5

case "$head_ref" in
  release/*) ;;
  *) echo "::error::Pull requests into main must come from a release/* branch, not '$head_ref'."; exit 1 ;;
esac
if [ "$head_repo" != "$base_repo" ]; then
  echo "::error::Release branches must live in $base_repo, not a fork ($head_repo)."; exit 1
fi
if ! git merge-base --is-ancestor "$head_sha" "$develop"; then
  echo "::error::$head_ref has commits that are not in develop. Merge $head_ref into develop first, then re-run this check."
  git log --oneline "$develop..$head_sha" | sed 's/^/  not in develop: /'
  exit 1
fi
echo "$head_ref ($head_sha) is fully contained in develop."
