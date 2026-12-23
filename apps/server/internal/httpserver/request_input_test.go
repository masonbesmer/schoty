package httpserver

import (
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"schoty/internal/api"

	"github.com/go-chi/chi/v5"
)

// contractOperation is one operation of the contract, read from its text: the server does not carry
// the document, and these tests only need a few lines of each operation.
type contractOperation struct{ route, id, block string }

func contractOperations(t *testing.T) []contractOperation {
	t.Helper()
	raw, err := os.ReadFile("../../../../packages/api-contract/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	_, paths, _ := strings.Cut(string(raw), "\npaths:\n")
	paths, _, _ = strings.Cut(paths, "\ncomponents:\n")
	var (
		path      = regexp.MustCompile(`^  (/\S*):$`)
		method    = regexp.MustCompile(`^    (get|post|put|patch|delete):$`)
		operation = regexp.MustCompile(`^      operationId: (\S+)$`)
		at        string
		out       []contractOperation
	)
	for line := range strings.SplitSeq(paths, "\n") {
		if m := path.FindStringSubmatch(line); m != nil {
			at = m[1]
		} else if m := method.FindStringSubmatch(line); m != nil {
			out = append(out, contractOperation{route: strings.ToUpper(m[1]) + " /api/v4" + at})
		} else if len(out) > 0 {
			op := &out[len(out)-1]
			if m := operation.FindStringSubmatch(line); m != nil {
				op.id = m[1]
			}
			op.block += line + "\n"
		}
	}
	if len(out) < 300 {
		t.Fatalf("read only %d operations", len(out))
	}
	return out
}

// The caller comes first on every operation that needs one, so the exceptions must be exactly those
// the contract makes.
func TestPublicRoutesMatchContract(t *testing.T) {
	for _, op := range contractOperations(t) {
		public := strings.Contains(op.block, "      security: []\n") || strings.Contains(op.block, "        - {}\n")
		if publicRoutes[op.route] != public {
			t.Errorf("%s: public %v in the contract, %v here", op.route, public, publicRoutes[op.route])
		}
	}
}

// Operations that need a recent sign-in say so in the contract, and those of a workspace check the
// caller's role before asking for a password.
func TestRecentAuthMatchesContract(t *testing.T) {
	marked := map[string]bool{}
	for _, op := range contractOperations(t) {
		if strings.Contains(op.block, "      x-recent-auth: ") {
			marked[op.route] = true
		}
	}
	for route := range recentAuthPermission {
		if !marked[route] {
			t.Errorf("%s needs a recent sign-in here but is not marked x-recent-auth", route)
		}
	}
	// UpdateWorkspace, UpdatePublication and the instance's own operations check inside their transaction
	// or after the administrator check.
	elsewhere := []string{"PATCH /api/v4/workspaces/{workspace}", "PUT /api/v4/workspaces/{workspace}/projects/{project}/publications/{publication}",
		"POST /api/v4/workspaces", "POST /api/v4/workspaces/import", "DELETE /api/v4/admin/invites/{invite}"}
	for route := range marked {
		if _, ok := recentAuthPermission[route]; !ok && !slices.Contains(elsewhere, route) {
			t.Errorf("%s is marked x-recent-auth but recentAuthPermission does not have it", route)
		}
	}
}

func TestJSONBodiesCoverContract(t *testing.T) {
	r := chi.NewRouter()
	api.HandlerWithOptions(api.Unimplemented{}, api.ChiServerOptions{BaseRouter: r, BaseURL: "/api/v4"})
	inputs := operationInputs(r)
	n := 0
	for _, op := range contractOperations(t) {
		request, _, _ := strings.Cut(op.block, "      responses:\n")
		takesJSON := strings.Contains(request, "      requestBody:\n") && strings.Contains(request, "          application/json:\n")
		if ok := inputs[op.route].body != nil; ok != takesJSON {
			t.Errorf("%s (%s): takes JSON %v, body type found %v", op.route, op.id, takesJSON, ok)
		} else if ok {
			n++
		}
	}
	if n < 100 {
		t.Fatalf("only %d operations with a JSON body", n)
	}
}

func TestBadPropertyNamesTheField(t *testing.T) {
	typ := reflect.TypeFor[api.UpdateIssueJSONRequestBody]()
	for body, want := range map[string]string{
		`{"title":123}`: "title: Use text.",
		`{"milestoneId":"0190d1c2-7b8a-7cde-8f01-23456789abcd"}`: "milestoneId: Use an object with value.",
		`{"milestoneId":{"value":"m1"}}`:                         "milestoneId.value: " + useUUID,
		`{"dueDate":{"value":"2026-02-30"}}`:                     "dueDate.value: " + useDate,
		`{"assigneeIds":["nope"]}`:                               "assigneeIds[0]: " + useUUID,
		`{"assigneeIds":{}}`:                                     "assigneeIds: Use a list.",
		`[]`:                                                     "body: Use an object.",
		`{"title":"fine","dueDate":{"value":null}}`:              "",
	} {
		got := ""
		if path, message, found := badProperty([]byte(body), typ, "", readingBudget([]byte(body))); found {
			got = path + ": " + message
		}
		if got != want {
			t.Errorf("%s: %q, want %q", body, got, want)
		}
	}
	token := reflect.TypeFor[api.CreateMyAPITokenJSONRequestBody]()
	if path, message, _ := badProperty([]byte(`{"name":"x","scopes":[],"expiresAt":"2027-01-01"}`), token, "", readingBudget(nil)); path != "expiresAt" || message != useDateTime {
		t.Errorf("date-time: %s %s", path, message)
	}
}

// The names of query parameters come from the generated code; the contract's text has the ones written in place.
func TestQueryNamesCoverContract(t *testing.T) {
	r := chi.NewRouter()
	api.HandlerWithOptions(api.Unimplemented{}, api.ChiServerOptions{BaseRouter: r, BaseURL: "/api/v4"})
	inputs := operationInputs(r)
	named := regexp.MustCompile(`(?m)^        - name: (\S+)\n          in: query$`)
	n := 0
	for _, op := range contractOperations(t) {
		input, ok := inputs[op.route]
		if !ok || (input.query == nil) != anyQuery[op.route] {
			t.Errorf("%s: found %v, takes any query %v", op.route, ok, input.query == nil)
		}
		for _, m := range named.FindAllStringSubmatch(op.block, -1) {
			if n++; input.query != nil && !input.query[m[1]] {
				t.Errorf("%s does not take %s", op.route, m[1])
			}
		}
	}
	if n < 15 || !inputs["GET /api/v4/workspaces/{workspace}/labels"].query["limit"] {
		t.Fatalf("read only %d parameters", n)
	}
}

// Properties are refused by path, never with their values, and the list is bounded.
func TestRefusedProperties(t *testing.T) {
	issue, create := reflect.TypeFor[api.UpdateIssueJSONRequestBody](), reflect.TypeFor[api.CreateIssueJSONRequestBody]()
	automation := reflect.TypeFor[api.CreateAutomationJSONRequestBody]()
	for _, tc := range []struct {
		typ  reflect.Type
		body string
		want []string
	}{
		{issue, `{"title":"x","projectIds":["secret"],"milestoneId":{"milestone":"secret"},"assigneeIds":[]}`, []string{"projectIds unknown_property", "milestoneId.milestone unknown_property"}},
		{issue, `{"Title":"x"}`, []string{"Title unknown_property"}},
		{issue, `{"title":"a","title":"b","dueDate":{"value":null,"\u0076alue":"2026-01-01"}}`, []string{"title duplicate_property", "dueDate.value duplicate_property"}},
		{issue, `{"customFields":[{"fieldId":"x","value":{"text":"a"}},{"fieldId":"x","value":{"txt":"a"}}]}`, []string{"customFields[1].value.txt unknown_property"}},
		// A document's attributes are open, its nodes are not; a name still comes once everywhere.
		{create, `{"description":{"type":"doc","content":[{"type":"later","attrs":{"new":{"deep":[1e999]}},"content":[{"type":"text","txt":"x"}]}]}}`, []string{"description.content[0].content[0].txt unknown_property"}},
		{create, `{"description":{"content":[{"attrs":{"a":{"b":1,"b":2}}}]}}`, []string{"description.content[0].attrs.a.b duplicate_property"}},
		{automation, `{"draft":{"layout":{"any step":{"x":1,"y":2,"z":3}}}}`, []string{"draft.layout.any step.z unknown_property"}},
		// What does not fit its type is for badProperty to say.
		{issue, `{"title":{"a":1},"assigneeIds":{"a":1},"dueDate":[{"a":1}]}`, nil},
		{issue, `null`, nil},
	} {
		var got []string
		for _, f := range refusedProperties([]byte(tc.body), tc.typ) {
			got = append(got, f.Field+" "+f.Code)
			if strings.Contains(*f.Message, "secret") {
				t.Errorf("a value in %q", *f.Message)
			}
		}
		if !slices.Equal(got, tc.want) {
			t.Errorf("%s: %q, want %q", tc.body, got, tc.want)
		}
	}
	many := `{"` + strings.Repeat("é", 500) + `":1`
	for i := range 40 {
		many += `,"x` + strings.Repeat("y", i) + `":1`
	}
	got := refusedProperties([]byte(many+"}"), issue)
	if len(got) != maxNamed || slices.ContainsFunc(got, func(f api.FieldError) bool { return len([]rune(f.Field)) > 61 }) {
		t.Errorf("not bounded: %d names", len(got))
	}
}

// A refusal costs no more than reading the body a few times, and says little, however deep or large the body is.
func TestRefusalsAreBounded(t *testing.T) {
	const depth = 9000
	name := strings.Repeat("n", 60)
	inner := `{"a":1` + strings.Repeat(`,"a":1`, 30) + `}`
	deep := `{"unknown":` + strings.Repeat(`{"`+name+`":`, depth) + inner + strings.Repeat("}", depth) + `}`
	start := time.Now()
	refused := refusedProperties([]byte(deep), reflect.TypeFor[api.IssueCreate]())
	if len(refused) != maxNamed {
		t.Errorf("%d refused", len(refused))
	}
	for _, f := range refused {
		if len(f.Field) > (maxSteps+2)*(len(name)+4) {
			t.Fatalf("a path of %d bytes", len(f.Field))
		}
	}
	if last := refused[len(refused)-1].Field; !strings.HasPrefix(last, "unknown."+name) || !strings.HasSuffix(last, ".….a") {
		t.Errorf("path %q", last)
	}
	// One wrong value under many levels of a type that contains itself.
	node := `{"type":5,"text":"` + strings.Repeat("x", 800_000) + `"}`
	levels := strings.Repeat(`{"type":"blockquote","content":[`, 3000) + node + strings.Repeat("]}", 3000)
	body := []byte(`{"description":{"type":"doc","schemaVersion":1,"content":[` + levels + `]}}`)
	budget := readingBudget(body)
	if path, _, found := badProperty(body, reflect.TypeFor[api.IssuePatch](), "", budget); !found || !strings.HasPrefix(path, "description.content[0].content[0]") || len(path) > 1000 {
		t.Errorf("found %t at %.200q", found, path)
	}
	if *budget < -len(body)-1000 {
		t.Errorf("read %d bytes over", -*budget)
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("took %s", took)
	}
}

func TestArgumentProblem(t *testing.T) {
	const end = " (validation_failed, 422)"
	for text, want := range map[string]string{
		`validating root: required: missing properties: ["issue" "expectedVersion"]`:                                           "Give issue, expectedVersion.",
		`validating root: validating /properties/priority: enum: x does not equal any of: [none low medium high urgent <nil>]`: "priority must be one of none, low, medium, high, urgent.",
		`validating root: validating /properties/title: maxLength: "aaa" contains 501 Unicode code points, more than 500`:      "title must be at most 500 characters.",
		`validating root: validating /properties/limit: maximum: 51 is greater than 50.000000`:                                 "limit must be at most 50.",
		`validating root: validating /properties/limit: type: x has type "string", want "integer"`:                             "limit must be a whole number.",
		`validating root: validating /properties/title: type: 1 has type "integer", want one of ["null" "string"]`:             "title must be text.",
		`validating root: unexpected additional properties ["nope"]`:                                                           "Unknown argument nope.",
		`unmarshaling: surprise`: "The arguments do not match the tool's schema.",
	} {
		if got := argumentProblem(text); got != want+end {
			t.Errorf("%s\n got %s\nwant %s", text, got, want+end)
		}
	}
}
