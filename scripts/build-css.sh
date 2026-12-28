#!/bin/sh
set -e
# Bundles CSS modules into minified bundle files.
#
# Ordering is significant (design tokens → reset → section tokens →
# components → responsive), so the partials are still listed explicitly per
# bundle rather than globbed. The concatenated CSS is piped through esbuild for
# minification — parity with the JS pipeline, and a ~40% payload cut versus the
# old unminified `cat`. A listed-but-missing partial fails the build loudly.
#
# Run from the repository root or its directory.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CSS_DIR="$ROOT_DIR/frontend/css"

# Use the lockfile-pinned esbuild from node_modules, installing it first if
# missing — same as build-js.sh. NOT `npx --yes esbuild`: that ignores
# package.json, downloads whatever is latest on the registry, and re-resolves it
# on every bundle below, so a slow registry stalled a fresh-checkout run.sh
# here with no output. On a fresh checkout build-js.sh would run this same
# `npm ci` a moment later anyway.
ESBUILD="$ROOT_DIR/node_modules/.bin/esbuild"
if [ ! -x "$ESBUILD" ]; then
  echo "esbuild not installed — running npm ci..."
  (cd "$ROOT_DIR" && npm ci --no-audit --no-fund)
fi

# bundle <outfile> <partial>...  — concatenate partials in order, minify to out.
bundle() {
  out="$1"
  shift
  # css-auto-dark.ts copies each [data-theme="dark"] rule for
  # [data-theme="auto"] on a dark OS, so `auto` follows the OS color scheme.
  cat "$@" | node "$SCRIPT_DIR/css-auto-dark.ts" | "$ESBUILD" --loader=css --minify > "$out"
  echo "Built $(basename "$out") ($(wc -c < "$out") bytes, minified)"
}

echo "Building CSS bundles in $CSS_DIR..."

# Admin bundle
bundle "$CSS_DIR"/light.css \
    "$CSS_DIR"/common/tokens.css \
    "$CSS_DIR"/common/theme-tokens.css \
    "$CSS_DIR"/common/reset.css \
    "$CSS_DIR"/light/tokens.css \
    "$CSS_DIR"/common/buttons.css \
    "$CSS_DIR"/common/forms.css \
    "$CSS_DIR"/common/badges.css \
    "$CSS_DIR"/common/modals.css \
    "$CSS_DIR"/common/toasts.css \
    "$CSS_DIR"/common/empty-state.css \
    "$CSS_DIR"/common/pagination.css \
    "$CSS_DIR"/common/theme-toggle.css \
    "$CSS_DIR"/common/utilities.css \
    "$CSS_DIR"/common/login-overlay.css \
    "$CSS_DIR"/common/prism.css \
    "$CSS_DIR"/light/layout.css \
    "$CSS_DIR"/light/login.css \
    "$CSS_DIR"/light/cards.css \
    "$CSS_DIR"/light/dashboard.css \
    "$CSS_DIR"/light/tables.css \
    "$CSS_DIR"/light/media.css \
    "$CSS_DIR"/light/tags/input.css \
    "$CSS_DIR"/light/tags/gestures.css \
    "$CSS_DIR"/light/tags/list-view.css \
    "$CSS_DIR"/light/tags/tree-view.css \
    "$CSS_DIR"/light/tags/editor.css \
    "$CSS_DIR"/light/tags/toggle-tree.css \
    "$CSS_DIR"/light/tags/flows.css \
    "$CSS_DIR"/light/tree-view.css \
    "$CSS_DIR"/light/editor.css \
    "$CSS_DIR"/light/filters.css \
    "$CSS_DIR"/light/system.css \
    "$CSS_DIR"/light/settings.css \
    "$CSS_DIR"/light/menu.css \
    "$CSS_DIR"/light/themes.css \
    "$CSS_DIR"/light/plugins.css \
    "$CSS_DIR"/light/exif.css \
    "$CSS_DIR"/light/responsive.css

# Public bundle
bundle "$CSS_DIR"/main.css \
    "$CSS_DIR"/common/tokens.css \
    "$CSS_DIR"/common/theme-tokens.css \
    "$CSS_DIR"/common/reset.css \
    "$CSS_DIR"/public/tokens.css \
    "$CSS_DIR"/common/buttons.css \
    "$CSS_DIR"/common/empty-state.css \
    "$CSS_DIR"/common/pagination.css \
    "$CSS_DIR"/common/theme-toggle.css \
    "$CSS_DIR"/common/utilities.css \
    "$CSS_DIR"/common/login-overlay.css \
    "$CSS_DIR"/common/prism.css \
    "$CSS_DIR"/common/toasts.css \
    "$CSS_DIR"/public/layout.css \
    "$CSS_DIR"/public/header.css \
    "$CSS_DIR"/public/header-tags.css \
    "$CSS_DIR"/public/footer.css \
    "$CSS_DIR"/public/tag-strip.css \
    "$CSS_DIR"/public/post-grid.css \
    "$CSS_DIR"/public/sidebar.css \
    "$CSS_DIR"/public/single-post.css \
    "$CSS_DIR"/public/tag-archive.css \
    "$CSS_DIR"/public/error-page.css \
    "$CSS_DIR"/public/map.css \
    "$CSS_DIR"/public/atlas.css \
    "$CSS_DIR"/public/timeline.css \
    "$CSS_DIR"/public/drop-zone.css \
    "$CSS_DIR"/public/responsive.css \
    "$CSS_DIR"/public/exif.css \
    "$CSS_DIR"/public/style-picker.css

# Viewer bundle — media viewers shared by the public and admin sections
# (immersive post viewer, sheet viewer, carousel, lightbox). Loaded via its own
# always-active <link> in index.html so the rules aren't duplicated into both
# section bundles.
bundle "$CSS_DIR"/viewer.css \
    "$CSS_DIR"/public/immersive.css \
    "$CSS_DIR"/public/immersive-sheet.css \
    "$CSS_DIR"/public/carousel.css \
    "$CSS_DIR"/common/lightbox.css

# ── Per-plugin CSS chunks ───────────────────────────────────────────────────
# Mirror the JS plugin pipeline: a plugin that owns CSS keeps its partials under
# frontend/src/plugins/<id>/*.css; bundle them into frontend/css/p/<id>.css to
# be loaded alongside the plugin chunk. No-op until plugins ship CSS — keeps the
# "edit source CSS, never generated" rule intact (sources live under src/plugins,
# output under css/p).
PLUGIN_SRC="$ROOT_DIR/frontend/src/plugins"
PLUGIN_CSS_OUT="$CSS_DIR/p"
if [ -d "$PLUGIN_SRC" ]; then
  for dir in "$PLUGIN_SRC"/*/; do
    id="$(basename "$dir")"
    # shellcheck disable=SC2086
    set -- "$dir"*.css
    [ -e "$1" ] || continue
    mkdir -p "$PLUGIN_CSS_OUT"
    bundle "$PLUGIN_CSS_OUT/$id.css" "$@"
  done
fi

# ── Content-hash manifest ───────────────────────────────────────────────────
# Parity with the JS pipeline: record a content hash per bundle so the server
# can serve each one under a hash-bearing URL and mark it immutable, instead of
# the `?v=<build version>` query that invalidates every bundle on every deploy
# even when its bytes are identical.
#
# No hashed copies are written — the hash lives only in the URL, and the server
# maps `<name>.<hash>.css` back to `<name>.css` when serving. That keeps one
# artifact per bundle on disk and leaves the "never edit generated CSS" rule
# pointing at the same files as before.
MANIFEST="$CSS_DIR/asset-manifest.json"
{
  echo "{"
  first=1
  for f in "$CSS_DIR"/light.css "$CSS_DIR"/main.css "$CSS_DIR"/viewer.css; do
    [ -f "$f" ] || continue
    name="$(basename "$f")"
    hash="$(sha256sum "$f" | cut -c1-8)"
    [ $first -eq 1 ] || echo ","
    first=0
    printf '  "%s": "%s"' "$name" "$hash"
  done
  echo ""
  echo "}"
} > "$MANIFEST"
echo "Wrote $(basename "$MANIFEST")"
