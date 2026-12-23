package tenancy

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// A database that fails is not a damaged archive.
func TestRefusedRow(t *testing.T) {
	for err, want := range map[error]bool{
		&pgconn.PgError{Code: "23505"}: true, &pgconn.PgError{Code: "42501"}: true, &pgconn.PgError{Code: "22P02"}: true, &pgconn.PgError{Code: "P0001"}: true,
		&pgconn.PgError{Code: "53100"}: false, &pgconn.PgError{Code: "57014"}: false, context.Canceled: false, io.ErrUnexpectedEOF: false,
	} {
		if got := refusedRow(fmt.Errorf("insert: %w", err)); got != want {
			t.Errorf("%v: %v, want %v", err, got, want)
		}
	}
}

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
