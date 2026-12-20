// Package customfield validates and canonicalizes issue field definitions and values.
package customfield

import (
	"bytes"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"schoty/internal/api"

	"github.com/google/uuid"
	openapi "github.com/oapi-codegen/runtime/types"
)

var (
	ErrDefinition = errors.New("invalid field definition")
	ErrValue      = errors.New("invalid field value")
	ErrFilter     = errors.New("invalid field filter")
	decimalSyntax = regexp.MustCompile(`^-?(0|[1-9][0-9]{0,23})(\.[0-9]{1,12})?$`)
)

// DefinitionError is an ErrDefinition that says which input is wrong and why, in words the settings form can show (A07-8).
type DefinitionError struct{ Field, Message string }

func (e DefinitionError) Error() string {
	return "invalid field definition: " + e.Field + ": " + e.Message
}
func (e DefinitionError) Is(target error) bool { return target == ErrDefinition }

// boundProblem says what a refused minimum or maximum must be for the kind.
func boundProblem(kind api.FieldKind, which string) string {
	switch kind {
	case "integer":
		return which + " must be a whole number."
	case "decimal":
		return which + " must be a number with at most 12 decimal places."
	case "date":
		return which + " must be a date."
	case "datetime":
		return which + " must be a date and time."
	}
	return "Only number, date and date-time fields take a minimum or maximum."
}

func IsSelection(kind api.FieldKind) bool { return kind == "single-select" || kind == "multi-select" }
func IsUser(kind api.FieldKind) bool      { return kind == "user" || kind == "multi-user" }

const maxSafeInteger = int64(9007199254740991)

func Name(input string, max int) (string, bool) {
	name := strings.TrimSpace(input)
	return name, name != "" && !strings.ContainsRune(name, 0) && utf8.RuneCountInString(name) <= max
}

func Definition(input api.FieldDefinitionInput) (api.FieldDefinitionInput, error) {
	var ok bool
	input.Name, ok = Name(input.Name, 100)
	if !ok {
		return input, DefinitionError{"name", "Enter a field name of 1 to 100 characters."}
	}
	limit := int32(0)
	switch input.Kind {
	case "short-text":
		limit = 255
	case "long-text":
		limit = 16000
	case "url":
		limit = 2048
	case "integer", "decimal", "boolean", "date", "datetime", "single-select", "multi-select", "user", "multi-user":
	default:
		return input, ErrDefinition
	}
	if input.MaxLength != nil && (*input.MaxLength < 1 || *input.MaxLength > limit) {
		return input, DefinitionError{"maxLength", fmt.Sprintf("Maximum length must be from 1 to %d.", limit)}
	}
	if input.Minimum != nil || input.Maximum != nil {
		minimum, err := bound(input.Kind, input.Minimum)
		if err != nil {
			return input, DefinitionError{"minimum", boundProblem(input.Kind, "Minimum")}
		}
		maximum, err := bound(input.Kind, input.Maximum)
		if err != nil {
			return input, DefinitionError{"maximum", boundProblem(input.Kind, "Maximum")}
		}
		if minimum != nil && maximum != nil && minimum.Cmp(maximum) > 0 {
			return input, DefinitionError{"maximum", "Maximum must not be less than Minimum."}
		}
		input.Minimum, input.Maximum = canonicalBound(input.Kind, input.Minimum), canonicalBound(input.Kind, input.Maximum)
	}
	if input.Options != nil {
		if !IsSelection(input.Kind) || len(*input.Options) > 100 {
			return input, ErrDefinition
		}
		options := slices.Clone(*input.Options)
		seen := make(map[uuid.UUID]bool, len(options))
		names := make(map[string]bool, len(options))
		for i, option := range options {
			name, ok := Name(option.Name, 100)
			if !ok {
				return input, DefinitionError{"options", fmt.Sprintf("Choice %d needs a name of 1 to 100 characters.", i+1)}
			}
			if option.Id == uuid.Nil || seen[option.Id] {
				return input, ErrDefinition
			}
			// Choices are told apart by name in pickers and grouping, so names are unique in any letter case (A07-7).
			if names[strings.ToLower(name)] {
				return input, DefinitionError{"options", fmt.Sprintf("Two choices are called %q. Choice names are unique in any letter case.", name)}
			}
			options[i].Name = name
			seen[option.Id] = true
			names[strings.ToLower(name)] = true
		}
		input.Options = &options
	}
	return input, nil
}

func bound(kind api.FieldKind, value *string) (*big.Rat, error) {
	if value == nil {
		return nil, nil
	}
	switch kind {
	case "integer":
		n, err := strconv.ParseInt(*value, 10, 64)
		if err == nil && safeInteger(n) && strconv.FormatInt(n, 10) == *value {
			return new(big.Rat).SetInt64(n), nil
		}
	case "decimal":
		if decimalSyntax.MatchString(*value) {
			n, _ := new(big.Rat).SetString(*value)
			return n, nil
		}
	case "date": // a calendar day, YYYY-MM-DD (A07-4)
		if day, err := time.Parse(time.DateOnly, *value); err == nil && validYear(day) && day.Format(time.DateOnly) == *value {
			return new(big.Rat).SetInt64(day.Unix()), nil
		}
	case "datetime": // an RFC 3339 instant with an offset, to the microsecond like stored values
		if instant, err := time.Parse(time.RFC3339Nano, *value); err == nil && validYear(instant.UTC()) && instant.Nanosecond()%1000 == 0 {
			return new(big.Rat).SetInt64(instant.UnixMicro()), nil
		}
	}
	return nil, ErrDefinition
}

// canonicalBound stores a date-time bound in UTC, as values are stored; other bounds are kept as given.
func canonicalBound(kind api.FieldKind, value *string) *string {
	if value == nil || kind != "datetime" {
		return value
	}
	instant, _ := time.Parse(time.RFC3339Nano, *value) // bound has accepted it
	canonical := instant.UTC().Format(time.RFC3339Nano)
	return &canonical
}

func safeInteger(n int64) bool { return n >= -maxSafeInteger && n <= maxSafeInteger }

func inBounds(def api.FieldDefinitionInput, value string) bool {
	n, err := bound(def.Kind, &value)
	if err != nil {
		return false
	}
	minimum, err := bound(def.Kind, def.Minimum)
	if err != nil {
		return false
	}
	maximum, err := bound(def.Kind, def.Maximum)
	return err == nil && (minimum == nil || n.Cmp(minimum) >= 0) && (maximum == nil || n.Cmp(maximum) <= 0)
}

func fieldCount(value api.FieldValue) int {
	n := 0
	for _, present := range []bool{value.Text != nil, value.Integer != nil, value.Decimal != nil, value.Boolean != nil,
		value.Date != nil, value.DateTime != nil, value.Ids != nil} {
		if present {
			n++
		}
	}
	return n
}

// Value keeps retired options only when they are already selected on this issue.
func Value(def api.FieldDefinitionInput, value api.FieldValue, prior *api.FieldValue) (api.FieldValue, error) {
	if fieldCount(value) != 1 {
		return value, ErrValue
	}
	valid := false
	switch def.Kind {
	case "short-text", "long-text", "url":
		valid = validText(def, value.Text)
	case "integer":
		valid = value.Integer != nil && inBounds(def, strconv.FormatInt(*value.Integer, 10))
	case "decimal":
		if value.Decimal != nil && inBounds(def, *value.Decimal) {
			normalized := *value.Decimal
			if strings.Contains(normalized, ".") {
				normalized = strings.TrimRight(strings.TrimRight(normalized, "0"), ".")
			}
			if normalized == "-0" {
				normalized = "0"
			}
			value.Decimal, valid = &normalized, true
		}
	case "boolean":
		valid = value.Boolean != nil
	case "date":
		valid = value.Date != nil && validYear(value.Date.Time) && inBounds(def, value.Date.Format(time.DateOnly))
	case "datetime":
		if value.DateTime != nil {
			instant := value.DateTime.UTC()
			value.DateTime, valid = &instant, validYear(instant) && instant.Nanosecond()%1000 == 0 && inBounds(def, instant.Format(time.RFC3339Nano))
		}
	case "single-select", "multi-select", "user", "multi-user":
		ids, ok := normalizedIDs(def, value.Ids, prior)
		value.Ids, valid = &ids, ok
	}
	if !valid {
		return value, ErrValue
	}
	return value, nil
}

func validYear(value time.Time) bool { return value.Year() > 0 && value.Year() <= 9999 }

func validText(def api.FieldDefinitionInput, value *string) bool {
	if value == nil || strings.TrimSpace(*value) == "" || strings.ContainsRune(*value, 0) {
		return false
	}
	maximum := map[api.FieldKind]int{"short-text": 255, "long-text": 16000, "url": 2048}[def.Kind]
	if def.MaxLength != nil {
		maximum = int(*def.MaxLength)
	}
	if utf8.RuneCountInString(*value) > maximum {
		return false
	}
	if def.Kind != "url" {
		return true
	}
	link, err := url.Parse(*value)
	return err == nil && (link.Scheme == "https" || link.Scheme == "http") && link.Hostname() != "" && link.User == nil
}

func normalizedIDs(def api.FieldDefinitionInput, raw *[]uuid.UUID, prior *api.FieldValue) ([]uuid.UUID, bool) {
	if raw == nil || len(*raw) == 0 || len(*raw) > 50 || ((def.Kind == "user" || def.Kind == "single-select") && len(*raw) != 1) {
		return nil, false
	}
	options := map[uuid.UUID]bool{}
	if def.Options != nil {
		for _, option := range *def.Options {
			options[option.Id] = option.Active
		}
	}
	seen := make(map[uuid.UUID]bool, len(*raw))
	for _, id := range *raw {
		if id == uuid.Nil || seen[id] {
			return nil, false
		}
		seen[id] = true
		if IsSelection(def.Kind) {
			active, exists := options[id]
			retained := prior != nil && prior.Ids != nil && slices.Contains(*prior.Ids, id)
			if !exists || !active && !retained {
				return nil, false
			}
		}
	}
	out := slices.Clone(*raw)
	slices.SortFunc(out, func(a, b uuid.UUID) int { return bytes.Compare(a[:], b[:]) })
	return out, true
}

func Filter(def api.FieldDefinitionInput, operator, raw string) (api.FieldValue, error) {
	var value api.FieldValue
	if len(raw) > 4096 {
		return value, ErrFilter
	}
	multi := def.Kind == "multi-select" || def.Kind == "multi-user"
	ordered := def.Kind == "integer" || def.Kind == "decimal" || def.Kind == "date" || def.Kind == "datetime"
	switch operator {
	case "eq":
		if multi {
			return value, ErrFilter
		}
	case "contains":
		if !multi && def.Kind != "short-text" && def.Kind != "long-text" {
			return value, ErrFilter
		}
	case "lt", "lte", "gt", "gte":
		if !ordered {
			return value, ErrFilter
		}
	default:
		return value, ErrFilter
	}
	// Filters may query historical values (including retired options) and
	// numeric/range boundaries that fall outside the field's entry limits.
	def.Minimum, def.Maximum, def.MaxLength = nil, nil, nil
	switch def.Kind {
	case "short-text", "long-text", "url":
		value.Text = &raw
	case "integer":
		if number, err := strconv.ParseInt(raw, 10, 64); err == nil {
			value.Integer = &number
		}
	case "decimal":
		value.Decimal = &raw
	case "boolean":
		if raw == "true" || raw == "false" {
			flag := raw == "true"
			value.Boolean = &flag
		}
	case "date":
		if parsed, err := time.Parse(time.DateOnly, raw); err == nil {
			value.Date = &openapi.Date{Time: parsed}
		}
	case "datetime":
		if parsed, err := time.Parse(time.RFC3339Nano, raw); err == nil {
			value.DateTime = &parsed
		}
	default:
		if id, err := uuid.Parse(raw); err == nil {
			value.Ids = &[]uuid.UUID{id}
		}
	}
	normalized, err := Value(def, value, &value)
	if err != nil {
		return value, ErrFilter
	}
	return normalized, nil
}
