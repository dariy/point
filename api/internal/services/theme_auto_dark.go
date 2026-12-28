package services

import (
	"regexp"
	"strings"
)

// The theme `auto` follows the OS color scheme. Themes write their dark rules
// once, for [data-theme="dark"]. mirrorAutoDark puts a copy of each such rule
// right after it, inside @media (prefers-color-scheme: dark), with the selector
// changed to [data-theme="auto"]. The copy sits next to the source rule, so the
// cascade order does not change.
//
// A selector that has the dark attribute inside :not(...) is not copied: the
// copy would mean "not auto", not "not dark".
//
// scripts/css-auto-dark.ts does the same thing for the static CSS bundles.
// Keep the two in step.

var (
	darkAttrRe    = regexp.MustCompile(`\[data-theme=(?:"dark"|'dark'|dark)\]`)
	notDarkRe     = regexp.MustCompile(`:not\([^)]*\[data-theme=(?:"dark"|'dark'|dark)\][^)]*\)`)
	groupAtRuleRe = regexp.MustCompile(`(?i)^@(media|supports|layer|container|document)\b`)
)

const (
	autoAttr     = `[data-theme="auto"]`
	darkOSMediaQ = `@media (prefers-color-scheme: dark)`
)

// skipOpaque returns the index after the comment or string that starts at i,
// or i when none starts there.
func skipOpaque(css string, i int) int {
	if strings.HasPrefix(css[i:], "/*") {
		end := strings.Index(css[i+2:], "*/")
		if end < 0 {
			return len(css)
		}
		return i + 2 + end + 2
	}
	q := css[i]
	if q == '"' || q == '\'' {
		j := i + 1
		for j < len(css) && css[j] != q {
			if css[j] == '\\' {
				j += 2
			} else {
				j++
			}
		}
		return min(j+1, len(css))
	}
	return i
}

// cssBlockEnd returns the index of the '}' that closes the block whose '{' is
// at open.
func cssBlockEnd(css string, open int) int {
	depth := 0
	for i := open; i < len(css); {
		if k := skipOpaque(css, i); k != i {
			i = k
			continue
		}
		switch css[i] {
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i
			}
		}
		i++
	}
	return len(css)
}

// autoSelectors returns the auto selector list for a rule prelude, or "" when
// no selector in it is a dark selector.
func autoSelectors(prelude string) string {
	var parts []string
	depth, start := 0, 0
	for i := 0; i <= len(prelude); i++ {
		if i < len(prelude) {
			switch prelude[i] {
			case '(':
				depth++
				continue
			case ')':
				depth--
				continue
			case ',':
				if depth != 0 {
					continue
				}
			default:
				continue
			}
		}
		sel := strings.TrimSpace(prelude[start:i])
		start = i + 1
		if sel != "" && darkAttrRe.MatchString(sel) && !notDarkRe.MatchString(sel) {
			parts = append(parts, darkAttrRe.ReplaceAllLiteralString(sel, autoAttr))
		}
	}
	return strings.Join(parts, ", ")
}

func mirrorAutoDark(css string) string {
	var out strings.Builder
	i, preludeStart := 0, 0
	for i < len(css) {
		if k := skipOpaque(css, i); k != i {
			i = k
			continue
		}
		c := css[i]
		if c == ';' || c == '}' {
			i++
			out.WriteString(css[preludeStart:i])
			preludeStart = i
			continue
		}
		if c != '{' {
			i++
			continue
		}
		end := cssBlockEnd(css, i)
		prelude := css[preludeStart:i]
		head := strings.TrimSpace(cssCommentRe.ReplaceAllString(prelude, ""))
		closeAt := min(end+1, len(css))
		if groupAtRuleRe.MatchString(head) {
			out.WriteString(prelude)
			out.WriteByte('{')
			out.WriteString(mirrorAutoDark(css[i+1 : end]))
			if end < len(css) {
				out.WriteByte('}')
			}
		} else {
			out.WriteString(css[preludeStart:closeAt])
			if !strings.HasPrefix(head, "@") {
				if auto := autoSelectors(head); auto != "" {
					out.WriteString("\n" + darkOSMediaQ + " {\n" + auto + " " + css[i:closeAt] + "\n}")
				}
			}
		}
		i = end + 1
		preludeStart = min(i, len(css))
	}
	if preludeStart < len(css) {
		out.WriteString(css[preludeStart:])
	}
	return out.String()
}
