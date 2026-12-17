import { test, describe } from 'node:test';
import assert from 'node:assert';
import { mirrorAutoDark } from '../../scripts/css-auto-dark.ts';

// Keep these cases equal to api/internal/services/theme_auto_dark_test.go: the
// Go copy of this transform builds theme.css.
describe('mirrorAutoDark', () => {
  test('copies a token block for auto on a dark OS, after the source', () => {
    const src = ':root { --bg: #fff; }\n\n[data-theme="dark"] {\n  --bg: #111;\n}';
    const out = mirrorAutoDark(src);
    assert.ok(out.startsWith(src));
    assert.ok(out.includes('@media (prefers-color-scheme: dark) {\n[data-theme="auto"] {\n  --bg: #111;\n}\n}'));
  });

  test('copies only the dark selectors of a list', () => {
    const out = mirrorAutoDark(`.a, [data-theme='dark'] .b, [data-theme=dark] .c { color: red }`);
    assert.ok(out.includes('[data-theme="auto"] .b, [data-theme="auto"] .c { color: red }'));
    assert.ok(!out.includes('[data-theme="auto"] .a'));
  });

  test('skips :not(dark), strings, comments and keyframes', () => {
    const src = `:root:not([data-theme="dark"]) .moon { display: flex } .x { content: "[data-theme=\\"dark\\"] {" } /* [data-theme="dark"] { */ @keyframes k { from { opacity: 0 } }`;
    assert.equal(mirrorAutoDark(src), src);
  });

  test('works inside @media', () => {
    assert.equal(
      mirrorAutoDark(`@media (max-width: 600px) { [data-theme="dark"] .a { color: red } }`),
      '@media (max-width: 600px) { [data-theme="dark"] .a { color: red }\n@media (prefers-color-scheme: dark) {\n[data-theme="auto"] .a { color: red }\n} }',
    );
  });
});
