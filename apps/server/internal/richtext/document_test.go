package richtext

import (
	"encoding/json"
	"os"
	"testing"

	"schoty/internal/api"
)

func TestSharedRichTextFixtureAndUnsafeLinks(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/api-contract/fixtures/comment.json")
	if err != nil {
		t.Fatal(err)
	}
	var comment api.IssueComment
	if err := json.Unmarshal(raw, &comment); err != nil {
		t.Fatal(err)
	}
	if err := Validate(*comment.Body); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{"javascript:alert(1)", "data:text/html,unsafe", "https://user:secret@example.test", "mailto:user@example.test?subject=x%0d%0ay", "//example.test"} {
		if urlAllowed(raw, false) || urlAllowed(raw, true) {
			t.Errorf("unsafe URL accepted: %s", raw)
		}
	}
}
