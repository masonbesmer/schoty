package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"filippo.io/age"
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
		"SCHOTY_BASE_URL":             "https://schoty.example.lan/",
		"SCHOTY_DB_APP_PASSWORD_FILE": write(t, "app", "app-secret-value"),
		"SCHOTY_MASTER_KEY_FILE":      write(t, "mk", base64.StdEncoding.EncodeToString(make([]byte, 32))),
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
	if c.BaseURL.String() != "https://schoty.example.lan" || c.Listen != ":8080" || c.DB.AppPassword != "app-secret-value" {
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
		"SCHOTY_BASE_URL":        "http://schoty.example.lan",
		"SCHOTY_DB_APP_PASSWORD": "inline-secret",
		"SCHOTY_LISTEN":          "8080",
		"SCHOTY_TLS_CERT_FILE":   "/x.pem",
		"SCHOTY_TRUSTED_PROXIES": "10.0.0.0/8, nope",
		"SCHOTY_MASTER_KEY_FILE": write(t, "mk", "short"),
		"SCHOTY_DB_SSLMODE":      "allow",
	}
	_, err := load(env)
	if err == nil {
		t.Fatal("expected errors")
	}
	for _, want := range []string{"SCHOTY_BASE_URL", "SCHOTY_DB_APP_PASSWORD: secrets are only accepted", "SCHOTY_DB_APP_PASSWORD_FILE: required", "SCHOTY_LISTEN", "set both or neither", `"nope"`, "32 random bytes", "SCHOTY_DB_SSLMODE"} {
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
	env["SCHOTY_BASE_URL"] = "http://127.0.0.1:8080"
	if _, err := load(env); err != nil {
		t.Fatal(err)
	}
}

func TestBackupConfig(t *testing.T) {
	env := validEnv(t)
	if c, err := load(env); err != nil || c.Backup.Daily || c.Backup.KeepDaily != 7 || c.Backup.KeepWeekly != 4 {
		t.Fatalf("no target must mean no schedule: %v %v", c, err)
	}
	env["SCHOTY_BACKUP_TARGET"] = "/var/lib/schoty-backups"
	if _, err := load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_DB_OWNER_USER") {
		t.Fatalf("scheduled backups without an owner role must fail: %v", err)
	}
	env["SCHOTY_BACKUP_RUNNER"] = "sidecar"
	if _, err := load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_BACKUP_RUNNER") {
		t.Fatalf("unknown runner must fail: %v", err)
	}
	// With a backup worker the server needs no owner role, nor the S3 settings (ADR 0069).
	env["SCHOTY_BACKUP_RUNNER"] = "worker"
	env["SCHOTY_BACKUP_TARGET"] = "s3://schoty-backups/instance-a"
	c, err := load(env)
	if err != nil || !c.Backup.Daily || c.Redacted()["backup_runner"] != "worker" || c.Redacted()["db_owner"] != "(unset)" {
		t.Fatalf("worker runner: %v %v", c, err)
	}
	if err := c.Backup.StoreComplete(); err == nil {
		t.Fatal("the worker must refuse an s3:// target without credentials")
	}
	// S3 settings that are set are still checked and read with runner=worker (V10-1 G2).
	env["SCHOTY_BACKUP_S3_ENDPOINT"] = "ftp://nas.example.lan"
	if _, err := load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_BACKUP_S3_ENDPOINT") {
		t.Fatalf("bad endpoint with runner=worker: %v", err)
	}
	env["SCHOTY_BACKUP_S3_ENDPOINT"] = "https://nas.example.lan"
	env["SCHOTY_BACKUP_S3_ACCESS_KEY_ID"] = "key"
	env["SCHOTY_BACKUP_S3_SECRET_KEY_FILE"] = write(t, "s3", "s3-secret")
	if c, err = load(env); err != nil || c.Backup.S3Secret != "s3-secret" || c.Backup.StoreComplete() != nil {
		t.Fatalf("complete S3 settings with runner=worker: %v", err)
	}
	for _, k := range []string{"SCHOTY_BACKUP_S3_ENDPOINT", "SCHOTY_BACKUP_S3_ACCESS_KEY_ID", "SCHOTY_BACKUP_S3_SECRET_KEY_FILE"} {
		delete(env, k)
	}
	delete(env, "SCHOTY_BACKUP_RUNNER")
	env["SCHOTY_BACKUP_TARGET"] = "/var/lib/schoty-backups"
	env["SCHOTY_DB_OWNER_USER"] = "schoty_owner"
	env["SCHOTY_DB_OWNER_PASSWORD_FILE"] = write(t, "owner", "owner-secret")
	env["SCHOTY_BACKUP_SCHEDULE"] = "daily@23:05"
	a, _ := age.GenerateX25519Identity()
	b, _ := age.GenerateX25519Identity()
	env["SCHOTY_BACKUP_AGE_RECIPIENTS"] = a.Recipient().String() + ", " + b.Recipient().String()
	c, err = load(env)
	if err != nil || !c.Backup.Daily || c.Backup.Hour != 23 || c.Backup.Minute != 5 || len(c.Backup.Recipients) != 2 {
		t.Fatalf("unexpected %v %v", c, err)
	}
	if !strings.Contains(c.Redacted()["db_owner"], "holds owner credentials") || c.Redacted()["backup_runner"] != "serve" {
		t.Fatalf("redacted owner: %v", c.Redacted())
	}
	env["SCHOTY_BACKUP_TARGET"] = "s3://schoty-backups/instance-a"
	env["SCHOTY_BACKUP_S3_ENDPOINT"] = "http://nas.example.lan:9000"
	env["SCHOTY_BACKUP_SCHEDULE"] = "daily@24:00"
	env["SCHOTY_BACKUP_AGE_RECIPIENTS"] = "not-a-key"
	env["SCHOTY_BACKUP_S3_SECRET_KEY"] = "inline"
	_, err = load(env)
	for _, want := range []string{"SCHOTY_BACKUP_SCHEDULE", "SCHOTY_BACKUP_AGE_RECIPIENTS", "SCHOTY_BACKUP_S3_ENDPOINT", "SCHOTY_BACKUP_S3_ACCESS_KEY_ID", "SCHOTY_BACKUP_S3_SECRET_KEY: secrets are only accepted"} {
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("missing %q in:\n%v", want, err)
		}
	}
}

func TestSMTPConfig(t *testing.T) {
	env := validEnv(t)
	env["SCHOTY_SMTP_URL"] = "smtp://schoty@mail.example.lan"
	env["SCHOTY_SMTP_FROM"] = "Schoty <schoty@example.lan>"
	env["SCHOTY_SMTP_PASSWORD_FILE"] = write(t, "smtp", "smtp-secret-value")
	c, err := load(env)
	if err != nil || !c.SMTP.Enabled() || c.SMTP.Password != "smtp-secret-value" {
		t.Fatalf("%v %+v", err, c.SMTP)
	}
	if v := c.Redacted()["smtp_password"]; v != "(set)" {
		t.Fatalf("redaction: %q", v)
	}
	for _, bad := range []map[string]string{
		{"SCHOTY_SMTP_URL": "smtp://user:inline@mail.example.lan", "SCHOTY_SMTP_FROM": "a@example.lan"},
		{"SCHOTY_SMTP_URL": "ftp://mail.example.lan", "SCHOTY_SMTP_FROM": "a@example.lan"},
		{"SCHOTY_SMTP_FROM": "a@example.lan"},
		{"SCHOTY_SMTP_URL": "smtp://mail.example.lan", "SCHOTY_SMTP_PASSWORD": "inline"},
	} {
		env := validEnv(t)
		for k, v := range bad {
			env[k] = v
		}
		if _, err := load(env); err == nil || !strings.Contains(err.Error(), "SMTP") {
			t.Errorf("%v accepted: %v", bad, err)
		}
	}
}

func TestAIPrivateHosts(t *testing.T) {
	env := validEnv(t)
	env["SCHOTY_AI_PRIVATE_HOSTS"] = " Ollama.lan, 192.168.1.20 ,fd00::1"
	c, err := load(env)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(c.AIPrivateHosts, ",") != "ollama.lan,192.168.1.20,fd00::1" || c.Redacted()["ai_private_hosts"] == "" {
		t.Fatalf("hosts %v", c.AIPrivateHosts)
	}
	for _, bad := range []string{"http://ollama.lan", "ollama.lan:11434"} {
		env["SCHOTY_AI_PRIVATE_HOSTS"] = bad
		if _, err := load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_AI_PRIVATE_HOSTS") {
			t.Fatalf("%s: %v", bad, err)
		}
	}
}

func TestPluginPrivateHosts(t *testing.T) {
	env := validEnv(t)
	c, err := load(env)
	if err != nil || c.PluginPrivateHosts != nil {
		t.Fatalf("default %v: %v", c.PluginPrivateHosts, err)
	}
	env["SCHOTY_PLUGIN_PRIVATE_HOSTS"] = " Hooks.lan, 10.0.0.5 ,fd00::2"
	if c, err = load(env); err != nil {
		t.Fatal(err)
	}
	if strings.Join(c.PluginPrivateHosts, ",") != "hooks.lan,10.0.0.5,fd00::2" || c.Redacted()["plugin_private_hosts"] != "hooks.lan,10.0.0.5,fd00::2" {
		t.Fatalf("hosts %v", c.PluginPrivateHosts)
	}
	for _, bad := range []string{"https://hooks.lan", "hooks.lan:8443", "user@hooks.lan"} {
		env["SCHOTY_PLUGIN_PRIVATE_HOSTS"] = bad
		if _, err := load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_PLUGIN_PRIVATE_HOSTS") {
			t.Fatalf("%s: %v", bad, err)
		}
	}
}

// APNs needs the key file, key ID, team ID and topics together; a partial or invalid set fails.
func TestAPNs(t *testing.T) {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	p8 := write(t, "AuthKey.p8", string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})))
	env := validEnv(t)
	if c, err := load(env); err != nil || c.APNs.Enabled() {
		t.Fatalf("unset: %v %v", c.APNs, err)
	}
	env["SCHOTY_APNS_KEY_FILE"], env["SCHOTY_APNS_KEY_ID"], env["SCHOTY_APNS_TEAM_ID"] = p8, "ABC123DEFG", "TEAM123456"
	env["SCHOTY_APNS_TOPICS"] = " com.example.schoty, dev.schoty.local.schoty "
	c, err := load(env)
	if err != nil || !c.APNs.Enabled() || !c.APNs.Key.Equal(k) {
		t.Fatalf("complete: %v", err)
	}
	if strings.Join(c.APNs.Topics, ",") != "com.example.schoty,dev.schoty.local.schoty" || c.Redacted()["apns_topics"] != "com.example.schoty,dev.schoty.local.schoty" {
		t.Fatalf("topics: %v", c.APNs.Topics)
	}
	for k, v := range c.Redacted() {
		if strings.Contains(v, "PRIVATE") {
			t.Fatalf("%s leaks the key", k)
		}
	}
	for name, change := range map[string]map[string]string{
		"no team":    {"SCHOTY_APNS_TEAM_ID": ""},
		"no key id":  {"SCHOTY_APNS_KEY_ID": ""},
		"bad team":   {"SCHOTY_APNS_TEAM_ID": "team-12345"},
		"no key":     {"SCHOTY_APNS_KEY_FILE": ""},
		"bad key":    {"SCHOTY_APNS_KEY_FILE": write(t, "bad.p8", "not a key")},
		"bad id":     {"SCHOTY_APNS_KEY_ID": "short"},
		"inline":     {"SCHOTY_APNS_KEY": "-----BEGIN PRIVATE KEY-----"},
		"only team":  {"SCHOTY_APNS_KEY_FILE": "", "SCHOTY_APNS_KEY_ID": ""},
		"no topics":  {"SCHOTY_APNS_TOPICS": ""},
		"blank":      {"SCHOTY_APNS_TOPICS": " , "},
		"bad topic":  {"SCHOTY_APNS_TOPICS": "com.example.schoty,bad topic"},
		"live":       {"SCHOTY_APNS_TOPICS": "com.example.schoty.push-type.liveactivity"},
		"only topic": {"SCHOTY_APNS_KEY_FILE": "", "SCHOTY_APNS_KEY_ID": "", "SCHOTY_APNS_TEAM_ID": ""},
	} {
		e := validEnv(t)
		e["SCHOTY_APNS_KEY_FILE"], e["SCHOTY_APNS_KEY_ID"], e["SCHOTY_APNS_TEAM_ID"] = p8, "ABC123DEFG", "TEAM123456"
		e["SCHOTY_APNS_TOPICS"] = "com.example.schoty"
		for k, v := range change {
			e[k] = v
		}
		if _, err := load(e); err == nil || !strings.Contains(err.Error(), "SCHOTY_APNS") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestPublicBoards(t *testing.T) {
	c, err := load(validEnv(t))
	if err != nil || c.PublicBoards || c.Redacted()["public_boards"] != "false" {
		t.Fatalf("default: %v %v", err, c)
	}
	env := validEnv(t)
	env["SCHOTY_PUBLIC_BOARDS"] = "true"
	if c, err = load(env); err != nil || !c.PublicBoards || c.Redacted()["public_boards"] != "true" {
		t.Fatalf("enabled: %v %v", err, c)
	}
	env["SCHOTY_PUBLIC_BOARDS"] = "yes"
	if _, err = load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_PUBLIC_BOARDS") {
		t.Fatalf("invalid value accepted: %v", err)
	}
}

func TestSeedUI(t *testing.T) {
	c, err := load(validEnv(t))
	if err != nil || c.SeedUI || c.Redacted()["seed_ui"] != "false" {
		t.Fatalf("default: %v %v", err, c)
	}
	env := validEnv(t)
	env["SCHOTY_SEED_UI"] = "true"
	if c, err = load(env); err != nil || !c.SeedUI || c.Redacted()["seed_ui"] != "true" {
		t.Fatalf("enabled: %v %v", err, c)
	}
	env["SCHOTY_SEED_UI"] = "1"
	if _, err = load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_SEED_UI") {
		t.Fatalf("invalid value accepted: %v", err)
	}
}

func TestDBMaxConns(t *testing.T) {
	c, err := load(validEnv(t))
	if err != nil || c.DB.MaxConns != 50 || c.Redacted()["db_max_conns"] != "50" {
		t.Fatalf("default: %v %v", err, c)
	}
	env := validEnv(t)
	env["SCHOTY_DB_MAX_CONNS"] = "80"
	if c, err = load(env); err != nil || c.DB.MaxConns != 80 || c.Redacted()["db_max_conns"] != "80" {
		t.Fatalf("set: %v %v", err, c)
	}
	for _, bad := range []string{"0", "-1", "1001", "many"} {
		env["SCHOTY_DB_MAX_CONNS"] = bad
		if _, err = load(env); err == nil || !strings.Contains(err.Error(), "SCHOTY_DB_MAX_CONNS") {
			t.Fatalf("%q accepted: %v", bad, err)
		}
	}
}

func TestSeedStarter(t *testing.T) {
	c, err := load(validEnv(t))
	if err != nil || c.SeedStarter {
		t.Fatalf("default must start empty: %v %v", c.SeedStarter, err)
	}
	env := validEnv(t)
	env["SCHOTY_SEED_STARTER"] = "true"
	if c, err = load(env); err != nil || !c.SeedStarter {
		t.Fatalf("true: %v %v", c.SeedStarter, err)
	}
	env["SCHOTY_SEED_STARTER"] = "yes"
	if _, err = load(env); err == nil {
		t.Fatal("expected error")
	}
}
