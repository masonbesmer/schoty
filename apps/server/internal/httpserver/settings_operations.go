package httpserver

import (
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"

	"schoty/internal/api"
)

// Settings operations (ADR 0201): what an API token with the settings scope may call, over REST and through the
// MCP settings tools. The lists name operations of the contract by operationId. Every operation of a workspace is in
// exactly one of them, which a test checks, so a new operation stays closed until someone decides about it.

// settingsOperations are open to a settings token. Its person's role and project permissions decide as they do in the
// web app.
var settingsOperations = []string{
	// The workspace, its people and what they may do.
	"getWorkspace", "updateWorkspace", "getWorkspaceUsage",
	"listWorkspaceMembers", "listWorkspacePeople", "updateWorkspaceMember", "removeWorkspaceMember",
	"listWorkspaceInvites", "createWorkspaceInvite", "renewWorkspaceInvite", "revokeWorkspaceInvite",
	"listServiceIdentities", "createServiceIdentity", "updateServiceIdentity",
	// Projects.
	"listProjects", "createProject", "getProject", "updateProject", "archiveProject", "restoreProject",
	"deleteProject", "listDeletedProjects", "undeleteProject",
	"listProjectGrants", "createProjectGrant", "updateProjectGrant", "revokeProjectGrant", "listGrantableUsers", "listAssignableUsers",
	// Issue types, fields, labels, workflows and templates.
	"listIssueTypes", "createIssueType", "updateIssueType", "getProjectIssueTypes", "setProjectIssueType",
	"listFieldDefinitions", "createFieldDefinition", "getFieldDefinition", "updateFieldDefinition", "previewFieldMigration",
	"listIssueLabels", "createIssueLabel",
	"listWorkflows", "createWorkflow", "getWorkflow", "cloneWorkflowDraft", "updateWorkflowDraft", "discardWorkflowDraft",
	"updateWorkflowSettings", "previewWorkflowPublication", "publishWorkflow", "listWorkflowVersions", "bindProjectWorkflow",
	"listIssueTemplates", "createIssueTemplate", "getIssueTemplate", "updateIssueTemplate", "deleteIssueTemplate",
	// Planning.
	"listMilestones", "createMilestone", "getMilestone", "updateMilestone", "deleteMilestone",
	"listRecurrences", "createRecurrence", "getRecurrence", "updateRecurrence", "deleteRecurrence", "setRecurrenceState", "listRecurrenceOccurrences",
	// Agents, automation and Git.
	"listAgentProfiles", "createAgentProfile", "updateAgentProfile", "deleteAgentProfile",
	"listPipelines", "createPipeline", "getPipeline", "updatePipeline", "publishPipeline", "listPipelineVersions",
	"listModelProviders", "listAssistProviders", "listBudgets", "createBudget", "updateBudget", "deleteBudget",
	"listAutomations", "createAutomation", "importAutomation", "getAutomation", "updateAutomation", "deleteAutomation", "publishAutomation",
	"setAutomationState", "listAutomationVersions", "dryRunAutomation", "exportAutomation", "listAutomationRuns", "getAutomationRun",
	"retryAutomationRun", "cancelAutomationRun",
	"listGitConnections", "listGitRepositories", "addGitRepository", "removeGitRepository",
	"listProjectRepositories", "mapProjectRepository", "unmapProjectRepository",
	"listPlugins", "getPlugin", "listPluginDeliveries", "pingPlugin",
	// Views, boards and dashboards.
	"listSavedViews", "createSavedView", "getSavedView", "updateSavedView", "deleteSavedView", "duplicateSavedView",
	"getBoardColumns", "replaceBoardColumns", "deleteViewBackgroundImage",
	"listDashboards", "createDashboard", "getDashboard", "updateDashboard", "deleteDashboard",
	"listPublications", "getPublication", "updatePublication", "deletePublication",
	// The person's own notification settings in the workspace.
	"getNotificationPreferences", "setNotificationPreferences", "listNotificationRules", "setNotificationRule", "deleteNotificationRule",
}

// settingsConfirmed are the settings operations that need a recent password confirmation of a session. Making a token
// with the settings scope needs one too, and the owner decided that it counts for these operations and no others
// (ADR 0201). An operation that starts to ask for a confirmation stays closed to tokens until it is added here.
var settingsConfirmed = []string{
	"createWorkflow", "cloneWorkflowDraft", "updateWorkflowDraft", "discardWorkflowDraft", "updateWorkflowSettings", "publishWorkflow", "bindProjectWorkflow",
	"createIssueType", "updateIssueType", "setProjectIssueType",
	"createFieldDefinition", "updateFieldDefinition",
	"createProject", "updateProject", "archiveProject", "restoreProject", "deleteProject", "undeleteProject",
	"createProjectGrant", "updateProjectGrant", "revokeProjectGrant",
	"updateWorkspaceMember", "removeWorkspaceMember",
	"createWorkspaceInvite", "renewWorkspaceInvite", "revokeWorkspaceInvite",
	"createBudget", "updateBudget", "deleteBudget",
}

const (
	closedCredential = "it creates, shows, stores or removes a token, secret or other credential"
	closedForGood    = "it deletes for good"
	closedCopy       = "it copies the workspace's data out or in"
	closedPerson     = "it is a person's own decision or account"
	closedAudit      = "the audit log is for signed-in people"
	closedFile       = "it sends or returns a file"
	closedIssues     = "it works on issues, not settings; the issue tools and the issues scopes cover that"
	closedAgents     = "it works on agent runs, not settings"
	closedOutside    = "it is about an account or the whole server, not this workspace's settings"
)

// settingsClosed are the workspace operations a settings token may never call, and why.
var settingsClosed = map[string][]string{
	closedCredential: {
		"listMyAPITokens", "createMyAPIToken", "revokeMyAPIToken",
		"listServiceIdentityTokens", "createServiceIdentityToken", "revokeServiceIdentityToken",
		"createGitConnection", "updateGitConnection", "deleteGitConnection",
		"createModelProvider", "updateModelProvider", "deleteModelProvider",
		"reviewPlugin", "installPlugin", "updatePlugin", "uninstallPlugin", "rotatePluginSecret", "getPluginSelf",
		"rotateAutomationSecret", "createPublication", "rotatePublicationToken", "issueAgentRunToken", "redeemWorkspaceInvite",
		"registerPushDevice", "removePushDevice", "registerLiveActivity", "removeLiveActivity",
	},
	closedForGood: {"deleteWorkspace", "purgeProject"},
	closedCopy:    {"exportWorkspace", "previewCsvImport", "importCsv", "getCsvImportProgress"},
	closedPerson:  {"approveApproval", "rejectApproval", "requestApprovalChanges", "listApprovals", "approveIssue", "withdrawIssueApproval", "listIssueApprovals", "listIssuesAwaitingApproval"},
	closedAudit:   {"listWorkspaceAuditEvents"},
	closedFile:    {"getViewBackgroundImage", "uploadViewBackgroundImage", "exportSavedViewCsv"},
	closedAgents: {
		"listIssueAgentRuns", "queueAgentRun", "listAgentRuns", "getAgentRun", "listAgentRunEvents", "reportAgentRunEvent", "cancelAgentRun", "deleteAgentRun", "requeueAgentRun",
		"followUpAgentRun", "getAgentRunPipeline", "claimAgentRun", "heartbeatAgentRun", "checkAgentRunCI", "reportAgentRunUsage", "requestAgentApproval", "completeAgentRun",
	},
	closedIssues: {
		"listIssueGitLinks", "createIssueGitLink", "refreshIssueGitLinks", "deleteIssueGitLink", "suggestIssueGitBranch", "createIssueGitBranch",
		"summarizeIssue", "suggestSubtasks",
		"listIssues", "createIssue", "bulkEditIssues", "getSchedule", "getDashboardData", "getPersonalDashboard", "previewReschedule", "applyReschedule",
		"getIssue", "updateIssue", "trashIssue", "getIssueByKey", "moveIssue", "restoreIssue", "listIssueChildren", "listIssueReferencedBy",
		"listIssueRelations", "createIssueRelation", "deleteIssueRelation",
		"listBacklog", "reorderBacklog", "moveBacklogToBoard", "releaseMilestone", "getMilestoneReleaseNotes", "catchUpRecurrence",
		"listNotifications", "markNotifications", "markAllNotificationsRead", "markNotification", "getIssueWatch", "watchIssue", "unwatchIssue",
		"exportIssueMarkdown", "listIssueTransitions", "transitionIssue", "listIssueComments", "createIssueComment", "updateIssueComment", "deleteIssueComment",
		"listIssuePluginLinks", "listIssueActivity", "getIssueStatusHistory",
		"listIssueAttachments", "initiateIssueAttachment", "getIssueAttachment", "deleteIssueAttachment", "uploadIssueAttachment", "downloadIssueAttachment", "completeIssueAttachment",
		"searchWorkspace", "queryIssues", "listSavedViewResults", "listBoardCards", "moveBoardCard", "reorderBoardCard",
	},
}

type operationParam struct {
	Name        string          `json:"name"`
	Required    bool            `json:"required"`
	Description string          `json:"description,omitempty"`
	Schema      json.RawMessage `json:"schema" jsonschema:"JSON Schema of the value."`
	in          string
}

// apiOperation is one operation as the contract describes it.
type apiOperation struct {
	id, method, path, description string
	params                        []operationParam
	body                          json.RawMessage // JSON Schema with its $defs; nil when the operation takes no JSON body
	recentAuth                    string          // x-recent-auth: "required", "conditional" or ""
	json                          bool            // takes and answers JSON or nothing
	settings, confirmed           bool            // in settingsOperations, in settingsConfirmed
}

func (o *apiOperation) route() string { return o.method + " /api/v4" + o.path }

// takes reports whether the operation has the parameter.
func (o *apiOperation) takes(in, name string) bool {
	return slices.ContainsFunc(o.params, func(p operationParam) bool { return p.in == in && p.Name == name })
}

type contractIndex struct {
	byID, byRoute map[string]*apiOperation
	settings      []*apiOperation // in the order of settingsOperations
}

// closed says why a settings token may not call the operation.
func (c *contractIndex) closed(id string) string {
	for why, ids := range settingsClosed {
		if slices.Contains(ids, id) {
			return why
		}
	}
	return closedOutside
}

// contract reads the embedded OpenAPI contract, which is generated from the same file as the router.
var contract = sync.OnceValue(func() *contractIndex {
	raw, err := api.GetSpecJSON()
	if err != nil {
		panic(err)
	}
	c, err := readContract(raw)
	if err != nil {
		panic(err)
	}
	return c
})

type specOperation struct {
	OperationID string           `json:"operationId"`
	Description string           `json:"description"`
	RecentAuth  string           `json:"x-recent-auth"`
	Parameters  []map[string]any `json:"parameters"`
	RequestBody *struct {
		Content map[string]struct {
			Schema map[string]any `json:"schema"`
		} `json:"content"`
	} `json:"requestBody"`
	Responses map[string]struct {
		Content map[string]any `json:"content"`
	} `json:"responses"`
}

func readContract(raw []byte) (*contractIndex, error) {
	var spec struct {
		Paths      map[string]map[string]json.RawMessage `json:"paths"`
		Components struct {
			Schemas, Parameters map[string]map[string]any
		} `json:"components"`
	}
	if err := json.Unmarshal(raw, &spec); err != nil {
		return nil, err
	}
	b := schemaBundler{spec.Components.Schemas}
	c := &contractIndex{byID: map[string]*apiOperation{}, byRoute: map[string]*apiOperation{}}
	for path, item := range spec.Paths {
		var shared []map[string]any
		if p, ok := item["parameters"]; ok {
			if err := json.Unmarshal(p, &shared); err != nil {
				return nil, err
			}
		}
		for _, method := range []string{"get", "post", "put", "patch", "delete"} {
			if _, ok := item[method]; !ok {
				continue
			}
			var op specOperation
			if err := json.Unmarshal(item[method], &op); err != nil {
				return nil, fmt.Errorf("%s %s: %w", method, path, err)
			}
			if op.OperationID == "" {
				return nil, fmt.Errorf("%s %s has no operationId", method, path)
			}
			// The generator embeds the contract with its Go names (GetWorkspace for getWorkspace).
			op.OperationID = strings.ToLower(op.OperationID[:1]) + op.OperationID[1:]
			o := &apiOperation{id: op.OperationID, method: strings.ToUpper(method), path: path, description: strings.TrimSpace(op.Description),
				recentAuth: op.RecentAuth, json: true, settings: slices.Contains(settingsOperations, op.OperationID), confirmed: slices.Contains(settingsConfirmed, op.OperationID)}
			for _, p := range slices.Concat(shared, op.Parameters) {
				if ref, ok := p["$ref"].(string); ok {
					p = spec.Components.Parameters[strings.TrimPrefix(ref, "#/components/parameters/")]
				}
				name, _ := p["name"].(string)
				in, _ := p["in"].(string)
				if name == "" || in == "" {
					return nil, fmt.Errorf("%s: a parameter without a name", o.id)
				}
				required, _ := p["required"].(bool)
				description, _ := p["description"].(string)
				schema, _ := p["schema"].(map[string]any)
				o.params = append(o.params, operationParam{Name: name, Required: required, Description: description, Schema: b.bundle(schema), in: in})
			}
			if op.RequestBody != nil {
				content, ok := op.RequestBody.Content["application/json"]
				o.json = ok
				if ok {
					o.body = b.bundle(content.Schema)
				}
			}
			for status, r := range op.Responses {
				if _, ok := r.Content["application/json"]; status[0] == '2' && len(r.Content) > 0 && !ok {
					o.json = false
				}
			}
			c.byID[o.id], c.byRoute[o.route()] = o, o
		}
	}
	for _, id := range settingsOperations {
		o, ok := c.byID[id]
		if !ok {
			return nil, fmt.Errorf("the contract has no operation %s", id)
		}
		c.settings = append(c.settings, o)
	}
	return c, nil
}

// schemaBundler makes a schema of the contract stand alone: the component schemas it refers to come along in $defs.
type schemaBundler struct {
	components map[string]map[string]any
}

const schemaRef = "#/components/schemas/"

func (b schemaBundler) bundle(schema map[string]any) json.RawMessage {
	defs := map[string]any{}
	if ref, ok := schema["$ref"].(string); ok {
		schema = b.components[strings.TrimPrefix(ref, schemaRef)]
	}
	out, _ := b.rewrite(schema, defs).(map[string]any)
	if len(defs) > 0 {
		out["$defs"] = defs
	}
	raw, _ := json.Marshal(out)
	return raw
}

func (b schemaBundler) rewrite(v any, defs map[string]any) any {
	switch v := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, x := range v {
			ref, ok := x.(string)
			if name, component := strings.CutPrefix(ref, schemaRef); ok && k == "$ref" && component {
				if _, seen := defs[name]; !seen {
					defs[name] = nil // a schema may refer to itself
					defs[name] = b.rewrite(b.components[name], defs)
				}
				out[k] = "#/$defs/" + name
				continue
			}
			out[k] = b.rewrite(x, defs)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, x := range v {
			out[i] = b.rewrite(x, defs)
		}
		return out
	}
	return v
}

// find ranks the settings operations by the words of a search, best first; without words it returns them all.
func (c *contractIndex) find(query string) []*apiOperation {
	words := strings.Fields(strings.ToLower(query))
	if len(words) == 0 {
		return c.settings
	}
	type hit struct {
		op    *apiOperation
		score int
	}
	var hits []hit
	for _, op := range c.settings {
		id, path, description := strings.ToLower(op.id), strings.ToLower(op.path), strings.ToLower(op.description)
		score := 0
		for _, w := range words {
			if len(w) > 3 {
				w = strings.TrimSuffix(w, "s")
			}
			if strings.Contains(id, w) {
				score += 4
			}
			if strings.Contains(strings.ReplaceAll(path, "-", ""), strings.ReplaceAll(w, "-", "")) {
				score += 2
			}
			if strings.Contains(description, w) {
				score++
			}
		}
		if score > 0 {
			hits = append(hits, hit{op, score})
		}
	}
	slices.SortStableFunc(hits, func(a, b hit) int { return cmp.Compare(b.score, a.score) })
	out := make([]*apiOperation, 0, len(hits))
	for _, h := range hits[:min(len(hits), 25)] {
		out = append(out, h.op)
	}
	return out
}
