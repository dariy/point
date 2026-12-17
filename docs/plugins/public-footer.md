# Public Footer (`public-footer`)

**Type:** slot · **Slot:** `footer` · **Default:** enabled

Renders the public site's footer. A thin wrapper around the shared `PublicFooter`
component; disabling the plugin removes the footer from every public page.

## The action buttons

The right end of the footer holds these buttons, from left to right:

| Button | Who sees it | Where |
|---|---|---|
| More Actions (sliders icon) | Everyone | Always in sight. Opens the drawer. |
| RSS feed (`/feed.xml`) | Everyone, when the `rss` plugin is on | Always in sight, next to the theme toggle |
| Theme toggle | Everyone | Always in sight |

The drawer opens to the left of the sliders button. It holds:

- the card-size slider (grid pages only),
- revelio (signed-in owner only),
- the admin panel link and log out (signed in), or the log-in link (signed out).

The log-in link has a setting: `show_login_link` (Plugins → Public Footer → Settings). It is on when
it was never saved. When it is off, a signed-out reader sees no log-in link. The owner goes to
`/light` directly. The signed-in items (admin panel, log out) do not change.

On the narrow atlas line (`.is-narrow`, set by `PublicFooter._fitLine`), the paginator shows
`← 1/57 →` in place of its page numbers, and the drawer folds into a popover above the sliders
button. RSS and the theme toggle stay in the line, next to the sliders
button, the same as on the wide line. If the narrow line still does not fit (a phone in portrait
with the paginator in the line), `_fitLine` moves RSS into the drawer, so it shows in the popover.
The theme toggle never leaves the line.

## The copyright line

`footer_copyright` (Settings) is a template. Blank falls back to
`© {{author_name}}, powered by {{engine}}`.

| Form | Renders as |
|---|---|
| `{{author_name}}` | The author, linked to the About post (or `/light` when none is set) |
| `{{engine}}` | A link to the Point repository |
| `[text](https://example.com)` | An external link — new tab, `rel="noopener noreferrer"` |
| `[text](/path)` | A same-site link, same tab |

Everything else is literal text and is escaped, so raw HTML in the field shows
as visible markup rather than becoming an element. An href that is neither
http(s) nor a site-relative path — `javascript:`, `data:`, protocol-relative
`//host` — is not linked; the line renders as the `[text](url)` the admin typed.
`frontend/test/publicFooter.test.ts` covers each of those.
