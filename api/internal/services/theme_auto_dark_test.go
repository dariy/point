package services

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestMirrorAutoDark_TokenBlock(t *testing.T) {
	in := ":root { --bg: #fff; }\n\n[data-theme=\"dark\"] {\n  --bg: #111;\n}\n"
	out := mirrorAutoDark(in)
	assert.True(t, strings.HasPrefix(out, in[:len(in)-1]), "source rules stay first and unchanged")
	assert.Contains(t, out, "@media (prefers-color-scheme: dark) {\n[data-theme=\"auto\"] {\n  --bg: #111;\n}\n}")
	assert.Equal(t, 1, strings.Count(out, "prefers-color-scheme"))
}

func TestMirrorAutoDark_Selectors(t *testing.T) {
	out := mirrorAutoDark(`.a, [data-theme='dark'] .b, [data-theme=dark] .c { color: red }`)
	assert.Contains(t, out, `[data-theme="auto"] .b, [data-theme="auto"] .c { color: red }`)
	assert.NotContains(t, out, `[data-theme="auto"] .a`)
}

func TestMirrorAutoDark_SkipsNotDarkAndOtherRules(t *testing.T) {
	in := `:root:not([data-theme="dark"]) .moon { display: flex } .x { content: "[data-theme=\"dark\"] {" } /* [data-theme="dark"] { */ @keyframes k { from { opacity: 0 } }`
	assert.Equal(t, in, mirrorAutoDark(in))
}

func TestMirrorAutoDark_InsideMedia(t *testing.T) {
	out := mirrorAutoDark(`@media (max-width: 600px) { [data-theme="dark"] .a { color: red } }`)
	assert.Equal(t, "@media (max-width: 600px) { [data-theme=\"dark\"] .a { color: red }\n@media (prefers-color-scheme: dark) {\n[data-theme=\"auto\"] .a { color: red }\n} }", out)
}

func TestMirrorAutoDark_Unclosed(t *testing.T) {
	assert.NotPanics(t, func() { mirrorAutoDark(`[data-theme="dark"] { color: red`) })
	assert.NotPanics(t, func() { mirrorAutoDark(`@media x { [data-theme="dark"] { color: red`) })
}
