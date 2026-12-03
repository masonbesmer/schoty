// Package emailaddr holds the one rule for normalizing account email addresses.
package emailaddr

import (
	"errors"
	"net/mail"
	"strings"

	"golang.org/x/text/unicode/norm"
)

var ErrInvalid = errors.New("invalid email address")

// Normalize returns the address as entered (NFC, trimmed) and its lowercase form used for
// uniqueness. Display names and comments are not accepted.
func Normalize(s string) (display, normalized string, err error) {
	s = norm.NFC.String(strings.TrimSpace(s))
	a, err := mail.ParseAddress(s)
	if err != nil || a.Address != s || len(s) > 320 || !strings.Contains(s, "@") {
		return "", "", ErrInvalid
	}
	return s, strings.ToLower(s), nil
}
