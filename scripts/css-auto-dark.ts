/**
 * Mirror every `[data-theme="dark"]` rule for `[data-theme="auto"]` on a dark OS.
 *
 * The theme `auto` follows the OS color scheme. The CSS writes dark rules once,
 * for `[data-theme="dark"]`. This transform puts a copy of each such rule right
 * after it, inside `@media (prefers-color-scheme: dark)`, with the selector
 * changed to `[data-theme="auto"]`. The copy sits next to the source rule, so
 * the cascade order does not change.
 *
 * A selector that has the dark attribute inside `:not(...)` is not copied: its
 * meaning is "not dark", and the copy would mean "not auto". Write the auto case
 * for such a rule by hand.
 *
 * The Go theme service (api/internal/services/theme_service.go::mirrorAutoDark)
 * does the same thing for the generated theme.css. Keep the two in step.
 *
 * Usage: cat a.css b.css | node scripts/css-auto-dark.ts > out.css
 */

const DARK = /\[data-theme=(["']?)dark\1\]/g;
const NOT_DARK = /:not\([^)]*\[data-theme=(["']?)dark\1\][^)]*\)/;
const AUTO = '[data-theme="auto"]';
const MEDIA = '@media (prefers-color-scheme: dark)';

/** Index after the comment or string that starts at i, or i if none starts there. */
function skipOpaque(css: string, i: number): number {
  if (css.startsWith('/*', i)) {
    const end = css.indexOf('*/', i + 2);
    return end < 0 ? css.length : end + 2;
  }
  const q = css[i];
  if (q === '"' || q === "'") {
    let j = i + 1;
    while (j < css.length && css[j] !== q) j += css[j] === '\\' ? 2 : 1;
    return Math.min(j + 1, css.length);
  }
  return i;
}

/** Index of the `}` that closes the block whose `{` is at open. */
function blockEnd(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; ) {
    const k = skipOpaque(css, i);
    if (k !== i) { i = k; continue; }
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return i;
    i++;
  }
  return css.length;
}

/** Split a selector list on the commas that are not inside parentheses. */
function splitSelectors(prelude: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < prelude.length; i++) {
    const c = prelude[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      out.push(prelude.slice(start, i));
      start = i + 1;
    }
  }
  out.push(prelude.slice(start));
  return out.map(s => s.trim()).filter(Boolean);
}

/** The auto selector list for a rule prelude, or '' when no selector is dark. */
function autoSelectors(prelude: string): string {
  return splitSelectors(prelude)
    .filter(s => { DARK.lastIndex = 0; return DARK.test(s) && !NOT_DARK.test(s); })
    .map(s => s.replace(DARK, AUTO))
    .join(', ');
}

/** Group at-rules whose bodies hold more rules; the transform goes into them. */
const GROUP_AT = /^@(media|supports|layer|container|document)\b/i;

export function mirrorAutoDark(css: string): string {
  let out = '';
  let i = 0;
  let preludeStart = 0;
  while (i < css.length) {
    const k = skipOpaque(css, i);
    if (k !== i) { i = k; continue; }
    const c = css[i];
    if (c === ';' || c === '}') {
      // End of a statement at-rule (`@import ...;`) or a stray close.
      i++;
      out += css.slice(preludeStart, i);
      preludeStart = i;
      continue;
    }
    if (c !== '{') { i++; continue; }
    const end = blockEnd(css, i);
    const prelude = css.slice(preludeStart, i);
    const head = prelude.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (GROUP_AT.test(head)) {
      out += prelude + '{' + mirrorAutoDark(css.slice(i + 1, end)) + '}';
    } else {
      const rule = css.slice(preludeStart, end + 1);
      out += rule;
      const auto = head.startsWith('@') ? '' : autoSelectors(head);
      if (auto) out += `\n${MEDIA} {\n${auto} ${css.slice(i, end + 1)}\n}`;
    }
    i = end + 1;
    preludeStart = i;
  }
  return out + css.slice(preludeStart);
}

if (import.meta.main) {
  process.stdin.setEncoding('utf8');
  let css = '';
  for await (const chunk of process.stdin) css += chunk;
  process.stdout.write(mirrorAutoDark(css));
}
