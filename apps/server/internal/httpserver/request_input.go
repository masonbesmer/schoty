package httpserver

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"reflect"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"schoty/internal/api"
	"schoty/internal/tenancy"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	openapi "github.com/oapi-codegen/runtime/types"
)

// How the API reads a request and says what is wrong with it (ADR 0174): the caller first, then the
// parameter or property that could not be read, by name.

// publicRoutes are the operations the contract marks `security: []`; everything else is for a caller
// this server knows. A workspace invitation is answered by someone who is not a member yet.
var publicRoutes = map[string]bool{
	"GET /api/v2/health":                                 true,
	"GET /api/v2/ready":                                  true,
	"GET /api/v2/instance":                               true,
	"GET /api/v2/public/boards/{token}":                  true,
	"GET /api/v2/public/boards/s/{slug}":                 true,
	"POST /api/v2/setup":                                 true,
	"POST /api/v2/auth/login":                            true,
	"POST /api/v2/invites/redeem":                        true,
	"POST /api/v2/auth/password-reset":                   true,
	"POST /api/v2/auth/passkey/options":                  true,
	"POST /api/v2/auth/passkey":                          true,
	"GET /api/v2/auth/authorize":                         true,
	"POST /api/v2/auth/token":                            true,
	"GET /api/v2/auth/oidc/start":                        true,
	"GET /api/v2/auth/oidc/callback":                     true,
	"POST /api/v2/workspaces/{workspace}/invites/redeem": true,
}

// headAsGet serves HEAD on an API route as its GET without the body, which net/http drops. The method
// is changed before routing, so every check keyed by method and route sees the GET it stands for.
func headAsGet(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead && strings.HasPrefix(r.URL.Path, "/api/v2/") && r.URL.Path != "/api/v2/events" {
			get := *r
			get.Method = http.MethodGet
			r = &get
		}
		next.ServeHTTP(w, r)
	})
}

// bearerToken is the credential of an Authorization header with the bearer scheme, whose name is
// case-insensitive (RFC 9110).
func bearerToken(r *http.Request) (string, bool) {
	scheme, token, found := strings.Cut(r.Header.Get("Authorization"), " ")
	if !found || !strings.EqualFold(scheme, "bearer") {
		return "", false
	}
	return strings.TrimSpace(token), true
}

// refuseCaller answers for the caller before anything is said about a bad request: 401 when nobody
// is signed in, 404 when the path's workspace is not theirs. It reports whether it answered.
func (h *handlers) refuseCaller(w http.ResponseWriter, r *http.Request) bool {
	route := chi.RouteContext(r.Context())
	if route == nil || publicRoutes[r.Method+" "+route.RoutePattern()] {
		return false
	}
	p, ok := principalFrom(r.Context())
	raw := route.URLParam("workspace")
	if ok && raw == "" {
		return false
	}
	if _, pr, status := h.signedIn(r.Context()); pr != nil {
		problem(w, r, status, pr.Code, pr.Title)
		return true
	}
	workspace, err := uuid.Parse(raw)
	if err == nil {
		_, err = h.tenancy.GetWorkspace(r.Context(), p.UserID, workspace)
	} else {
		err = tenancy.ErrNotFound
	}
	if errors.Is(err, tenancy.ErrNotFound) {
		problem(w, r, http.StatusNotFound, "not_found", "Not found.")
	} else if err != nil {
		serverError(h.Log, w, r, "caller check", err)
	}
	return err != nil
}

type requestBodyKey struct{}

// requestBody is a request's JSON body as sent and the type it is read into.
type requestBody struct {
	raw []byte
	typ reflect.Type
}

// jsonBodies maps each route whose operation takes a JSON body to that body's type. The generated
// router registers the wrapper method named after the operation, and the strict interface's method of
// that name has the type.
func jsonBodies(routes chi.Routes) map[string]reflect.Type {
	operations := reflect.TypeFor[api.StrictServerInterface]()
	out := map[string]reflect.Type{}
	_ = chi.Walk(routes, func(method, route string, handler http.Handler, _ ...func(http.Handler) http.Handler) error {
		f, ok := handler.(http.HandlerFunc)
		if !ok {
			return nil
		}
		name := runtime.FuncForPC(reflect.ValueOf(f).Pointer()).Name()
		op, ok := operations.MethodByName(strings.TrimSuffix(name[strings.LastIndex(name, ".")+1:], "-fm"))
		if !ok || op.Type.NumIn() != 2 {
			return nil
		}
		body, ok := op.Type.In(1).FieldByName("Body")
		if ok && body.Type.Kind() == reflect.Pointer && body.Type.Elem().PkgPath() != "mime/multipart" {
			out[method+" "+route] = body.Type.Elem()
		}
		return nil
	})
	return out
}

// readJSONBody reads the body of an operation that takes JSON, so that a refusal can name the
// property at fault. A body that says it is something else is refused; properties the contract does not
// have are ignored, as they always were, and their names logged at debug level.
func (h *handlers) readJSONBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		route := r.Method + " " + chi.RouteContext(r.Context()).RoutePattern()
		typ, ok := h.bodies[route]
		if !ok || r.Body == nil {
			next.ServeHTTP(w, r)
			return
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			h.requestProblem(w, r, err)
			return
		}
		if media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); len(raw) > 0 && r.Header.Get("Content-Type") != "" && (err != nil || media != "application/json") {
			if !h.refuseCaller(w, r) {
				problem(w, r, http.StatusUnsupportedMediaType, "unsupported_media_type", "Use application/json.")
			}
			return
		}
		if h.Log.Enabled(r.Context(), slog.LevelDebug) {
			if unknown := unknownProperties(raw, typ, "", nil); len(unknown) > 0 {
				h.Log.DebugContext(r.Context(), "request body has properties the API ignores", "request_id", RequestID(r.Context()), "route", route, "properties", unknown)
			}
		}
		r = r.WithContext(context.WithValue(r.Context(), requestBodyKey{}, requestBody{raw, typ}))
		r.Body = io.NopCloser(bytes.NewReader(raw))
		next.ServeHTTP(w, r)
	})
}

// requestProblem answers a request that could not be read.
func (h *handlers) requestProblem(w http.ResponseWriter, r *http.Request, err error) {
	var oversized *http.MaxBytesError
	if errors.As(err, &oversized) {
		bodyTooLarge(w, r)
		return
	}
	if h.refuseCaller(w, r) {
		return
	}
	title, field := "Malformed request.", api.FieldError{}
	say := func(name, code, message string) { field = api.FieldError{Field: name, Code: code, Message: &message} }
	var (
		header  *api.RequiredHeaderError
		missing *api.RequiredParamError
		format  *api.InvalidParamFormatError
		many    *api.TooManyValuesForParamError
	)
	switch body, _ := r.Context().Value(requestBodyKey{}).(requestBody); {
	case errors.As(err, &header):
		// A required header (Idempotency-Key) is named, as the If-Match problems are.
		title = "Send the " + header.ParamName + " header."
		say(header.ParamName, "required", title)
	case errors.As(err, &missing):
		say(missing.ParamName, "required", "Send this parameter.")
	case errors.As(err, &format):
		say(format.ParamName, "invalid", parameterRule(format.Err))
	case errors.As(err, &many):
		say(many.ParamName, "too_many", "Send it once.")
	case body.typ == nil:
	case len(bytes.TrimSpace(body.raw)) == 0:
		title = "Send a JSON body."
	case !json.Valid(body.raw):
		title = "The request body is not valid JSON."
	default:
		if path, message, found := badProperty(body.raw, body.typ, ""); found {
			say(path, "invalid", message)
		}
	}
	pb := api.Problem{Type: "about:blank", Title: title, Status: http.StatusBadRequest, Code: "bad_request", RequestId: RequestID(r.Context())}
	if field.Field != "" {
		pb.FieldErrors = &[]api.FieldError{field}
		if title == "Malformed request." {
			detail := field.Field + ": " + *field.Message
			pb.Detail = &detail
		}
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(http.StatusBadRequest)
	_ = json.NewEncoder(w).Encode(pb)
}

func bodyTooLarge(w http.ResponseWriter, r *http.Request) {
	problem(w, r, http.StatusRequestEntityTooLarge, "body_too_large", "The request body is too large.")
}

const (
	useUUID     = "Use a UUID, such as 0190d1c2-7b8a-7cde-8f01-23456789abcd."
	useDate     = "Use a date that exists, such as 2026-02-28."
	useDateTime = "Use a date and time with a time zone, such as 2026-02-28T09:00:00Z."
	useBoolean  = "Use true or false."
	useNumber   = "Use a number."
	useInteger  = "Use a whole number."
)

// parameterRule says what a path, query or header parameter takes, from the error of reading it.
func parameterRule(err error) string {
	var number *strconv.NumError
	var date *time.ParseError
	switch {
	case errors.As(err, &number) && number.Func == "ParseBool":
		return useBoolean
	case errors.As(err, &number):
		return useInteger
	case errors.As(err, &date) && date.Layout == time.DateOnly:
		return useDate
	case errors.As(err, &date):
		return useDateTime
	case strings.Contains(strings.ToLower(err.Error()), "uuid"):
		return useUUID
	}
	return "It is not in the right format."
}

var unmarshaler = reflect.TypeFor[json.Unmarshaler]()

// inner strips what the contract's generated types wrap a value in: pointers and nullables.
func inner(t reflect.Type) reflect.Type {
	for t.Kind() == reflect.Pointer || t.Kind() == reflect.Map && t.Key().Kind() == reflect.Bool { // nullable.Nullable is a map[bool]T
		t = t.Elem()
	}
	return t
}

// plainObject reports a struct read property by property, not by code of its own.
func plainObject(t reflect.Type) bool {
	return t.Kind() == reflect.Struct && !reflect.PointerTo(t).Implements(unmarshaler)
}

// property finds the struct field a JSON property is read into, in any letter case as encoding/json does.
func property(t reflect.Type, name string) (reflect.Type, bool) {
	for i := range t.NumField() {
		if tag, _, _ := strings.Cut(t.Field(i).Tag.Get("json"), ","); tag != "" && tag != "-" && strings.EqualFold(tag, name) {
			return t.Field(i).Type, true
		}
	}
	return nil, false
}

func join(path, name string) string {
	if path == "" {
		return name
	}
	return path + "." + name
}

// badProperty finds the first property, in name order, that does not read as its type, and says what it
// takes. The path is empty for the body itself.
func badProperty(raw json.RawMessage, t reflect.Type, path string) (string, string, bool) {
	t = inner(t)
	if string(bytes.TrimSpace(raw)) == "null" || json.Unmarshal(raw, reflect.New(t).Interface()) == nil {
		return "", "", false
	}
	switch {
	case plainObject(t):
		var object map[string]json.RawMessage
		if json.Unmarshal(raw, &object) != nil {
			return cmp.Or(path, "body"), "Use an object" + properties(t) + ".", true
		}
		for _, name := range sortedKeys(object) {
			if typ, ok := property(t, name); ok {
				if at, message, found := badProperty(object[name], typ, join(path, name)); found {
					return at, message, true
				}
			}
		}
	case t.Kind() == reflect.Slice && t.Elem().Kind() != reflect.Uint8:
		var list []json.RawMessage
		if json.Unmarshal(raw, &list) != nil {
			return cmp.Or(path, "body"), "Use a list.", true
		}
		for i, item := range list {
			if at, message, found := badProperty(item, t.Elem(), fmt.Sprintf("%s[%d]", path, i)); found {
				return at, message, true
			}
		}
	}
	return cmp.Or(path, "body"), valueRule(t), true
}

// properties names an object's few properties, so a value sent without its wrapper is easy to put right.
func properties(t reflect.Type) string {
	var names []string
	for i := range t.NumField() {
		if tag, _, _ := strings.Cut(t.Field(i).Tag.Get("json"), ","); tag != "" && tag != "-" {
			names = append(names, tag)
		}
	}
	if len(names) == 0 || len(names) > 3 {
		return ""
	}
	return " with " + strings.Join(names, ", ")
}

func valueRule(t reflect.Type) string {
	switch t {
	case reflect.TypeFor[uuid.UUID]():
		return useUUID
	case reflect.TypeFor[openapi.Date]():
		return useDate
	case reflect.TypeFor[time.Time]():
		return useDateTime
	}
	switch t.Kind() {
	case reflect.String:
		return "Use text."
	case reflect.Bool:
		return useBoolean
	case reflect.Int, reflect.Int32, reflect.Int64:
		return useInteger
	case reflect.Float32, reflect.Float64:
		return useNumber
	}
	return "It is not in the right format."
}

// unknownProperties lists the names, never the values, of properties the contract does not have, at
// most 20 of them and each cut short: names come from the client too.
func unknownProperties(raw json.RawMessage, t reflect.Type, path string, out []string) []string {
	t = inner(t)
	if len(out) >= 20 {
		return out
	}
	switch {
	case plainObject(t):
		var object map[string]json.RawMessage
		if json.Unmarshal(raw, &object) != nil {
			return out
		}
		for _, name := range sortedKeys(object) {
			if typ, ok := property(t, name); ok {
				out = unknownProperties(object[name], typ, join(path, name), out)
			} else if len(out) < 20 {
				out = append(out, join(path, name[:min(len(name), 60)]))
			}
		}
	case t.Kind() == reflect.Slice && t.Elem().Kind() != reflect.Uint8:
		var list []json.RawMessage
		if json.Unmarshal(raw, &list) != nil {
			return out
		}
		for i, item := range list {
			out = unknownProperties(item, t.Elem(), fmt.Sprintf("%s[%d]", path, i), out)
		}
	}
	return out
}

func sortedKeys(m map[string]json.RawMessage) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
