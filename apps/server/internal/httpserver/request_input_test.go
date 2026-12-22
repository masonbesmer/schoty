package httpserver

import (
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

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
			out = append(out, contractOperation{route: strings.ToUpper(m[1]) + " /api/v2" + at})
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
	elsewhere := []string{"PATCH /api/v2/workspaces/{workspace}", "PUT /api/v2/workspaces/{workspace}/projects/{project}/publications/{publication}",
		"POST /api/v2/workspaces", "POST /api/v2/workspaces/import", "DELETE /api/v2/admin/invites/{invite}"}
	for route := range marked {
		if _, ok := recentAuthPermission[route]; !ok && !slices.Contains(elsewhere, route) {
			t.Errorf("%s is marked x-recent-auth but recentAuthPermission does not have it", route)
		}
	}
}

func TestJSONBodiesCoverContract(t *testing.T) {
	r := chi.NewRouter()
	api.HandlerWithOptions(api.Unimplemented{}, api.ChiServerOptions{BaseRouter: r, BaseURL: "/api/v2"})
	bodies := jsonBodies(r)
	n := 0
	for _, op := range contractOperations(t) {
		request, _, _ := strings.Cut(op.block, "      responses:\n")
		takesJSON := strings.Contains(request, "      requestBody:\n") && strings.Contains(request, "          application/json:\n")
		if _, ok := bodies[op.route]; ok != takesJSON {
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
		if path, message, found := badProperty([]byte(body), typ, ""); found {
			got = path + ": " + message
		}
		if got != want {
			t.Errorf("%s: %q, want %q", body, got, want)
		}
	}
	token := reflect.TypeFor[api.CreateMyAPITokenJSONRequestBody]()
	if path, message, _ := badProperty([]byte(`{"name":"x","scopes":[],"expiresAt":"2027-01-01"}`), token, ""); path != "expiresAt" || message != useDateTime {
		t.Errorf("date-time: %s %s", path, message)
	}
}

// Unknown properties are named by path, never with their values, and the list is bounded.
func TestUnknownProperties(t *testing.T) {
	typ := reflect.TypeFor[api.UpdateIssueJSONRequestBody]()
	got := unknownProperties([]byte(`{"title":"x","Title":"y","projectIds":["secret"],"milestoneId":{"milestone":"secret"},"assigneeIds":[]}`), typ, "", nil)
	if want := []string{"milestoneId.milestone", "projectIds"}; !slices.Equal(got, want) {
		t.Errorf("unknown %v, want %v", got, want)
	}
	many := `{"` + strings.Repeat("n", 500) + `":1`
	for i := range 40 {
		many += `,"x` + strings.Repeat("y", i) + `":1`
	}
	got = unknownProperties([]byte(many+"}"), typ, "", nil)
	if len(got) != 20 || slices.ContainsFunc(got, func(s string) bool { return len(s) > 60 }) {
		t.Errorf("not bounded: %d names", len(got))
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
