package tenancy

import (
	"strings"
	"testing"
)

func TestSnippet(t *testing.T) {
	long := strings.Repeat("word ", 60)
	for _, tc := range []struct {
		text                   string
		startsLater, endsEarly bool
		want                   string
	}{
		{"  one\n\ttwo  ", false, false, "one two"},
		{"", false, false, ""},
		{"tail of a sentence, cut mid", true, true, "…of a sentence, cut…"},
		{long, false, false, long[:199] + "…"},
		{strings.Repeat("é", 300), false, false, strings.Repeat("é", 200) + "…"},
	} {
		if got := snippet(tc.text, tc.startsLater, tc.endsEarly); got != tc.want {
			t.Errorf("snippet(%q, %t, %t) = %q, want %q", tc.text, tc.startsLater, tc.endsEarly, got, tc.want)
		}
	}
}
