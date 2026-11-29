package main

import (
	"strings"
	"testing"
)

func TestPageKeepsCustomSchemeCallbackAndEscapesState(t *testing.T) {
	var b strings.Builder
	err := page.Execute(&b, map[string]string{"RedirectURI": "atlas://auth/callback", "State": `"><script>x</script>`})
	if err != nil {
		t.Fatal(err)
	}
	out := b.String()
	if !strings.Contains(out, `data-callback="atlas://auth/callback"`) {
		t.Fatalf("callback mangled: %s", out)
	}
	if strings.Contains(out, "<script>x") {
		t.Fatal("state not escaped")
	}
}
