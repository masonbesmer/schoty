package tenancy

import "testing"

// mdText escapes what Markdown would interpret; ">" only where it would start a block quote (QA A17-8).
func TestMDText(t *testing.T) {
	for in, want := range map[string]string{
		"Upgrade 2.1 -> 2.2":      "Upgrade 2.1 -> 2.2",
		"> quoted":                `\> quoted`,
		"<b>x</b> *y* _z_ [l](u)": `\<b>x\</b> \*y\* \_z\_ \[l\](u)`,
		"a\nb # c | d `e` \\":     "a b \\# c \\| d \\`e\\` \\\\",
	} {
		if got := mdText(in); got != want {
			t.Errorf("mdText(%q) = %q, want %q", in, got, want)
		}
	}
}
