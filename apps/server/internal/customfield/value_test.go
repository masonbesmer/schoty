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
