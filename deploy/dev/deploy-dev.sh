#!/bin/sh
# Run by the operator's CI from a checkout of `develop` (ADR 0087), in an image with curl, jq and kubectl, and never
# from the branch being deployed. Variables: CI_REPO (owner/name of this repository on GitHub), PR or BRANCH,
# KUBE_SERVER, KUBE_CA (base64), KUBE_TOKEN, KUBE_NAMESPACE, DEV_URL, DEV_ADMIN_EMAIL, DEV_ADMIN_PASSWORD.
# Resolves PR (or BRANCH) to a commit of this repository, waits for
# the image GitHub Actions built from that commit, and deploys it to the dev instance in Kubernetes: asks for a
# wipe, sets the image, waits for the new pod, creates the dev administrator. Only branches of this repository
# are deployed; pull requests from forks are refused.
#
# The namespace $KUBE_NAMESPACE holds, under the same name, a Deployment with the containers `app` and `migrate`
# (init) and a PostgreSQL pod <name>-db-0 owned by schoty_owner. A step of that Deployment, outside this
# repository, empties the database and the volumes before the start when the database `wipe_requested` exists.
set -eu

repo="${CI_REPO:?}"
gh="https://api.github.com/repos/$repo"
pr="${PR:-}"
pr="${pr#\#}"
branch="${BRANCH:-}"
: "${KUBE_SERVER:?KUBE_SERVER missing}" "${KUBE_CA:?KUBE_CA missing}" "${KUBE_TOKEN:?KUBE_TOKEN missing}"
name="${KUBE_NAMESPACE:?KUBE_NAMESPACE missing}"
url="${DEV_URL:?DEV_URL missing}"
url="${url%/}"
: "${DEV_ADMIN_EMAIL:?DEV_ADMIN_EMAIL missing}" "${DEV_ADMIN_PASSWORD:?DEV_ADMIN_PASSWORD missing}"

if [ -z "$pr" ] && [ -z "$branch" ]; then
  echo "Set PR=<number> (or BRANCH=<name>) when running this job." >&2
  exit 1
fi
if [ -z "$pr" ]; then
  if ! printf '%s' "$branch" | grep -Eq '^[A-Za-z0-9._/-]{1,200}$' || printf '%s' "$branch" | grep -q '\.\.'; then
    echo "Refusing branch name '$branch'." >&2
    exit 1
  fi
  # A branch is deployed through its open pull request, which is what has an image.
  pr=$(curl -fsS "$gh/pulls?state=open&head=${repo%%/*}:$branch" | jq -r '.[0].number // ""')
fi

tag=""
if [ -n "$pr" ]; then
  case "$pr" in *[!0-9]*) echo "PR must be a pull request number, got '$pr'." >&2; exit 1 ;; esac
  curl -fsS "$gh/pulls/$pr" > pr.json
  state=$(jq -r .state pr.json)
  head_repo=$(jq -r '.head.repo.full_name // ""' pr.json)
  [ "$state" = open ] || { echo "Pull request #$pr is $state." >&2; exit 1; }
  [ "$head_repo" = "$repo" ] || { echo "Pull request #$pr comes from '$head_repo'; only branches of $repo are deployed." >&2; exit 1; }
  branch=$(jq -r .head.ref pr.json)
  commit=$(jq -r .head.sha pr.json)
  label="PR #$pr ($(jq -r .title pr.json | cut -c1-80))"
  tag="pr-$pr"
else
  commit=$(curl -fsS "$gh/branches/$branch" | jq -r .commit.sha)
  label="branch $branch"
fi
printf '%s' "$commit" | grep -Eq '^[0-9a-f]{40}$' || { echo "Could not resolve a commit for $label." >&2; exit 1; }

if [ -n "$tag" ]; then
  # The version the dev build reports (/api/v4/health, the navigation footer): the deployed commit's own
  # SCHOTY_VERSION default from Taskfile.yml, marked as a dev build of that commit, e.g. 4.0.0-dev+419a3f8a.
  # .github/workflows/dev-image.yml builds the image with the same value.
  base=$(curl -fsS "https://raw.githubusercontent.com/$repo/$commit/Taskfile.yml" |
    sed -n 's/^ *SCHOTY_VERSION: .*default "\([0-9][0-9.]*\)".*/\1/p' | head -n 1)
  printf '%s' "$base" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "Could not read SCHOTY_VERSION from Taskfile.yml at $commit." >&2; exit 1; }
  version="$base-dev+$(printf '%.8s' "$commit")"
else
  # A branch without a pull request has an image only when its head was merged into develop: the nightly build.
  tag="nightly-$(printf '%.7s' "$commit")"
  version="$tag"
fi

# --- the image: ghcr.io/<repository>:<tag>, public, read without credentials
image_repo=$(printf '%s' "$repo" | tr '[:upper:]' '[:lower:]')
registry="https://ghcr.io/v2/$image_repo"
accept='application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json'
digest=""
revision=""
inspect() { # sets $digest and, for a pull request image, $revision (the commit it was built from); 1 = no such tag yet
  token=$(curl -fsS "https://ghcr.io/token?service=ghcr.io&scope=repository:$image_repo:pull" | jq -r .token)
  code=$(curl -sS -o manifest.json -D manifest.headers -w '%{http_code}' \
    -H "Authorization: Bearer $token" -H "Accept: $accept" "$registry/manifests/$tag")
  [ "$code" = 200 ] || return 1
  digest=$(tr -d '\r' < manifest.headers | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p' | head -n 1)
  config=$(jq -r '.config.digest // ""' manifest.json)
  revision=""
  if [ -n "$config" ]; then
    revision=$(curl -fsSL -H "Authorization: Bearer $token" "$registry/blobs/$config" |
      jq -r '.config.Labels["org.opencontainers.image.revision"] // ""')
  fi
}

echo "Deploying $label: $branch @ $commit as $version"
# A pull request's image is built by GitHub Actions on every push (about 5 minutes). Wait up to 30.
i=0
while :; do
  if inspect; then
    case "$tag" in
      pr-*) [ "$revision" = "$commit" ] && break
        [ $((i % 8)) -ne 0 ] || echo "Image $tag is still from ${revision:-an unknown commit}; waiting for the build of $(printf '%.8s' "$commit")." ;;
      *) break ;;
    esac
  else
    [ $((i % 8)) -ne 0 ] || echo "No image $tag yet; waiting."
  fi
  i=$((i + 1))
  if [ "$i" -ge 120 ]; then
    echo "No image of $commit after 30 minutes." >&2
    case "$tag" in
      pr-*) echo "See the dev-image workflow of the pull request on GitHub, or run it by hand: Actions > dev-image > Run workflow, pr=$pr." >&2 ;;
      *) echo "Only pull requests and commits merged into develop have an image: open a pull request for $branch (a draft is enough)." >&2 ;;
    esac
    exit 1
  fi
  sleep 15
done
printf '%s' "$digest" | grep -Eq '^sha256:[0-9a-f]{64}$' || { echo "The registry gave no digest for $tag." >&2; exit 1; }
image="ghcr.io/$image_repo:$tag@$digest"
echo "Image: $image"

# --- the cluster: a login that can only change this one namespace
umask 077
kube=$(mktemp -d)
printf '%s' "$KUBE_CA" | base64 -d > "$kube/ca.crt"
printf '%s' "$KUBE_TOKEN" > "$kube/token"
cat > "$kube/config" <<CONFIG
apiVersion: v1
kind: Config
clusters: [{name: dev, cluster: {server: "$KUBE_SERVER", certificate-authority: "$kube/ca.crt"}}]
users: [{name: deployer, user: {tokenFile: "$kube/token"}}]
contexts: [{name: dev, context: {cluster: dev, user: deployer, namespace: "$name"}}]
current-context: dev
CONFIG
k() { kubectl --kubeconfig "$kube/config" "$@"; }

# Every deploy starts from an empty database (ADR 0087): leave the request, the new pod's first step acts on it.
if ! k exec "$name-db-0" -- psql -U schoty_owner -d postgres -v ON_ERROR_STOP=1 -qc 'CREATE DATABASE wipe_requested' 2> wipe.err; then
  grep -q 'already exists' wipe.err || { cat wipe.err >&2; echo "Could not ask for the wipe." >&2; exit 1; }
fi

patch=$(jq -cn --arg image "$image" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg what "$label, $branch @ $commit" '
  {spec: {template: {
    metadata: {annotations: {"schoty.dev/deployed-at": $at, "schoty.dev/deployed": $what}},
    spec: {initContainers: [{name: "migrate", image: $image}], containers: [{name: "app", image: $image}]}}}}')
k patch deployment "$name" --type strategic -p "$patch"
if ! k rollout status deployment "$name" --timeout=600s; then
  for c in clean migrate app; do
    echo "--- $c"
    k logs "deployment/$name" -c "$c" --tail=40 2>&1 || true
  done
  echo "The new pod did not become ready." >&2
  exit 1
fi
echo "--- clean"
k logs "deployment/$name" -c clean --tail=5 2>&1 || true

# --- first-run setup: the dev administrator (SCHOTY_SEED_STARTER on the instance adds Workspace + Starter)
i=0
while :; do
  have=$(curl -fsS -m 10 "$url/api/v4/health" 2>/dev/null | jq -r '.version // ""' 2>/dev/null || true)
  [ "$have" = "$version" ] && break
  i=$((i + 1))
  [ "$i" -lt 60 ] || { echo "Dev did not report $version within 5 minutes (last: '${have:-no answer}')." >&2; exit 1; }
  sleep 5
done
setup_token=$(k exec "deployment/$name" -c app -- /usr/local/bin/schoty admin setup-token | sed -n 2p)
[ -n "$setup_token" ] || { echo "No setup token from the new instance." >&2; exit 1; }
code=$(jq -cn --arg t "$setup_token" --arg e "$DEV_ADMIN_EMAIL" --arg p "$DEV_ADMIN_PASSWORD" \
  '{setupToken: $t, email: $e, displayName: "Dev Admin", password: $p}' |
  curl -sS -o setup.out -w '%{http_code}' -H "Origin: $url" -H 'Content-Type: application/json' --data-binary @- "$url/api/v4/setup")
case "$code" in
  2*) echo "Dev administrator created (HTTP $code)." ;;
  *) echo "Setup failed: HTTP $code" >&2; jq -r '.title // empty, .detail // empty' setup.out >&2 2>/dev/null || true; exit 1 ;;
esac
rm -rf "$kube" setup.out

# The seed step waits for this version before it seeds (deploy/dev/seed-dev.sh).
printf '%s' "$version" > .deployed-version
echo "Deployed $label ($branch @ $(printf '%.8s' "$commit")) as $version."
