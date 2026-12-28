// Comments (Remark42) — embeds the remark42 widget below post content via the
// `post-comments` slot (see PostContent). The widget is served by the remark42
// sidecar through the plugin-gated /comments reverse proxy, so disabling the
// plugin 404s both this chunk and every widget asset.
//
// Embed contract (verified against upstream app/embed.ts): the script reads
// window.remark_config on load and REQUIRES a node with id="remark42" to exist
// beforehand; it exposes window.REMARK42.{createInstance,changeTheme,destroy}
// and fires "REMARK42::ready" on window after the first init.

import CommentsAdminPage from './CommentsAdminPage.ts';
import { getSettings } from '../../store.ts';
import { setScriptSrc } from '../../utils/helpers.ts';
import type { Post } from '../../api/posts.ts';

const SCRIPT_ID = 'remark42-embed-script';

// Admin-tunable embed appearance settings default to ON: absent (never saved)
// must read as true, so only an explicit "false" turns them off.
function boolSetting(v: unknown) {
  return v !== false && v !== 'false';
}

function isDark() {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

// ── Theme color sync ────────────────────────────────────────────────────────
// remark42's widget CSS is driven by custom properties on its iframe's :root
// (channel lists like `--primary-color: 0,170,170`, read as
// `rgb(var(--primary-color))` and flipped by a `.dark` class on that :root).
// The iframe is same-origin (served via /comments), so we inject overrides
// computed from the active site theme's tokens. Values are injected as
// literals, so onTheme re-runs the sync after every theme change.
// Coupled to remark42's variable names (v1.19.0) — re-check on remark42 upgrades.

// [site token, remark42 var] — bare "r,g,b" only: remark42 also reads these as
// `rgb(var(--x), .4)`, so an alpha channel here would make that invalid.
const TRIPLET_VARS = [
  ['--color-primary', '--primary-color'],
  ['--color-primary', '--link-color'],
  ['--color-primary-hover', '--primary-brighter-color'],
  ['--color-primary-hover', '--link-hover-color'],
  ['--text-primary', '--primary-text-color'],
  ['--text-secondary', '--secondary-text-color'],
  ['--text-muted', '--lighter-text-color'],
  ['--bg-primary', '--primary-background-color'],
];
// [site token, remark42 var] — a translucent border token keeps its alpha.
const LINE_VARS = [
  ['--border-primary', '--line-color'],
  ['--border-secondary', '--line-brighter-color'],
];

/** The override rule for the widget's iframe, from the active theme's tokens. */
export function themeCss() {
  // Probe element: getComputedStyle resolves any token to canonical rgb().
  const probe = document.createElement('div');
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const channels = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color.match(/[\d.]+/g) || [];
  };
  const rules = [];
  for (const [token, remarkVar] of TRIPLET_VARS) {
    const c = channels(token);
    if (c.length) rules.push(`${remarkVar}:${c.slice(0, 3).join(',')}`);
  }
  for (const [token, remarkVar] of LINE_VARS) {
    const c = channels(token);
    if (c.length) rules.push(`${remarkVar}:${c.join(',')}`);
  }
  probe.remove();
  return `:root, :root.dark{${rules.join(';')}}`;
}

function syncColors(root: HTMLElement) {
  const iframe = root.querySelector('iframe');
  const doc = iframe && iframe.contentDocument;
  if (!doc || !doc.head) return false;
  let style = doc.getElementById('point-theme-sync');
  if (!style) {
    style = doc.createElement('style');
    style.id = 'point-theme-sync';
    doc.head.appendChild(style);
    // An iframe reload wipes injected nodes — re-inject when it happens.
    iframe.addEventListener('load', () => setTimeout(() => syncColors(root), 0));
  }
  style.textContent = themeCss();
  return true;
}

// The iframe appears asynchronously after createInstance; retry briefly.
function scheduleColorSync(root: HTMLElement, attempt = 0) {
  if (syncColors(root) || attempt > 20) return;
  setTimeout(() => scheduleColorSync(root, attempt + 1), 150);
}

export function mount(el: HTMLElement, ctx: { post?: Post; url?: string }) {
  if (!el) return null;
  const post = ctx?.post;

  const root = document.createElement('div');
  root.id = 'remark42';
  el.appendChild(root);

  const settings = getSettings() || {};
  const config: RemarkConfig = {
    host: `${window.location.origin}/comments`,
    site_id: 'remark',
    simple_view: boolSetting(settings.remark_simple_view),
    no_footer: boolSetting(settings.remark_no_footer),
    // Thread key + link target in notification emails / moderation. Keyed by
    // id, not slug, so renaming a slug keeps the thread; GetPostBySlug resolves
    // numeric /posts/<id> permalinks so those links render the post.
    url: post?.id ? `${window.location.origin}/posts/${post.id}` : undefined,
    page_title: post?.title || undefined,
    theme: isDark() ? 'dark' : 'light',
  };

  window.remark_config = config;

  let onReady = null;
  const createInstance = () => {
    try {
      window.REMARK42?.createInstance(config);
    } catch (err) {
      console.error('[comments] remark42 init failed:', err);
    }
  };

  if (window.REMARK42?.createInstance) {
    // Embed already loaded (SPA navigation) — re-init for this post.
    createInstance();
    scheduleColorSync(root);
  } else if (document.getElementById(SCRIPT_ID)) {
    // Script injected but still loading (fast post→post nav before first init).
    onReady = () => {
      createInstance();
      scheduleColorSync(root);
    };
    window.addEventListener('REMARK42::ready', onReady, { once: true });
  } else {
    // First mount: the embed script auto-creates the instance on load.
    const s = document.createElement('script');
    s.id = SCRIPT_ID;
    s.type = 'module';
    setScriptSrc(s, '/comments/web/embed.mjs');
    document.head.appendChild(s);
    onReady = () => scheduleColorSync(root);
    window.addEventListener('REMARK42::ready', onReady, { once: true });
  }

  // Follow the site theme toggle (app.ts dispatches `themechange`) and, for
  // the "auto" theme, OS-level scheme flips (which don't fire `themechange`).
  const onTheme = () => {
    window.REMARK42?.changeTheme?.(isDark() ? 'dark' : 'light');
    syncColors(root);
  };
  document.addEventListener('themechange', onTheme);
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  mql.addEventListener('change', onTheme);

  return {
    unmount() {
      document.removeEventListener('themechange', onTheme);
      mql.removeEventListener('change', onTheme);
      if (onReady) window.removeEventListener('REMARK42::ready', onReady);
      // Global destroy tears down the current (only) instance's iframe and
      // window/document listeners; absent when the embed never initialised.
      try { window.REMARK42?.destroy?.(); } catch { /* ignore */ }
      root.remove();
    },
  };
}

// Route module for the /light/comments moderation page (nav-menu pattern:
// one chunk = public slot mount + admin page default export).
export default CommentsAdminPage;
