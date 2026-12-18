package richtext

import (
	"encoding/json"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"

	"schoty/internal/api"
)

// flagship holds every kind of content an agent reads and writes back (QA A11-1).
const flagship = `{"type":"doc","schemaVersion":1,"content":[
 {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"Plan *now* for file_name.go [x]"}]},
 {"type":"paragraph","content":[{"type":"text","text":"Ask "},{"type":"mention","attrs":{"id":"0193d8a0-0000-7000-8000-000000000001","label":"Ada Lovelace"}},
   {"type":"text","text":" about "},{"type":"issueRef","attrs":{"id":"0193d8a0-0000-7000-8000-000000000002","key":"ENG-7"}},
   {"type":"text","text":" "},{"type":"text","text":"docs","marks":[{"type":"bold"},{"type":"link","attrs":{"href":"https://example.com/a_b"}}]},
   {"type":"text","text":", "},{"type":"text","text":"slanted","marks":[{"type":"italic"}]},{"type":"text","text":" and "},
   {"type":"text","text":"gone","marks":[{"type":"strike"}]},{"type":"text","text":" ~/x $5 a*b_c [lit] #1 <tag> | pipe"},
   {"type":"hardBreak"},{"type":"text","text":"x` + "`" + `y","marks":[{"type":"code"}]},{"type":"text","text":" then "},{"type":"inlineMath","attrs":{"latex":"a_1 * b"}}]},
 {"type":"paragraph","content":[{"type":"text","text":"- not a list"},{"type":"hardBreak"},{"type":"text","text":"1. not ordered"},{"type":"hardBreak"},{"type":"text","text":"==="}]},
 {"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":true},"content":[{"type":"paragraph","content":[{"type":"text","text":"done"}]}]},
   {"type":"taskItem","content":[{"type":"paragraph","content":[{"type":"text","text":"todo"}]}]}]},
 {"type":"orderedList","attrs":{"start":3},"content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"three"}]},
   {"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"nested"}]}]}]}]},
   {"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"four"},{"type":"hardBreak"},{"type":"text","text":"more"}]}]}]},
 {"type":"codeBlock","attrs":{"language":"go"},"content":[{"type":"text","text":"fmt.Println(\"*a*\")\n\n# not a heading"}]},
 {"type":"blockMath","attrs":{"latex":"\\frac{a}{b}"}},
 {"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","text":"quoted"}]},{"type":"paragraph","content":[{"type":"text","text":"again","marks":[{"type":"bold"}]}]}]},
 {"type":"horizontalRule"},
 {"type":"table","content":[
   {"type":"tableRow","content":[{"type":"tableHeader","content":[{"type":"paragraph","content":[{"type":"text","text":"Name"}]}]},{"type":"tableHeader","content":[{"type":"paragraph","content":[{"type":"text","text":"Value"}]}]}]},
   {"type":"tableRow","content":[{"type":"tableCell","content":[{"type":"paragraph","content":[{"type":"text","text":"a|b"}]}]},{"type":"tableCell","content":[{"type":"paragraph"}]}]}]},
 {"type":"image","attrs":{"src":"schoty-attachment:0193d8a0-0000-7000-8000-000000000003","alt":"shot"}}
]}`

func parseDoc(t *testing.T, raw string) api.RichTextDoc {
	t.Helper()
	var doc api.RichTextDoc
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

// normalized is a document as JSON with marks in name order (their order means nothing) and
// canonical attributes.
func normalized(t *testing.T, doc api.RichTextDoc) string {
	t.Helper()
	Canonicalize(&doc)
	var walk func(nodes []api.RichTextNode)
	walk = func(nodes []api.RichTextNode) {
		for i := range nodes {
			if nodes[i].Marks != nil {
				sort.Slice(*nodes[i].Marks, func(a, b int) bool { return (*nodes[i].Marks)[a].Type < (*nodes[i].Marks)[b].Type })
			}
			if nodes[i].Content != nil {
				walk(*nodes[i].Content)
			}
		}
	}
	walk(doc.Content)
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestFromMarkdownRoundTrip(t *testing.T) {
	doc := parseDoc(t, flagship)
	if err := Validate(doc); err != nil {
		t.Fatal(err)
	}
	md := MarkdownRefs(doc)
	back := FromMarkdown(md)
	if err := Validate(back); err != nil {
		t.Fatalf("%v\n%s", err, md)
	}
	if got, want := normalized(t, back), normalized(t, doc); got != want {
		t.Fatalf("markdown\n%s\ngot\n%s\nwant\n%s", md, got, want)
	}
	// Writing back what was read changes nothing, however often (no escapes pile up).
	for range 3 {
		back = FromMarkdown(MarkdownRefs(back))
	}
	if got := MarkdownRefs(back); got != md {
		t.Fatalf("after three round trips\n%q\nwant\n%q", got, md)
	}
}

func TestFromMarkdownAgentText(t *testing.T) {
	src := "Use **bold** and _x_ in file_name.go [link](http://x.example) 1. item\n# heading\n\n* a\n* b\n\n- [ ] open\n- [X] shut\n\n" +
		"| A | B |\n|---|:-:|\n| `c|d` | e \\| f |\n\n```\nraw *text*\n```\n\nSee [@Ada](mention:0193d8a0-0000-7000-8000-000000000001) on [ENG-7](issue:0193d8a0-0000-7000-8000-000000000002)." +
		" Bad [js](javascript:alert(1)) and ![pic](https://example.com/p.png) inline.\n\n![alone](https://example.com/a.png)\n\nTitle\n---\n"
	doc := FromMarkdown(src)
	if err := Validate(doc); err != nil {
		t.Fatal(err)
	}
	var types []string
	var texts []string
	var walk func(nodes []api.RichTextNode)
	walk = func(nodes []api.RichTextNode) {
		for _, n := range nodes {
			types = append(types, n.Type)
			if n.Text != nil {
				texts = append(texts, *n.Text)
			}
			if n.Content != nil {
				walk(*n.Content)
			}
		}
	}
	walk(doc.Content)
	for _, want := range []string{"heading", "bulletList", "taskList", "table", "tableHeader", "codeBlock", "mention", "issueRef", "image"} {
		if !slices.Contains(types, want) {
			t.Errorf("no %s in %v", want, types)
		}
	}
	for _, want := range []string{"bold", " in file_name.go ", "raw *text*", "c|d", "e | f", "js", "pic", "Title"} {
		if !slices.ContainsFunc(texts, func(s string) bool { return strings.Contains(s, want) }) {
			t.Errorf("no text %q in %q", want, texts)
		}
	}
	first := (*doc.Content[0].Content)
	if len(first) < 2 || first[1].Marks == nil || (*first[1].Marks)[0].Type != "bold" {
		t.Fatalf("bold not parsed: %+v", first)
	}
	if doc.Content[len(doc.Content)-1].Type != "heading" {
		t.Fatalf("setext heading not parsed: %+v", doc.Content[len(doc.Content)-1])
	}
	// The same text read and written back is stable.
	md := MarkdownRefs(doc)
	if again := MarkdownRefs(FromMarkdown(md)); again != md {
		t.Fatalf("not stable\n%q\n%q", md, again)
	}
}

func TestFromMarkdownPlainTextUnchanged(t *testing.T) {
	// Plain text keeps its paragraphs and line breaks, as before (FromText).
	src := "First line\nsecond line\n\nNext paragraph"
	if got, want := FromMarkdown(src), FromText(src); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestFromMarkdownPathological(t *testing.T) {
	for _, src := range []string{
		string(make([]byte, 0)),
		"**********************************************************************" + "a",
		"[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[(",
		"> > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > > x",
		"- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - x",
		"`````", "$`", "|", "|-|", "1.", "-", "#", "![", "[a](", "<https://x", "\\",
	} {
		doc := FromMarkdown(src)
		if doc.Content == nil {
			t.Fatalf("%q: nil content", src)
		}
	}
	long := make([]byte, 200000)
	for i := range long {
		long[i] = "*_[`~"[i%5]
	}
	FromMarkdown(string(long))
}
