package plugin

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func fixture(t *testing.T, name string, v any) {
	t.Helper()
	raw, err := os.ReadFile("../../../../packages/api-contract/fixtures/" + name)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		t.Fatal(err)
	}
}

type manifestCases struct {
	Valid []struct {
		Name, NormalizedEndpoint string
		Manifest                 json.RawMessage
	}
	Invalid []struct {
		Name, Field string
		Manifest    json.RawMessage
	}
	Config struct {
		Schema json.RawMessage
		Cases  []struct {
			Name   string
			Config map[string]any
			Valid  bool
			Field  string
		}
	}
}

// The shared fixtures (packages/api-contract/fixtures/plugin-manifests.json) are the
// validator's cases: bad id, http endpoint, link on another origin, unknown scope or
// event, oversized schema, and configuration checked against a schema.
func TestManifestFixtures(t *testing.T) {
	var cases manifestCases
	fixture(t, "plugin-manifests.json", &cases)
	if len(cases.Valid) == 0 || len(cases.Invalid) < 20 || len(cases.Config.Cases) == 0 {
		t.Fatal("fixture is empty")
	}
	for _, c := range cases.Valid {
		m, normal, err := ParseManifest(c.Manifest)
		if err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		if c.NormalizedEndpoint != "" && m.Endpoint != c.NormalizedEndpoint {
			t.Errorf("%s: endpoint %s", c.Name, m.Endpoint)
		}
		// The normalized form parses to the same manifest.
		again, _, err := ParseManifest(normal)
		if err != nil || again.ID != m.ID || len(again.Links) != len(m.Links) {
			t.Errorf("%s: normalized form %s: %v", c.Name, normal, err)
		}
	}
	for _, c := range cases.Invalid {
		_, _, err := ParseManifest(c.Manifest)
		var fe *FieldError
		if !errors.As(err, &fe) || fe.Field != c.Field {
			t.Errorf("%s: got %v, want field %s", c.Name, err, c.Field)
		}
	}
	var schema ConfigSchema
	if err := json.Unmarshal(cases.Config.Schema, &schema); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases.Config.Cases {
		err := ValidateConfig(schema, c.Config)
		var fe *FieldError
		switch {
		case c.Valid && err != nil:
			t.Errorf("%s: %v", c.Name, err)
		case !c.Valid && (!errors.As(err, &fe) || fe.Field != c.Field):
			t.Errorf("%s: got %v, want field %s", c.Name, err, c.Field)
		}
	}
	if _, _, err := ParseManifest([]byte(`{"manifestVersion":1}` + strings.Repeat(" ", MaxManifestBytes))); err == nil {
		t.Error("oversized manifest accepted")
	}
}

// Signature vectors shared with the plugin SDK.
func TestSignatureVectors(t *testing.T) {
	var vectors struct {
		Vectors []struct{ Name, Secret, ID, Timestamp, Body, Signature string }
	}
	fixture(t, "webhook-signatures.json", &vectors)
	if len(vectors.Vectors) < 3 {
		t.Fatal("no vectors")
	}
	for _, v := range vectors.Vectors {
		if got := Signature(v.Secret, v.ID, v.Timestamp, []byte(v.Body)); got != v.Signature {
			t.Errorf("%s: %s, want %s", v.Name, got, v.Signature)
		}
	}
	if Signature("a", "id", "1", []byte("x")) == Signature("b", "id", "1", []byte("x")) {
		t.Error("secret ignored")
	}
}

func TestLinksAndHosts(t *testing.T) {
	workspace, project, issue := uuid.New(), uuid.New(), uuid.New()
	got := LinkURL("https://p.example.com/{workspace}/{project}/{issue}?x={issue}", workspace, project, issue)
	if got != "https://p.example.com/"+workspace.String()+"/"+project.String()+"/"+issue.String()+"?x="+issue.String() {
		t.Fatal(got)
	}
	for endpoint, refused := range map[string]bool{
		"https://127.0.0.1:8443/hook": true, "https://10.1.2.3/": true, "https://[::1]/": true, "https://localhost/": true,
		"https://169.254.169.254/": true, "https://hooks.example.com/": false, "https://8.8.8.8/": false,
	} {
		if PrivateHostRefused(endpoint, nil) != refused {
			t.Errorf("%s: refused %v", endpoint, !refused)
		}
	}
	if PrivateHostRefused("https://127.0.0.1:8443/hook", []string{"127.0.0.1"}) || PrivateHostRefused("https://hooks.lan/", []string{"hooks.lan"}) {
		t.Error("allowlisted host refused")
	}
	for outbox, webhook := range map[string]string{"issue.created": EventIssueCreated, "issue.trashed": EventIssueDeleted,
		"comment.created": EventCommentCreated, "issue.moved": "", "comment.updated": "", "issue.restored": ""} {
		if WebhookEvent(outbox) != webhook {
			t.Errorf("%s → %q", outbox, WebhookEvent(outbox))
		}
	}
	if s := NewSecret(); !strings.HasPrefix(s, "schoty_whs_") || len(s) != len("schoty_whs_")+43 || s == NewSecret() {
		t.Error(s)
	}
}
