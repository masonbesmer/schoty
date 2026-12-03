package git

import (
	"errors"
	"regexp"
	"strings"
)

// MaxBranchBytes bounds generated and requested branch names.
const MaxBranchBytes = 100

// DefaultBranchTemplate names a branch after the issue key and title.
const DefaultBranchTemplate = "{key}-{title}"

var (
	ErrBranchTemplate = errors.New("git: branch template must contain {key} and only letters, digits, '.', '_', '-', '/', and {key}, {title}, {type}")
	ErrBranchName     = errors.New("git: invalid branch name")

	templateLiteral = regexp.MustCompile(`^[A-Za-z0-9._/-]*$`)
	placeholder     = regexp.MustCompile(`\{[a-z]+\}`)
	branchChars     = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)
	issueKeyFull    = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,15}$`)
)

// ValidateBranchTemplate checks a template before it is stored.
func ValidateBranchTemplate(t string) error {
	if len(t) == 0 || len(t) > MaxBranchBytes || !strings.Contains(t, "{key}") || strings.Contains(t, "..") || strings.Contains(t, "//") {
		return ErrBranchTemplate
	}
	for _, p := range placeholder.FindAllString(t, -1) {
		if p != "{key}" && p != "{title}" && p != "{type}" {
			return ErrBranchTemplate
		}
	}
	if !templateLiteral.MatchString(placeholder.ReplaceAllString(t, "")) {
		return ErrBranchTemplate
	}
	if _, err := RenderBranch(t, "ABC-1", "Sample title", "Bug"); err != nil {
		return ErrBranchTemplate
	}
	return nil
}

// slug lowercases ASCII letters and digits and turns every other run into one '-'.
func slug(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(s) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.TrimRight(b.String(), "-")
}

// RenderBranch fills a validated template. The key keeps its case so the branch links
// back to the issue; the title is shortened so the name fits MaxBranchBytes.
func RenderBranch(template, key, title, typeName string) (string, error) {
	if !issueKeyFull.MatchString(key) {
		return "", ErrBranchName
	}
	fill := func(t string) string {
		return strings.NewReplacer("{key}", key, "{type}", slug(typeName), "{title}", t).Replace(template)
	}
	t := slug(title)
	if over := len(fill(t)) - MaxBranchBytes; over > 0 {
		t = strings.TrimRight(t[:max(0, len(t)-over)], "-")
	}
	name := tidy(fill(t))
	if !strings.Contains(name, key) {
		return "", ErrBranchName
	}
	return name, ValidBranch(name)
}

// tidy removes separators left over by empty placeholders.
func tidy(s string) string {
	for _, pair := range [][2]string{{"//", "/"}, {"--", "-"}, {"-/", "/"}, {"/-", "/"}, {"..", "."}} {
		for strings.Contains(s, pair[0]) {
			s = strings.ReplaceAll(s, pair[0], pair[1])
		}
	}
	return strings.Trim(s, "-/.")
}

// ValidBranch applies git check-ref-format's rules to the restricted character set.
func ValidBranch(name string) error {
	if len(name) == 0 || len(name) > MaxBranchBytes || !branchChars.MatchString(name) ||
		strings.Contains(name, "..") || strings.Contains(name, "//") || strings.Contains(name, "@{") ||
		strings.HasPrefix(name, "-") || strings.HasPrefix(name, "/") ||
		strings.HasSuffix(name, "/") || strings.HasSuffix(name, ".") || strings.HasSuffix(name, ".lock") || name == "HEAD" {
		return ErrBranchName
	}
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return ErrBranchName
		}
	}
	return nil
}
