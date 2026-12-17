/**
 * settingsFields — shared rendering & collection for admin settings inputs.
 *
 * Both the global Settings page and the per-plugin settings drawer
 * (PluginSettingsPanel) render the same key/value blog settings, so the per-key
 * markup, the toggle predicate and the FormData → updates collection live here
 * once. Each setting key maps to an input kind by the same heuristics the
 * Settings page has always used (select overrides, numeric keys, toggles,
 * secrets, then plain text).
 */

import { html, raw } from "../../utils/helpers.ts";
import type { RawHtml } from "../../utils/helpers.ts";
import type { Post } from "../../api/posts.ts";
import { DEFAULT_POST_TITLE_FORMAT, formatTitleDate } from "../../utils/formatters.ts";

// Friendlier labels for keys whose snake_case name reads poorly.
export const LABEL_OVERRIDES: Record<string, string> = {
  tags_visibility: "Tags visible to",
  default_post_title_format: "Title for untitled posts",
  show_title_dropdown: "Root-tag dropdown on the site title",
  show_login_link: "Log-in link in the footer for readers",
  atlas_post_limit: "Atlas posts to fetch",
  // Not a second "enable the plugin" switch — the plugin list owns that. This
  // gates cross-posting on publish, so label it for what it does.
  enable_instagram: "Cross-post new photos to Instagram",
  // Cards show a poster frame by default; this trades bandwidth for motion.
  enable_video_hover_autoplay: "Play videos on hover or tap",
  gemini_prompt_title: "Title guidance",
  gemini_prompt_tags: "Tags guidance",
  gemini_prompt_excerpt: "Excerpt guidance",
  remark_simple_view: "Simple view (minimal widget UI)",
  remark_no_footer: "Hide widget footer",
  remark_auth_anon: "Enable anonymous comments",
  remark_auth_email_enable: "Enable email login",
  remark_auth_github_cid: "GitHub Client ID",
  remark_auth_github_csec: "GitHub Client Secret",
  remark_auth_google_cid: "Google Client ID",
  remark_auth_google_csec: "Google Client Secret",
  remark_smtp_host: "SMTP host",
  remark_smtp_port: "SMTP port",
  remark_smtp_username: "SMTP username",
  remark_smtp_password: "SMTP password",
  remark_smtp_tls: "SMTP TLS",
  remark_email_from: "Login email sender address",
  remark_telegram_token: "Telegram Bot Token",
  remark_telegram_chan: "Telegram Channel ID",
  strip_gps_public: "Remove GPS from served originals",
};

export const NUMERIC_KEYS = new Set([
  "posts_per_page",
  "min_tag_posts_to_show",
  "atlas_post_limit",
  "remark_smtp_port",
]);

/** Humanized label for a setting key (snake_case → Title Case), with overrides. */
export function labelFor(key: string) {
  return (
    LABEL_OVERRIDES[key] ||
    key
      .split("_")
      .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ")
  );
}

// Toggle keys whose effective default is ON when the setting was never saved.
// Must mirror the backend read-time defaults (remark_supervisor.go reads the
// remark_* keys with default "true"; the comments embed treats absent
// remark_simple_view / remark_no_footer as true) — otherwise the panel would
// show OFF for an unset key and a no-change save would flip real behavior.
export const DEFAULT_ON_KEYS = new Set([
  "remark_simple_view",
  "remark_no_footer",
  "remark_auth_anon",
  "remark_smtp_tls",
  // The header treats an absent show_title_dropdown as on (SiteCrumb).
  "show_title_dropdown",
  // The footer treats an absent show_login_link as on (PublicFooter).
  "show_login_link",
  // The media route reads an absent strip_gps_public as on (stripGPS).
  "strip_gps_public",
]);

/** Whether a key renders as an on/off checkbox (and so needs explicit collection). */
export function isToggleKey(key: string) {
  return (
    key.includes("enable") ||
    key.includes("show") ||
    key.includes("_anon") ||
    key.includes("_tls") ||
    key === "remark_simple_view" ||
    key === "remark_no_footer" ||
    key === "strip_gps_public"
  );
}

function isNumericKey(key: string) {
  return (
    NUMERIC_KEYS.has(key) ||
    key.includes("per_page") ||
    key.includes("posts_to_show")
  );
}

function isSecretKey(key: string) {
  return (
    key === "gemini_api_key" ||
    key === "remark_telegram_token" ||
    key.includes("secret") ||
    key.includes("csec") ||
    key.includes("password")
  );
}

/** Markup for a single setting input (without its label wrapper). */
/** The fields of a post the page pickers read. */
export type PagePickerPost = Pick<Post, "type" | "slug" | "title">;

function inputHtml(key: string, value: unknown, { posts = [] }: { posts?: PagePickerPost[] }) {
  if (key === "about_post_id" || key === "home_page_post_id") {
    const options = posts
      .filter((p) => p.type === "page")
      .map((p) => {
        const selected = p.slug === value ? " selected" : "";
        return html`<option value="${p.slug}"${selected}>${p.title || p.slug}</option>`;
      });
    const previewLink = value
      ? html`<a href="/posts/${String(value)}" class="settings-preview-link">Preview</a>`
      : "";
    return html`<div class="settings-input-with-preview">
        <select name="${key}" id="${key}" class="form-select">
          <option value="">— None —</option>
          ${options}
        </select>
        ${previewLink}
      </div>`;
  }
  if (key === "logo_url") {
    const v = String(value || "");
    // src= puts the tag's URL policy in play, so the preview no longer paints
    // an admin-typed `javascript:` or `data:` value. The raw `v` goes in, not
    // an escaped copy — safeUrl() escapes, and escaping twice mangles a query.
    const preview = value
      ? html`<img class="settings-logo-preview" src="${v}" alt="Logo preview" decoding="async">`
      : "";
    return html`<div class="settings-logo-field">
        ${preview}
        <input type="text" name="${key}" id="${key}" class="form-input" value="${v}" placeholder="/media/… or https://…">
        <button type="button" class="btn btn-secondary settings-logo-pick">Choose…</button>
      </div>`;
  }
  if (key === "default_theme") {
    return html`
      <select name="${key}" id="${key}" class="form-select">
        <option value="light"${value === "light" ? " selected" : ""}>Light</option>
        <option value="dark"${value === "dark" ? " selected" : ""}>Dark</option>
        <option value="auto"${value === "auto" ? " selected" : ""}>Auto (System)</option>
      </select>`;
  }
  if (key === "immersive_nav_direction") {
    const isFeed = value === "feed";
    return html`
      <select name="${key}" id="${key}" class="form-select">
        <option value="chronological"${!isFeed ? " selected" : ""}>Chronological (◁ older, ▷ newer)</option>
        <option value="feed"${isFeed ? " selected" : ""}>Feed order (◁ newer, ▷ older)</option>
      </select>`;
  }
  if (key === "exif_visibility") {
    const v = value || "hide";
    return html`
      <select name="${key}" id="${key}" class="form-select">
        <option value="hide"${v === "hide" ? " selected" : ""}>Hide</option>
        <option value="admin"${v === "admin" ? " selected" : ""}>Admins only</option>
        <option value="all"${v === "all" ? " selected" : ""}>Everyone</option>
      </select>`;
  }
  if (key === "tags_visibility") {
    const v = value || "hidden";
    return html`
      <select name="${key}" id="${key}" class="form-select">
        <option value="hidden"${v === "hidden" ? " selected" : ""}>Admins only</option>
        <option value="all"${v === "all" ? " selected" : ""}>Everyone</option>
      </select>`;
  }
  if (key === "footer_copyright") {
    const v = String(value || "");
    return html`<textarea name="${key}" id="${key}" class="form-input" rows="2" placeholder="&copy; {{author_name}}, powered by {{engine}}">${v}</textarea>
      <small class="form-hint">Tokens: <code>{{author_name}}</code>, <code>{{engine}}</code>. Links: <code>[text](https://example.com)</code> or <code>[text](/path)</code>. Leave blank for the default.</small>`;
  }
  if (key === "default_post_title_format") {
    const format = String(value || "").trim() || DEFAULT_POST_TITLE_FORMAT;
    return html`<input type="text" name="${key}" id="${key}" class="form-input" value="${String(value)}" placeholder="${DEFAULT_POST_TITLE_FORMAT}">
      <small class="form-hint">A post saved without a title is named after the day it was written. Tokens: <code>YYYY</code> <code>YY</code> <code>MMMM</code> <code>MMM</code> <code>MM</code> <code>DDDD</code> <code>DDD</code> <code>DD</code> <code>HH</code> <code>mm</code> <code>ss</code>. Anything else is literal; use <code>[brackets]</code> for words that contain a token. Today: <strong>${formatTitleDate(format)}</strong></small>`;
  }
  if (key.startsWith("gemini_prompt_")) {
    // ponytail: placeholders mirror media_service.go's built-in defaults.
    const defaults: Record<string, string> = {
      gemini_prompt_title: "a concise, descriptive title",
      gemini_prompt_tags: "relevant keyword tags",
      gemini_prompt_excerpt: "a 1-2 sentence description",
    };
    return html`<textarea name="${key}" id="${key}" class="form-input" rows="2" maxlength="200" placeholder="${defaults[key] || ""}">${String(value)}</textarea>
      <small class="form-hint">Tells the AI what to produce for this field. Leave blank for the default.</small>`;
  }
  if (isNumericKey(key)) {
    return html`<input type="number" name="${key}" id="${key}" class="form-input" value="${String(value)}">`;
  }
  if (isSecretKey(key)) {
    // Secret values are never echoed back by the API; blank means "keep".
    const input = html`<input type="password" name="${key}" id="${key}" class="form-input" value="${String(value)}" autocomplete="new-password" placeholder="Leave blank to keep the current value">`;
    const oauthProvider = ({ remark_auth_github_csec: "github", remark_auth_google_csec: "google" } as Record<string, string>)[key];
    if (oauthProvider) {
      return html`${input}
      <small class="form-hint">Callback URL for the OAuth app: <code>${window.location.origin}/comments/auth/${oauthProvider}/callback</code></small>`;
    }
    return input;
  }
  return html`<input type="text" name="${key}" id="${key}" class="form-input" value="${String(value)}">`;
}

/**
 * Render a list of setting keys into `{ inputs, toggles }` HTML fragments:
 * toggles are checkbox pills grouped together; everything else is a labelled
 * form group. Callers place each group where they want it.
 *
 * Each part is '' when empty rather than empty markup: callers gate a wrapper
 * on each of these, and html`` yields a String object, which is truthy even
 * when blank.
 */
export function renderFields(
  keys: string[],
  settings: Record<string, unknown>,
  ctx: { posts?: PagePickerPost[] } = {},
): { inputs: RawHtml | string; toggles: RawHtml | string } {
  const inputs: RawHtml[] = [];
  const toggles: RawHtml[] = [];

  for (const key of keys) {
    const value = settings[key] ?? (DEFAULT_ON_KEYS.has(key) ? "true" : "");
    const label = labelFor(key);

    if (isToggleKey(key)) {
      const checked =
        value === "true" || value === "1" || value === true || value === 1;
      toggles.push(html`
        <label class="setting-pill">
          <input type="checkbox" name="${key}" id="${key}" class="setting-pill-input" ${checked ? "checked" : ""}>
          <span class="setting-pill-label">${label}</span>
        </label>`);
      continue;
    }

    inputs.push(html`
      <div class="form-group">
        <label class="form-label" for="${key}">${label}</label>
        ${inputHtml(key, value, ctx)}
      </div>`);
  }

  // Every part is html`` output; raw() covers only the join that turns the
  // array back into one string.
  // eslint-disable-next-line point/restricted-syntax
  const join = (parts: RawHtml[]) => (parts.length ? raw(parts.join("")) : "");
  return { inputs: join(inputs), toggles: join(toggles) };
}

/**
 * Collect a settings-update object from a form, restricted to `keys`. Checkbox
 * keys are always emitted ("true"/"false") since unchecked boxes are absent from
 * FormData; other keys are emitted only when present in the form.
 */
export function collectUpdates(form: HTMLFormElement, keys: string[]): Record<string, string> {
  const fd = new FormData(form);
  const updates: Record<string,string> = {};
  for (const key of keys) {
    if (isToggleKey(key)) {
      updates[key] = fd.has(key) ? "true" : "false";
    } else if (fd.has(key)) {
      // FormData.get() is typed string|File; every settings control is a text
      // input or a select, so String() states what the reads below already assume.
      updates[key] = String(fd.get(key));
    }
  }
  return updates;
}
