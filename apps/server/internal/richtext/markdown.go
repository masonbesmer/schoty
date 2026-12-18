package richtext

import (
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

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
	return renderer{}.document(doc)
}

// MarkdownRefs renders a document as Markdown that FromMarkdown reads back into the same
// document (ADR 0140): as Markdown, except that mentions are written [@label](mention:id),
// issue references [KEY-1](issue:id) and attached images ![alt](schoty-attachment:id), so
// they keep what they point to.
func MarkdownRefs(doc api.RichTextDoc) string {
	return renderer{refs: true}.document(doc)
}

// renderer writes Markdown; refs keeps references as links that name their targets.
type renderer struct {
	refs  bool
	table bool // inside a table cell, where | ends the cell
}

func (r renderer) document(doc api.RichTextDoc) string {
	var b strings.Builder
	r.blocks(&b, doc.Content, "")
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
	"#", `\#`, "|", `\|`, "!", `\!`, "~", `\~`)

func (r renderer) blocks(b *strings.Builder, nodes []api.RichTextNode, prefix string) {
	for i, n := range nodes {
		if i > 0 {
			b.WriteString(strings.TrimRight(prefix, " ") + "\n")
		}
		r.block(b, n, prefix)
	}
}

func (r renderer) block(b *strings.Builder, n api.RichTextNode, prefix string) {
	switch n.Type {
	case "paragraph":
		b.WriteString(prefix + lines(r.inline(children(n)), prefix) + "\n")
	case "heading":
		level := 1
		if l, ok := attr(n, "level").(float64); ok && l >= 1 && l <= 6 {
			level = int(l)
		}
		b.WriteString(prefix + strings.Repeat("#", level) + " " + r.inline(children(n)) + "\n")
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
		r.blocks(b, children(n), prefix+"> ")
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
			r.listItem(b, item, prefix, marker)
		}
	case "horizontalRule":
		b.WriteString(prefix + "---\n")
	case "table":
		rows := children(n)
		inCell := r
		inCell.table = true
		for i, row := range rows {
			var cells []string
			for _, cell := range children(row) {
				var text []string
				for _, p := range children(cell) {
					text = append(text, inCell.inline(children(p)))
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
			r.blocks(b, children(n), prefix)
		} else {
			b.WriteString(prefix + r.inline([]api.RichTextNode{n}) + "\n")
		}
	}
}

// escape backslash-escapes the characters of text that would otherwise read as Markdown, and
// only those, so text reads back unchanged without filling with backslashes (ADR 0140): a
// backslash before punctuation, backticks, emphasis characters that could open or close
// emphasis (not a lone * or _ inside a word or between spaces), ~ next to ~, brackets that
// could start a link (all of them in link text), < before a letter, ! or $ that could start an
// image or math, and | in a table. Characters at a node's edge are escaped when in doubt, the
// neighbouring node being unknown here. Line starts are handled by lines.
func (r renderer) escape(text string, link bool) string {
	var b strings.Builder
	at := func(i int) byte {
		if i < 0 || i >= len(text) {
			return 0
		}
		return text[i]
	}
	isSpace := func(c byte) bool { return c == ' ' || c == '\t' || c == '\n' }
	isWord := func(c byte) bool {
		return c >= utf8.RuneSelf || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
	}
	for i := 0; i < len(text); i++ {
		c, prev, next := text[i], at(i-1), at(i+1)
		need := false
		switch c {
		case '\\':
			need = next == 0 || isPunct(next)
		case '`':
			need = true
		case '*', '_':
			inside := isWord(prev) && isWord(next) && (c == '_' || strings.Count(text, "*") == 1)
			between := isSpace(prev) && isSpace(next)
			need = !inside && !between
		case '~':
			need = prev == '~' || next == '~' || prev == 0 || next == 0
		case '[', ']':
			need = link || c == '[' && (strings.Contains(text[i:], "](") || strings.HasSuffix(text, "]"))
		case '<':
			need = next >= 'a' && next <= 'z' || next >= 'A' && next <= 'Z'
		case '!':
			need = next == '[' || next == 0
		case '$':
			need = next == '`' || next == 0
		case '|':
			need = r.table
		}
		if need {
			b.WriteByte('\\')
		}
		b.WriteByte(c)
	}
	return b.String()
}

// lines writes the lines of a paragraph: each after the first gets the block's prefix, and a
// line that would start a list or a setext heading has that marker escaped, so the text reads
// back as text.
func lines(text, prefix string) string {
	parts := strings.Split(text, "\n")
	for i, line := range parts {
		trimmed := strings.TrimLeft(line, " ")
		lead := line[:len(line)-len(trimmed)]
		digits := len(trimmed) - len(strings.TrimLeft(trimmed, "0123456789"))
		switch {
		case trimmed == "":
		case strings.ContainsRune("-+=>#", rune(trimmed[0])):
			line = lead + `\` + trimmed
		case digits > 0 && digits < len(trimmed) && (trimmed[digits] == '.' || trimmed[digits] == ')'):
			line = lead + trimmed[:digits] + `\` + trimmed[digits:]
		}
		if i > 0 {
			line = prefix + line
		}
		parts[i] = line
	}
	return strings.Join(parts, "\n")
}

func (r renderer) listItem(b *strings.Builder, item api.RichTextNode, prefix, marker string) {
	indent := prefix + strings.Repeat(" ", len(marker))
	for j, c := range children(item) {
		if j == 0 && (c.Type == "paragraph" || c.Type == "heading") {
			b.WriteString(prefix + marker + lines(r.inline(children(c)), indent) + "\n")
			continue
		}
		r.block(b, c, indent)
	}
	if len(children(item)) == 0 {
		b.WriteString(prefix + strings.TrimRight(marker, " ") + "\n")
	}
}

func (r renderer) inline(nodes []api.RichTextNode) string {
	var b strings.Builder
	for _, n := range nodes {
		switch n.Type {
		case "text":
			if n.Text != nil {
				b.WriteString(r.marked(*n.Text, n.Marks))
			}
		case "hardBreak":
			b.WriteString("\\\n")
		case "mention":
			label := attrString(n, "label")
			if label == "" {
				label = "someone"
			}
			if id := attrString(n, "id"); r.refs && id != "" {
				b.WriteString("[@" + escaper.Replace(label) + "](mention:" + id + ")")
			} else {
				b.WriteString("@" + escaper.Replace(label))
			}
		case "issueRef":
			if id := attrString(n, "id"); r.refs && id != "" {
				b.WriteString("[" + escaper.Replace(attrString(n, "key")) + "](issue:" + id + ")")
			} else {
				b.WriteString(escaper.Replace(attrString(n, "key")))
			}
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
			if r.refs && strings.HasPrefix(src, attachmentPrefix) {
				b.WriteString("![" + escaper.Replace(attrString(n, "alt")) + "](" + src + ")")
			} else if strings.HasPrefix(src, attachmentPrefix) || !urlAllowed(src, true) {
				// Attachment URLs need a session; the export names the file instead.
				b.WriteString("[image: " + escaper.Replace(attrString(n, "alt")) + "]")
			} else {
				b.WriteString("![" + escaper.Replace(attrString(n, "alt")) + "](<" + strings.ReplaceAll(src, ">", "%3E") + ">)")
			}
		default:
			b.WriteString(r.inline(children(n)))
		}
	}
	return b.String()
}

func (r renderer) marked(text string, marks *[]api.RichTextMark) string {
	if marks == nil {
		return r.escape(text, false)
	}
	code, link := false, false
	for _, m := range *marks {
		code = code || m.Type == "code"
		link = link || m.Type == "link"
	}
	// Emphasis cannot start or end with a space in Markdown, so spaces go outside it.
	core := strings.TrimSpace(text)
	if core == "" {
		core = text
	}
	lead, trail := "", ""
	if core != text {
		start := strings.Index(text, core)
		lead, trail = text[:start], text[start+len(core):]
	}
	out := r.escape(core, link)
	if code {
		fence := "`"
		for strings.Contains(core, fence) {
			fence += "`"
		}
		pad := ""
		if strings.HasPrefix(core, "`") || strings.HasSuffix(core, "`") {
			pad = " "
		}
		out = fence + pad + core + pad + fence
	}
	// Marks apply in one order whatever order they are stored in, so the same text always
	// reads the same (ADR 0140).
	ordered := slices.Clone(*marks)
	slices.SortStableFunc(ordered, func(a, b api.RichTextMark) int {
		return slices.Index(markOrder, a.Type) - slices.Index(markOrder, b.Type)
	})
	for _, m := range ordered {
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
	return lead + out + trail
}

var markOrder = []string{"code", "bold", "italic", "strike", "link"}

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

// PlainText renders a document as plain text that FromText reads back unchanged (ADR 0118):
// blocks are separated by a blank line, hard breaks and list items are single line breaks, and
// nothing is escaped or marked up. Formatting does not survive; list markers and the text of
// code blocks, tables and math do, as text. Mentions become @label and issue references their key.
func PlainText(doc api.RichTextDoc) string {
	var paragraphs []string
	for _, n := range doc.Content {
		if lines := plainBlock(n, ""); len(lines) > 0 {
			paragraphs = append(paragraphs, strings.Join(lines, "\n"))
		}
	}
	return strings.Join(paragraphs, "\n\n")
}

func plainBlock(n api.RichTextNode, indent string) []string {
	prefixed := func(s string) []string {
		var out []string
		for _, line := range strings.Split(s, "\n") {
			out = append(out, indent+line)
		}
		return out
	}
	switch n.Type {
	case "paragraph", "heading":
		return prefixed(plainInline(children(n)))
	case "codeBlock":
		var text strings.Builder
		for _, c := range children(n) {
			if c.Text != nil {
				text.WriteString(*c.Text)
			}
		}
		return prefixed(text.String())
	case "blockMath":
		return prefixed(attrString(n, "latex"))
	case "horizontalRule":
		return []string{indent + "---"}
	case "bulletList", "orderedList", "taskList":
		start := 1
		if s, ok := attr(n, "start").(float64); ok && s >= 0 {
			start = int(s)
		}
		var out []string
		for i, item := range children(n) {
			marker := "- "
			switch n.Type {
			case "orderedList":
				marker = fmt.Sprintf("%d. ", start+i)
			case "taskList":
				marker = "[ ] "
				if checked, _ := attr(item, "checked").(bool); checked {
					marker = "[x] "
				}
			}
			first := true
			for _, c := range children(item) {
				if first && (c.Type == "paragraph" || c.Type == "heading") {
					lines := plainBlock(c, "")
					for j, line := range lines {
						if j == 0 {
							out = append(out, indent+marker+line)
						} else {
							out = append(out, indent+"  "+line)
						}
					}
				} else {
					out = append(out, plainBlock(c, indent+"  ")...)
				}
				first = false
			}
			if len(children(item)) == 0 {
				out = append(out, indent+strings.TrimRight(marker, " "))
			}
		}
		return out
	case "table":
		var out []string
		for _, row := range children(n) {
			var cells []string
			for _, cell := range children(row) {
				var text []string
				for _, p := range children(cell) {
					text = append(text, plainInline(children(p)))
				}
				cells = append(cells, strings.Join(text, " "))
			}
			out = append(out, indent+strings.Join(cells, " | "))
		}
		return out
	case "blockquote":
		var out []string
		for _, c := range children(n) {
			out = append(out, plainBlock(c, indent)...)
		}
		return out
	default:
		if n.Content != nil {
			var out []string
			for _, c := range children(n) {
				out = append(out, plainBlock(c, indent)...)
			}
			return out
		}
		return prefixed(plainInline([]api.RichTextNode{n}))
	}
}

// plainInline writes inline nodes as text. A link keeps its address after its text, as
// "text (address)", unless the text already is the address (ADR 0129).
func plainInline(nodes []api.RichTextNode) string {
	var b strings.Builder
	href, linkText := "", ""
	endLink := func() {
		if href != "" && strings.TrimSpace(linkText) != href {
			b.WriteString(" (" + href + ")")
		}
		href, linkText = "", ""
	}
	for _, n := range nodes {
		if h := linkHref(n); h != href {
			endLink()
			href = h
		}
		switch n.Type {
		case "text":
			if n.Text != nil {
				b.WriteString(*n.Text)
				linkText += *n.Text
			}
		case "hardBreak":
			b.WriteString("\n")
		case "mention":
			label := attrString(n, "label")
			if label == "" {
				label = "someone"
			}
			b.WriteString("@" + label)
		case "issueRef":
			b.WriteString(attrString(n, "key"))
		case "inlineMath":
			b.WriteString(strings.NewReplacer("\r", " ", "\n", " ").Replace(attrString(n, "latex")))
		case "image":
			b.WriteString(attrString(n, "alt"))
		default:
			b.WriteString(plainInline(children(n)))
		}
	}
	endLink()
	return b.String()
}

// linkHref is the address of a node's link mark, or "" for no link or one the reader does not allow.
func linkHref(n api.RichTextNode) string {
	if n.Marks == nil {
		return ""
	}
	for _, m := range *n.Marks {
		if m.Type == "link" && m.Attrs != nil {
			if h, ok := (*m.Attrs)["href"].(string); ok && urlAllowed(h, false) {
				return h
			}
		}
	}
	return ""
}
