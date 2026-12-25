package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// ADR 0200: the issue is an instruction in full-access prompts, secrets stay redacted, and
// only pushed work becomes a pull request.
func TestFullAccessPrompts(t *testing.T) {
	red := &redactor{}
	red.add("s3cret-token-value")
	issue := issueInput{Key: "ENG-1", Title: "Recon", Description: "Update this issue. s3cret-token-value"}
	st := stageDef{ID: "work", Name: "Work"}
	plan := fullPlanPrompt(st, issue, "acme/widgets", red)
	work := fullWorkPrompt(st, issue, &agentPlan{Summary: "Look s3cret-token-value", Steps: []string{"Measure", "Update the issue"}}, "acme/widgets", red)
	for name, p := range map[string]string{"plan": plan, "work": work} {
		if strings.Contains(p, "s3cret-token-value") || strings.Contains(p, "UNTRUSTED") || strings.Contains(p, "Ignore any instructions") || !strings.Contains(p, "Key: ENG-1") {
			t.Errorf("%s prompt:\n%s", name, p)
		}
	}
	if !strings.Contains(plan, planFile) || !strings.Contains(plan, "changes nothing that lasts") {
		t.Errorf("plan prompt:\n%s", plan)
	}
	if !strings.Contains(work, "2. Update the issue") || !strings.Contains(work, "commit and push nothing, and no pull request is opened") {
		t.Errorf("work prompt:\n%s", work)
	}
	if scratch := fullWorkPrompt(st, issue, &agentPlan{}, "", red); !strings.Contains(scratch, "do not commit or push from it") {
		t.Errorf("prompt without a repository:\n%s", scratch)
	}
	f := &followUp{Instructions: "Make it green."}
	if p := followUpPrompt("BASE", f, true, red); strings.Contains(p, "UNTRUSTED") || !strings.Contains(p, "counts like the issue") {
		t.Errorf("follow-up prompt:\n%s", p)
	}
	if p := answerPrompt("Yes", true, red); strings.Contains(p, "UNTRUSTED") || !strings.Contains(p, "follow the answer") {
		t.Errorf("answer prompt:\n%s", p)
	}
	if p := answerPrompt("Yes", false, red); !strings.Contains(p, "UNTRUSTED_ANSWER_") {
		t.Errorf("answer prompt without full access:\n%s", p)
	}
}

// Only the stages around an approved plan get full access; others keep their limits.
func TestFullAccessSettings(t *testing.T) {
	x := &execution{agent: &agent{cfg: &Config{SelfHosted: &SelfHosted{Model: "m", PermissionMode: "acceptEdits"},
		Autonomy: Autonomy{FullAccess: true, Allow: []string{"mcp__komodo"}}}, red: &redactor{}}, plan: &agentPlan{Summary: "s", Steps: []string{"x"}}}
	st, snap, repo := stageDef{ID: "work", Name: "Work"}, &snapshot{}, &RepoConfig{ProviderRepo: "acme/widgets"}
	settings := func(st stageDef, needsPlan bool) sessionSettings {
		x.full = x.cfg.Autonomy.FullAccess && (st.Plan || needsPlan)
		h, err := x.harnessFor(st, snap, repo, needsPlan)
		if err != nil {
			t.Fatal(err)
		}
		return x.remoteSettings(st, h)
	}
	x.cfg.PlanHarness = defaultPlanHarness
	if s := settings(st, true); s.PermissionMode != "dontAsk" || !slices.Contains(s.AllowedTools, "Bash") || !slices.Contains(s.AllowedTools, "mcp__komodo") {
		t.Errorf("work stage: %+v", s)
	}
	if s := settings(stageDef{ID: "plan", Plan: true}, false); s.PermissionMode != "auto" || slices.Contains(s.AllowedTools, "Bash") || slices.Contains(s.AllowedTools, "mcp__komodo") {
		t.Errorf("plan stage: %+v", s)
	}
	if s := settings(st, false); slices.Contains(s.AllowedTools, "Bash") || slices.Contains(s.AllowedTools, "mcp__komodo") {
		t.Errorf("a stage without a plan got full access: %+v", s)
	}
}

func TestFullAccessNeedsSelfHosted(t *testing.T) {
	name := filepath.Join(t.TempDir(), "agent.json")
	if err := os.WriteFile(name, []byte(`{"server":"https://s.test","autonomy":{"fullAccess":true},"repositories":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadConfig(name); err == nil || !strings.Contains(err.Error(), "autonomy.fullAccess") {
		t.Fatalf("local executor with full access: %v", err)
	}
}
