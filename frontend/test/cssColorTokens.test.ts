/**
 * Every colour in the CSS sources comes from a variable. A literal such as
 * `color: white` on `var(--color-primary)` is unreadable in a theme whose
 * brand colour is near-white. A custom property may hold a literal: that is
 * where a colour gets its name.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIRS = ["css/common", "css/light", "css/public", "src/plugins", "themes"];
// css/common/theme.css is generated.
const GENERATED = "css/common/theme.css";

const FILES = SOURCE_DIRS.flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".css"))
    .map((name) => join(dir, name)),
).filter((file) => file !== GENERATED);

const blank = (text: string) => text.replace(/[^\n]/g, " ");
const read = (file: string) =>
  readFileSync(join(ROOT, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/url\([^)]*\)/g, blank);

const DECLARATION = /(?<=[;{]\s*)([a-z-]+)\s*:\s*([^;{}]*)(?=[;}])/g;
const LITERAL =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(|(?<![-\w])(?:white|black|red|green|blue|gr[ae]y|orange|yellow|purple|pink)(?![-\w])/i;

test("no CSS declaration holds a literal colour", () => {
  assert.ok(FILES.length > 40, `only ${FILES.length} CSS files found`);
  const found: string[] = [];
  for (const file of FILES) {
    const css = read(file);
    for (const m of css.matchAll(DECLARATION)) {
      if (m[1].startsWith("--") || !LITERAL.test(m[2])) continue;
      const line = css.slice(0, m.index).split("\n").length;
      found.push(`${file}:${line} ${m[1]}: ${m[2].trim()}`);
    }
  }
  assert.deepEqual(found, []);
});

test("every colour variable in use has a definition", () => {
  const sources = FILES.map((file) => ({ file, css: read(file) }));
  const defined = new Set(sources.flatMap(({ css }) => [...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])));
  const missing = sources.flatMap(({ file, css }) =>
    [...css.matchAll(/var\(\s*(--(?:pt-colors|color|surface|bg|text|accent|syntax|tag-type)-[\w-]+)/g)]
      .filter((m) => !defined.has(m[1]))
      .map((m) => `${file} ${m[1]}`),
  );
  assert.deepEqual([...new Set(missing)], []);
});
