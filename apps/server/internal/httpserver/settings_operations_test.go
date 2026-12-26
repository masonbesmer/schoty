package httpserver

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// Someone has to decide about every operation of a workspace: open to a settings token, or closed with a reason
// (ADR 0201). Nothing outside a workspace is open.
func TestSettingsOperationsCoverContract(t *testing.T) {
	c := contract()
	for _, op := range contractOperations(t) {
		if c.byRoute[op.route] == nil || c.byRoute[op.route].id != op.id {
			t.Errorf("%s: the embedded contract has %+v, not %s", op.route, c.byRoute[op.route], op.id)
		}
	}
	closed := map[string]int{}
	for _, ids := range settingsClosed {
		for _, id := range ids {
			closed[id]++
			if c.byID[id] == nil {
				t.Errorf("settingsClosed has %s, which the contract does not", id)
			}
		}
	}
	for id, op := range c.byID {
		open := 0
		for _, x := range settingsOperations {
			if x == id {
				open++
			}
		}
		want := 0
		if strings.HasPrefix(op.path, "/workspaces/{workspace}") {
			want = 1
		}
		if open+closed[id] != want {
			t.Errorf("%s (%s) is in %d settings lists, want %d", id, op.route(), open+closed[id], want)
		}
	}
	for _, op := range c.settings {
		if !op.json {
			t.Errorf("%s does not take and answer JSON, so the settings tools cannot call it", op.id)
		}
		for _, p := range op.params {
			if p.in == "header" && p.Name != "If-Match" && p.Name != "Idempotency-Key" {
				t.Errorf("%s takes the header %s, which the settings tools do not send", op.id, p.Name)
			}
		}
	}
}

// The password confirmed to make a settings token counts for the operations the owner named and for no others.
func TestSettingsConfirmedOperations(t *testing.T) {
	c := contract()
	for _, id := range settingsConfirmed {
		if op := c.byID[id]; op == nil || !op.settings || op.recentAuth != "required" {
			t.Errorf("%s: %+v", id, op)
		}
	}
	for _, op := range c.settings {
		if op.recentAuth == "required" && !op.confirmed {
			t.Errorf("%s always needs a confirmation, so a token can never use it: add it to settingsConfirmed or settingsClosed", op.id)
		}
	}
	groups := regexp.MustCompile(`/(workflows|workflow|issue-types|fields|projects|grants|members|invites|budgets)(/|$)`)
	for _, id := range settingsConfirmed {
		if !groups.MatchString(c.byID[id].path) {
			t.Errorf("%s is not of a group the owner named", id)
		}
	}
	for _, id := range []string{
		"createMyAPIToken", "revokeMyAPIToken", "createServiceIdentityToken", "issueAgentRunToken", // tokens
		"rotateAutomationSecret", "rotatePluginSecret", "createPublication", "rotatePublicationToken", // secrets in the answer
		"createGitConnection", "updateGitConnection", "deleteGitConnection", "createModelProvider", "updateModelProvider", "deleteModelProvider",
		"installPlugin", "updatePlugin", "uninstallPlugin", // stored credentials
		"changeMyPassword", "setUserPassword", "createPasswordReset", "reauthenticate", "beginTotp", "disableTotp", "registerPasskey", "deleteMyPasskey",
		"regenerateMyRecoveryCodes", "revokeMySession", "revokeMyOtherSessions", "resetUserTwoFactor", // accounts
		"startBackup", "updateBackupSettings", "getBackupStatus", "exportWorkspace", "importWorkspace", // backup and copies
		"deleteWorkspace", "purgeProject", "purgeWorkspace", "updateUser", "createInvite", "approveApproval", "approveIssue",
	} {
		if op := c.byID[id]; op == nil || op.settings || op.confirmed {
			t.Errorf("%s must be closed to settings tokens", id)
		}
	}
}

func TestFindSettingsOperations(t *testing.T) {
	c := contract()
	if all := c.find(""); len(all) != len(settingsOperations) {
		t.Fatalf("without words: %d operations", len(all))
	}
	for search, want := range map[string]string{
		"publish pipeline": "publishPipeline", "agent profiles": "listAgentProfiles", "member role": "updateWorkspaceMember",
		"issue types": "listIssueTypes", "create budget": "createBudget", "workflow draft": "updateWorkflowDraft",
	} {
		hits := c.find(search)
		if !slices.ContainsFunc(hits[:min(5, len(hits))], func(o *apiOperation) bool { return o.id == want }) {
			t.Errorf("%q: %s is not among the first five", search, want)
		}
	}
	if hits := c.find("zzz"); len(hits) != 0 {
		t.Errorf("zzz: %d hits", len(hits))
	}
	// Every body schema stands alone.
	refs := regexp.MustCompile(`"\$ref":"([^"]*)"`)
	for _, op := range c.settings {
		var body struct {
			Defs map[string]any `json:"$defs"`
		}
		if op.body != nil && json.Unmarshal(op.body, &body) != nil {
			t.Errorf("%s: %s", op.id, op.body)
		}
		for _, m := range refs.FindAllStringSubmatch(string(op.body), -1) {
			if name, ok := strings.CutPrefix(m[1], "#/$defs/"); !ok || body.Defs[name] == nil {
				t.Errorf("%s refers to %s", op.id, m[1])
			}
		}
	}
	if d := c.byID["updatePipeline"].detail(); !d.NeedsVersion || len(d.PathParams) != 3 || !strings.Contains(string(d.Body), `"PipelineStage"`) || d.Note != "" {
		t.Errorf("updatePipeline: %+v", d)
	}
	if d := c.byID["updateWorkspace"].detail(); d.Note == "" {
		t.Error("updateWorkspace does not say that parts of it need a password")
	}
}
