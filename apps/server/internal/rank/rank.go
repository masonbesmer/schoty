// Package rank generates fractional-index keys for manual board ordering.
//
// Keys are base-62 fractions over the ASCII-ordered alphabet below, compared with
// byte order (PostgreSQL column must use COLLATE "C"). A key never ends in the zero
// digit, so a key strictly between any two distinct keys always exists.
package rank

import (
	"errors"
	"strings"
)

const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

var ErrInvalid = errors.New("rank: invalid key or order")

// Between returns a key k with a < k < b. Empty a means "before everything",
// empty b means "after everything".
func Between(a, b string) (string, error) {
	if !valid(a) || !valid(b) || (a != "" && b != "" && a >= b) {
		return "", ErrInvalid
	}
	return midpoint(a, b), nil
}

func valid(k string) bool {
	if k == "" {
		return true
	}
	if k[len(k)-1] == digits[0] {
		return false
	}
	for i := 0; i < len(k); i++ {
		if strings.IndexByte(digits, k[i]) < 0 {
			return false
		}
	}
	return true
}

// midpoint follows the digit-wise algorithm of rocicorp/fractional-indexing
// (without the integer part). Precondition: a < b, b == "" means 1.0.
func midpoint(a, b string) string {
	if b != "" {
		n := 0
		for n < len(b) && digitAt(a, n) == b[n] {
			n++
		}
		if n > 0 {
			return b[:n] + midpoint(rest(a, n), b[n:])
		}
	}
	da := 0
	if a != "" {
		da = strings.IndexByte(digits, a[0])
	}
	db := len(digits)
	if b != "" {
		db = strings.IndexByte(digits, b[0])
	}
	if db-da > 1 {
		return string(digits[(da+db)/2])
	}
	if len(b) > 1 {
		return b[:1]
	}
	return string(digits[da]) + midpoint(rest(a, 1), "")
}

func digitAt(s string, i int) byte {
	if i < len(s) {
		return s[i]
	}
	return digits[0]
}

func rest(s string, n int) string {
	if n >= len(s) {
		return ""
	}
	return s[n:]
}
