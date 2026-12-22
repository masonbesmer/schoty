package httpserver

import (
	"bytes"
	"context"
	"net/http"
	"regexp"
	"strings"

	"schoty/internal/api"

	"encoding/json"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const sdkArgumentError = `validating "arguments": `

var (
	schemaPath     = regexp.MustCompile(`validating /properties/([^:]+): `)
	schemaMissing  = regexp.MustCompile(`required: missing properties: \[(.*)\]`)
	schemaExtra    = regexp.MustCompile(`unexpected additional properties \[(.*)\]`)
	schemaEnum     = regexp.MustCompile(`(?s)^enum: .* does not equal any of: \[(.*)\]$`)
	schemaType     = regexp.MustCompile(`(?s)^type: .* has type "\w+", want .*"(\w+)"\]?$`)
	schemaAtMost   = regexp.MustCompile(`(?s)^maxLength: .* more than (\d+)$`)
	schemaAtLeast  = regexp.MustCompile(`(?s)^minLength: .* fewer than (\d+)$`)
	schemaMinimum  = regexp.MustCompile(`^minimum: .* less than (\d+)`)
	schemaMaximum  = regexp.MustCompile(`^maximum: .* greater than (\d+)`)
	schemaQuotes   = strings.NewReplacer(`"`, "", " ", ", ")
	schemaTypeName = map[string]string{"string": "text", "integer": "a whole number", "number": "a number", "boolean": "true or false", "array": "a list", "object": "an object"}
)

// argumentProblem says an SDK schema refusal as the other tool errors do: the argument, what it takes
// and the code (P26-004). text is the SDK's message after its prefix.
func argumentProblem(text string) string {
	const suffix = " (validation_failed, 422)"
	if m := schemaMissing.FindStringSubmatch(text); m != nil {
		return "Give " + schemaQuotes.Replace(m[1]) + "." + suffix
	}
	if m := schemaExtra.FindStringSubmatch(text); m != nil {
		return "Unknown argument " + schemaQuotes.Replace(m[1]) + "." + suffix
	}
	var path []string
	for _, m := range schemaPath.FindAllStringSubmatch(text, -1) {
		path = append(path, m[1])
	}
	if len(path) == 0 {
		return "The arguments do not match the tool's schema." + suffix
	}
	name := strings.ReplaceAll(path[len(path)-1], "/properties/", ".")
	at := schemaPath.FindAllStringIndex(text, -1)
	rule := text[at[len(at)-1][1]:]
	say := "is not valid"
	switch {
	case schemaEnum.MatchString(rule):
		values := strings.ReplaceAll(strings.TrimSuffix(schemaEnum.FindStringSubmatch(rule)[1], " <nil>"), " ", ", ")
		say = "must be one of " + values
	case schemaType.MatchString(rule):
		say = "must be " + schemaTypeName[schemaType.FindStringSubmatch(rule)[1]]
	case schemaAtMost.MatchString(rule):
		say = "must be at most " + schemaAtMost.FindStringSubmatch(rule)[1] + " characters"
	case schemaAtLeast.MatchString(rule):
		say = "must be at least " + schemaAtLeast.FindStringSubmatch(rule)[1] + " character(s)"
	case schemaMinimum.MatchString(rule):
		say = "must be at least " + schemaMinimum.FindStringSubmatch(rule)[1]
	case schemaMaximum.MatchString(rule):
		say = "must be at most " + schemaMaximum.FindStringSubmatch(rule)[1]
	case strings.HasPrefix(rule, "pattern: "):
		say = "is not in the right format; see the tool's schema"
	}
	return name + " " + say + "." + suffix
}

// explainArguments replaces the SDK's own text for arguments its schema refused.
func explainArguments(next mcp.MethodHandler) mcp.MethodHandler {
	return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
		res, err := next(ctx, method, req)
		if call, ok := res.(*mcp.CallToolResult); err == nil && ok && call.IsError && len(call.Content) == 1 {
			if text, ok := call.Content[0].(*mcp.TextContent); ok {
				if detail, sdk := strings.CutPrefix(text.Text, sdkArgumentError); sdk {
					text.Text = argumentProblem(detail)
				}
			}
		}
		return res, err
	}
}

// mcpWriter keeps Cache-Control no-store (ADR 0047) on the SDK's event-stream responses, which it
// sends as "no-cache, no-transform" (no-transform stays), and holds back the SDK's plain-text errors
// so finish can answer them as problems, like the endpoint's own (P26-009).
type mcpWriter struct {
	http.ResponseWriter
	failed int // status of a plain-text error held back
	text   bytes.Buffer
}

func (w *mcpWriter) noStore() {
	if cc := w.Header().Get("Cache-Control"); strings.Contains(cc, "no-cache") {
		w.Header().Set("Cache-Control", strings.Replace(cc, "no-cache", "no-store", 1))
	}
}

func (w *mcpWriter) WriteHeader(code int) {
	w.noStore()
	if code >= 400 && strings.HasPrefix(w.Header().Get("Content-Type"), "text/plain") {
		w.failed = code
		return
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *mcpWriter) Write(b []byte) (int, error) {
	if w.failed != 0 {
		if w.text.Len() < 500 {
			w.text.Write(b)
		}
		return len(b), nil
	}
	w.noStore()
	return w.ResponseWriter.Write(b)
}

func (w *mcpWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

var mcpFailures = map[int][2]string{
	http.StatusBadRequest:            {"bad_request", "The request is not a valid MCP message."},
	http.StatusUnauthorized:          {"unauthenticated", "Send a Schoty API token with the mcp scope as a bearer token."},
	http.StatusForbidden:             {"insufficient_scope", "This token lacks the mcp scope."},
	http.StatusNotFound:              {"mcp_session_not_found", "The MCP session has ended or is not this token's. Start a new one."},
	http.StatusMethodNotAllowed:      {"method_not_allowed", "Use POST, GET or DELETE."},
	http.StatusRequestEntityTooLarge: {"body_too_large", "The request body is too large."},
	http.StatusUnsupportedMediaType:  {"unsupported_media_type", "Use application/json."},
}

// finish answers an error that was held back; the SDK's text goes into detail.
func (w *mcpWriter) finish(r *http.Request) {
	if w.failed == 0 {
		return
	}
	say, ok := mcpFailures[w.failed]
	if !ok {
		say = [2]string{"mcp_error", http.StatusText(w.failed) + "."}
	}
	pb := api.Problem{Type: "about:blank", Title: say[1], Status: int32(w.failed), Code: say[0], RequestId: RequestID(r.Context())}
	if detail := strings.TrimSpace(w.text.String()); detail != "" {
		pb.Detail = &detail
	}
	w.Header().Del("Content-Length")
	w.Header().Set("Content-Type", "application/problem+json")
	w.ResponseWriter.WriteHeader(w.failed)
	_ = json.NewEncoder(w.ResponseWriter).Encode(pb)
}
