package git

import (
	"strings"
	"testing"
)

func TestRenderBranch(t *testing.T) {
	cases := []struct{ template, key, title, typ, want string }{
		{DefaultBranchTemplate, "ENG-12", "Fix: login (SSO) — ünïcode!", "Bug", "ENG-12-fix-login-sso-n-code"},
		{"{type}/{key}-{title}", "ENG-3", "Add feature", "User Story", "user-story/ENG-3-add-feature"},
		{"{type}/{key}", "ENG-3", "x", "", "ENG-3"},
		{"feature/{key}-{title}", "ENG-4", "...", "", "feature/ENG-4"},
		{"{key}-{title}", "ENG-5", strings.Repeat("long words ", 30), "", ""},
	}
	for _, c := range cases {
		got, err := RenderBranch(c.template, c.key, c.title, c.typ)
		if err != nil {
			t.Fatalf("%q: %v", c.template, err)
		}
		if c.want == "" {
			if len(got) > MaxBranchBytes || !strings.HasPrefix(got, "ENG-5-long-words") || strings.HasSuffix(got, "-") {
				t.Fatalf("long title: %q", got)
			}
			continue
		}
		if got != c.want {
			t.Fatalf("%q: got %q want %q", c.template, got, c.want)
		}
	}
	if _, err := RenderBranch(DefaultBranchTemplate, "eng-1", "x", ""); err == nil {
		t.Fatal("malformed key")
	}
}

func TestBranchTemplateAndName(t *testing.T) {
	for _, bad := range []string{"", "{title}", "{key} x", "{key}~1", "{key}{evil}", "{key}:x", "../{key}", strings.Repeat("a", 99) + "{key}"} {
		if ValidateBranchTemplate(bad) == nil {
			t.Fatalf("template %q accepted", bad)
		}
	}
	for _, good := range []string{"{key}", "{key}-{title}", "{type}/{key}_{title}", "u/me/{key}"} {
		if err := ValidateBranchTemplate(good); err != nil {
			t.Fatalf("template %q: %v", good, err)
		}
	}
	for _, bad := range []string{"-x", "/x", "x/", "x.", "x.lock", "a/.b", "a..b", "a//b", "a@{b", "a b", "HEAD", "a\x00", strings.Repeat("a", 101)} {
		if ValidBranch(bad) == nil {
			t.Fatalf("name %q accepted", bad)
		}
	}
	if ValidBranch("feature/ENG-1_x.y") != nil {
		t.Fatal("valid name refused")
	}
}
