package config

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, name, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte(content+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func validEnv(t *testing.T) map[string]string {
	return map[string]string{
		"ATLAS_BASE_URL":             "https://atlas.example.lan/",
		"ATLAS_DB_APP_PASSWORD_FILE": write(t, "app", "app-secret-value"),
		"ATLAS_MASTER_KEY_FILE":      write(t, "mk", base64.StdEncoding.EncodeToString(make([]byte, 32))),
	}
}

func load(env map[string]string) (*Config, error) {
	return Load(func(k string) string { return env[k] })
}

func TestValidConfigAndRedaction(t *testing.T) {
	c, err := load(validEnv(t))
	if err != nil {
		t.Fatal(err)
	}
	if c.BaseURL.String() != "https://atlas.example.lan" || c.Listen != ":8080" || c.DB.AppPassword != "app-secret-value" {
		t.Fatalf("unexpected %+v", c)
	}
	for k, v := range c.Redacted() {
		if strings.Contains(v, "app-secret-value") {
			t.Fatalf("%s leaks secret", k)
		}
	}
}

func TestInvalidConfigReportsEveryProblem(t *testing.T) {
	env := map[string]string{
		"ATLAS_BASE_URL":        "http://atlas.example.lan",
		"ATLAS_DB_APP_PASSWORD": "inline-secret",
		"ATLAS_LISTEN":          "8080",
		"ATLAS_TLS_CERT_FILE":   "/x.pem",
		"ATLAS_TRUSTED_PROXIES": "10.0.0.0/8, nope",
		"ATLAS_MASTER_KEY_FILE": write(t, "mk", "short"),
		"ATLAS_DB_SSLMODE":      "allow",
	}
	_, err := load(env)
	if err == nil {
		t.Fatal("expected errors")
	}
	for _, want := range []string{"ATLAS_BASE_URL", "ATLAS_DB_APP_PASSWORD: secrets are only accepted", "ATLAS_DB_APP_PASSWORD_FILE: required", "ATLAS_LISTEN", "set both or neither", `"nope"`, "32 random bytes", "ATLAS_DB_SSLMODE"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("missing %q in:\n%v", want, err)
		}
	}
	if strings.Contains(err.Error(), "inline-secret") {
		t.Fatal("error message leaks secret")
	}
}

func TestLoopbackHTTPAllowed(t *testing.T) {
	env := validEnv(t)
	env["ATLAS_BASE_URL"] = "http://127.0.0.1:8080"
	if _, err := load(env); err != nil {
		t.Fatal(err)
	}
}
