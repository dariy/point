ARG IS_SLIM=false

# The two stages are named after the IS_SLIM value that selects them, so the
# alias below can interpolate the build arg directly.

# The real remark42 image (used when IS_SLIM=false — the full flavour). The tag
# is a literal, not a build arg: Dependabot does not bump a tag that comes from
# an ARG, and the bundled binary then keeps every CVE fixed upstream since.
FROM ghcr.io/umputun/remark42:v1.19.0 AS remark42-false

# An empty dummy image (used when IS_SLIM=true)
FROM docker.io/library/alpine:3.24 AS remark42-true
RUN mkdir -p /srv

# Alias the chosen stage to "remark42" so the rest of the Dockerfile can just use it
FROM remark42-${IS_SLIM} AS remark42

# Build stage
FROM --platform=$BUILDPLATFORM docker.io/library/golang:1.27-alpine3.24 AS builder
ARG TARGETOS
ARG TARGETARCH
ARG BUILD_VERSION=dev

# gen2brain/avif loads a host libavif through purego unless built with
# nodynamic, and purego makes the Go linker emit a glibc-linked binary even with
# CGO_ENABLED=0. The Alpine runtime has no glibc loader, so such a binary fails
# with "./point: No such file or directory". nodynamic keeps only the WASM path.
ENV GOFLAGS=-tags=nodynamic

# Install build dependencies
RUN apk add --no-cache git nodejs npm

WORKDIR /app

# Copy go mod and sum files
COPY api/go.mod api/go.sum ./
# Use cache mount for go modules
RUN --mount=type=cache,target=/go/pkg/mod go mod download

# Copy the source code
COPY api/ ./

# Build the application - stripped and optimized
# Using cache mounts for both modules and build cache
# Removing -a flag to enable incremental builds
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} go build -buildmode=exe \
    -ldflags="-s -w -X main.Version=${BUILD_VERSION}" \
    -o point ./cmd/api

# Build the path migration utility
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} go build -buildmode=exe \
    -ldflags="-s -w" \
    -o migrate-paths ./cmd/migrate-paths

# Refuse a dynamically linked binary: only those embed an ELF loader path.
RUN for f in point migrate-paths; do \
        if grep -q -a -E '/lib(64)?/ld-' "$f"; then \
            echo "ERROR: $f is dynamically linked; the Alpine runtime cannot start it" >&2; exit 1; \
        fi; \
    done

# Install the lockfile-pinned esbuild so bundles are reproducible (build-js.sh
# refuses npx-latest and uses node_modules/.bin/esbuild).
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# Bundle and minify frontend JS (release build — __DEBUG__=false strips the
# debug logging in utils/debug.ts). The debug bundle (frontend/js-debug) is a
# dev convenience; BUILD_DEBUG_FRONTEND=0 keeps it out of the production image.
COPY scripts/ ./scripts/
COPY frontend/ ./frontend/
RUN BUILD_DEBUG_FRONTEND=0 sh ./scripts/build-js.sh

# Bundle CSS modules into main.css (public) and light.css (admin)
RUN sh ./scripts/build-css.sh

# Runtime stage. release.yml names it in no-cache-filters, so that a release
# never takes the package layers below from an old build cache.
FROM docker.io/library/alpine:3.24 AS runtime

WORKDIR /app
ARG IS_SLIM=false

# The base image tag trails the Alpine repository: take the security fixes that
# are published but not yet in the image (busybox, openssl, zlib).
RUN apk upgrade --no-cache

# The full flavour ships ffmpeg for the server video path (transcode, posters).
# The slim flavour leaves it out and serves video originals as uploaded.
RUN if [ "$IS_SLIM" != "true" ]; then apk add --no-cache ffmpeg; fi

# Install only necessary runtime dependencies and create user in one layer
RUN apk add --no-cache \
    ca-certificates \
    tzdata \
    curl \
    su-exec \
    && adduser -D -u 1000 appuser \
    && mkdir -p /data/media/originals /data/media/thumbnails /data/logs /data/backups /data/themes \
    && chown -R appuser:appuser /app /data

# Copy the binaries from the builder stage
COPY --chown=appuser:appuser --from=builder /app/point .
COPY --chown=appuser:appuser --from=builder /app/migrate-paths .
# Copy data.yml
COPY --chown=appuser:appuser --from=builder /app/data.yml .
# Copy frontend assets (includes built js/ bundle from builder stage)
COPY --chown=appuser:appuser --from=builder /app/frontend/ /app/frontend/

# Remark42 binary + web assets (started by entrypoint.sh when REMARK_SECRET/REMARK_URL are set)
COPY --chown=appuser:appuser --from=remark42 /srv /app/remark42

# Accept build version as argument. index.html keeps the literal
# __BUILD_VERSION__ placeholder; the server substitutes APP_VERSION into it at
# serve time (see cmd/api/main.go), so the shipped file is never mutated.
ARG BUILD_VERSION=dev
ENV IS_SLIM=${IS_SLIM}
ENV APP_VERSION=${BUILD_VERSION}
ENV DATABASE_URL=/data/point.db
ENV STORAGE_PATH=/data
ENV FRONTEND_DIR=/app/frontend
ENV HOST=0.0.0.0
ENV PORT=8000

COPY scripts/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 8000

# Health check using curl (already installed)
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD curl -f http://localhost:${PORT:-8000}/health || exit 1

# Start as root so the entrypoint can create /data subdirs on volume mounts,
# then drop to appuser via su-exec before exec'ing the binary.
ENTRYPOINT ["/entrypoint.sh"]
CMD ["./point"]
