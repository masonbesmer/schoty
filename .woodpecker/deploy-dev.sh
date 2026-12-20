#!/bin/sh
# Run by .woodpecker/deploy-dev.yaml (ADR 0087). Resolves PR (or BRANCH) to a commit of this
# repository and runs the Komodo Action $KOMODO_ACTION, which builds that commit and redeploys
# the dev stack. Only branches of this repository are deployed; pull requests from forks are refused.
set -eu

repo="${CI_REPO:?}"
gh="https://api.github.com/repos/$repo"
pr="${PR:-}"
pr="${pr#\#}"
branch="${BRANCH:-}"

if [ -n "$pr" ]; then
  case "$pr" in '' | *[!0-9]*) echo "PR must be a pull request number, got '$pr'." >&2; exit 1 ;; esac
  curl -fsS "$gh/pulls/$pr" > pr.json
  state=$(jq -r .state pr.json)
  head_repo=$(jq -r '.head.repo.full_name // ""' pr.json)
  [ "$state" = open ] || { echo "Pull request #$pr is $state." >&2; exit 1; }
  [ "$head_repo" = "$repo" ] || { echo "Pull request #$pr comes from '$head_repo'; only branches of $repo are deployed." >&2; exit 1; }
  branch=$(jq -r .head.ref pr.json)
  commit=$(jq -r .head.sha pr.json)
  label="PR #$pr ($(jq -r .title pr.json | cut -c1-80))"
elif [ -n "$branch" ]; then
  commit=""
  label="branch $branch"
else
  echo "Set the variable PR=<number> (or BRANCH=<name>) when running this pipeline." >&2
  exit 1
fi

if ! printf '%s' "$branch" | grep -Eq '^[A-Za-z0-9._/-]{1,200}$' || printf '%s' "$branch" | grep -q '\.\.'; then
  echo "Refusing branch name '$branch'." >&2
  exit 1
fi
if [ -z "$commit" ]; then
  commit=$(curl -fsS "$gh/branches/$branch" | jq -r .commit.sha)
fi
printf '%s' "$commit" | grep -Eq '^[0-9a-f]{40}$' || { echo "Could not resolve a commit for $label." >&2; exit 1; }

# The version the dev build reports (/api/v2/health, the navigation footer): the deployed commit's own
# SCHOTY_VERSION default from Taskfile.yml, marked as a dev build of that commit, e.g. 3.1.0-dev+419a3f8a.
base=$(curl -fsS "https://raw.githubusercontent.com/$repo/$commit/Taskfile.yml" |
  sed -n 's/^ *SCHOTY_VERSION: .*default "\([0-9][0-9.]*\)".*/\1/p' | head -n 1)
printf '%s' "$base" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "Could not read SCHOTY_VERSION from Taskfile.yml at $commit." >&2; exit 1; }
version="$base-dev+$(printf '%.8s' "$commit")"

echo "Deploying $label: $branch @ $commit as $version"

komodo() { # komodo <read|execute> <Request> <json params>
  curl -fsS -X POST "$KOMODO_URL/$1/$2" \
    -H 'Content-Type: application/json' \
    -H "X-Api-Key: $KOMODO_API_KEY" -H "X-Api-Secret: $KOMODO_API_SECRET" \
    -d "$3"
}

# VERSION is the Docker build argument the action passes to deploy/Dockerfile (ADR 0087).
params=$(jq -n --arg a "$KOMODO_ACTION" --arg b "$branch" --arg c "$commit" --arg l "$label" --arg v "$version" \
  '{action: $a, args: {BRANCH: $b, COMMIT: $c, LABEL: $l, VERSION: $v}}')
id=$(komodo execute RunAction "$params" | jq -r '._id["$oid"]')
[ -n "$id" ] && [ "$id" != null ] || { echo "Komodo did not start the action." >&2; exit 1; }
echo "Komodo update $id started; waiting (the build takes several minutes)."

# Build and deploy usually take 5-15 minutes; give up after 45.
i=0
while :; do
  sleep 15
  i=$((i + 1))
  komodo read GetUpdate "{\"id\":\"$id\"}" > update.json
  [ "$(jq -r .status update.json)" = Complete ] && break
  [ "$i" -lt 180 ] || { echo "Timed out waiting for Komodo update $id." >&2; exit 1; }
done

jq -r '.logs[]? | "--- \(.stage) (\(if .success then "ok" else "FAILED" end))\n\(.stdout)\(.stderr)"' update.json
if [ "$(jq -r .success update.json)" != true ]; then
  echo "Deploy failed." >&2
  exit 1
fi
# The seed step waits for this version before it seeds (.woodpecker/seed-dev.sh).
printf '%s' "$version" > .deployed-version
echo "Deployed $label ($branch @ $(printf '%.8s' "$commit")) as $version."
