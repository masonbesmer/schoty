// Package plaintext holds the rule for one-line text people type: issue titles and the names of
// labels, milestones, views and everything else shown on one line (ADR 0172).
package plaintext

import (
	"strings"
	"unicode"
)

// Problem says why s cannot be a title or name, or is empty when it can. It refuses line breaks,
// control characters, and the characters that reorder the text around them (bidirectional embeddings,
// overrides and isolates), and text with nothing to see. Everything ordinary text needs stays:
// right-to-left scripts and their marks, joiners in emoji and Indic text, combining marks, tabs.
func Problem(s string) string {
	switch {
	case strings.ContainsFunc(s, lineBreak):
		return "Keep it on one line."
	case strings.ContainsFunc(s, control):
		return "It has a control character, which cannot be shown. Type it again, or paste it as plain text."
	case strings.ContainsFunc(s, reorders):
		return "It has a hidden character that changes the direction of the text. Type it again, or paste it as plain text."
	case !Visible(s):
		return "Use at least one visible character."
	}
	return ""
}

// Clean makes text from a file or another system pass Problem, except for having nothing to see:
// line breaks become spaces, and control and reordering characters are dropped.
func Clean(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		switch {
		case lineBreak(r):
			return ' '
		case control(r), reorders(r):
			return -1
		}
		return r
	}, s))
}

// Visible reports whether s has a character that shows something.
func Visible(s string) bool {
	for _, r := range s {
		if !unicode.IsSpace(r) && !unicode.In(r, unicode.Cc, unicode.Cf, unicode.Other_Default_Ignorable_Code_Point, unicode.Variation_Selector) && r != '⠀' {
			return true
		}
	}
	return false
}

// lineBreak matches what ends a line, Unicode's NEL, line and paragraph separators included.
func lineBreak(r rune) bool {
	return r >= '\n' && r <= '\r' || r == '\u0085' || r == ' ' || r == ' '
}

func control(r rune) bool { return unicode.IsControl(r) && r != '\t' && !lineBreak(r) }

func reorders(r rune) bool { return r >= '‪' && r <= '‮' || r >= '⁦' && r <= '⁩' }
