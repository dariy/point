/**
 * Application bootstrap.
 *
 * Entry point loaded by frontend/index.html via:
 *   <script type="module" src="/assets/js/app.js">
 *
 * Responsibilities:
 *   1. Load public blog settings into the store (window.__SETTINGS__, else fetch).
 *   2. Check for an active session (GET /api/auth/me; a guest skips it).
 *   3. Apply the saved theme.
 *   4. Mount the ToastContainer.
 *   5. Define all routes and start the router.
 */

import { setAtlasLayerState } from "./plugins/tags-atlas/atlasLayerState.ts";
import {
  getSettings,
  getUser,
  onUser,
  onRoute,
  onTheme,
  setAppVersion,
  setSettings,
  setUser,
} from "./store.ts";
import { router } from "./router.ts";
import type { Route } from "./router.ts";
import { getMe } from "./api/auth.ts";
import { getPublicSettings } from "./api/settings.ts";

import { getVersion } from "./api/system.ts";
import { normalizeSettings } from "./utils/helpers.ts";
import { setPageTitle } from "./utils/documentTitle.ts";
import { pluginHost } from "./core/pluginHost.ts";
import { ToastContainer } from "./components/shared/Toast.ts";
import { NotificationLogButton } from "./components/shared/NotificationLogButton.ts";
import { initNotificationLog } from "./utils/notificationLog.ts";

// ── Theming Foundation ────────────────────────────────────────────────────
import { loadThemeCss } from "./utils/themeLoader.ts";
import { initTheme } from "./utils/theme.ts";
import { initPointerMode } from "./utils/pointerMode.ts";

// Load the active theme CSS immediately to prevent FOUC
loadThemeCss();

// Decide touch-vs-pointer styling before anything renders, for the same reason:
// the cached verdict has to be on <html> ahead of first paint.
initPointerMode();

// Initialise the plugin host from the server-injected, enabled-only manifest
// (window.__PLUGINS__). Done at module load so the route table and shell slots
// can consult it synchronously. Inert when no manifest is present.
pluginHost.init();

// The atlas layer's state is an attribute on <body>; CSS reads only that. Set
// the default here, before first paint, when the plugin is on.
if (pluginHost.isEnabled("tags-atlas")) setAtlasLayerState("list");

// ── Login trigger ─────────────────────────────────────────────────────────
//
// Login is a standalone, hard-loaded page (/light/login), not an in-document
// modal. Any "login required" signal performs a full-page navigation to it, so
// the credential form always loads in a fresh document served without the
// deployment-injected third-party markup (analytics, etc.). This tears down the
// guest UI — and anything running in it — before a password is ever typed, and
// keeps that markup out of the authenticated session that follows.
window.addEventListener("app:login-required", (event) => {
  const { detail } = (event as CustomEvent);
  const next = detail?.next || null;
  const target =
    "/light/login" + (next ? `?next=${encodeURIComponent(next)}` : "");
  // Already on the login document? Do nothing — avoid a reload loop.
  if (location.pathname === "/light/login") return;
  window.location.assign(target);
});

// ── CSS section switching ─────────────────────────────────────────────────
//
// The SPA uses two section CSS bundles with incompatible :root token sets:
//   main.css  — public blog
//   light.css — admin interface
// (viewer.css — shared media viewers — is a third, always-active bundle.)
//
// Both <link> elements are present in index.html. The inactive one uses
// media="not all" so the browser does not apply its rules. On a public path
// the server gives the admin link data-href in place of href
// (api/cmd/api/assets.go::deferAdminCSS), so a guest does not download
// light.css. The first entry to an admin path sets href and waits for the
// load: the public bundle stays applied until then, and the router mounts the
// admin page only after the swap (see _awaitSection in the route table), so
// the page has no unstyled flash. A sheet that is already loaded swaps
// synchronously, before any page component mounts.

const _cssPublic = document.getElementById(
  "css-public",
) as HTMLLinkElement | null;
const _cssLight = document.getElementById(
  "css-light",
) as HTMLLinkElement | null;

function _isLightPath(pathname: string) {
  return pathname.startsWith("/light") || pathname === "/setup";
}

function _setSection(isLight: boolean) {
  const pubMedia = isLight ? "not all" : "all";
  const lgtMedia = isLight ? "all" : "not all";
  if (_cssPublic && _cssPublic.media !== pubMedia) _cssPublic.media = pubMedia;
  if (_cssLight && _cssLight.media !== lgtMedia) _cssLight.media = lgtMedia;
  document.documentElement.dataset.section = isLight ? "light" : "public";
  // A public post page puts the immersive classes on <body>, and only a public
  // page removes them. viewer.css is active in both sections, and its
  // `.immersive-layout` rule locks the document scroll. Each public page sets
  // these classes again on mount, so the admin can always drop them.
  if (isLight) {
    document.body.classList.remove("immersive-layout", "ui-hidden", "immersive-overlay-sheet");
  }
}

// A link with an href at boot was in the document the server sent, so the
// browser has fetched it (render-blocking on an admin path).
let _lightLoad: Promise<void> | null =
  !_cssLight || _cssLight.getAttribute("href") ? Promise.resolve() : null;
let _lightReady = _lightLoad !== null;

// Starts the download of light.css on the first call. The promise resolves on
// load or on error: a failed sheet must not keep the admin page from mounting.
function _loadLightCSS(): Promise<void> {
  if (_lightLoad) return _lightLoad;
  const link = _cssLight!;
  _lightLoad = new Promise<void>((resolve) => {
    const done = () => {
      _lightReady = true;
      resolve();
    };
    link.addEventListener("load", done, { once: true });
    link.addEventListener("error", done, { once: true });
  });
  // Keep the sheet off until the swap, so it does not apply over the public page.
  link.media = "not all";
  link.href = link.dataset.href || "/assets/css/light.css";
  return _lightLoad;
}

let _wantLight = false;
// Resolves when the section of the last _applySection call is applied.
let _sectionSwap: Promise<void> = Promise.resolve();

function _applySection(pathname: string) {
  const isLight = _isLightPath(pathname);
  _wantLight = isLight;
  if (!isLight || _lightReady) {
    _setSection(isLight);
    _sectionSwap = Promise.resolve();
    return;
  }
  _sectionSwap = _loadLightCSS().then(() => {
    // A later navigation back to a public path wins.
    if (_wantLight) _setSection(true);
  });
}

// Route loader wrapper: the page module and the section CSS load in parallel,
// and the page mounts after both are ready.
function _awaitSection(load: Route["load"]): Route["load"] {
  return async () => {
    const [mod] = await Promise.all([load(), _sectionSwap]);
    return mod;
  };
}

// Apply immediately so the initial paint uses the correct bundle.
_applySection(location.pathname);

// ── Theme ─────────────────────────────────────────────────────────────────

function loadTheme(settings: { default_theme?: string } | null | undefined) {
  // The first-run wizard runs before any setting exists, and setup seeds
  // default_theme: dark (api/internal/api/setup.go) — so render it in the theme
  // the install is about to have, instead of filling in a white form and
  // landing in a dark admin. Set on the element only: this is a seeded
  // default, not a choice the owner made. index.html's inline bootstrap does
  // the same thing before first paint.
  if (location.pathname === "/setup") {
    document.documentElement.setAttribute("data-theme", "dark");
    return;
  }
  // The stored visitor choice, else the site default. initTheme() does not
  // write localStorage: only toggleTheme() stores a choice.
  const theme = initTheme(settings?.default_theme);
  document.documentElement.setAttribute("data-theme", theme);
}

onTheme((theme) => {
  document.documentElement.setAttribute("data-theme", theme);
  // Notify components that the theme has changed
  document.dispatchEvent(new CustomEvent("themechange", { detail: { theme } }));
});

// ── Bootstrap ─────────────────────────────────────────────────────────────

/** localStorage key: set while a user is signed in on this browser. */
const SIGNED_IN_KEY = "signed-in";

function _signedInHint(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === "1";
  } catch {
    return false;
  }
}

function _rememberSignedIn(user: unknown) {
  try {
    if (user) localStorage.setItem(SIGNED_IN_KEY, "1");
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch { /* storage blocked */ }
}

async function bootstrap() {
  // 0. Init offline sync plugin if enabled
  const offlineEntry = pluginHost._byId.get("offline-sync");
  if (offlineEntry && offlineEntry.entry) {
    try {
      const mod = await pluginHost.loadEntry(offlineEntry);
      if (mod && mod.mount) await mod.mount();
    } catch { /* ignore */ }
  } else if (!pluginHost.size || pluginHost.isEnabled("offline-sync")) {
    try {
      const mod = await import("./plugins/offline-sync/index.ts");
      if (mod && mod.mount) await mod.mount();
    } catch { /* ignore */ }
  }



  // 1. Public settings. The server puts them in the document
  // (window.__SETTINGS__, assets.go bootstrapScript), so there is no request.
  // Without them (an old cached shell), fetch them, and when that fails too,
  // use the last values that we got.
  let settings = {};
  try {
    settings = normalizeSettings(window.__SETTINGS__ ?? await getPublicSettings());
    localStorage.setItem("settings", JSON.stringify(settings));
  } catch {
    // Offline or server unreachable — use last successfully fetched settings.
    try {
      settings = JSON.parse(localStorage.getItem("settings") || "{}");
    } catch {
      /* ignore */
    }
  }
  setSettings(settings);
  // The shell ships a generic <title>; now that the blog's own name is in the
  // store, show it. Every later navigation goes through the router, which resets
  // the title per route (see the `title` field in the route table below).
  setPageTitle();

  // 2. Apply theme before first render to avoid flash.
  loadTheme(settings);

  // 3. Check auth session (best-effort — treat network errors as unauthenticated).
  // The server says in window.__SESSION__ whether the request had a session
  // cookie. When it had none, the visitor is a guest and /api/auth/me would
  // only answer 401, so skip it. A guest document stays in the browser cache
  // for 60 s, so a visitor who signed in after it was cached still gets
  // `false`; SIGNED_IN_KEY (written below on every user change) catches that
  // case. A missing flag (an old cached shell) means: ask the server.
  let user = null;
  if (window.__SESSION__ !== false || _signedInHint()) {
    try {
      user = await getMe();
    } catch {
      // Offline or server unreachable — proceed as unauthenticated.
    }
  }
  setUser(user);
  _rememberSignedIn(user);
  onUser(_rememberSignedIn);

  // 3.1 Fetch version info (non-blocking). Admin-only: /api/system/version
  // returns 401 for guests, and that 401 would otherwise resolve after the
  // router has registered its api:unauthorized listener and pop the login
  // overlay on the public site. Only the admin sidebar consumes it.
  if (user) {
    getVersion()
      .then((ver) => {
        setAppVersion(ver.current);
      })
      .catch(() => {
        // If it fails, we can try to fall back to the stamped version in index.html if we want,
        // but the API is more reliable for the actual running binary.
      });
  }



  // 4. Mount toast container and initialise the notification log.
  const toastsEl = document.getElementById("toasts");
  if (toastsEl) {
    const toastContainer = new ToastContainer(toastsEl);
    toastContainer.mount();
  }
  initNotificationLog();
  if (user) {
    const notificationLogBtn = new NotificationLogButton();
    notificationLogBtn.mount();
  }

  // 5. Subscribe to route changes to swap CSS bundles before each page mounts.
  onRoute(({ pathname }) => _applySection(pathname));

  // 6. Start the router.
  router.init(routes.map((r) => ({ ...r, load: _awaitSection(r.load) })), {
    mountPoint: document.getElementById("app")!,
    authGuard: () => !!getUser(),
    loginPath: "/light/login",
  });



}

// ── Route table ───────────────────────────────────────────────────────────
//
// All page modules are lazy-loaded via dynamic import() so only the code
// for the current page is parsed on first visit.
//
// public: true  →  accessible without authentication
// (absent)      →  requires authentication (authGuard redirect)

// The tag-viz plugins that may own each public viz route, in the order the
// backend resolves them (registry order). Both slots are single-claim
// (plugins.SlotCardinality on the backend), so at most one member of each list
// is enabled — but the graph and the maps no longer compete with each other.
const TAGS_VIZ_PLUGINS = ["tags-graph"];
const MAP_VIZ_PLUGINS = ["tags-atlas", "tags-map"];

/**
 * Resolve the lazy module for a public viz route. `slot` is single-claim: the
 * single enabled plugin among `candidates` owns the path — that enabled plugin
 * IS the selection (the old `tags_module` setting is gone). Mirrors the backend
 * gate in TagVizAccessible: no enabled viz (or admins-only for a logged-out
 * visitor) sends the visitor home.
 *
 * @param slot - "tags-route" or "map-route"
 * @param candidates - the slot's members in registry order; the
 *   first is the slot's default, used as the fallback before the manifest lands.
 */
async function resolveVizModule(slot: string, candidates: string[]) {
  const settings: Record<string, any> = getSettings() || {};
  const visibility = settings.tags_visibility || "hidden";
  const isAdmin = !!getUser();

  // Active viz = the enabled member of the slot. Before the manifest loads
  // (size 0) fall back to the slot's default so the route still resolves.
  const active =
    pluginHost.size === 0
      ? candidates[0]
      : candidates.find((id) => pluginHost.isEnabled(id)) || "";

  // The atlas is not a tag-data page any more: its `/map` is a redirect to the
  // list layer, which `tags_visibility` does not gate.
  const gated = active !== "tags-atlas" && visibility !== "all" && !isAdmin;
  if (!active || gated) {
    return import("./pages/public/RedirectHome.ts");
  }

  const claimed = await pluginHost.claimRoute(slot, (entries) =>
    entries.find((e) => e.id === active),
  );
  if (claimed) return claimed;

  return import("./pages/public/RedirectHome.ts");
}

/** /tags — the tag-cloud graph, the sole `tags-route` claimant. */
const resolveTagsModule = () => resolveVizModule("tags-route", TAGS_VIZ_PLUGINS);

/** /map — the atlas or the plain map, whichever claims `map-route`. */
const resolveMapModule = () => resolveVizModule("map-route", MAP_VIZ_PLUGINS);

// The route table. `title` is the tab title's page-specific part; the router
// applies it on every mount, so a page with a fixed name needs nothing else.
// Pages whose name is only known after a fetch (a post, a tag, a search query)
// leave it unset and call setPageTitle() themselves once loaded.
const routes: Route[] = [
  // Standalone login page (public — no auth required). Reached via a hard
  // navigation so it loads in its own document, isolated from the guest UI and
  // any third-party markup injected into it.
  {
    path: "/light/login",
    load: () => import("./pages/light/LoginPage.ts"),
    public: true,
    title: "Sign in · Light",
  },

  // First-run setup wizard (public — no auth required)
  {
    path: "/setup",
    load: () => import("./pages/light/SetupPage.ts"),
    public: true,
    title: "Setup",
  },

  // Password reset (public — no auth required)
  {
    path: "/light/pss",
    load: () => import("./pages/light/PasswordResetPage.ts"),
    public: true,
    title: "Password reset · Light",
  },
  {
    path: "/light/pss/:token",
    load: () => import("./pages/light/PasswordResetPage.ts"),
    public: true,
    title: "Password reset · Light",
  },

  // Public blog
  { path: "/", load: () => import("./pages/public/HomePage.ts"), public: true },
  {
    path: "/posts/:slug",
    load: () => import("./pages/public/PostPage.ts"),
    public: true,
  },
  {
    path: "/tags/:slug",
    load: () => import("./pages/public/TagPage.ts"),
    public: true,
  },
  // Two public viz pages, each owned by a single-claim slot and gated by
  // `tags_visibility`: /tags shows the tag-cloud graph, /map shows the atlas or
  // the plain map. Either resolves to RedirectHome when its slot is unclaimed —
  // see resolveVizModule().
  {
    path: "/tags",
    load: () => resolveTagsModule(),
    public: true,
  },
  {
    path: "/map",
    load: () => resolveMapModule(),
    public: true,
  },
  {
    path: "/search",
    load: () => import("./pages/public/SearchPage.ts"),
    public: true,
  },
  {
    path: "/preview/:token",
    load: () => import("./pages/public/PreviewPage.ts"),
    public: true,
  },

  // Admin (Light) — protected
  {
    path: "/light",
    load: () => import("./pages/light/DashboardPage.ts"),
    title: "Light",
  },
  {
    path: "/light/first-post",
    load: () => import("./pages/light/FirstPostPage.ts"),
    title: "Your first post · Light",
  },
  {
    path: "/light/posts",
    load: () => import("./pages/light/PostsListPage.ts"),
    title: "Posts · Light",
  },
  {
    path: "/light/media",
    load: () => import("./pages/light/MediaPage.ts"),
    title: "Media · Light",
  },
  {
    path: "/light/posts/new",
    load: () => import("./pages/light/PostEditPage.ts"),
    title: "New post · Light",
  },
  {
    path: "/light/posts/:id/edit",
    load: () => import("./pages/light/PostEditPage.ts"),
    title: "Edit post · Light",
  },
  {
    path: "/light/tags",
    load: () => import("./pages/light/TagsManagerPage.ts"),
    title: "Tags · Light",
  },
  {
    path: "/light/tags/:slug",
    load: () => import("./pages/light/TagsManagerPage.ts"),
    title: "Tags · Light",
  },

  {
    // Outside /light on purpose: the preview is the public home page.
    path: "/style",
    load: () => import("./pages/light/StylePickerPage.ts"),
    title: "Choose a look",
  },
  {
    path: "/light/themes",
    load: () => import("./pages/light/ThemesPage.ts"),
    title: "Themes · Light",
  },
  {
    path: "/light/plugins",
    load: () => import("./pages/light/PluginsPage.ts"),
    title: "Plugins · Light",
  },
  {
    path: "/light/settings",
    load: () => import("./pages/light/SettingsPage.ts"),
    title: "Settings · Light",
  },
  {
    path: "/light/security",
    load: () => import("./pages/light/SecurityPage.ts"),
    title: "Security · Light",
  },
  {
    path: "/light/system",
    load: () => import("./pages/light/SystemPage.ts"),
    title: "System · Light",
  },
];

/** "/light/comments" → "Comments" — a readable name for a plugin admin page. */
function adminRouteLabel(path: string) {
  const segment = path.split("/").filter(Boolean).pop() || "";
  const words = segment.replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Merge manifest-provided plugin routes into the static table. Each route plugin
// (with a built chunk) contributes its declared paths, loaded from its chunk.
// The single-claim public slots (`tags-route`, `map-route`) are handled by
// resolveVizModule and excluded by pluginHost.routes(). No-op until Phase 4
// ships route-plugin chunks; a plugin route never overrides a core path of the
// same pattern.
for (const entry of pluginHost.routes()) {
  for (const path of entry.routes ?? []) {
    // A plugin's `routes` mixes frontend paths, server API prefixes and
    // server-proxied paths (e.g. the comments plugin's /comments reverse
    // proxy); only /light admin pages belong in the client router — public
    // route plugins go through their slot's claimRoute instead.
    if (!path.startsWith("/light")) continue;
    if (routes.some((r) => r.path === path)) continue;
    routes.push({
      path,
      load: () => pluginHost.loadEntry(entry),
      public: !path.startsWith("/light"),
      // The manifest carries no display name, so the path's last segment is the
      // best available one: /light/comments → "Comments · Light". Without it a
      // plugin page would inherit whatever title the previous page left.
      title: `${adminRouteLabel(path)} · Light`,
    });
  }
}

// ── Run ───────────────────────────────────────────────────────────────────

bootstrap().catch((err) => {
  console.error("[App] Bootstrap failed:", err);
  const app = document.getElementById("app");
  if (app) {
    const p = document.createElement("p");
    p.className = "error-page";
    p.textContent = "Failed to start the application. Please reload the page.";
    app.appendChild(p);
  }
});
