package tenancy

import (
	"encoding/json"
	"testing"
)

func TestCanonicalUUIDs(t *testing.T) {
	const id = "0190d9a4-1c2b-7d3e-8f40-123456789abc"
	for raw, want := range map[string]bool{
		`null`: true, `"` + id + `"`: true, `["` + id + `"]`: true, `[]`: true,
		`"0190D9A4-1C2B-7D3E-8F40-123456789ABC"`: false, `"{` + id + `}"`: false, `"urn:uuid:` + id + `"`: false,
		`"0190d9a41c2b7d3e8f40123456789abc"`: false, `"0190-d9a4-1c2b-7d3e-8f40-1234-5678-9abc"`: false,
		`["` + id + `", "0190D9A4-1C2B-7D3E-8F40-123456789ABC"]`: false, `" ` + id + `"`: false, `1`: false, `{}`: false,
	} {
		if got := canonicalUUIDs(json.RawMessage(raw)); got != want {
			t.Errorf("%s: %v, want %v", raw, got, want)
		}
	}
}
