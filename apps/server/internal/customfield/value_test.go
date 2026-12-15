package customfield

import (
	"testing"
	"time"

	"schoty/internal/api"

	"github.com/google/uuid"
	openapi "github.com/oapi-codegen/runtime/types"
)

func pointer[T any](value T) *T { return &value }

func TestCustomFieldKinds(t *testing.T) {
	option := uuid.New()
	member, other := uuid.New(), uuid.New()
	date := openapi.Date{Time: time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)}
	instant := time.Date(2026, 11, 30, 12, 0, 0, 2000, time.FixedZone("CST", -6*60*60))
	tests := []struct {
		kind    api.FieldKind
		value   api.FieldValue
		options *[]api.FieldOption
	}{
		{"short-text", api.FieldValue{Text: pointer("Short")}, nil},
		{"long-text", api.FieldValue{Text: pointer("First\nSecond")}, nil},
		{"integer", api.FieldValue{Integer: pointer(int64(50))}, nil},
		{"decimal", api.FieldValue{Decimal: pointer("-22.1200")}, nil},
		{"boolean", api.FieldValue{Boolean: pointer(false)}, nil},
		{"date", api.FieldValue{Date: &date}, nil},
		{"datetime", api.FieldValue{DateTime: &instant}, nil},
		{"single-select", api.FieldValue{Ids: &[]uuid.UUID{option}}, &[]api.FieldOption{{Id: option, Name: "Choice", Active: true}}},
		{"multi-select", api.FieldValue{Ids: &[]uuid.UUID{option}}, &[]api.FieldOption{{Id: option, Name: "Choice", Active: true}}},
		{"user", api.FieldValue{Ids: &[]uuid.UUID{member}}, nil},
		{"multi-user", api.FieldValue{Ids: &[]uuid.UUID{member, other}}, nil},
		{"url", api.FieldValue{Text: pointer("https://example.test/path")}, nil},
	}
	for _, tc := range tests {
		t.Run(string(tc.kind), func(t *testing.T) {
			def, err := Definition(api.FieldDefinitionInput{Name: "Fixture", Kind: tc.kind, Active: true, Options: tc.options})
			if err != nil {
				t.Fatal(err)
			}
			out, err := Value(def, tc.value, nil)
			if err != nil {
				t.Fatal(err)
			}
			if out.Decimal != nil && *out.Decimal != "-22.12" {
				t.Fatalf("decimal not canonicalized: %q", *out.Decimal)
			}
			if out.DateTime != nil && (out.DateTime.Location() != time.UTC || !out.DateTime.Equal(instant)) {
				t.Fatalf("instant not canonicalized: %v", out.DateTime)
			}
			if _, err := Value(def, api.FieldValue{}, nil); err == nil {
				t.Fatal("empty field union was accepted")
			}
		})
	}
}

func TestInvalidCustomFieldValues(t *testing.T) {
	user := uuid.New()
	tests := []struct {
		kind  api.FieldKind
		value api.FieldValue
	}{
		{"url", api.FieldValue{Text: pointer("javascript:alert(1)")}},
		{"url", api.FieldValue{Text: pointer("https://user:pass@example.test")}},
		{"short-text", api.FieldValue{Text: pointer(" ")}},
		{"short-text", api.FieldValue{Text: pointer("text"), Boolean: pointer(true)}},
		{"integer", api.FieldValue{Integer: pointer(maxSafeInteger + 1)}},
		{"decimal", api.FieldValue{Decimal: pointer("1e3")}},
		{"date", api.FieldValue{Date: &openapi.Date{Time: time.Date(0, 12, 1, 0, 0, 0, 0, time.UTC)}}},
		{"datetime", api.FieldValue{DateTime: pointer(time.Date(2026, 12, 1, 0, 0, 0, 2001, time.UTC))}},
		{"single-select", api.FieldValue{Ids: &[]uuid.UUID{uuid.New()}}},
		{"user", api.FieldValue{Ids: &[]uuid.UUID{user, uuid.New()}}},
		{"multi-user", api.FieldValue{Ids: &[]uuid.UUID{user, user}}},
	}
	for _, tc := range tests {
		if _, err := Value(api.FieldDefinitionInput{Kind: tc.kind}, tc.value, nil); err == nil {
			t.Errorf("%s accepted invalid value %#v", tc.kind, tc.value)
		}
	}
}

// Date and date-time fields take bounds like numbers (A07-4); a bound must be a valid day or instant.
func TestDateBounds(t *testing.T) {
	day := func(s string) api.FieldValue {
		d, err := time.Parse(time.DateOnly, s)
		if err != nil {
			t.Fatal(err)
		}
		return api.FieldValue{Date: &openapi.Date{Time: d}}
	}
	def, err := Definition(api.FieldDefinitionInput{Name: "Due", Kind: "date", Active: true, Minimum: pointer("2026-01-01"), Maximum: pointer("2027-12-31")})
	if err != nil {
		t.Fatal(err)
	}
	for value, ok := range map[string]bool{"2026-01-01": true, "2027-12-31": true, "2026-07-15": true, "2025-12-31": false, "2028-01-01": false} {
		if _, err := Value(def, day(value), nil); (err == nil) != ok {
			t.Errorf("date %s: accepted %v, want %v", value, err == nil, ok)
		}
	}
	at := func(s string) api.FieldValue {
		v, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatal(err)
		}
		return api.FieldValue{DateTime: &v}
	}
	def, err = Definition(api.FieldDefinitionInput{Name: "Window", Kind: "datetime", Active: true, Minimum: pointer("2026-03-01T10:00:00+01:00")})
	if err != nil {
		t.Fatal(err)
	}
	if *def.Minimum != "2026-03-01T09:00:00Z" {
		t.Fatalf("date-time bound not stored in UTC: %q", *def.Minimum)
	}
	if _, err := Value(def, at("2026-03-01T09:00:00Z"), nil); err != nil {
		t.Errorf("the bound itself was refused: %v", err)
	}
	if _, err := Value(def, at("2026-03-01T08:59:59Z"), nil); err == nil {
		t.Error("an instant before the minimum was accepted")
	}
	for _, bad := range []api.FieldDefinitionInput{
		{Name: "D", Kind: "date", Active: true, Minimum: pointer("2026-1-1")},
		{Name: "D", Kind: "date", Active: true, Minimum: pointer("2026-02-30")},
		{Name: "D", Kind: "date", Active: true, Minimum: pointer("2026-01-01T00:00:00Z")},
		{Name: "D", Kind: "date", Active: true, Minimum: pointer("2027-01-01"), Maximum: pointer("2026-01-01")},
		{Name: "T", Kind: "datetime", Active: true, Maximum: pointer("2026-01-01")},
		{Name: "T", Kind: "datetime", Active: true, Maximum: pointer("2026-01-01T00:00:00.0000001Z")},
		{Name: "B", Kind: "boolean", Active: true, Minimum: pointer("1")},
	} {
		if _, err := Definition(bad); err == nil {
			t.Errorf("bound accepted: %+v %v %v", bad.Kind, deref(bad.Minimum), deref(bad.Maximum))
		}
	}
	// Filters may still ask about days outside the bounds.
	def, _ = Definition(api.FieldDefinitionInput{Name: "Due", Kind: "date", Active: true, Minimum: pointer("2026-01-01")})
	if _, err := Filter(def, "lt", "2020-01-01"); err != nil {
		t.Errorf("filter outside bounds refused: %v", err)
	}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
