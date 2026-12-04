package main

// Branch naming copied from apps/server/internal/git/branch.go (ADR 0041) so pushed branches
// follow the same rules as branches Schoty creates; the server package is internal to its
// module and the adapter must not link server code.

import (
	"errors"
	"regexp"
	"strings"
)

const maxBranchBytes = 100

var (
	errBranchTemplate = errors.New("branch template must contain {key} and only letters, digits, '.', '_', '-', '/', and {key}, {title}, {type}")
	errBranchName     = errors.New("invalid branch name")

	templateLiteral = regexp.MustCompile(`^[A-Za-z0-9._/-]*$`)
	placeholder     = regexp.MustCompile(`\{[a-z]+\}`)
	branchChars     = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)
	issueKeyFull    = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,15}$`)
)

func validateBranchTemplate(t string) error {
	if len(t) == 0 || len(t) > maxBranchBytes || !strings.Contains(t, "{key}") || strings.Contains(t, "..") || strings.Contains(t, "//") {
		return errBranchTemplate
	}
	for _, p := range placeholder.FindAllString(t, -1) {
		if p != "{key}" && p != "{title}" && p != "{type}" {
			return errBranchTemplate
		}
	}
	if !templateLiteral.MatchString(placeholder.ReplaceAllString(t, "")) {
		return errBranchTemplate
	}
	if _, err := renderBranch(t, "ABC-1", "Sample title", "Bug"); err != nil {
		return errBranchTemplate
	}
	return nil
}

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

// renderBranch fills a validated template; the key keeps its case and the title is
// shortened so the name fits maxBranchBytes.
func renderBranch(template, key, title, typeName string) (string, error) {
	if !issueKeyFull.MatchString(key) {
		return "", errBranchName
	}
	fill := func(t string) string {
		return strings.NewReplacer("{key}", key, "{type}", slug(typeName), "{title}", t).Replace(template)
	}
	t := slug(title)
	if over := len(fill(t)) - maxBranchBytes; over > 0 {
		t = strings.TrimRight(t[:max(0, len(t)-over)], "-")
	}
	name := tidy(fill(t))
	if !strings.Contains(name, key) {
		return "", errBranchName
	}
	return name, validBranch(name)
}

func tidy(s string) string {
	for _, pair := range [][2]string{{"//", "/"}, {"--", "-"}, {"-/", "/"}, {"/-", "/"}, {"..", "."}} {
		for strings.Contains(s, pair[0]) {
			s = strings.ReplaceAll(s, pair[0], pair[1])
		}
	}
	return strings.Trim(s, "-/.")
}

func validBranch(name string) error {
	if len(name) == 0 || len(name) > maxBranchBytes || !branchChars.MatchString(name) ||
		strings.Contains(name, "..") || strings.Contains(name, "//") || strings.Contains(name, "@{") ||
		strings.HasPrefix(name, "-") || strings.HasPrefix(name, "/") ||
		strings.HasSuffix(name, "/") || strings.HasSuffix(name, ".") || strings.HasSuffix(name, ".lock") || name == "HEAD" {
		return errBranchName
	}
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return errBranchName
		}
	}
	return nil
}
