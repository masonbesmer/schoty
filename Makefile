# Schoty developer interface. Every target runs real tools and fails nonzero.
# Prerequisites: Go 1.27, Node 24+ with corepack/pnpm 11, Docker (compose/integration),
# Xcode 27.1+ with XcodeGen (iOS targets, macOS only). See docs/STATUS.md for verified versions.
SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := verify

SERVER := apps/server
AGENT := apps/agent
CONTRACT := packages/api-contract/openapi.yaml
SWIFT_SDK := packages/sdk-swift
IOS := apps/ios
# Product version of `make build` (the Compose build default in compose.yaml matches it).
SCHOTY_VERSION ?= 1.1.0

.PHONY: bootstrap generate generate-go generate-sqlc generate-ts generate-swift generate-editor check-generated lint \
        test-unit test-integration test-agent test-contract test-e2e test-plugin test-ios test-ios-product app-store-screenshots build compose-smoke test-restore test-upgrade test-upgrade-matrix test-rollback test-restore-cross-arch image-oci test-perf test-github-live test-github-app-live test-mcp-client test-ollama-live test-e2e-github test-ios-github test-oidc scan licenses check-licenses verify

bootstrap:
	command -v pnpm >/dev/null || sh deploy/install-pnpm.sh
	pnpm install --frozen-lockfile
	cd $(SERVER) && go mod download

generate: generate-go generate-sqlc generate-ts generate-swift generate-editor

generate-go:
	cd $(SERVER) && go tool oapi-codegen -config internal/api/oapi-codegen.yaml ../../$(CONTRACT)

generate-sqlc:
	cd $(SERVER) && go tool sqlc generate

generate-ts:
	pnpm --filter @schoty/sdk generate

# Bundled rich-text editor for the iOS app (committed, deterministic Vite build).
generate-editor:
	pnpm --filter @schoty/editor build

generate-swift:
	cd $(SWIFT_SDK)/Generator && swift run -c release swift-openapi-generator generate \
	  --config openapi-generator-config.yaml --output-directory ../Sources/SchotyAPI ../../api-contract/openapi.yaml

# Fails if regenerating changes any committed generated file.
check-generated: generate
	git diff --exit-code -- $(SERVER)/internal/api $(SERVER)/internal/db/sqlcdb packages/sdk-typescript/src $(SWIFT_SDK)/Sources $(IOS)/Resources/Editor

lint:
	cd $(SERVER) && unformatted="$$(gofmt -l .)" && if [ -n "$$unformatted" ]; then echo "$$unformatted"; exit 1; fi
	cd $(SERVER) && go vet ./...
	cd $(AGENT) && unformatted="$$(gofmt -l .)" && if [ -n "$$unformatted" ]; then echo "$$unformatted"; exit 1; fi
	cd $(AGENT) && go vet ./... && go vet -tags integration ./...
	pnpm -r --if-present typecheck
	pnpm -r --if-present lint
	@# V12-10: destructive actions ask with ask() from confirm.tsx, never the browser's confirm box.
	@found=0; grep -rnE '(^|[^[:alnum:]_])confirm[[:space:]]*\(|window\.confirm' apps/web/src || found=$$?; \
	  if [ $$found -eq 0 ]; then echo 'apps/web/src: use ask() from confirm.tsx instead of window.confirm'; exit 1; elif [ $$found -ne 1 ]; then exit $$found; fi

test-unit:
	cd $(SERVER) && go test -short ./...
	cd $(AGENT) && go test -short ./...
	pnpm -r --if-present test

test-contract:
	cd $(SERVER) && go test ./internal/api/...
	pnpm --filter @schoty/sdk test
	cd $(SWIFT_SDK) && swift test

# Real PostgreSQL in a disposable compose project (tmpfs storage, own project name).
TEST_COMPOSE := docker compose -p schoty-test -f deploy/compose.test.yaml
test-integration:
	$(TEST_COMPOSE) up -d --wait
	cd $(SERVER) && SCHOTY_TEST_DATABASE_URL='postgres://schoty_test:schoty-test-only@127.0.0.1:55432/schoty_test?sslmode=disable' \
	  SCHOTY_TEST_S3_ENDPOINT=http://127.0.0.1:57070 go test -tags integration -count=1 -v ./... 2>&1 | tee ../../.build/test-integration.log; \
	  status=$${PIPESTATUS[0]}; cd ../.. && $(TEST_COMPOSE) down; exit $$status

# Reference adapter (V4-5, C07): unit tests, then the real server binary on its own
# disposable PostgreSQL (project schoty-agent-test, port 55433, tmpfs) with the built
# adapter, a scripted harness, a local bare repository and a fake GitHub API.
AGENT_COMPOSE := docker compose -p schoty-agent-test -f $(CURDIR)/deploy/compose.agent-test.yaml
test-agent:
	cd $(SERVER) && go build -trimpath -o ../../bin/schoty ./cmd/server
	export SCHOTY_AGENT_TEST_DB_PASSWORD="$$(openssl rand -hex 16)"; $(AGENT_COMPOSE) up -d --wait; \
	cd $(AGENT) && SCHOTY_AGENT_TEST_SERVER_BIN=$(CURDIR)/bin/schoty SCHOTY_AGENT_TEST_DB_PORT=55433 \
	  go test -tags integration -count=1 -v ./... && status=0 || status=$$?; $(AGENT_COMPOSE) down; exit $$status

# Real GitHub (M13): a fine-grained read-only token for the fixture repository only.
GITHUB_TOKEN_FILE ?= $(HOME)/.schoty-dev-github-token
GITHUB_FIXTURE_REPO ?= masonbesmer/schoty-github-fixture
test-github-live:
	$(TEST_COMPOSE) up -d --wait
	cd $(SERVER) && SCHOTY_TEST_DATABASE_URL='postgres://schoty_test:schoty-test-only@127.0.0.1:55432/schoty_test?sslmode=disable' \
	  SCHOTY_LIVE_GITHUB_TOKEN_FILE=$(GITHUB_TOKEN_FILE) SCHOTY_LIVE_GITHUB_REPO=$(GITHUB_FIXTURE_REPO) \
	  go test -tags 'integration live' -count=1 -v -run TestGitHubLive ./internal/httpserver/; status=$$?; cd ../.. && $(TEST_COMPOSE) down; exit $$status

# The same journey through a registered GitHub App installed on the fixture repository only.
GITHUB_APP_DIR ?= $(HOME)/.schoty-dev-github-app
test-github-app-live:
	$(TEST_COMPOSE) up -d --wait
	cd $(SERVER) && SCHOTY_TEST_DATABASE_URL='postgres://schoty_test:schoty-test-only@127.0.0.1:55432/schoty_test?sslmode=disable' \
	  SCHOTY_LIVE_GITHUB_APP_DIR=$(GITHUB_APP_DIR) SCHOTY_LIVE_GITHUB_REPO=$(GITHUB_FIXTURE_REPO) \
	  go test -tags 'integration live' -count=1 -v -run TestGitHubLive ./internal/httpserver/; status=$$?; cd ../.. && $(TEST_COMPOSE) down; exit $$status

# Both AI assist prompts against a local Ollama (V4-2): SCHOTY_LIVE_OLLAMA_URL (default
# http://127.0.0.1:11434) and SCHOTY_LIVE_OLLAMA_MODEL (default gemma3:12b).
test-ollama-live:
	cd $(SERVER) && go test -tags live -count=1 -v -run TestOllamaLive ./internal/ai/

test-e2e:
	./deploy/test-client-auth.sh browser

# The example plugin installed against a real server stack (V6-4): manifest review and
# install, a comment on a new issue, unsigned/replayed webhooks refused, uninstall.
# SCHOTY_PLUGIN_TEST_PORT / SCHOTY_PLUGIN_TEST_PLUGIN_PORT (default 18281/18283) move it.
test-plugin:
	./deploy/test-plugin.sh

# Claude Code as an external MCP client against a disposable stack (V4-4, C06). Needs a
# logged-in claude CLI; SCHOTY_MCP_CLIENT_MODEL picks the model (default haiku).
test-mcp-client:
	./deploy/test-mcp-client.sh

# The iOS product suite plus GitHub links on the issue screen (real fixture repository).
test-ios-github:
	TEST_RUNNER_SCHOTY_GITHUB_TOKEN_FILE=$(GITHUB_TOKEN_FILE) TEST_RUNNER_SCHOTY_GITHUB_REPO=$(GITHUB_FIXTURE_REPO) ./deploy/test-client-auth.sh ios

# Browser journeys plus the GitHub settings and issue links against the real fixture repository.
test-e2e-github:
	SCHOTY_E2E_GITHUB_TOKEN_FILE=$(GITHUB_TOKEN_FILE) SCHOTY_E2E_GITHUB_REPO=$(GITHUB_FIXTURE_REPO) ./deploy/test-client-auth.sh browser

test-ios-product:
	./deploy/test-client-auth.sh ios

# Regenerates the committed Xcode project (must be unchanged), builds for device and
# simulator without signing, then runs unit + UI tests. SIMULATOR_ID overrides the
# default (newest available "iPhone Duo" simulator).
IOS_DD ?= $(CURDIR)/.build/ios-derived
# IOS_TEST_ARGS narrows the run, e.g. IOS_TEST_ARGS=-only-testing:SchotyUITests/V02UITests
test-ios:
	cd $(IOS) && xcodegen generate --spec project.yml --quiet
	git diff --exit-code -- $(IOS)/Schoty.xcodeproj
	cd $(IOS) && xcodebuild -quiet -project Schoty.xcodeproj -scheme Schoty -destination 'generic/platform=iOS' \
	  CODE_SIGNING_ALLOWED=NO -derivedDataPath $(IOS_DD) build
	sim="$${SIMULATOR_ID:-$$(xcrun simctl list devices available -j | python3 -c 'import json,sys; d=json.load(sys.stdin)["devices"]; c=sorted((r,x["udid"]) for r,v in d.items() for x in v if x["name"]=="iPhone Duo"); print(c[-1][1] if c else "")')}"; \
	  test -n "$$sim" || { echo "no iPhone Duo simulator; set SIMULATOR_ID" >&2; exit 1; }; \
	  cd $(IOS) && xcodebuild -quiet -project Schoty.xcodeproj -scheme Schoty -destination "id=$$sim" -derivedDataPath $(IOS_DD) test $(IOS_TEST_ARGS)

# App Store screenshots (V10-5): seeded disposable server, one simulator per required size,
# PNGs in docs/evidence/v1.0/app-store/ (deploy/app-store-screenshots.sh).
app-store-screenshots:
	./deploy/app-store-screenshots.sh

build:
	cd $(SERVER) && go build -trimpath -ldflags='-X main.version=$(SCHOTY_VERSION)' -o ../../bin/schoty ./cmd/server
	cd $(AGENT) && go build -trimpath -o ../../bin/schoty-agent .
	pnpm -r --if-present build

compose-smoke:
	./deploy/compose-smoke.sh

test-restore:
	./deploy/restore-drill.sh

# 10 users / 10 projects / 10k issues under a 2 vCPU, 1 GB limit (M20). Report in .build/perf-report.json.
test-perf:
	./deploy/perf.sh

# Dependency scan (M19): Go call graph against the Go vulnerability database, shipped
# (production) npm dependencies against the npm advisory database, then a report of all
# npm dependencies including build tooling.
scan:
	cd $(SERVER) && go tool govulncheck ./...
	cd $(SERVER) && go tool govulncheck -C ../agent ./...
	pnpm audit

# OIDC sign-in against a disposable, pinned Authentik (M02; G0 item 2).
test-oidc:
	./deploy/oidc-test.sh

# Previous version (SCHOTY_UPGRADE_FROM, default: before the newest migration) -> this tree.
test-upgrade:
	./deploy/upgrade-test.sh

# test-upgrade from every supported release (ADR 0062), then a pass/fail table.
test-upgrade-matrix:
	./deploy/upgrade-matrix.sh

# A failing upgrade, refused by both images, rolled back by restoring the pre-upgrade backup.
test-rollback:
	./deploy/rollback-test.sh

# A linux/arm64 backup restored into a linux/amd64 install and back (emulated).
test-restore-cross-arch:
	./deploy/restore-cross-arch.sh

# linux/amd64 + linux/arm64 OCI archive with SPDX SBOMs, provenance and SHA256SUMS in .build/image.
image-oci:
	./deploy/image-oci.sh

# Third-party license inventory (V10-2, ADR 0068): Go modules linked into the server and
# agent, production npm packages of the web and editor bundles, Swift packages of the iOS
# app. Fails, naming them, on licenses outside the allowed list in scripts/licenses.py.
# Offline once the Go module cache, node_modules and Swift checkouts exist (`make
# bootstrap`, `make test-contract`); otherwise it downloads them (CI).
licenses:
	python3 scripts/licenses.py

check-licenses: licenses
	python3 -m unittest discover -s scripts -p '*_test.py'
	git diff --exit-code -- THIRD_PARTY_LICENSES.md

verify: check-generated lint test-unit test-contract check-licenses test-integration test-agent test-e2e test-ios build
