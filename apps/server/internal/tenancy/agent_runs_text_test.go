package tenancy

import "testing"

// P23-021: the outcome of a rejected request is a sentence, and the reviewer's comment is a quotation.
func TestRejectedText(t *testing.T) {
	comment, blank := "Not on a Monday", ""
	for _, c := range []struct {
		kind    string
		comment *string
		want    string
	}{
		{"custom", &comment, "The agent's request was rejected: “Not on a Monday”"},
		{"custom", nil, "The agent's request was rejected."},
		{"plan", &blank, "The plan was rejected."},
	} {
		if got := rejectedText(c.kind, c.comment); got != c.want {
			t.Errorf("rejectedText(%q) = %q, want %q", c.kind, got, c.want)
		}
	}
}
