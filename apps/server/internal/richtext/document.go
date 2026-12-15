// Package richtext validates the version 1 Schoty editor document format.
package richtext

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"net/url"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"schoty/internal/api"

	"github.com/google/uuid"
)

const attachmentPrefix = "schoty-attachment:"

var ErrDocument = errors.New("invalid rich-text document")

// The limits a document can be over, each also an ErrDocument, so a refusal can say which (A05-22, ADR 0125).
var (
	ErrTooLarge     = fmt.Errorf("%w: larger than 1 MB", ErrDocument)
	ErrTooDeep      = fmt.Errorf("%w: nested more than 64 levels", ErrDocument)
	ErrTooManyNodes = fmt.Errorf("%w: more than 10000 nodes", ErrDocument)
)

// walk is what validNode counts across a document: the nodes it may still have and whether one was too deep.
type walk struct {
	budget int
	deep   bool
}

type Reference struct {
	Kind string
	ID   uuid.UUID
}

func Validate(doc api.RichTextDoc) error {
	if doc.Type != "doc" || doc.SchemaVersion != 1 || doc.Content == nil {
		return ErrDocument
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		return ErrDocument
	}
	if len(raw) > 1_000_000 {
		return ErrTooLarge
	}
	count := &walk{budget: 10000}
	for _, node := range doc.Content {
		if !isBlock(node.Type) || !validNode(node, 1, count) {
			switch {
			case count.deep:
				return ErrTooDeep
			case count.budget < 0:
				return ErrTooManyNodes
			}
			return ErrDocument
		}
	}
	return nil
}

func isBlock(kind string) bool {
	return slices.Contains([]string{"paragraph", "heading", "blockquote", "codeBlock", "horizontalRule", "bulletList", "orderedList", "taskList", "table", "image", "blockMath"}, kind)
}
func isInline(kind string) bool {
	return slices.Contains([]string{"text", "hardBreak", "mention", "issueRef", "inlineMath"}, kind)
}

func validNode(node api.RichTextNode, depth int, count *walk) bool {
	count.budget--
	if depth > 64 {
		count.deep = true
	}
	if count.deep || count.budget < 0 || !validAttrs(node.Type, node.Attrs) {
		return false
	}
	children := []api.RichTextNode{}
	if node.Content != nil {
		children = *node.Content
	}
	if node.Type == "text" {
		if node.Text == nil || *node.Text == "" || strings.ContainsRune(*node.Text, 0) {
			return false
		}
	} else if node.Text != nil {
		return false
	}
	if node.Marks != nil {
		if !isInline(node.Type) || len(*node.Marks) > 12 {
			return false
		}
		seen := map[string]bool{}
		for _, mark := range *node.Marks {
			if !slices.Contains([]string{"link", "bold", "italic", "strike", "underline", "code", "highlight", "textStyle", "subscript", "superscript"}, mark.Type) || seen[mark.Type] || !validAttrs(mark.Type, mark.Attrs) {
				return false
			}
			seen[mark.Type] = true
		}
	}
	if len(children) == 0 {
		switch node.Type {
		case "blockquote", "bulletList", "orderedList", "listItem", "taskList", "taskItem", "table", "tableRow", "tableCell", "tableHeader":
			return false
		}
		return true
	}
	if (node.Type == "listItem" || node.Type == "taskItem") && children[0].Type != "paragraph" {
		return false
	}
	for _, child := range children {
		legal := false
		switch node.Type {
		case "paragraph", "heading":
			legal = isInline(child.Type)
		case "codeBlock":
			legal = child.Type == "text" && (child.Marks == nil || len(*child.Marks) == 0)
		case "blockquote", "listItem", "taskItem", "tableCell", "tableHeader":
			legal = isBlock(child.Type)
		case "bulletList", "orderedList":
			legal = child.Type == "listItem"
		case "taskList":
			legal = child.Type == "taskItem"
		case "table":
			legal = child.Type == "tableRow"
		case "tableRow":
			legal = child.Type == "tableCell" || child.Type == "tableHeader"
		}
		if !legal || !validNode(child, depth+1, count) {
			return false
		}
	}
	return true
}

func validAttrs(kind string, raw *map[string]any) bool {
	attrs := map[string]any{}
	if raw != nil {
		attrs = *raw
	}
	for key, value := range attrs {
		// The editor omits default nulls, but older clients sometimes preserve them.
		if value == nil && (kind != "link" || key != "href") && (kind != "image" || key != "src") {
			continue
		}
		valid := false
		switch kind {
		case "paragraph":
			valid = key == "textAlign" && enum(value, "left", "center", "right")
		case "heading":
			valid = key == "level" && integer(value, 1, 6) || key == "textAlign" && enum(value, "left", "center", "right")
		case "textStyle":
			valid = key == "color" && hexColor(value)
		case "inlineMath", "blockMath":
			latex, ok := value.(string)
			valid = key == "latex" && ok && utf8.RuneCountInString(latex) <= 10000 && !strings.ContainsRune(latex, 0)
		case "orderedList":
			valid = key == "start" && integer(value, 1, 1_000_000) || key == "type" && enum(value, "1", "A", "a", "I", "i")
		case "codeBlock":
			valid = key == "language" && safeText(value, 40)
		case "taskItem":
			_, valid = value.(bool)
			valid = valid && key == "checked"
		case "tableCell", "tableHeader":
			switch key {
			case "colspan", "rowspan":
				valid = integer(value, 1, 100)
			case "colwidth":
				widths, ok := value.([]any)
				valid = ok && len(widths) <= 100
				for _, v := range widths {
					valid = valid && integer(v, 0, 4096)
				}
			}
		case "mention":
			valid = key == "id" && idValid(value) || key == "label" && safeText(value, 200) || key == "mentionSuggestionChar" && enum(value, "@")
		case "issueRef":
			// title, statusName and statusCategory are read-only: accepted so documents
			// round-trip, then dropped by Rewrite.
			valid = key == "id" && idValid(value) || key == "key" && safeText(value, 64) ||
				slices.Contains(readOnlyRefAttrs, key) && droppedText(value)
		case "image":
			switch key {
			case "src":
				src, ok := value.(string)
				valid = ok && (strings.HasPrefix(src, attachmentPrefix) && idValid(strings.TrimPrefix(src, attachmentPrefix)) || urlAllowed(src, true))
			case "alt", "title":
				valid = safeText(value, 500)
			case "width", "height":
				valid = integer(value, 1, 4096)
			}
		case "link":
			switch key {
			case "href":
				href, ok := value.(string)
				valid = ok && urlAllowed(href, false)
			case "target":
				valid = enum(value, "_blank", "_self")
			case "rel":
				rel, ok := value.(string)
				valid = ok && len(rel) <= 128
				for _, token := range strings.Fields(rel) {
					valid = valid && slices.Contains([]string{"noopener", "noreferrer", "nofollow", "ugc"}, token)
				}
			case "title":
				valid = safeText(value, 500)
			}
		}
		if !valid {
			return false
		}
	}
	switch kind {
	case "mention", "issueRef":
		return idValid(attrs["id"])
	case "image":
		return attrs["src"] != nil
	case "link":
		return attrs["href"] != nil
	}
	return true
}

// droppedText accepts any string without NUL: the value is never stored (Rewrite drops it),
// and the document size limit bounds it.
func droppedText(value any) bool {
	text, ok := value.(string)
	return ok && !strings.ContainsRune(text, 0)
}

// hexColor accepts #rrggbb only, so a color cannot carry CSS or a URL.
func hexColor(value any) bool {
	color, ok := value.(string)
	if !ok || len(color) != 7 || color[0] != '#' {
		return false
	}
	_, err := hex.DecodeString(color[1:])
	return err == nil
}

func integer(value any, min, max float64) bool {
	n, ok := value.(float64)
	return ok && n >= min && n <= max && n == math.Trunc(n)
}

func enum(value any, choices ...string) bool {
	v, ok := value.(string)
	return ok && slices.Contains(choices, v)
}

func safeText(value any, max int) bool {
	text, ok := value.(string)
	return ok && len(text) <= max && !strings.ContainsRune(text, 0)
}

func idValid(value any) bool {
	text, ok := value.(string)
	if !ok {
		return false
	}
	id, err := uuid.Parse(text)
	return err == nil && id != uuid.Nil && id.String() == text
}

func urlAllowed(raw string, image bool) bool {
	if raw == "" || len(raw) > 2048 || strings.IndexFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 || strings.Contains(raw, "\\") {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.User != nil {
		return false
	}
	if !image && parsed.Scheme == "mailto" {
		return parsed.Opaque != "" && !strings.Contains(strings.ToLower(raw), "%0a") && !strings.Contains(strings.ToLower(raw), "%0d")
	}
	return (parsed.Scheme == "https" || !image && parsed.Scheme == "http") && parsed.Hostname() != ""
}

// readOnlyRefAttrs are issueRef attributes the server adds at read time and never stores.
var readOnlyRefAttrs = []string{"title", "statusName", "statusCategory"}

// Unavailable is the text a reader gets in place of a reference it cannot see.
const Unavailable = "Unavailable reference"

// reference is the person, issue or attachment a node points to, if any.
func reference(node api.RichTextNode) (Reference, bool, error) {
	if node.Attrs == nil {
		return Reference{}, false, nil
	}
	var raw string
	switch node.Type {
	case "mention", "issueRef":
		raw, _ = (*node.Attrs)["id"].(string)
	case "image":
		src, _ := (*node.Attrs)["src"].(string)
		if strings.HasPrefix(src, attachmentPrefix) {
			raw = strings.TrimPrefix(src, attachmentPrefix)
		}
	}
	if raw == "" {
		return Reference{}, false, nil
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return Reference{}, false, ErrDocument
	}
	return Reference{node.Type, id}, true, nil
}

// Hidden lists, in document order, one entry for each Unavailable that a reader of doc gets,
// where visible reports what that reader sees: the issueRef node the text replaced, or nil
// for any other replaced reference and for the phrase written as text.
func Hidden(doc api.RichTextDoc, visible func(Reference) (bool, error)) ([]*api.RichTextNode, error) {
	var out []*api.RichTextNode
	var walk func(*api.RichTextNode) error
	walk = func(node *api.RichTextNode) error {
		ref, ok, err := reference(*node)
		if err != nil {
			return err
		}
		if ok {
			seen, err := visible(ref)
			if err != nil {
				return err
			}
			if !seen {
				if node.Type == "issueRef" {
					out = append(out, node)
				} else {
					out = append(out, nil)
				}
				return nil
			}
		}
		if node.Text != nil {
			for range strings.Count(*node.Text, Unavailable) {
				out = append(out, nil)
			}
		}
		if node.Content != nil {
			for i := range *node.Content {
				if err := walk(&(*node.Content)[i]); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for i := range doc.Content {
		if err := walk(&doc.Content[i]); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Restore puts the issueRef nodes of hidden (Hidden of the stored document) back into doc:
// the i-th Unavailable of doc becomes hidden[i] where that is a node and the text is in a
// paragraph or heading; nodes not placed so are appended in a last paragraph.
func Restore(doc *api.RichTextDoc, hidden []*api.RichTextNode) {
	placed := make([]bool, len(hidden))
	seen := 0
	var walk func(nodes []api.RichTextNode, inline bool) []api.RichTextNode
	walk = func(nodes []api.RichTextNode, inline bool) []api.RichTextNode {
		out := make([]api.RichTextNode, 0, len(nodes))
		for _, node := range nodes {
			if node.Text == nil {
				if node.Content != nil {
					content := walk(*node.Content, node.Type == "paragraph" || node.Type == "heading")
					node.Content = &content
				}
				out = append(out, node)
				continue
			}
			text := *node.Text
			keep := func(part string) {
				if part != "" {
					piece := node
					piece.Text = &part
					out = append(out, piece)
				}
			}
			start, pos := 0, 0
			for {
				i := strings.Index(text[pos:], Unavailable)
				if i < 0 {
					break
				}
				at := pos + i
				pos = at + len(Unavailable)
				n := seen
				seen++
				if !inline || n >= len(hidden) || hidden[n] == nil {
					continue
				}
				keep(text[start:at])
				out = append(out, *hidden[n])
				placed[n] = true
				start = pos
			}
			keep(text[start:])
		}
		return out
	}
	doc.Content = walk(doc.Content, false)
	var rest []api.RichTextNode
	for i, node := range hidden {
		if node != nil && !placed[i] {
			rest = append(rest, *node)
		}
	}
	if len(rest) > 0 {
		doc.Content = append(doc.Content, api.RichTextNode{Type: "paragraph", Content: &rest})
	}
}

// Rewrite projects reference attributes from current authorization: resolve returns
// the attributes to set and whether the reference is visible. Read-only issueRef
// attributes are always dropped first. An unavailable reference becomes neutral
// editor content.
func Rewrite(doc *api.RichTextDoc, resolve func(Reference) (map[string]any, bool, error)) error {
	var walk func(*api.RichTextNode) error
	walk = func(node *api.RichTextNode) error {
		if node.Attrs != nil {
			attrs := *node.Attrs
			if node.Type == "issueRef" {
				for _, key := range readOnlyRefAttrs {
					delete(attrs, key)
				}
			}
			ref, ok, err := reference(*node)
			if err != nil {
				return err
			}
			if ok {
				set, visible, err := resolve(ref)
				if err != nil {
					return err
				}
				if !visible {
					text := Unavailable
					replacement := api.RichTextNode{Type: "text", Text: &text}
					if node.Type == "image" {
						*node = api.RichTextNode{Type: "paragraph", Content: &[]api.RichTextNode{replacement}}
					} else {
						*node = replacement
					}
				} else {
					maps.Copy(attrs, set)
				}
			}
		}
		if node.Content != nil {
			for i := range *node.Content {
				if err := walk(&(*node.Content)[i]); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for i := range doc.Content {
		if err := walk(&doc.Content[i]); err != nil {
			return err
		}
	}
	return nil
}

// defaults are the editor schema's attribute defaults (packages/editor), which the canonical form leaves out (ADR 0005).
// textAlign "left" is how text reads without an alignment, so it is left out too.
var defaults = map[string]map[string]any{
	"paragraph":   {"textAlign": "left"},
	"heading":     {"textAlign": "left", "level": float64(1)},
	"orderedList": {"start": float64(1)},
	"taskItem":    {"checked": false},
	"tableCell":   {"colspan": float64(1), "rowspan": float64(1)},
	"tableHeader": {"colspan": float64(1), "rowspan": float64(1)},
	"mention":     {"mentionSuggestionChar": "@"},
	"inlineMath":  {"latex": ""},
	"blockMath":   {"latex": ""},
	"link":        {"rel": "noopener noreferrer nofollow"},
}

// Canonicalize puts a valid document in the canonical stored form the editor writes (ADR 0005, A05-19): attributes
// that are null or equal to the schema default, empty attribute and mark lists and empty content are left out, so a
// document an API client sends is stored as the editor would have stored it.
func Canonicalize(doc *api.RichTextDoc) {
	attrs := func(kind string, raw *map[string]any) *map[string]any {
		if raw == nil {
			return nil
		}
		for key, value := range *raw {
			if fallback, ok := defaults[kind][key]; value == nil || ok && value == fallback {
				delete(*raw, key)
			}
		}
		if len(*raw) == 0 {
			return nil
		}
		return raw
	}
	var walk func(*api.RichTextNode)
	walk = func(node *api.RichTextNode) {
		node.Attrs = attrs(node.Type, node.Attrs)
		if node.Marks != nil {
			for i := range *node.Marks {
				mark := &(*node.Marks)[i]
				mark.Attrs = attrs(mark.Type, mark.Attrs)
			}
			if len(*node.Marks) == 0 {
				node.Marks = nil
			}
		}
		if node.Content != nil {
			for i := range *node.Content {
				walk(&(*node.Content)[i])
			}
			if len(*node.Content) == 0 {
				node.Content = nil
			}
		}
	}
	for i := range doc.Content {
		walk(&doc.Content[i])
	}
}
