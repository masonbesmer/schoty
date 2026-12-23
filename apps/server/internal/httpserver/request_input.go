package httpserver

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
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
	"GET /api/v4/health":                                 true,
	"GET /api/v4/ready":                                  true,
	"GET /api/v4/instance":                               true,
	"GET /api/v4/public/boards/{token}":                  true,
	"GET /api/v4/public/boards/s/{slug}":                 true,
	"POST /api/v4/setup":                                 true,
	"POST /api/v4/auth/login":                            true,
	"POST /api/v4/invites/redeem":                        true,
	"POST /api/v4/auth/password-reset":                   true,
	"POST /api/v4/auth/passkey/options":                  true,
	"POST /api/v4/auth/passkey":                          true,
	"GET /api/v4/auth/authorize":                         true,
	"POST /api/v4/auth/token":                            true,
	"GET /api/v4/auth/oidc/start":                        true,
	"GET /api/v4/auth/oidc/callback":                     true,
	"POST /api/v4/workspaces/{workspace}/invites/redeem": true,
}

// headAsGet serves HEAD on an API route as its GET without the body, which net/http drops. The method
// is changed before routing, so every check keyed by method and route sees the GET it stands for.
func headAsGet(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead && strings.HasPrefix(r.URL.Path, "/api/v4/") && r.URL.Path != "/api/v4/events" {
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

// operationInput is what the contract lets a request of one operation carry: the type of its JSON body, if it
// takes one, and the names of its query parameters, nil when it takes any.
type operationInput struct {
	body  reflect.Type
	query map[string]bool
}

// anyQuery are the operations another party sends people to with parameters of its own: OAuth 2.0 (RFC 6749, 3.1 and
// 4.1.2) has both sides ignore the ones they do not know.
var anyQuery = map[string]bool{
	"GET /api/v4/auth/authorize":     true,
	"GET /api/v4/auth/oidc/callback": true,
}

// operationInputs reads each route's input from the generated code. The generated router registers the wrapper method
// named after the operation, and the strict interface's method of that name has the types.
func operationInputs(routes chi.Routes) map[string]operationInput {
	operations := reflect.TypeFor[api.StrictServerInterface]()
	out := map[string]operationInput{}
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
		var input operationInput
		if body, ok := op.Type.In(1).FieldByName("Body"); ok && body.Type.Kind() == reflect.Pointer && body.Type.Elem().PkgPath() != "mime/multipart" {
			input.body = body.Type.Elem()
		}
		if !anyQuery[method+" "+route] {
			input.query = map[string]bool{}
			if params, ok := op.Type.In(1).FieldByName("Params"); ok {
				for i := range params.Type.NumField() { // headers have no form tag
					if tag, _, _ := strings.Cut(params.Type.Field(i).Tag.Get("form"), ","); tag != "" {
						input.query[tag] = true
					}
				}
			}
		}
		out[method+" "+route] = input
		return nil
	})
	return out
}

// checkInput refuses a request that carries what its operation does not take: query parameters and JSON properties
// the contract does not have, a property sent twice, or a body of another media type. Ignoring them would do
// something other than what was asked. It reads the JSON body itself, so that a later refusal can name the property
// at fault.
func (h *handlers) checkInput(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		input, ok := h.inputs[r.Method+" "+chi.RouteContext(r.Context()).RoutePattern()]
		if !ok {
			next.ServeHTTP(w, r)
			return
		}
		if input.query != nil {
			var unknown []api.FieldError
			for _, name := range slices.Sorted(maps.Keys(r.URL.Query())) {
				if !input.query[name] && len(unknown) < maxNamed {
					unknown = append(unknown, fieldError(shortName(name), "unknown_parameter", "This operation has no such parameter."))
				}
			}
			if len(unknown) > 0 {
				h.refuseInput(w, r, "The request has parameters this operation does not take.", unknown)
				return
			}
		}
		if input.body == nil || r.Body == nil {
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
		r = r.WithContext(context.WithValue(r.Context(), requestBodyKey{}, requestBody{raw, input.body}))
		if len(bytes.TrimSpace(raw)) > 0 {
			if !json.Valid(raw) { // the generated decoder stops after the first value and would not see what follows
				h.requestProblem(w, r, errors.New("not one JSON value"))
				return
			}
			if refused := refusedProperties(raw, input.body); len(refused) > 0 {
				title := "The request body has a property more than once."
				if slices.ContainsFunc(refused, func(f api.FieldError) bool { return f.Code == "unknown_property" }) {
					title = "The request body has properties this operation does not take."
				}
				h.refuseInput(w, r, title, refused)
				return
			}
		}
		r.Body = io.NopCloser(bytes.NewReader(raw))
		next.ServeHTTP(w, r)
	})
}

// refuseInput answers a request that carries what its operation does not take, after the caller.
func (h *handlers) refuseInput(w http.ResponseWriter, r *http.Request, title string, fields []api.FieldError) {
	if h.refuseCaller(w, r) {
		return
	}
	badRequest(w, r, title, fields)
}

func fieldError(field, code, message string) api.FieldError {
	return api.FieldError{Field: field, Code: code, Message: &message}
}

// badRequest names each field and what is wrong with it, for programs in fieldErrors and for people in detail.
func badRequest(w http.ResponseWriter, r *http.Request, title string, fields []api.FieldError) {
	pb := api.Problem{Type: "about:blank", Title: title, Status: http.StatusBadRequest, Code: "bad_request", RequestId: RequestID(r.Context())}
	if len(fields) > 0 {
		said := make([]string, len(fields))
		for i, f := range fields {
			said[i] = f.Field + ": " + *f.Message
		}
		pb.FieldErrors = &fields
		if detail := strings.Join(said, " "); *fields[0].Message != title {
			pb.Detail = &detail
		}
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(http.StatusBadRequest)
	_ = json.NewEncoder(w).Encode(pb)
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
	title, fields := "Malformed request.", []api.FieldError(nil)
	say := func(name, code, message string) { fields = []api.FieldError{fieldError(name, code, message)} }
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
		if path, message, found := badProperty(body.raw, body.typ, "", readingBudget(body.raw)); found {
			say(path, "invalid", message)
		}
	}
	badRequest(w, r, title, fields)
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

// property finds the struct field of a JSON property, by its exact name. encoding/json would read it in any letter
// case; refusedProperties refuses the others first, as names the contract does not have.
func property(t reflect.Type, name string) (reflect.Type, bool) {
	for i := range t.NumField() {
		if tag, _, _ := strings.Cut(t.Field(i).Tag.Get("json"), ","); tag != "" && tag != "-" && tag == name {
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

// readingBudget is how many bytes badProperty may read to find what is wrong with a body. Every level of nesting reads
// what is below it again, so a deep and large body would otherwise cost far more than it did to send.
func readingBudget(raw []byte) *int {
	budget := 1<<20 + 8*len(raw)
	return &budget
}

// badProperty finds the first property, in name order, that does not read as its type, and says what it
// takes. The path is empty for the body itself. Out of budget, it names the last place it got to.
func badProperty(raw json.RawMessage, t reflect.Type, path string, budget *int) (string, string, bool) {
	t = inner(t)
	if *budget -= len(raw) + len(path); *budget < 0 {
		return cmp.Or(path, "body"), "It is not in the right format.", true
	}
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
				if at, message, found := badProperty(object[name], typ, join(path, name), budget); found {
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
			if at, message, found := badProperty(item, t.Elem(), fmt.Sprintf("%s[%d]", path, i), budget); found {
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

// maxNamed bounds how many parameters or properties one refusal names, maxSteps how deep it says they are, and
// shortName each name: they are the client's.
const (
	maxNamed = 20
	maxSteps = 10
)

func shortName(name string) string {
	if runes := []rune(name); len(runes) > 60 {
		return string(runes[:60]) + "…"
	}
	return name
}

// refusedProperties lists by path, never with their values, the properties of a valid JSON body that its type does
// not have and those sent twice in one object. Objects the contract leaves open (document attributes, passkey
// credentials, plugin configuration, agent payloads) take any name, once.
func refusedProperties(raw []byte, t reflect.Type) []api.FieldError {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	p := propertyReader{dec: dec}
	p.value(t)
	return p.refused
}

// propertyReader walks a JSON value in one pass, next to the type it is read into.
type propertyReader struct {
	dec     *json.Decoder
	at      []string // the path so far, joined only for a property that is refused
	refused []api.FieldError
}

func (p *propertyReader) refuse(name, code, message string) {
	if p.done() {
		return
	}
	var path strings.Builder
	add := func(step string) {
		if path.Len() > 0 && !strings.HasPrefix(step, "[") {
			path.WriteByte('.')
		}
		path.WriteString(step)
	}
	for _, step := range p.at[:min(len(p.at), maxSteps)] {
		add(step)
	}
	if len(p.at) > maxSteps {
		add("…")
	}
	add(shortName(name))
	p.refused = append(p.refused, fieldError(path.String(), code, message))
}

// done reports that the refusal is full: nothing read after that would change it.
func (p *propertyReader) done() bool { return len(p.refused) >= maxNamed }

// value reads the next value. A nil type is one the contract leaves open, or does not have.
func (p *propertyReader) value(t reflect.Type) {
	if t != nil {
		t = inner(t)
	}
	token, _ := p.dec.Token() // the body is valid JSON, checked before
	switch token {
	case json.Delim('['):
		var item reflect.Type
		if t != nil && t.Kind() == reflect.Slice {
			item = t.Elem()
		}
		for i := 0; !p.done() && p.dec.More(); i++ {
			p.at = append(p.at, "["+strconv.Itoa(i)+"]")
			p.value(item)
			p.at = p.at[:len(p.at)-1]
		}
	case json.Delim('{'):
		seen := map[string]bool{}
		for !p.done() && p.dec.More() {
			token, _ := p.dec.Token()
			name, _ := token.(string)
			var member reflect.Type
			known := true
			switch {
			case t != nil && plainObject(t):
				member, known = property(t, name)
			case t != nil && t.Kind() == reflect.Map:
				member = t.Elem()
			}
			if seen[name] {
				p.refuse(name, "duplicate_property", "Send this property once.")
			} else if !known {
				p.refuse(name, "unknown_property", "This operation has no such property.")
			}
			seen[name] = true
			p.at = append(p.at, shortName(name))
			p.value(member)
			p.at = p.at[:len(p.at)-1]
		}
	default:
		return
	}
	if !p.done() {
		_, _ = p.dec.Token() // the closing delimiter
	}
}

func sortedKeys(m map[string]json.RawMessage) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
