package plaintext

import "testing"

func TestProblem(t *testing.T) {
	for _, s := range []string{
		"Fix the build", "tab\tstays", "1.0 → 2.0", "C'est déjà vu", "é combining", "Zalgo̡̢",
		"👩‍👩‍👧 family", "❤️", "🏴\U000e0067\U000e0062\U000e0065\U000e006e\U000e0067\U000e007f",
		"שלום עולם", "مرحبا‏ (v2)‎", "می‌خواهم", "क्‍ष", "ภาษา​ไทย", "日本語", "soft­hyphen",
	} {
		if got := Problem(s); got != "" {
			t.Errorf("Problem(%q) = %q, want it accepted", s, got)
		}
		if got := Clean(s); got != s {
			t.Errorf("Clean(%q) = %q, want it unchanged", s, got)
		}
	}
	for s, cleaned := range map[string]string{
		"photo ‮gnp.exe": "photo gnp.exe", "⁦isolate⁩": "isolate", "a‫b‬": "ab",
		"two\nlines": "two lines", "cr\r\nlf": "cr  lf", "nel\u0085x": "nel x", "ls x": "ls x", "vt\vx": "vt x",
		"nul\x00": "nul", "bell\a": "bell", "esc\x1b[31m": "esc[31m", "del\x7f": "del", "c1\u009b": "c1",
		"​​": "​​", "⠀": "⠀", "\ufeff": "\ufeff", "‍️": "‍️", "": "",
	} {
		if Problem(s) == "" {
			t.Errorf("Problem(%q) accepted it", s)
		}
		got := Clean(s)
		if got != cleaned {
			t.Errorf("Clean(%q) = %q, want %q", s, got, cleaned)
		}
		if Visible(s) && Problem(got) != "" {
			t.Errorf("Problem(Clean(%q)) = %q", s, Problem(got))
		}
	}
}
