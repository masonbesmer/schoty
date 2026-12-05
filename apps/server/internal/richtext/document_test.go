package richtext

import (
	"encoding/json"
	"os"
	"strings"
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

func TestStripReadOnly(t *testing.T) {
	var doc api.RichTextDoc
	_ = json.Unmarshal([]byte(`{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[
		{"type":"issueRef","attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11","key":"ENG-1","title":"Forged","statusName":"x","statusCategory":"done"}},
		{"type":"mention","attrs":{"id":"31f95ee0-7503-4393-9e4a-0ab4d6d4ada8","label":"Sam"}}]}]}`), &doc)
	if err := StripReadOnly(&doc); err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(doc.Content[0].Content)
	if want := `[{"attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11","key":"ENG-1"},"type":"issueRef"},{"attrs":{"id":"31f95ee0-7503-4393-9e4a-0ab4d6d4ada8","label":"Sam"},"type":"mention"}]`; string(out) != want {
		t.Fatalf("stripped = %s", out)
	}
}

func TestRewriteIssueRefAttributes(t *testing.T) {
	raw := `{"type":"doc","schemaVersion":1,"content":[{"type":"paragraph","content":[
		{"type":"issueRef","attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11","key":"OLD-1","title":"Forged","statusName":"Done","statusCategory":"done"}},
		{"type":"issueRef","attrs":{"id":"31f95ee0-7503-4393-9e4a-0ab4d6d4ada8","key":"HID-1","title":"Secret"}}]}]}`
	var doc api.RichTextDoc
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	if err := Validate(doc); err != nil {
		t.Fatalf("read-only attributes must be accepted: %v", err)
	}
	// Written: only the key is set, the client's read-only attributes are dropped.
	err := Rewrite(&doc, func(ref Reference) (map[string]any, bool, error) {
		return map[string]any{"key": "ENG-12"}, true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(doc.Content[0].Content)
	if want := `[{"attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11","key":"ENG-12"},"type":"issueRef"},{"attrs":{"id":"31f95ee0-7503-4393-9e4a-0ab4d6d4ada8","key":"ENG-12"},"type":"issueRef"}]`; string(out) != want {
		t.Fatalf("written = %s", out)
	}
	// Read: visible references gain attributes, others become the neutral text.
	err = Rewrite(&doc, func(ref Reference) (map[string]any, bool, error) {
		return map[string]any{"key": "ENG-12", "title": "Board", "statusName": "To do", "statusCategory": "todo"}, ref.ID.String() == "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11", nil
	})
	if err != nil {
		t.Fatal(err)
	}
	out, _ = json.Marshal(doc.Content[0].Content)
	if want := `[{"attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11","key":"ENG-12","statusCategory":"todo","statusName":"To do","title":"Board"},"type":"issueRef"},{"text":"Unavailable reference","type":"text"}]`; string(out) != want {
		t.Fatalf("read = %s", out)
	}
	// Read-only values are dropped, so any string without NUL passes, however long in bytes.
	long := map[string]any{"id": "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11", "title": strings.Repeat("ж", 500), "statusName": strings.Repeat("ж", 300)}
	if !validAttrs("issueRef", &long) {
		t.Error("refused a 500-character Cyrillic title")
	}
	for _, bad := range []string{`{"title":7}`, `{"statusName":"a\u0000b"}`, `{"statusCategory":null,"title":["x"]}`} {
		var attrs map[string]any
		_ = json.Unmarshal([]byte(bad), &attrs)
		attrs["id"] = "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11"
		if validAttrs("issueRef", &attrs) {
			t.Errorf("accepted %s", bad)
		}
	}
}
