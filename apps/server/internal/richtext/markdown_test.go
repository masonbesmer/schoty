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
