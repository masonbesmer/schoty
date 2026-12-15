package richtext

import (
	"encoding/json"
	"errors"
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

func TestHiddenAndRestore(t *testing.T) {
	const a, b, m = "0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11", "31f95ee0-7503-4393-9e4a-0ab4d6d4ada8", "5d2b1c3e-0f4a-4b6c-8d7e-9a0b1c2d3e4f"
	parse := func(raw string) api.RichTextDoc {
		var doc api.RichTextDoc
		if err := json.Unmarshal([]byte(`{"type":"doc","schemaVersion":1,"content":`+raw+`}`), &doc); err != nil {
			t.Fatal(err)
		}
		return doc
	}
	stored := parse(`[{"type":"paragraph","content":[{"type":"text","text":"Unavailable reference typed"},
		{"type":"mention","attrs":{"id":"` + m + `"}},{"type":"issueRef","attrs":{"id":"` + a + `","key":"HID-1"}}]},
		{"type":"paragraph","content":[{"type":"issueRef","attrs":{"id":"` + b + `","key":"HID-2"}}]}]`)
	hidden, err := Hidden(stored, func(Reference) (bool, error) { return false, nil })
	if err != nil || len(hidden) != 4 || hidden[0] != nil || hidden[1] != nil || hidden[2] == nil || hidden[3] == nil {
		t.Fatalf("hidden %v %v", hidden, err)
	}
	restored := func(raw string) string {
		doc := parse(raw)
		Restore(&doc, hidden)
		if err := Validate(doc); err != nil {
			t.Fatal(err)
		}
		out, _ := json.Marshal(doc.Content)
		return string(out)
	}
	refA := `{"attrs":{"id":"` + a + `","key":"HID-1"},"type":"issueRef"}`
	refB := `{"attrs":{"id":"` + b + `","key":"HID-2"},"type":"issueRef"}`
	// The editor merged the placeholders into the surrounding text; each goes back in place.
	got := restored(`[{"type":"paragraph","content":[{"type":"text","text":"Unavailable reference typed Unavailable referenceUnavailable reference!"}]},
		{"type":"paragraph","content":[{"type":"text","text":"Unavailable reference","marks":[{"type":"bold"}]}]}]`)
	if want := `[{"content":[{"text":"Unavailable reference typed Unavailable reference","type":"text"},` + refA + `,{"text":"!","type":"text"}],"type":"paragraph"},{"content":[` + refB + `],"type":"paragraph"}]`; got != want {
		t.Fatalf("in place\n got %s\nwant %s", got, want)
	}
	// Placeholders deleted or moved into code are appended at the end.
	got = restored(`[{"type":"codeBlock","content":[{"type":"text","text":"Unavailable reference Unavailable reference Unavailable reference"}]}]`)
	if want := `[{"content":[{"text":"Unavailable reference Unavailable reference Unavailable reference","type":"text"}],"type":"codeBlock"},{"content":[` + refA + `,` + refB + `],"type":"paragraph"}]`; got != want {
		t.Fatalf("appended\n got %s\nwant %s", got, want)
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

func TestRestoreInBlocksAndMarks(t *testing.T) {
	ids := []string{"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11", "31f95ee0-7503-4393-9e4a-0ab4d6d4ada8", "5d2b1c3e-0f4a-4b6c-8d7e-9a0b1c2d3e4f"}
	ref := func(i int) string { return `{"attrs":{"id":"` + ids[i] + `"},"type":"issueRef"}` }
	parse := func(raw string) api.RichTextDoc {
		var doc api.RichTextDoc
		if err := json.Unmarshal([]byte(`{"type":"doc","schemaVersion":1,"content":`+raw+`}`), &doc); err != nil {
			t.Fatal(err)
		}
		if err := Validate(doc); err != nil {
			t.Fatalf("invalid %s: %v", raw, err)
		}
		return doc
	}
	// Blocks as the canonical JSON writes them, so expectations compare byte for byte.
	heading := func(inline string) string { return `{"attrs":{"level":2},"content":[` + inline + `],"type":"heading"}` }
	list := func(inline string) string {
		return `{"content":[{"content":[{"content":[` + inline + `],"type":"paragraph"}],"type":"listItem"}],"type":"bulletList"}`
	}
	table := func(inline string) string {
		return `{"content":[{"content":[{"content":[{"content":[` + inline + `],"type":"paragraph"}],"type":"tableCell"}],"type":"tableRow"}],"type":"table"}`
	}
	placeholder := `{"text":"Unavailable reference","type":"text"}`
	stored := parse(`[` + heading(ref(0)) + `,` + list(ref(1)) + `,` + table(ref(2)) + `]`)
	hidden, err := Hidden(stored, func(Reference) (bool, error) { return false, nil })
	if err != nil || len(hidden) != 3 {
		t.Fatalf("hidden %v %v", hidden, err)
	}
	restored := func(raw string) string {
		t.Helper()
		doc := parse(raw)
		Restore(&doc, hidden)
		if err := Validate(doc); err != nil {
			t.Fatalf("merged document invalid: %v", err)
		}
		out, _ := json.Marshal(doc.Content)
		return string(out)
	}

	// Placeholders in a heading, a list item (inside a link) and a table cell (inside code):
	// each goes back in place; the text around keeps its marks.
	link := `"marks":[{"attrs":{"href":"https://example.test"},"type":"link"}]`
	linked := `{` + link + `,"text":"see Unavailable reference","type":"text"}`
	coded := `{"marks":[{"type":"code"}],"text":"Unavailable reference","type":"text"}`
	got := restored(`[` + heading(placeholder) + `,` + list(linked) + `,` + table(coded) + `]`)
	if want := `[` + heading(ref(0)) + `,` + list(`{`+link+`,"text":"see ","type":"text"},`+ref(1)) + `,` + table(ref(2)) + `]`; got != want {
		t.Fatalf("in blocks\n got %s\nwant %s", got, want)
	}

	// The phrase typed before the first placeholder takes the first reference; the last
	// placeholder stays text, and every reference is kept.
	typed := `{"content":[{"text":"Unavailable reference typed","type":"text"}],"type":"paragraph"}`
	got = restored(`[` + typed + `,` + heading(placeholder) + `,` + list(placeholder) + `,` + table(placeholder) + `]`)
	if want := `[{"content":[` + ref(0) + `,{"text":" typed","type":"text"}],"type":"paragraph"},` + heading(ref(1)) + `,` + list(ref(2)) + `,` + table(placeholder) + `]`; got != want {
		t.Fatalf("typed phrase\n got %s\nwant %s", got, want)
	}
}

func TestHulyFormats(t *testing.T) {
	check := func(content string) error {
		t.Helper()
		var doc api.RichTextDoc
		if err := json.Unmarshal([]byte(`{"type":"doc","schemaVersion":1,"content":`+content+`}`), &doc); err != nil {
			t.Fatal(err)
		}
		return Validate(doc)
	}
	text := func(marks string) string {
		return `[{"type":"paragraph","content":[{"type":"text","text":"x","marks":[` + marks + `]}]}]`
	}
	twelve := `{"type":"link","attrs":{"href":"https://example.test"}},{"type":"bold"},{"type":"italic"},{"type":"strike"},{"type":"underline"},{"type":"code"},` +
		`{"type":"highlight"},{"type":"textStyle","attrs":{"color":"#A1b2C3"}},{"type":"subscript"},{"type":"superscript"}`
	for _, ok := range []string{
		text(`{"type":"highlight"},{"type":"subscript"},{"type":"superscript"},{"type":"textStyle","attrs":{"color":"#e5484d"}}`),
		text(`{"type":"textStyle","attrs":{"color":"#FFC53D"}}`),
		text(`{"type":"textStyle","attrs":{"color":null}}`),
		text(twelve),
		`[{"type":"paragraph","attrs":{"textAlign":"center"},"content":[{"type":"text","text":"x"}]}]`,
		`[{"type":"paragraph","attrs":{"textAlign":null}}]`,
		`[{"type":"heading","attrs":{"level":2,"textAlign":"right"},"content":[{"type":"text","text":"x"}]}]`,
		`[{"type":"paragraph","content":[{"type":"inlineMath","attrs":{"latex":"\\frac{a}{b}"}},{"type":"inlineMath","attrs":{"latex":""}}]}]`,
		`[{"type":"blockMath","attrs":{"latex":"` + strings.Repeat("ж", 10000) + `"}},{"type":"blockMath","content":[]}]`,
	} {
		if err := check(ok); err != nil {
			t.Errorf("refused %.200s: %v", ok, err)
		}
	}
	for _, bad := range []string{
		text(`{"type":"textStyle","attrs":{"color":"red"}}`),
		text(`{"type":"textStyle","attrs":{"color":"#fff"}}`),
		text(`{"type":"textStyle","attrs":{"color":"javascript:alert(1)"}}`),
		text(`{"type":"textStyle","attrs":{"color":"#ggg000"}}`),
		text(`{"type":"textStyle","attrs":{"color":"#e5484d","fontFamily":"x"}}`),
		text(`{"type":"highlight","attrs":{"color":"#e5484d"}}`),
		text(`{"type":"highlight"},{"type":"highlight"}`),
		text(twelve + `,{"type":"bold"}`),
		`[{"type":"paragraph","attrs":{"textAlign":"justify"}}]`,
		`[{"type":"heading","attrs":{"textAlign":7}}]`,
		`[{"type":"codeBlock","attrs":{"textAlign":"left"}}]`,
		`[{"type":"blockMath","content":[{"type":"text","text":"x"}]}]`,
		`[{"type":"blockMath","text":"x"}]`,
		`[{"type":"blockMath","attrs":{"latex":"a\u0000b"}}]`,
		`[{"type":"blockMath","attrs":{"latex":"` + strings.Repeat("x", 10001) + `"}}]`,
		`[{"type":"blockMath","attrs":{"latex":7}}]`,
		`[{"type":"blockMath","attrs":{"tex":"x"}}]`,
		`[{"type":"blockMath","marks":[{"type":"bold"}]}]`,
		`[{"type":"inlineMath","attrs":{"latex":"x"}}]`,
		`[{"type":"paragraph","content":[{"type":"inlineMath","content":[{"type":"text","text":"x"}]}]}]`,
		`[{"type":"paragraph","content":[{"type":"inlineMath","attrs":{"latex":"a\u0000"}}]}]`,
		`[{"type":"paragraph","content":[{"type":"blockMath"}]}]`,
	} {
		if check(bad) == nil {
			t.Errorf("accepted %.200s", bad)
		}
	}
}

// Every document the editor saves from pasted HTML whose attributes the server refuses (packages/editor
// test/server-rules.test.ts) is valid here, so the editor's rules and Validate cannot drift apart (A05-14).
func TestEditorPasteFixtureIsValid(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/editor/fixtures/pasted.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name string          `json:"name"`
		Doc  api.RichTextDoc `json:"doc"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 10 {
		t.Fatalf("fixture has %d cases", len(cases))
	}
	for _, c := range cases {
		if err := Validate(c.Doc); err != nil {
			t.Errorf("%s: %v", c.Name, err)
		}
	}
}

func TestCanonicalize(t *testing.T) {
	var doc api.RichTextDoc
	if err := json.Unmarshal([]byte(`{"type":"doc","schemaVersion":1,"content":[
		{"type":"paragraph","attrs":{"textAlign":"left"},"content":[{"type":"text","text":"a","marks":[]},{"type":"text","text":"b","marks":[{"type":"link","attrs":{"href":"https://a.example","rel":"noopener noreferrer nofollow","target":null}}]}]},
		{"type":"paragraph","attrs":{"textAlign":"center"},"content":[]},
		{"type":"heading","attrs":{"level":1}},{"type":"heading","attrs":{"level":2}},
		{"type":"orderedList","attrs":{"start":1},"content":[{"type":"listItem","content":[{"type":"paragraph"}]}]},
		{"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":false},"content":[{"type":"paragraph"}]},{"type":"taskItem","attrs":{"checked":true},"content":[{"type":"paragraph"}]}]},
		{"type":"table","content":[{"type":"tableRow","content":[{"type":"tableCell","attrs":{"colspan":1,"rowspan":2,"colwidth":[100]},"content":[{"type":"paragraph","content":[{"type":"mention","attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11","mentionSuggestionChar":"@"}}]}]}]}]}
	]}`), &doc); err != nil {
		t.Fatal(err)
	}
	if err := Validate(doc); err != nil {
		t.Fatal(err)
	}
	Canonicalize(&doc)
	raw, _ := json.Marshal(doc)
	want := `{"content":[` +
		`{"content":[{"text":"a","type":"text"},{"marks":[{"attrs":{"href":"https://a.example"},"type":"link"}],"text":"b","type":"text"}],"type":"paragraph"},` +
		`{"attrs":{"textAlign":"center"},"type":"paragraph"},` +
		`{"type":"heading"},{"attrs":{"level":2},"type":"heading"},` +
		`{"content":[{"content":[{"type":"paragraph"}],"type":"listItem"}],"type":"orderedList"},` +
		`{"content":[{"content":[{"type":"paragraph"}],"type":"taskItem"},{"attrs":{"checked":true},"content":[{"type":"paragraph"}],"type":"taskItem"}],"type":"taskList"},` +
		`{"content":[{"content":[{"attrs":{"colwidth":[100],"rowspan":2},"content":[{"content":[{"attrs":{"id":"0b8f6c9e-3a51-4f7e-9d0c-2f4a1b6e8c11"},"type":"mention"}],"type":"paragraph"}],"type":"tableCell"}],"type":"tableRow"}],"type":"table"}` +
		`],"schemaVersion":1,"type":"doc"}`
	if string(raw) != want {
		t.Fatalf("canonical form\n got %s\nwant %s", raw, want)
	}
	if err := Validate(doc); err != nil {
		t.Fatal(err)
	}
}

// A document over a limit says which, and is still an ErrDocument (A05-22, ADR 0125).
func TestValidateNamesTheLimit(t *testing.T) {
	text := func(value string) api.RichTextNode { return api.RichTextNode{Type: "text", Text: &value} }
	paragraph := func(children ...api.RichTextNode) api.RichTextNode {
		return api.RichTextNode{Type: "paragraph", Content: &children}
	}
	nested := func(levels int) api.RichTextNode {
		node := api.RichTextNode{Type: "bulletList", Content: &[]api.RichTextNode{{Type: "listItem", Content: &[]api.RichTextNode{paragraph(text("deepest"))}}}}
		for range levels - 1 {
			node = api.RichTextNode{Type: "bulletList", Content: &[]api.RichTextNode{{Type: "listItem", Content: &[]api.RichTextNode{paragraph(text("level")), node}}}}
		}
		return node
	}
	many := func(count int) []api.RichTextNode {
		out := make([]api.RichTextNode, count)
		for i := range out {
			out[i] = paragraph(text("p"))
		}
		return out
	}
	doc := func(content ...api.RichTextNode) api.RichTextDoc {
		return api.RichTextDoc{Type: "doc", SchemaVersion: 1, Content: content}
	}
	for _, c := range []struct {
		name string
		doc  api.RichTextDoc
		want error
	}{
		{"a list 20 deep", doc(nested(20)), nil},
		{"a list 35 deep", doc(nested(35)), ErrTooDeep},
		{"5000 paragraphs", doc(many(5000)...), nil},
		{"5001 paragraphs", doc(many(5001)...), ErrTooManyNodes},
		{"over 1 MB", doc(paragraph(text(strings.Repeat("x", 1_000_001)))), ErrTooLarge},
		{"a list without items", doc(api.RichTextNode{Type: "bulletList"}), ErrDocument},
	} {
		err := Validate(c.doc)
		if c.want == nil {
			if err != nil {
				t.Errorf("%s: %v", c.name, err)
			}
			continue
		}
		if !errors.Is(err, c.want) || !errors.Is(err, ErrDocument) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
		if c.want == ErrDocument && (errors.Is(err, ErrTooDeep) || errors.Is(err, ErrTooManyNodes) || errors.Is(err, ErrTooLarge)) {
			t.Errorf("%s: names a limit it is not over: %v", c.name, err)
		}
	}
}
