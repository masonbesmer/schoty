# syntax=docker/dockerfile:1
# Multi-stage, multi-arch (linux/amd64, linux/arm64). Build from the repo root:
#   docker buildx build -f deploy/Dockerfile --platform linux/amd64,linux/arm64 .
ARG NODE_IMAGE=node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
ARG GO_IMAGE=golang:1.27-alpine@sha256:cf2fc05a29c7c40e7e14c6528ed5ca016d2b82daa1104c8004d9679589c7ed4d
ARG RUNTIME_IMAGE=gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web
WORKDIR /src
COPY deploy/install-pnpm.sh deploy/
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/sdk-typescript/package.json packages/sdk-typescript/
COPY packages/editor/package.json packages/editor/
COPY packages/design-tokens/package.json packages/design-tokens/
# pnpm pinned with its sha512 in package.json (Node 26 images have no corepack).
RUN sh deploy/install-pnpm.sh && pnpm install --frozen-lockfile --filter @schoty/web...
COPY apps/web apps/web
COPY packages/sdk-typescript packages/sdk-typescript
COPY packages/editor packages/editor
COPY packages/design-tokens packages/design-tokens
RUN mkdir -p apps/server/internal/web/dist && pnpm --filter @schoty/web build

FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS server
ARG TARGETOS TARGETARCH VERSION=dev
WORKDIR /src/apps/server
COPY apps/server/go.mod apps/server/go.sum ./
RUN go mod download
COPY apps/server ./
COPY --from=web /src/apps/server/internal/web/dist ./internal/web/dist
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/schoty ./cmd/server

RUN mkdir -m 0700 /out/schoty-attachments /out/schoty-backups

FROM ${RUNTIME_IMAGE}
COPY --from=server --chown=65532:65532 /out/schoty-attachments /var/lib/schoty-attachments
COPY --from=server --chown=65532:65532 /out/schoty-backups /var/lib/schoty-backups
COPY --from=server /out/schoty /usr/local/bin/schoty
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/schoty"]
CMD ["serve"]
