package richtext

import (
	"fmt"
	"strings"

	"schoty/internal/api"
)

// Markdown renders a document as CommonMark with GitHub task lists and tables (V2-8). It is
// lossy by design: text colors, highlight, sub- and superscript, alignment, image sizes,
// cell spans and unknown nodes (rendered as their text) do not survive. Mentions become @label and issue references their key.
// Text is escaped so content cannot turn into markup. Math keeps its LaTeX verbatim inside
// code: inline as $`latex`$ and block as a ```math fence (the GitHub and GitLab math
// syntaxes), because plain $…$ and $$…$$ leave the LaTeX as live Markdown in renderers
// without math support, and escaping it would change the LaTeX.
func Markdown(doc api.RichTextDoc) string {
	var b strings.Builder
	blocks(&b, doc.Content, "")
	return strings.TrimRight(b.String(), "\n") + "\n"
}

func children(n api.RichTextNode) []api.RichTextNode {
	if n.Content == nil {
		return nil
	}
	return *n.Content
}

func attr(n api.RichTextNode, key string) any {
	if n.Attrs == nil {
		return nil
	}
	return (*n.Attrs)[key]
}

func attrString(n api.RichTextNode, key string) string {
	s, _ := attr(n, key).(string)
	return s
}

var escaper = strings.NewReplacer(`\`, `\\`, "`", "\\`", "*", `\*`, "_", `\_`, "[", `\[`, "]", `\]`, "<", `\<`, ">", `\>`,
	"#", `\#`, "|", `\|`, "!", `\!`)

func blocks(b *strings.Builder, nodes []api.RichTextNode, prefix string) {
	for i, n := range nodes {
		if i > 0 {
			b.WriteString(strings.TrimRight(prefix, " ") + "\n")
		}
		block(b, n, prefix)
	}
}

func block(b *strings.Builder, n api.RichTextNode, prefix string) {
	switch n.Type {
	case "paragraph":
		b.WriteString(prefix + inline(children(n)) + "\n")
	case "heading":
		level := 1
		if l, ok := attr(n, "level").(float64); ok && l >= 1 && l <= 6 {
			level = int(l)
		}
		b.WriteString(prefix + strings.Repeat("#", level) + " " + inline(children(n)) + "\n")
	case "codeBlock":
		var text strings.Builder
		for _, c := range children(n) {
			if c.Text != nil {
				text.WriteString(*c.Text)
			}
		}
		fence := "```"
		for strings.Contains(text.String(), fence) {
			fence += "`"
		}
		lang := strings.Map(func(r rune) rune {
			if r == '`' || r == '\n' || r == ' ' {
				return -1
			}
			return r
		}, attrString(n, "language"))
		b.WriteString(prefix + fence + lang + "\n")
		for _, line := range strings.Split(text.String(), "\n") {
			b.WriteString(prefix + line + "\n")
		}
		b.WriteString(prefix + fence + "\n")
	case "blockMath":
		latex := attrString(n, "latex")
		fence := "```"
		for strings.Contains(latex, fence) {
			fence += "`"
		}
		b.WriteString(prefix + fence + "math\n")
		for _, line := range strings.Split(latex, "\n") {
			b.WriteString(prefix + line + "\n")
		}
		b.WriteString(prefix + fence + "\n")
	case "blockquote":
		blocks(b, children(n), prefix+"> ")
	case "bulletList", "orderedList", "taskList":
		start := 1
		if s, ok := attr(n, "start").(float64); ok && s >= 0 {
			start = int(s)
		}
		for i, item := range children(n) {
			marker := "- "
			switch {
			case n.Type == "orderedList":
				marker = fmt.Sprintf("%d. ", start+i)
			case n.Type == "taskList":
				if checked, _ := attr(item, "checked").(bool); checked {
					marker = "- [x] "
				} else {
					marker = "- [ ] "
				}
			}
			listItem(b, item, prefix, marker)
		}
	case "horizontalRule":
		b.WriteString(prefix + "---\n")
	case "table":
		rows := children(n)
		for i, row := range rows {
			var cells []string
			for _, cell := range children(row) {
				var text []string
				for _, p := range children(cell) {
					text = append(text, inline(children(p)))
				}
				cells = append(cells, strings.Join(text, " "))
			}
			b.WriteString(prefix + "| " + strings.Join(cells, " | ") + " |\n")
			if i == 0 {
				b.WriteString(prefix + "|" + strings.Repeat(" --- |", len(cells)) + "\n")
			}
		}
	default:
		if n.Content != nil {
			blocks(b, children(n), prefix)
		} else {
			b.WriteString(prefix + inline([]api.RichTextNode{n}) + "\n")
		}
	}
}

func listItem(b *strings.Builder, item api.RichTextNode, prefix, marker string) {
	indent := prefix + strings.Repeat(" ", len(marker))
	for j, c := range children(item) {
		if j == 0 && (c.Type == "paragraph" || c.Type == "heading") {
			b.WriteString(prefix + marker + inline(children(c)) + "\n")
			continue
		}
		block(b, c, indent)
	}
	if len(children(item)) == 0 {
		b.WriteString(prefix + strings.TrimRight(marker, " ") + "\n")
	}
}

func inline(nodes []api.RichTextNode) string {
	var b strings.Builder
	for _, n := range nodes {
		switch n.Type {
		case "text":
			if n.Text != nil {
				b.WriteString(marked(*n.Text, n.Marks))
			}
		case "hardBreak":
			b.WriteString("\\\n")
		case "mention":
			label := attrString(n, "label")
			if label == "" {
				label = "someone"
			}
			b.WriteString("@" + escaper.Replace(label))
		case "issueRef":
			b.WriteString(escaper.Replace(attrString(n, "key")))
		case "inlineMath":
			// A line break could end the paragraph or start a block, so it becomes a space
			// (the same thing to LaTeX).
			latex := strings.NewReplacer("\r", " ", "\n", " ").Replace(attrString(n, "latex"))
			if latex == "" {
				continue
			}
			fence := "`"
			for strings.Contains(latex, fence) {
				fence += "`"
			}
			if strings.HasPrefix(latex, "`") || strings.HasSuffix(latex, "`") {
				latex = " " + latex + " "
			}
			b.WriteString("$" + fence + latex + fence + "$")
		case "image":
			src := attrString(n, "src")
			if strings.HasPrefix(src, attachmentPrefix) || !urlAllowed(src, true) {
				// Attachment URLs need a session; the export names the file instead.
				b.WriteString("[image: " + escaper.Replace(attrString(n, "alt")) + "]")
			} else {
				b.WriteString("![" + escaper.Replace(attrString(n, "alt")) + "](<" + strings.ReplaceAll(src, ">", "%3E") + ">)")
			}
		default:
			b.WriteString(inline(children(n)))
		}
	}
	return b.String()
}

func marked(text string, marks *[]api.RichTextMark) string {
	if marks == nil {
		return escaper.Replace(text)
	}
	code := false
	for _, m := range *marks {
		code = code || m.Type == "code"
	}
	out := escaper.Replace(text)
	if code {
		fence := "`"
		for strings.Contains(text, fence) {
			fence += "`"
		}
		out = fence + text + fence
	}
	for _, m := range *marks {
		switch m.Type {
		case "bold":
			out = "**" + out + "**"
		case "italic":
			out = "*" + out + "*"
		case "strike":
			out = "~~" + out + "~~"
		case "link":
			if m.Attrs != nil {
				if href, ok := (*m.Attrs)["href"].(string); ok && urlAllowed(href, false) {
					out = "[" + out + "](<" + strings.ReplaceAll(href, ">", "%3E") + ">)"
				}
			}
		}
	}
	return out
}

// FromText turns plain text or Markdown source into paragraphs with hard breaks; the text
// is kept verbatim.
func FromText(s string) api.RichTextDoc {
	doc := api.RichTextDoc{Type: "doc", SchemaVersion: 1, Content: []api.RichTextNode{}}
	for _, para := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n\n") {
		if strings.TrimSpace(para) == "" {
			continue
		}
		inline := []api.RichTextNode{}
		for i, line := range strings.Split(strings.Trim(para, "\n"), "\n") {
			if i > 0 {
				inline = append(inline, api.RichTextNode{Type: "hardBreak"})
			}
			if line != "" {
				inline = append(inline, api.RichTextNode{Type: "text", Text: &line})
			}
		}
		doc.Content = append(doc.Content, api.RichTextNode{Type: "paragraph", Content: &inline})
	}
	return doc
}
