package richtext

import (
	"encoding/json"
	"testing"

	"schoty/internal/api"
)

func TestMarkdown(t *testing.T) {
	var doc api.RichTextDoc
	raw := `{"type":"doc","schemaVersion":1,"content":[
	 {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"Plan *now*"}]},
	 {"type":"paragraph","content":[{"type":"text","text":"Ask "},{"type":"mention","attrs":{"id":"0193d8a0-0000-7000-8000-000000000001","label":"Ada"}},
	   {"type":"text","text":" about "},{"type":"issueRef","attrs":{"id":"0193d8a0-0000-7000-8000-000000000002","key":"ENG-7"}},
	   {"type":"text","text":" docs","marks":[{"type":"link","attrs":{"href":"https://example.com/a"}},{"type":"bold"}]},
	   {"type":"text","text":" bad","marks":[{"type":"link","attrs":{"href":"javascript:alert(1)"}}]},
	   {"type":"hardBreak"},{"type":"text","text":"x` + "`" + `y","marks":[{"type":"code"}]}]},
	 {"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":true},"content":[{"type":"paragraph","content":[{"type":"text","text":"done"}]}]},
	   {"type":"taskItem","attrs":{"checked":false},"content":[{"type":"paragraph","content":[{"type":"text","text":"todo"}]}]}]},
	 {"type":"orderedList","attrs":{"start":3},"content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"three"}]},
	   {"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"nested"}]}]}]}]}]},
	 {"type":"codeBlock","attrs":{"language":"go"},"content":[{"type":"text","text":"fmt.Println(1)"}]},
	 {"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","text":"quoted"}]}]},
	 {"type":"image","attrs":{"src":"schoty-attachment:0193d8a0-0000-7000-8000-000000000003","alt":"shot"}},
	 {"type":"image","attrs":{"src":"javascript:alert(1)","alt":"x"}}
	]}`
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	want := "## Plan \\*now\\*\n\nAsk @Ada about ENG-7**[ docs](<https://example.com/a>)** bad\\\n``x`y``\n\n- [x] done\n- [ ] todo\n\n3. three\n   - nested\n\n```go\nfmt.Println(1)\n```\n\n> quoted\n\n[image: shot]\n\n[image: x]\n"
	if got := Markdown(doc); got != want {
		t.Fatalf("got\n%q\nwant\n%q", got, want)
	}
}

func TestMarkdownHulyFormats(t *testing.T) {
	var doc api.RichTextDoc
	raw := `{"type":"doc","schemaVersion":1,"content":[
	 {"type":"paragraph","attrs":{"textAlign":"center"},"content":[{"type":"text","text":"H","marks":[{"type":"highlight"}]},
	   {"type":"text","text":"2","marks":[{"type":"subscript"}]},{"type":"text","text":"O*","marks":[{"type":"textStyle","attrs":{"color":"#e5484d"}},{"type":"superscript"}]},
	   {"type":"text","text":" is "},{"type":"inlineMath","attrs":{"latex":"a_1 * <b>\n# c"}},{"type":"inlineMath","attrs":{"latex":"` + "`x`" + `"}},
	   {"type":"inlineMath","attrs":{"latex":""}}]},
	 {"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"item"}]},
	   {"type":"blockMath","attrs":{"latex":"\\frac{a}{b}\n` + "```" + `\n<script>"}}]}]}
	]}`
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	if err := Validate(doc); err != nil {
		t.Fatal(err)
	}
	want := "H2O\\* is $`a_1 * <b> # c`$$`` `x` ``$\n\n- item\n  ````math\n  \\frac{a}{b}\n  ```\n  <script>\n  ````\n"
	if got := Markdown(doc); got != want {
		t.Fatalf("got\n%q\nwant\n%q", got, want)
	}
}

func TestPlainTextRoundTrip(t *testing.T) {
	var doc api.RichTextDoc
	raw := `{"type":"doc","schemaVersion":1,"content":[
	 {"type":"paragraph","content":[{"type":"text","text":"Set my_var_name to [1,2] when a > b, see C:\\temp\\x and 2*3=6 -> ` + "`" + `ok` + "`" + `."},
	   {"type":"hardBreak"},{"type":"text","text":"bold","marks":[{"type":"bold"}]},{"type":"text","text":" and "},{"type":"text","text":"link","marks":[{"type":"link","attrs":{"href":"https://example.com"}}]}]},
	 {"type":"paragraph","content":[{"type":"text","text":"See "},{"type":"text","text":"the ","marks":[{"type":"link","attrs":{"href":"https://example.com/docs"}}]},
	   {"type":"text","text":"docs","marks":[{"type":"bold"},{"type":"link","attrs":{"href":"https://example.com/docs"}}]},{"type":"text","text":" or "},
	   {"type":"text","text":"https://example.com/a","marks":[{"type":"link","attrs":{"href":"https://example.com/a"}}]},{"type":"text","text":" and "},
	   {"type":"text","text":"bad","marks":[{"type":"link","attrs":{"href":"javascript:alert(1)"}}]},{"type":"text","text":" "},
	   {"type":"mention","attrs":{"id":"00000000-0000-0000-0000-000000000001","label":"Ann"}},{"type":"text","text":" "},{"type":"issueRef","attrs":{"key":"DEMO-1"}}]},
	 {"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"one"}]}]},
	   {"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"two"}]}]}]},
	 {"type":"codeBlock","content":[{"type":"text","text":"a_b *c*\nx"}]}
	]}`
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	want := "Set my_var_name to [1,2] when a > b, see C:\\temp\\x and 2*3=6 -> `ok`.\nbold and link (https://example.com)\n\nSee the docs (https://example.com/docs) or https://example.com/a and bad @Ann DEMO-1\n\n- one\n- two\n\na_b *c*\nx"
	got := PlainText(doc)
	if got != want {
		t.Fatalf("plain text = %q, want %q", got, want)
	}
	// Two round trips through the importer's reader are stable.
	for i := 0; i < 2; i++ {
		got = PlainText(FromText(got))
		if i == 0 {
			want = got
		}
		if got != want {
			t.Fatalf("round trip %d = %q, want %q", i, got, want)
		}
	}
	// A hand-written plain text file comes back as it was written.
	hand := "First line\nSecond line\n\nNew paragraph with _under_scores_"
	if got := PlainText(FromText(hand)); got != hand {
		t.Fatalf("hand-written = %q", got)
	}
}
