package richtext

import (
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"schoty/internal/api"
)

// FromMarkdown parses Markdown into a document (ADR 0140), the reverse of MarkdownRefs: ATX
// and setext headings, paragraphs, fenced code (```math as block math), block quotes, bullet,
// ordered and task lists, GitHub tables, rules, bold, italic, strikethrough, code, $`math`$,
// links, ![images](…) on a line of their own, mentions written [@name](mention:id), issue
// references [KEY-1](issue:id) and backslash escapes. A line break inside a paragraph is kept
// as a line break. Anything else (HTML, indented code, reference links) is kept as text. The
// result still has to pass Validate: a link or image whose address Schoty does not allow keeps
// only its text.
func FromMarkdown(src string) api.RichTextDoc {
	src = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\x00", "").Replace(src)
	p := &mdParser{budget: 4*len(src) + 10000}
	content := p.blocks(strings.Split(src, "\n"), 0)
	if content == nil {
		content = []api.RichTextNode{}
	}
	return api.RichTextDoc{Type: "doc", SchemaVersion: 1, Content: content}
}

// mdParser holds what a parse may still spend on looking for closing delimiters, so input
// made of delimiters cannot take quadratic time: once spent, delimiters are kept as text.
type mdParser struct{ budget int }

const maxNesting = 40

func blank(line string) bool { return strings.TrimSpace(line) == "" }

// indentOf counts leading spaces, a tab counting as four.
func indentOf(line string) (int, string) {
	n := 0
	for i, r := range line {
		switch r {
		case ' ':
			n++
		case '\t':
			n += 4 - n%4
		default:
			return n, line[i:]
		}
	}
	return n, ""
}

// dropIndent removes up to n columns of leading whitespace.
func dropIndent(line string, n int) string {
	col := 0
	for i, r := range line {
		if col >= n {
			return line[i:]
		}
		switch r {
		case ' ':
			col++
		case '\t':
			col += 4 - col%4
		default:
			return line[i:]
		}
	}
	return ""
}

func fenceOpen(t string) (byte, int, string, bool) {
	if len(t) < 3 || t[0] != '`' && t[0] != '~' {
		return 0, 0, "", false
	}
	c := t[0]
	n := len(t) - len(strings.TrimLeft(t, string(c)))
	info := strings.TrimSpace(t[n:])
	if n < 3 || c == '`' && strings.Contains(info, "`") {
		return 0, 0, "", false
	}
	return c, n, info, true
}

func atxHeading(t string) (int, string, bool) {
	level := len(t) - len(strings.TrimLeft(t, "#"))
	if level < 1 || level > 6 || len(t) > level && t[level] != ' ' && t[level] != '\t' {
		return 0, "", false
	}
	text := strings.TrimSpace(t[level:])
	// A closing run of # preceded by a space is not part of the text.
	if trimmed := strings.TrimRight(text, "#"); trimmed == "" || strings.HasSuffix(trimmed, " ") {
		text = strings.TrimSpace(trimmed)
	}
	return level, text, true
}

func isRule(t string) bool {
	t = strings.TrimSpace(t)
	if len(t) < 3 || !strings.ContainsRune("-*_", rune(t[0])) {
		return false
	}
	count := 0
	for _, r := range t {
		switch {
		case r == rune(t[0]):
			count++
		case r != ' ' && r != '\t':
			return false
		}
	}
	return count >= 3
}

func setextLevel(t string) int {
	t = strings.TrimSpace(t)
	switch {
	case t != "" && strings.Trim(t, "=") == "":
		return 1
	case t != "" && strings.Trim(t, "-") == "":
		return 2
	}
	return 0
}

type listMark struct {
	ordered bool
	char    byte
	start   int
	width   int
	empty   bool
}

func listMarker(t string) (listMark, bool) {
	var m listMark
	n := 0
	switch {
	case t != "" && strings.ContainsRune("-*+", rune(t[0])):
		m.char, n = t[0], 1
	default:
		for n < len(t) && n < 9 && t[n] >= '0' && t[n] <= '9' {
			n++
		}
		if n == 0 || n >= len(t) || t[n] != '.' && t[n] != ')' {
			return m, false
		}
		m.ordered, m.char = true, t[n]
		m.start, _ = strconv.Atoi(t[:n])
		n++
	}
	rest := t[n:]
	if rest != "" && rest[0] != ' ' && rest[0] != '\t' {
		return m, false
	}
	spaces, content := indentOf(rest)
	m.empty = content == ""
	if m.empty || spaces > 4 {
		spaces = 1
	}
	m.width = n + spaces
	return m, true
}

func delimiterRow(line string) bool {
	t := strings.TrimSpace(line)
	if !strings.Contains(t, "|") && !strings.Contains(t, "-") {
		return false
	}
	cells := splitRow(t)
	if len(cells) == 0 || !strings.Contains(t, "|") && len(cells) < 2 {
		return false
	}
	for _, c := range cells {
		c = strings.TrimSpace(c)
		c = strings.TrimSuffix(strings.TrimPrefix(c, ":"), ":")
		if c == "" || strings.Trim(c, "-") != "" {
			return false
		}
	}
	return true
}

// splitRow splits a table row on its unescaped pipes outside code.
func splitRow(t string) []string {
	t = strings.TrimSpace(t)
	t = strings.TrimPrefix(t, "|")
	if strings.HasSuffix(t, "|") && !strings.HasSuffix(t, `\|`) {
		t = t[:len(t)-1]
	}
	var cells []string
	start, code := 0, 0
	for i := 0; i < len(t); i++ {
		switch {
		case t[i] == '\\':
			i++
		case t[i] == '`':
			n := 1
			for i+n < len(t) && t[i+n] == '`' {
				n++
			}
			if code == 0 {
				code = n
			} else if code == n {
				code = 0
			}
			i += n - 1
		case t[i] == '|' && code == 0:
			cells = append(cells, t[start:i])
			start = i + 1
		}
	}
	return append(cells, t[start:])
}

func tableStart(lines []string, i int) bool {
	return strings.Contains(lines[i], "|") && i+1 < len(lines) && delimiterRow(lines[i+1])
}

// interrupts reports whether line i starts a block that ends a paragraph.
func interrupts(lines []string, i int) bool {
	ind, t := indentOf(lines[i])
	if ind > 3 || t == "" {
		return false
	}
	if _, _, _, ok := fenceOpen(t); ok {
		return true
	}
	if _, _, ok := atxHeading(t); ok {
		return true
	}
	if m, ok := listMarker(t); ok && !m.empty && (!m.ordered || m.start == 1) {
		return true
	}
	return isRule(t) || t[0] == '>' || tableStart(lines, i)
}

func (p *mdParser) blocks(lines []string, depth int) []api.RichTextNode {
	var out []api.RichTextNode
	for i := 0; i < len(lines); {
		if blank(lines[i]) {
			i++
			continue
		}
		ind, t := indentOf(lines[i])
		if ind <= 3 && depth < maxNesting {
			if c, n, info, ok := fenceOpen(t); ok {
				var body []string
				j := i + 1
				for ; j < len(lines); j++ {
					ci, ct := indentOf(lines[j])
					if ci <= 3 && strings.HasPrefix(ct, strings.Repeat(string(c), n)) && strings.Trim(ct, string(c)+" \t") == "" {
						break
					}
					body = append(body, dropIndent(lines[j], ind))
				}
				out = append(out, fenced(info, strings.Join(body, "\n")))
				i = j + 1
				continue
			}
			if level, text, ok := atxHeading(t); ok {
				out = append(out, p.heading(level, text, depth))
				i++
				continue
			}
			if isRule(t) {
				out = append(out, api.RichTextNode{Type: "horizontalRule"})
				i++
				continue
			}
			if t[0] == '>' {
				var quoted []string
				j := i
				for ; j < len(lines); j++ {
					qi, qt := indentOf(lines[j])
					if blank(lines[j]) || qi > 3 || qt[0] != '>' {
						break
					}
					qt = qt[1:]
					if strings.HasPrefix(qt, " ") {
						qt = qt[1:]
					}
					quoted = append(quoted, qt)
				}
				if inner := p.blocks(quoted, depth+1); len(inner) > 0 {
					out = append(out, api.RichTextNode{Type: "blockquote", Content: &inner})
				}
				i = j
				continue
			}
			if m, ok := listMarker(t); ok {
				lists, n := p.list(lines[i:], m, depth)
				out = append(out, lists...)
				i += n
				continue
			}
			if tableStart(lines, i) {
				table, n := p.table(lines[i:], depth)
				out = append(out, table)
				i += n
				continue
			}
		}
		para := []string{strings.TrimSpace(lines[i])}
		j := i + 1
		level := 0
		for ; j < len(lines) && !blank(lines[j]); j++ {
			if level = setextLevel(lines[j]); level > 0 {
				if si, _ := indentOf(lines[j]); si <= 3 {
					j++
					break
				}
				level = 0
			}
			if interrupts(lines, j) {
				break
			}
			para = append(para, strings.TrimSpace(lines[j]))
		}
		text := strings.Join(para, "\n")
		if level > 0 {
			out = append(out, p.heading(level, text, depth))
		} else {
			out = append(out, p.paragraph(text, depth))
		}
		i = j
	}
	return out
}

func fenced(info, body string) api.RichTextNode {
	lang, _, _ := strings.Cut(info, " ")
	if lang == "math" {
		return api.RichTextNode{Type: "blockMath", Attrs: &map[string]any{"latex": body}}
	}
	node := api.RichTextNode{Type: "codeBlock"}
	if lang != "" && len(lang) <= 40 {
		node.Attrs = &map[string]any{"language": lang}
	}
	if body != "" {
		node.Content = &[]api.RichTextNode{{Type: "text", Text: &body}}
	}
	return node
}

func (p *mdParser) heading(level int, text string, depth int) api.RichTextNode {
	node := api.RichTextNode{Type: "heading", Attrs: &map[string]any{"level": float64(level)}}
	if inline := p.inlineOnly(text, depth); len(inline) > 0 {
		node.Content = &inline
	}
	return node
}

// paragraph is a paragraph, or an image block when the text is one image alone.
func (p *mdParser) paragraph(text string, depth int) api.RichTextNode {
	inline := p.inline(text, nil, depth)
	if len(inline) == 1 && inline[0].Type == "image" {
		return inline[0]
	}
	inline = withoutImages(inline)
	node := api.RichTextNode{Type: "paragraph"}
	if len(inline) > 0 {
		node.Content = &inline
	}
	return node
}

func (p *mdParser) inlineOnly(text string, depth int) []api.RichTextNode {
	return withoutImages(p.inline(text, nil, depth))
}

// withoutImages turns images inside text into their description, an image being a block.
func withoutImages(nodes []api.RichTextNode) []api.RichTextNode {
	out := nodes[:0]
	for _, n := range nodes {
		if n.Type == "image" {
			alt := attrString(n, "alt")
			if alt == "" {
				continue
			}
			n = api.RichTextNode{Type: "text", Text: &alt}
		}
		out = append(out, n)
	}
	return out
}

// list parses a run of list items of one kind. Bullet items that start with [ ] or [x] are
// task items; a change between task and plain items starts a new list.
func (p *mdParser) list(lines []string, first listMark, depth int) ([]api.RichTextNode, int) {
	var out []api.RichTextNode
	var current *api.RichTextNode
	i := 0
	for i < len(lines) {
		ind, t := indentOf(lines[i])
		m, ok := listMarker(t)
		if !ok || m.ordered != first.ordered || m.char != first.char || isRule(t) {
			break
		}
		width := ind + m.width
		item := []string{""}
		if !m.empty && len(t) > m.width {
			item[0] = t[m.width:]
		}
		i++
		for i < len(lines) {
			if blank(lines[i]) {
				item = append(item, "")
				i++
				continue
			}
			if li, _ := indentOf(lines[i]); li >= width {
				item = append(item, dropIndent(lines[i], width))
				i++
				continue
			}
			// A lazy line continues the item's paragraph.
			if item[len(item)-1] != "" && !interrupts(lines, i) {
				if _, ok := listMarker(strings.TrimSpace(lines[i])); !ok {
					item = append(item, strings.TrimSpace(lines[i]))
					i++
					continue
				}
			}
			break
		}
		for len(item) > 1 && item[len(item)-1] == "" {
			item = item[:len(item)-1]
		}
		kind, itemType, checked := "bulletList", "listItem", false
		if m.ordered {
			kind = "orderedList"
		} else if box, rest, ok := taskBox(item[0]); ok {
			kind, itemType, checked, item[0] = "taskList", "taskItem", box, rest
		}
		children := p.blocks(item, depth+1)
		if len(children) == 0 || children[0].Type != "paragraph" {
			children = append([]api.RichTextNode{{Type: "paragraph"}}, children...)
		}
		node := api.RichTextNode{Type: itemType, Content: &children}
		if checked {
			node.Attrs = &map[string]any{"checked": true}
		}
		if current == nil || current.Type != kind {
			list := api.RichTextNode{Type: kind, Content: &[]api.RichTextNode{}}
			if kind == "orderedList" && len(out) == 0 && m.start > 1 && m.start <= 1_000_000 {
				list.Attrs = &map[string]any{"start": float64(m.start)}
			}
			out = append(out, list)
			current = &out[len(out)-1]
		}
		*current.Content = append(*current.Content, node)
	}
	return out, max(i, 1)
}

func taskBox(line string) (bool, string, bool) {
	if len(line) < 3 || line[0] != '[' || line[2] != ']' || len(line) > 3 && line[3] != ' ' {
		return false, line, false
	}
	switch line[1] {
	case ' ':
		return false, strings.TrimPrefix(line[3:], " "), true
	case 'x', 'X':
		return true, strings.TrimPrefix(line[3:], " "), true
	}
	return false, line, false
}

func (p *mdParser) table(lines []string, depth int) (api.RichTextNode, int) {
	columns := len(splitRow(lines[0]))
	rows := []api.RichTextNode{p.row(lines[0], columns, "tableHeader", depth)}
	i := 2
	for ; i < len(lines) && !blank(lines[i]) && strings.Contains(lines[i], "|"); i++ {
		rows = append(rows, p.row(lines[i], columns, "tableCell", depth))
	}
	return api.RichTextNode{Type: "table", Content: &rows}, i
}

func (p *mdParser) row(line string, columns int, cellType string, depth int) api.RichTextNode {
	cells := splitRow(line)
	out := make([]api.RichTextNode, columns)
	for i := range out {
		para := api.RichTextNode{Type: "paragraph"}
		if i < len(cells) {
			if inline := p.inlineOnly(strings.TrimSpace(cells[i]), depth); len(inline) > 0 {
				para.Content = &inline
			}
		}
		out[i] = api.RichTextNode{Type: cellType, Content: &[]api.RichTextNode{para}}
	}
	return api.RichTextNode{Type: "tableRow", Content: &out}
}

// inlines collects inline nodes, joining neighbouring text with the same marks.
type inlines []api.RichTextNode

func (b *inlines) text(t string, marks []api.RichTextMark) {
	if t == "" {
		return
	}
	if n := len(*b); n > 0 && (*b)[n-1].Type == "text" && sameMarks((*b)[n-1].Marks, marks) {
		joined := *(*b)[n-1].Text + t
		(*b)[n-1].Text = &joined
		return
	}
	node := api.RichTextNode{Type: "text", Text: &t}
	if len(marks) > 0 {
		m := append([]api.RichTextMark(nil), marks...)
		node.Marks = &m
	}
	*b = append(*b, node)
}

func sameMarks(a *[]api.RichTextMark, b []api.RichTextMark) bool {
	var have []api.RichTextMark
	if a != nil {
		have = *a
	}
	if len(have) != len(b) {
		return false
	}
	for i := range have {
		if have[i].Type != b[i].Type || attrHref(have[i]) != attrHref(b[i]) {
			return false
		}
	}
	return true
}

func attrHref(m api.RichTextMark) string {
	if m.Attrs == nil {
		return ""
	}
	h, _ := (*m.Attrs)["href"].(string)
	return h
}

func withMark(marks []api.RichTextMark, add ...api.RichTextMark) []api.RichTextMark {
	out := append([]api.RichTextMark(nil), marks...)
	for _, m := range add {
		dup := false
		for _, have := range out {
			dup = dup || have.Type == m.Type
		}
		if !dup {
			out = append(out, m)
		}
	}
	return out
}

func isPunct(c byte) bool {
	return c < utf8.RuneSelf && unicode.IsPunct(rune(c)) || strings.IndexByte("$+<=>^`|~", c) >= 0
}

func unescape(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) && isPunct(s[i+1]) {
			i++
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// runLength is the length of the run of c at i.
func runLength(s string, i int, c byte) int {
	n := 0
	for i+n < len(s) && s[i+n] == c {
		n++
	}
	return n
}

// codeEnd finds the closing run of exactly n backticks after i, or -1.
func (p *mdParser) codeEnd(s string, i, n int) int {
	for j := i; j < len(s); {
		p.budget--
		if p.budget < 0 {
			return -1
		}
		if s[j] != '`' {
			j++
			continue
		}
		m := runLength(s, j, '`')
		if m == n {
			return j
		}
		j += m
	}
	return -1
}

func codeText(t string) string {
	t = strings.ReplaceAll(t, "\n", " ")
	if len(t) >= 2 && t[0] == ' ' && t[len(t)-1] == ' ' && strings.Trim(t, " ") != "" {
		t = t[1 : len(t)-1]
	}
	return t
}

// space reports whether byte i is outside s or ASCII white space; other characters count as text.
func space(s string, i int) bool {
	return i < 0 || i >= len(s) || s[i] == ' ' || s[i] == '\t' || s[i] == '\n'
}

func alnum(s string, i int) bool {
	if i < 0 || i >= len(s) {
		return false
	}
	c := s[i]
	if c >= utf8.RuneSelf {
		return true
	}
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
}

func canOpen(s string, i, n int, c byte) bool {
	return !space(s, i+n) && (c != '_' || !alnum(s, i-1))
}

func canClose(s string, i, n int, c byte) bool {
	return i > 0 && !space(s, i-1) && (c != '_' || !alnum(s, i+n))
}

// closer finds where a run of n delimiters c opened before from closes, skipping escapes,
// code and runs that open and close inside; -1 if it does not close.
func (p *mdParser) closer(s string, from int, c byte, n, nesting int) int {
	for j := from; j < len(s); {
		p.budget--
		if p.budget < 0 || nesting > maxNesting {
			return -1
		}
		switch s[j] {
		case '\\':
			j += 2
			continue
		case '`':
			m := runLength(s, j, '`')
			if end := p.codeEnd(s, j+m, m); end >= 0 {
				j = end + m
			} else {
				j += m
			}
			continue
		case c:
		default:
			j++
			continue
		}
		m := runLength(s, j, c)
		if canClose(s, j, m, c) && m >= n {
			return j
		}
		if canOpen(s, j, m, c) {
			if end := p.closer(s, j+m, c, m, nesting+1); end >= 0 {
				j = end + m
				continue
			}
		}
		j += m
	}
	return -1
}

// link parses [text](destination "title") at i; ok false if it is not one.
func (p *mdParser) link(s string, i int) (text, dest string, end int, ok bool) {
	level := 0
	j := i
	for ; j < len(s); j++ {
		p.budget--
		if p.budget < 0 {
			return "", "", 0, false
		}
		switch s[j] {
		case '\\':
			j++
			continue
		case '`':
			m := runLength(s, j, '`')
			if e := p.codeEnd(s, j+m, m); e >= 0 {
				j = e + m - 1
			} else {
				j += m - 1
			}
			continue
		case '[':
			level++
		case ']':
			level--
		}
		if level == 0 {
			break
		}
	}
	if j >= len(s) || j+1 >= len(s) || s[j+1] != '(' {
		return "", "", 0, false
	}
	text = s[i+1 : j]
	k := j + 2
	for k < len(s) && s[k] == ' ' {
		k++
	}
	if k < len(s) && s[k] == '<' {
		e := strings.IndexAny(s[k+1:], ">\n")
		if e < 0 || s[k+1+e] != '>' {
			return "", "", 0, false
		}
		dest, k = s[k+1:k+1+e], k+2+e
	} else {
		start, parens := k, 0
		for ; k < len(s) && !space(s, k); k++ {
			if s[k] == '\\' {
				k++
			} else if s[k] == '(' {
				parens++
			} else if s[k] == ')' {
				if parens == 0 {
					break
				}
				parens--
			}
		}
		if k > len(s) {
			return "", "", 0, false
		}
		dest = s[start:k]
	}
	for k < len(s) && s[k] == ' ' {
		k++
	}
	if k < len(s) && (s[k] == '"' || s[k] == '\'') {
		e := strings.IndexByte(s[k+1:], s[k])
		if e < 0 {
			return "", "", 0, false
		}
		k += e + 2
		for k < len(s) && s[k] == ' ' {
			k++
		}
	}
	if k >= len(s) || s[k] != ')' {
		return "", "", 0, false
	}
	return text, unescape(dest), k + 1, true
}

func (p *mdParser) inline(s string, marks []api.RichTextMark, nesting int) []api.RichTextNode {
	var out inlines
	start := 0
	flush := func(i int) {
		out.text(s[start:i], marks)
	}
	for i := 0; i < len(s); {
		c := s[i]
		switch {
		case c == '\\' && i+1 < len(s) && s[i+1] == '\n', c == '\n':
			flush(i)
			out = append(out, api.RichTextNode{Type: "hardBreak"})
			if c == '\\' {
				i++
			}
			i++
			start = i
			continue
		case c == '\\' && i+1 < len(s) && isPunct(s[i+1]):
			flush(i)
			start = i + 1
			i += 2
			continue
		case c == '`':
			n := runLength(s, i, '`')
			end := p.codeEnd(s, i+n, n)
			if end < 0 {
				i += n
				continue
			}
			flush(i)
			out.text(codeText(s[i+n:end]), withMark(marks, api.RichTextMark{Type: "code"}))
			i = end + n
			start = i
			continue
		case c == '$' && i+1 < len(s) && s[i+1] == '`':
			n := runLength(s, i+1, '`')
			end := p.codeEnd(s, i+1+n, n)
			if end < 0 || end+n >= len(s) || s[end+n] != '$' {
				i++
				continue
			}
			flush(i)
			if latex := codeText(s[i+1+n : end]); latex != "" {
				out = append(out, api.RichTextNode{Type: "inlineMath", Attrs: &map[string]any{"latex": latex}})
			}
			i = end + n + 1
			start = i
			continue
		case (c == '[' || c == '!' && i+1 < len(s) && s[i+1] == '[') && nesting < maxNesting:
			at := i
			if c == '!' {
				at++
			}
			text, dest, end, ok := p.link(s, at)
			if !ok {
				i = at + 1
				continue
			}
			flush(i)
			out = append(out, p.linked(c == '!', text, dest, marks, nesting)...)
			i = end
			start = i
			continue
		case c == '<':
			e := strings.IndexAny(s[i+1:], "> \n")
			if e > 0 && s[i+1+e] == '>' && urlAllowed(s[i+1:i+1+e], false) {
				flush(i)
				href := s[i+1 : i+1+e]
				out.text(href, withMark(marks, api.RichTextMark{Type: "link", Attrs: &map[string]any{"href": href}}))
				i += e + 2
				start = i
				continue
			}
		case (c == '*' || c == '_' || c == '~') && nesting < maxNesting:
			n := runLength(s, i, c)
			var add []api.RichTextMark
			switch {
			case c == '~' && n <= 2:
				add = []api.RichTextMark{{Type: "strike"}}
			case c != '~' && n == 1:
				add = []api.RichTextMark{{Type: "italic"}}
			case c != '~' && n == 2:
				add = []api.RichTextMark{{Type: "bold"}}
			case c != '~' && n == 3:
				add = []api.RichTextMark{{Type: "bold"}, {Type: "italic"}}
			}
			if add == nil || !canOpen(s, i, n, c) {
				i += n
				continue
			}
			end := p.closer(s, i+n, c, n, nesting)
			if end < 0 {
				i += n
				continue
			}
			flush(i)
			for _, node := range p.inline(s[i+n:end], withMark(marks, add...), nesting+1) {
				if node.Type == "text" {
					out.text(*node.Text, markList(node.Marks))
				} else {
					out = append(out, node)
				}
			}
			i = end + n
			start = i
			continue
		}
		i++
	}
	flush(len(s))
	return out
}

func markList(m *[]api.RichTextMark) []api.RichTextMark {
	if m == nil {
		return nil
	}
	return *m
}

// linked is what [text](dest) or ![text](dest) stands for: a mention, an issue reference, an
// image, a link, or, for an address Schoty does not allow, the text alone.
func (p *mdParser) linked(image bool, text, dest string, marks []api.RichTextMark, nesting int) []api.RichTextNode {
	if image {
		if strings.HasPrefix(dest, attachmentPrefix) && idValid(strings.TrimPrefix(dest, attachmentPrefix)) || urlAllowed(dest, true) {
			attrs := map[string]any{"src": dest}
			if alt := unescape(text); alt != "" && len(alt) <= 500 {
				attrs["alt"] = alt
			}
			return []api.RichTextNode{{Type: "image", Attrs: &attrs}}
		}
		alt := unescape(text)
		if alt == "" {
			return nil
		}
		return []api.RichTextNode{{Type: "text", Text: &alt, Marks: marksOrNil(marks)}}
	}
	kind, id, _ := strings.Cut(dest, ":")
	switch {
	case kind == "mention" && idValid(id):
		attrs := map[string]any{"id": id}
		if label := strings.TrimPrefix(unescape(text), "@"); label != "" && len(label) <= 200 {
			attrs["label"] = label
		}
		return []api.RichTextNode{{Type: "mention", Attrs: &attrs}}
	case kind == "issue" && idValid(id):
		attrs := map[string]any{"id": id}
		if key := unescape(text); key != "" && len(key) <= 64 {
			attrs["key"] = key
		}
		return []api.RichTextNode{{Type: "issueRef", Attrs: &attrs}}
	case urlAllowed(dest, false):
		marks = withMark(marks, api.RichTextMark{Type: "link", Attrs: &map[string]any{"href": dest}})
	}
	return p.inline(text, marks, nesting+1)
}

func marksOrNil(marks []api.RichTextMark) *[]api.RichTextMark {
	if len(marks) == 0 {
		return nil
	}
	m := append([]api.RichTextMark(nil), marks...)
	return &m
}
