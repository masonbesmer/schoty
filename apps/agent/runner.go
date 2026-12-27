package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const workspaceNone = "none"

var (
	errCanceled  = errors.New("cancellation was requested")
	errLeaseLost = errors.New("the run is no longer held by this adapter")
	errShutdown  = errors.New("the adapter shut down during the run")
)

type agent struct {
	cfg *Config
	api *client
	red *redactor
	log *log.Logger
	// sessions are the self-hosted sessions in progress (ADR 0079); nil with the local executor.
	sessions *sessions
}

// serve polls for ready runs and executes up to MaxConcurrentRuns at once. When ctx ends it
// stops claiming and aborts runs in progress; with once it handles the runs ready now and
// returns when they are done.
func (a *agent) serve(ctx context.Context, once bool) {
	sem := make(chan struct{}, a.cfg.MaxConcurrentRuns)
	var wg sync.WaitGroup
	defer wg.Wait()
	tick := time.NewTicker(time.Duration(a.cfg.PollIntervalSeconds) * time.Second)
	defer tick.Stop()
	for {
		runs, err := a.api.readyRuns(ctx, a.cfg.ProfileID)
		if err != nil && ctx.Err() == nil {
			a.log.Printf("listing ready runs: %v", err)
		}
		for _, r := range runs {
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			l, err := a.api.claim(ctx, r.ID)
			if err != nil {
				<-sem
				a.log.Printf("run %s: claim: %v", r.ID, err)
				continue
			}
			a.red.add(l.LeaseSecret)
			a.log.Printf("run %s (%s): claimed with fence %d", r.ID, r.IssueKey, l.Fence)
			wg.Go(func() {
				defer func() { <-sem }()
				a.execute(ctx, r, l)
			})
		}
		if once {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// execution is one claimed run.
type execution struct {
	*agent
	run    runSummary
	lease  leaseInfo
	seq    int64
	cancel context.CancelCauseFunc
	pr     *pullRequest

	scratch   string     // working directory of stages without a repository, per run
	plan      *agentPlan // the plan stage's plan, once written
	planning  *planning  // its conversation, until the plan is approved (ADR 0205)
	mcpConfig string     // the run token's MCP config file (ADR 0078)
	// mcpServers is that config's servers, which the exec wrapper gets (ADR 0079).
	mcpServers map[string]any
	allowed    []string // the approved grants within the ceiling
	perms      *permissions
	stage      string // the running stage

	planApproved bool // a person approved the plan under this claim
	full         bool // the running stage plans or works with full access (ADR 0200)

	remoteBranch string // the claude/… branch of the run's pull request (ADR 0079)

	followUp *followUp // the request of a follow-up run (ADR 0199), else nil
	head     string    // the commit the run's pull request is at
	begun    string    // of a follow-up: where that was when the run started

	ciStage string // the stage that follows CI (ADR 0199), "" for none
	ciFixes int    // how often the agent was sent back to failed checks
	ciAsked string // the head it was last sent back at
}

func (a *agent) execute(parent context.Context, r runSummary, l leaseInfo) {
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	defer context.AfterFunc(parent, func() { cancel(errShutdown) })()
	x := &execution{agent: a, run: r, lease: l, seq: l.NextSeq, cancel: cancel}
	hbCtx, hbStop := context.WithCancel(context.Background())
	hbDone := make(chan struct{})
	go func() { defer close(hbDone); x.heartbeats(hbCtx) }()
	defer func() { hbStop(); <-hbDone }()
	defer x.cleanup()

	err := x.stages(ctx)
	cause := context.Cause(ctx)
	switch {
	case errors.Is(cause, errLeaseLost):
		a.log.Printf("run %s: %v; harness stopped, nothing more is reported", r.ID, cause)
	case errors.Is(cause, errCanceled):
		x.complete(ctx, "canceled", nil, "")
	case errors.Is(cause, errShutdown):
		x.complete(ctx, "failed", nil, errShutdown.Error())
	case err != nil:
		a.log.Printf("run %s: failed: %v", r.ID, err)
		x.complete(ctx, "failed", nil, err.Error())
	default:
		outputs := map[string]any{}
		if x.pr != nil {
			outputs["pullRequest"] = x.pr.URL
		}
		x.complete(ctx, "succeeded", outputs, "")
	}
}

// cleanup removes the run's scratch directory and MCP config.
func (x *execution) cleanup() {
	x.endPlanning()
	if x.scratch != "" {
		_ = os.RemoveAll(x.scratch)
	}
	if x.mcpConfig != "" {
		_ = os.Remove(x.mcpConfig)
	}
	if x.perms != nil {
		x.perms.close()
	}
}

func (x *execution) proof() map[string]any {
	return map[string]any{"fence": x.lease.Fence, "leaseSecret": x.lease.LeaseSecret}
}

// lost reports whether err means the lease is gone, and if so stops the run.
func (x *execution) lost(err error) bool {
	var ae *apiError
	if errors.As(err, &ae) && (ae.Code == "stale_lease" || ae.Code == "run_not_active" || ae.Status == 404 || ae.Status == 401) {
		x.cancel(errLeaseLost)
		return true
	}
	return false
}

// reportCtx outlives cancellation so the adapter can still report it, but not a lost lease.
func (x *execution) reportCtx(ctx context.Context) (context.Context, context.CancelFunc, error) {
	if errors.Is(context.Cause(ctx), errLeaseLost) {
		return nil, nil, errLeaseLost
	}
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	return rctx, cancel, nil
}

func (x *execution) heartbeats(ctx context.Context) {
	t := time.NewTicker(time.Duration(max(1, x.lease.HeartbeatIntervalSeconds)) * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		if _, err := x.heartbeat(ctx); errors.Is(err, errLeaseLost) {
			return
		}
	}
}

// heartbeat extends the lease once; it stops the run when the lease is lost or
// cancellation was requested.
func (x *execution) heartbeat(ctx context.Context) (*heartbeat, error) {
	var hb heartbeat
	err := x.api.post(ctx, x.run.ID, "heartbeat", x.proof(), &hb)
	if x.lost(err) {
		return nil, errLeaseLost
	}
	if err != nil {
		if ctx.Err() == nil {
			x.log.Printf("run %s: heartbeat: %v", x.run.ID, err)
		}
		return nil, err
	}
	if hb.CancelRequested {
		x.cancel(errCanceled)
	}
	return &hb, nil
}

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}

// event reports the next event. The sequence is tracked locally; a 409 event_sequence_gap
// carries the expected number, which is adopted once.
func (x *execution) event(ctx context.Context, ev event) error {
	rctx, cancel, err := x.reportCtx(ctx)
	if err != nil {
		return err
	}
	defer cancel()
	ev.Fence, ev.LeaseSecret = x.lease.Fence, x.lease.LeaseSecret
	ev.Message = truncate(x.red.redact(ev.Message), 2000)
	for try := 0; ; try++ {
		ev.Seq = x.seq
		err = x.api.post(rctx, x.run.ID, "events", ev, nil)
		var ae *apiError
		if try == 0 && errors.As(err, &ae) && ae.Code == "event_sequence_gap" && ae.ExpectedSeq != nil {
			x.seq = *ae.ExpectedSeq
			continue
		}
		if err == nil {
			x.seq++
			return nil
		}
		x.lost(err)
		return err
	}
}

func (x *execution) complete(ctx context.Context, outcome string, outputs map[string]any, message string) {
	rctx, cancel, err := x.reportCtx(ctx)
	if err != nil {
		return
	}
	defer cancel()
	in := x.proof()
	in["outcome"] = outcome
	if outputs != nil {
		in["outputs"] = outputs
	}
	if message != "" {
		in["error"] = truncate(x.red.redact(message), 2000)
	}
	if err := x.api.post(rctx, x.run.ID, "complete", in, nil); err != nil {
		x.log.Printf("run %s: complete %s: %v", x.run.ID, outcome, err)
		return
	}
	x.log.Printf("run %s: completed %s", x.run.ID, outcome)
}

func (x *execution) reportUsage(ctx context.Context, usageID string, u *usage) {
	rctx, cancel, err := x.reportCtx(ctx)
	if err != nil {
		return
	}
	defer cancel()
	in := x.proof()
	in["usageId"], in["inputTokens"], in["outputTokens"] = usageID, u.InputTokens, u.OutputTokens
	if u.CostMinor != nil && x.lease.Currency == "USD" { // the harness reports USD; in another currency the cost is unknown
		in["costMinor"], in["currency"] = *u.CostMinor, "USD"
	}
	var res struct {
		CancelRequested bool `json:"cancelRequested"`
	}
	err = x.api.post(rctx, x.run.ID, "usage", in, &res)
	if err != nil {
		x.lost(err)
		x.log.Printf("run %s: usage: %v", x.run.ID, err)
	}
	if res.CancelRequested {
		x.cancel(errCanceled)
	}
}

// topoOrder orders stages so each follows its needs, keeping definition order otherwise.
func topoOrder(stages []stageDef) ([]stageDef, error) {
	done := map[string]bool{}
	var out []stageDef
	for len(out) < len(stages) {
		progress := false
		for _, st := range stages {
			if done[st.ID] {
				continue
			}
			ready := true
			for _, n := range st.Needs {
				ready = ready && done[n]
			}
			if ready {
				done[st.ID], progress = true, true
				out = append(out, st)
			}
		}
		if !progress {
			return nil, errors.New("pipeline stages have a cycle or unknown needs")
		}
	}
	return out, nil
}

func (x *execution) stages(ctx context.Context) error {
	snap, err := x.api.pipeline(ctx, x.run.ID)
	if err != nil {
		x.lost(err)
		return fmt.Errorf("pipeline: %w", err)
	}
	order, err := topoOrder(snap.Definition.Stages)
	if err != nil {
		return err
	}
	var repo *RepoConfig
	var branch, base string
	if slices.ContainsFunc(order, func(st stageDef) bool { return st.Workspace != workspaceNone }) {
		if snap.FollowUp != nil {
			repo, err = x.cfg.followUpRepo(snap)
		} else {
			repo, err = x.cfg.selectRepo(snap)
		}
		if err != nil {
			return err
		}
		if branch, err = renderBranch(x.cfg.BranchTemplate, snap.Issue.Key, snap.Issue.Title, ""); err != nil {
			return fmt.Errorf("branch name: %w", err)
		}
		if base, err = defaultBranch(ctx, repo); err != nil {
			return err
		}
	}
	if snap.FollowUp != nil {
		if repo == nil {
			return errors.New("no stage of this pipeline works in a repository, so it cannot go on with a pull request")
		}
		x.followUp = snap.FollowUp
	}
	if x.followUp != nil && x.followUp.Merged {
		if branch, err = followUpBranch(x.cfg.BranchTemplate, snap.Issue.Key, snap.Issue.Title, x.run.ID); err != nil {
			return fmt.Errorf("branch name: %w", err)
		}
	} else if x.followUp != nil {
		pr, err := readPullRequest(ctx, x.cfg.http, repo, snap.FollowUp.PullRequest, snap.Issue.Key, base)
		if err != nil {
			return err
		}
		if x.sessions != nil {
			if !remoteBranch.MatchString(pr.branch) {
				return fmt.Errorf("the self-hosted executor works on claude/ branches only, and pull request #%d is on %s", pr.Number, pr.branch)
			}
			x.remoteBranch = pr.branch
		}
		x.pr, x.head, x.begun, branch, base = &pr.pullRequest, pr.head, pr.head, pr.branch, pr.base
	}
	if snap.FollowCI {
		x.ciStage = ciStageOf(order)
	}
	planStage := ""
	for _, st := range order {
		if st.Plan {
			planStage = st.ID
		}
	}
	succeeded := map[string]bool{}
	for _, s := range snap.Stages {
		succeeded[s.ID] = s.State == "succeeded"
	}
	for _, st := range order {
		if succeeded[st.ID] {
			continue
		}
		needsPlan := planStage != "" && slices.Contains(st.Needs, planStage)
		x.full = x.cfg.Autonomy.FullAccess && (st.Plan || needsPlan)
		switch {
		case needsPlan:
			if err := x.awaitPlan(ctx, st, snap.Issue.Key); err != nil {
				return err
			}
		case st.Approval:
			if err := x.awaitApproval(ctx, st, snap.Issue.Key, repo, branch); err != nil {
				return err
			}
		}
		if needsPlan && st.Workspace == workspaceNone && !x.full {
			if err := x.prepareAutonomy(ctx, st); err != nil {
				return err
			}
		}
		for attempt := 0; ; attempt++ {
			if err := x.event(ctx, event{StageID: st.ID, StageState: "running", Message: fmt.Sprintf("Stage %s started (attempt %d).", st.ID, attempt+1)}); err != nil {
				return err
			}
			pr, err := x.runStage(ctx, st, snap, repo, branch, base, attempt, needsPlan)
			if err == nil {
				ev := event{StageID: st.ID, StageState: "succeeded", Message: "Stage " + st.ID + " finished without changes."}
				switch {
				case st.Plan:
					ev.Message = fmt.Sprintf("Stage %s wrote a plan of %d steps and %d grants.", st.ID, len(x.plan.Steps), len(x.plan.Grants))
				case st.Workspace == workspaceNone:
					ev.Message = "Stage " + st.ID + " finished."
				case pr != nil && x.head != x.begun:
					b := cmp.Or(pr.branch, branch)
					ev.Message = fmt.Sprintf("Stage %s pushed branch %s; pull request #%d is open for review.", st.ID, b, pr.Number)
					if x.onPullRequest() {
						ev.Message = fmt.Sprintf("Stage %s pushed to branch %s of pull request #%d.", st.ID, b, pr.Number)
					}
					ev.PullRequest, ev.Artifacts = pr, []artifact{{Kind: "pull_request", URL: pr.URL, Label: b}}
				}
				if err := x.event(ctx, ev); err != nil {
					return err
				}
				break
			}
			if rerr := x.stageFailed(ctx, st, err); rerr != nil {
				return rerr
			}
			if ctx.Err() != nil || attempt >= st.Retries || errors.Is(err, errTampered) || errors.Is(err, errCI) {
				return err
			}
		}
	}
	return nil
}

// stageFailed reports that the stage failed with err, or stopped with the run; it returns
// why a run that goes on could not report it.
func (x *execution) stageFailed(ctx context.Context, st stageDef, err error) error {
	ev := event{StageID: st.ID, StageState: "failed", Message: "Stage " + st.ID + " failed: " + err.Error()}
	if cause := context.Cause(ctx); cause != nil {
		ev.Message = "Stage " + st.ID + " stopped: " + cause.Error()
		if errors.Is(cause, errCanceled) {
			ev.StageState = "canceled"
		}
	}
	if rerr := x.event(ctx, ev); rerr != nil && ctx.Err() == nil {
		return rerr
	}
	return nil
}

// awaitApproval asks people to approve the stage and heartbeats, which report the latest
// approval of the claim, until a person decides; rejection or expiry also ends the run on
// the server.
func (x *execution) awaitApproval(ctx context.Context, st stageDef, key string, repo *RepoConfig, branch string) error {
	in := x.proof()
	in["kind"], in["stageId"] = "stage", st.ID
	in["summary"] = fmt.Sprintf("Start stage %q for %s.", st.Name, key)
	in["payload"] = map[string]any{"stageId": st.ID}
	if repo != nil && st.Workspace != workspaceNone {
		in["summary"] = fmt.Sprintf("Start stage %q for %s in %s.", st.Name, key, repo.ProviderRepo)
		in["payload"] = map[string]any{"stageId": st.ID, "repository": repo.ProviderRepo, "branch": branch}
	}
	x.log.Printf("run %s: waiting for approval of stage %s", x.run.ID, st.ID)
	_, err := x.awaitDecision(ctx, in, "stage "+st.ID+" approval")
	return err
}

// awaitPlan asks people to approve the plan as the gate of a stage that needs it (ADR 0078),
// again for each plan revised at their request (ADR 0205). The first approval ends the plan's
// session: a plan that later stages also need is by then partly carried out.
func (x *execution) awaitPlan(ctx context.Context, st stageDef, key string) error {
	for {
		err := x.askPlan(ctx, st, key)
		changes, ok := errors.AsType[changesRequested](err)
		if !ok || x.planning == nil {
			x.planApproved = err == nil
			x.endPlanning()
			return err
		}
		if err := x.revisePlan(ctx, changes); err != nil {
			return err
		}
	}
}

func (x *execution) askPlan(ctx context.Context, st stageDef, key string) error {
	if x.plan == nil {
		return errors.New("the plan was written under an earlier claim and is not available; requeue the run")
	}
	in := x.proof()
	in["kind"], in["stageId"] = "plan", st.ID
	in["summary"] = truncate(x.red.redact(fmt.Sprintf("Approve the plan for %s: %s", key, questionSummary(x.plan.Summary))), 1000)
	// The redacted plan is both what people approve and what the stage then runs with.
	raw, _ := json.Marshal(x.plan)
	raw = []byte(x.red.redact(string(raw)))
	payload, redacted := map[string]any{}, &agentPlan{}
	if json.Unmarshal(raw, &payload) != nil || json.Unmarshal(raw, redacted) != nil {
		return errPlanFile
	}
	x.plan, in["payload"], in["revisable"] = redacted, payload, x.planning != nil
	x.log.Printf("run %s: waiting for approval of the plan for stage %s", x.run.ID, st.ID)
	_, err := x.awaitDecision(ctx, in, "the plan")
	return err
}

// wantsAutoMerge reports whether the run's pull request should merge on its own (ADR 0080):
// the repository's autoMerge, a person's approval of the plan under this claim, and the
// profile's mergePolicy auto, read again now so an admin's switch back to manual applies.
func (x *execution) wantsAutoMerge(ctx context.Context, repo *RepoConfig) bool {
	if repo.AutoMerge == nil || !x.planApproved {
		return false
	}
	snap, err := x.api.pipeline(ctx, x.run.ID)
	if err != nil {
		x.lost(err)
		return false
	}
	return snap.MergePolicy == "auto" && slices.ContainsFunc(snap.Approvals, func(a runApproval) bool { return a.Kind == "plan" && a.State == "approved" })
}

// prepareAutonomy builds the allow list from the approved grants within the ceiling and,
// once per run, gets a run token for the Schoty MCP server when the plan grants Schoty tools.
func (x *execution) prepareAutonomy(ctx context.Context, st stageDef) error {
	if len(x.cfg.AutonomousHarness) == 0 {
		return errors.New("autonomousHarness is not configured (needed with a custom harness)")
	}
	rules, dropped := allowedRules(x.plan, x.cfg.Autonomy.Allow)
	for _, d := range dropped {
		if err := x.event(ctx, event{Message: fmt.Sprintf("Stage %s: grant %s is outside the operator's ceiling and was dropped.", st.ID, d)}); err != nil {
			return err
		}
	}
	x.allowed = append(rules, harnessFileRules...)
	if x.mcpConfig != "" || x.mcpServers != nil {
		return nil
	}
	servers := map[string]any{}
	if slices.ContainsFunc(rules, func(r string) bool { return strings.HasPrefix(r, "mcp__schoty__") }) {
		var tok struct {
			Token string `json:"token"`
		}
		if err := x.api.post(ctx, x.run.ID, "run-token", x.proof(), &tok); err != nil {
			x.lost(err)
			return fmt.Errorf("run token: %w", err)
		}
		x.red.add(tok.Token)
		servers["schoty"] = map[string]any{"type": "http", "url": x.cfg.Server + "/mcp", "headers": map[string]string{"Authorization": "Bearer " + tok.Token}}
	}
	if x.cfg.Autonomy.OutOfPlan == "ask" {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		sock, err := x.startPermissions(ctx)
		if err != nil {
			return fmt.Errorf("permission prompts: %w", err)
		}
		servers[permissionServer] = map[string]any{"type": "stdio", "command": exe, "args": []string{"permission-prompt", sock}}
	}
	if x.mcpServers = servers; x.sessions != nil {
		return nil // the exec wrapper writes it on the runner
	}
	cfg, _ := json.Marshal(map[string]any{"mcpServers": servers})
	if err := os.MkdirAll(x.cfg.WorkDir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(x.cfg.WorkDir, "run-*.mcp.json") // mode 0600
	if err != nil {
		return err
	}
	x.mcpConfig = f.Name()
	_, err = f.Write(cfg)
	return errors.Join(err, f.Close())
}

// ask puts the harness's question to people (ADR 0077) and returns their answer.
func (x *execution) ask(ctx context.Context, st stageDef, question string) (string, error) {
	if err := x.event(ctx, event{Message: "Stage " + st.ID + " asked a question."}); err != nil {
		return "", err
	}
	in := x.proof()
	in["kind"], in["stageId"] = "question", st.ID
	in["summary"] = x.red.redact(questionSummary(question))
	in["payload"] = map[string]any{"question": x.red.redact(question)}
	x.log.Printf("run %s: stage %s waits for an answer", x.run.ID, st.ID)
	return x.awaitDecision(ctx, in, "stage "+st.ID+" question")
}

// awaitDecision requests the approval and heartbeats (at most every 5 s) until a person
// approves it, returning the answer of a question, or changesRequested when they send a plan back.
func (x *execution) awaitDecision(ctx context.Context, in map[string]any, what string) (string, error) {
	var approval struct {
		ID string `json:"id"`
	}
	if err := x.api.post(ctx, x.run.ID, "approval-requests", in, &approval); err != nil {
		x.lost(err)
		return "", fmt.Errorf("approval request: %w", err)
	}
	t := time.NewTicker(time.Duration(min(5, max(1, x.lease.HeartbeatIntervalSeconds))) * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return "", context.Cause(ctx)
		case <-t.C:
		}
		hb, err := x.heartbeat(ctx)
		if errors.Is(err, errLeaseLost) {
			return "", context.Cause(ctx)
		} else if err != nil || hb.Approval == nil || hb.Approval.ID != approval.ID {
			continue
		}
		switch hb.Approval.State {
		case "approved":
			return hb.Approval.Answer, nil
		case "changes_requested":
			return "", changesRequested(hb.Approval.Answer)
		case "pending":
		default:
			return "", fmt.Errorf("%s was %s", what, hb.Approval.State)
		}
	}
}

// stageHarness is how a stage's harness runs: its command, the command that resumes a
// session (nil: rerun with the conversation so far), its prompt and allow list.
type stageHarness struct {
	argv, resume []string
	prompt       string
	allowed      []string
	mcpConfig    string
	// permissionTool asks people about calls outside allowed; waiting counts toward the
	// stage's timeout, which also bounds Claude Code's MCP tool timeout.
	permissionTool string
}

func (x *execution) harnessFor(st stageDef, snap *snapshot, repo *RepoConfig, needsPlan bool) (stageHarness, error) {
	h, err := x.stageHarness(st, snap, repo, needsPlan)
	if err == nil && x.followUp != nil && st.Workspace != workspaceNone {
		h.prompt = followUpPrompt(h.prompt, x.followUp, x.full, x.red)
	}
	return h, err
}

func (x *execution) stageHarness(st stageDef, snap *snapshot, repo *RepoConfig, needsPlan bool) (stageHarness, error) {
	resumable := func(argv []string) []string {
		if slices.Contains(argv, "{resume}") {
			return argv
		}
		return nil
	}
	switch {
	case st.Plan:
		if len(x.cfg.PlanHarness) == 0 {
			return stageHarness{}, errors.New("planHarness is not configured (needed with a custom harness)")
		}
		name := ""
		if repo != nil && st.Workspace != workspaceNone {
			name = repo.ProviderRepo
		}
		allowed := append([]string{"WebSearch", "WebFetch", "Edit(./" + planFile + ")", "Write(./" + planFile + ")"}, harnessFileRules...)
		prompt := planPrompt(st, snap.Issue, name, x.red)
		if x.full {
			prompt = fullPlanPrompt(st, snap.Issue, name, x.red)
		}
		return stageHarness{argv: x.cfg.PlanHarness, resume: resumable(x.cfg.PlanHarness), prompt: prompt,
			allowed: append(allowed, x.cfg.Autonomy.PlanTools...)}, nil
	case x.full: // only the self-hosted executor, which takes no argv
		if x.plan == nil {
			return stageHarness{}, errPlanFile
		}
		name := ""
		if st.Workspace != workspaceNone {
			name = repo.ProviderRepo
		}
		return stageHarness{prompt: fullWorkPrompt(st, snap.Issue, x.plan, name, x.red),
			allowed: slices.Concat(fullAccessRules, x.cfg.Autonomy.Allow)}, nil
	case st.Workspace == workspaceNone && needsPlan:
		h := stageHarness{argv: x.cfg.AutonomousHarness, resume: resumable(x.cfg.AutonomousHarness), prompt: actPrompt(st, snap.Issue, x.plan, x.red),
			allowed: x.allowed, mcpConfig: x.mcpConfig}
		if x.perms != nil {
			h.permissionTool = permissionTool
		}
		return h, nil
	case st.Workspace == workspaceNone:
		return stageHarness{argv: x.cfg.Harness, resume: x.cfg.ResumeHarness, prompt: actPrompt(st, snap.Issue, nil, x.red)}, nil
	}
	return stageHarness{argv: x.cfg.Harness, resume: x.cfg.ResumeHarness, prompt: buildPrompt(st, snap.Issue, repo.ProviderRepo, x.red)}, nil
}

// dir is the working directory of a stage of the local executor.
func (x *execution) dir(w *worktree) string {
	if w == nil {
		return x.scratch
	}
	return w.dir
}

func (x *execution) runStage(ctx context.Context, st stageDef, snap *snapshot, repo *RepoConfig, branch, base string, attempt int, needsPlan bool) (*pullRequest, error) {
	h, err := x.harnessFor(st, snap, repo, needsPlan)
	if err != nil {
		return nil, err
	}
	if x.sessions != nil {
		return x.runRemote(ctx, st, snap, repo, base, attempt, h)
	}
	var w *worktree
	keep := false // the plan's conversation goes on in the worktree
	dir := ""
	if st.Workspace == workspaceNone {
		if x.scratch == "" {
			if err := os.MkdirAll(x.cfg.WorkDir, 0o700); err != nil {
				return nil, err
			}
			if x.scratch, err = os.MkdirTemp(x.cfg.WorkDir, "scratch-"); err != nil {
				return nil, err
			}
		}
		dir = x.scratch
	} else {
		if w, err = newWorktree(ctx, repo, x.cfg.WorkDir, branch, base); err != nil {
			return nil, err
		}
		defer func() {
			if !keep {
				w.remove(context.WithoutCancel(ctx))
			}
		}()
		dir = w.dir
	}
	argv, vars := h.argv, harnessVars{Prompt: h.prompt, Dir: dir, Allowed: h.allowed, MCPConfig: h.mcpConfig, PermissionTool: h.permissionTool}
	env := harnessEnv(os.Environ(), x.cfg.secrets())
	if h.permissionTool != "" {
		env = append(env, fmt.Sprintf("MCP_TOOL_TIMEOUT=%d", st.TimeoutSeconds*1000))
	}
	var asked []exchange
	var summary, session string
	turn, questions := 0, 0
	converse := func() (*pullRequest, error) {
		x.stage = st.ID
		for ; ; turn++ {
			// Each call gets the stage's timeout; waiting for an answer does not count.
			stdout, stderr, err := runHarness(ctx, argv, vars, env, time.Duration(st.TimeoutSeconds)*time.Second)
			summary = parseResultText(stdout)
			u := parseClaudeUsage(stdout)
			if u != nil {
				x.reportUsage(ctx, usageID(st.ID, x.lease.Fence, attempt, turn), u)
			}
			if err != nil {
				x.log.Printf("run %s: stage %s harness: %v; stderr tail: %s", x.run.ID, st.ID, err, tail(stderr, 2000))
				return nil, fmt.Errorf("harness: %w", err)
			}
			if u != nil && u.IsError {
				return nil, errors.New("harness reported an error")
			}
			question, err := takeQuestion(dir)
			if err != nil {
				return nil, err
			}
			if id := parseSessionID(stdout); id != "" {
				session = id
			}
			if question == "" {
				pr, err := x.deliver(ctx, st, snap, repo, w, base, summary)
				if err != nil || !x.followsCI(st) {
					return pr, err
				}
				failed, err := x.awaitCI(ctx)
				if err != nil || len(failed) == 0 {
					return x.pr, err
				}
				asked, questions = nil, 0
				fix := ciPrompt(failed, false, x.red)
				if session != "" && len(h.resume) > 0 {
					argv, vars.Prompt, vars.Session = h.resume, fix, session
				} else { // a harness without sessions starts again on the branch as it is
					argv, vars.Prompt, vars.Session = h.argv, h.prompt+"\nThe working tree holds your change.\n"+fix, ""
				}
				continue
			}
			if questions++; questions > x.cfg.MaxQuestions {
				return nil, errors.New("too many questions")
			}
			answer, err := x.ask(ctx, st, question)
			if err != nil {
				return nil, err
			}
			asked = append(asked, exchange{question, answer})
			if parseSessionID(stdout) != "" && len(h.resume) > 0 {
				argv, vars.Prompt, vars.Session = h.resume, answerPrompt(answer, false, x.red), session
			} else {
				argv, vars.Prompt, vars.Session = h.argv, conversationPrompt(h.prompt, asked, x.red), ""
			}
		}
	}
	pr, err := converse()
	if err != nil || !st.Plan {
		return pr, err
	}
	if w != nil { // an earlier stage than the one the plan gates may need the branch
		if _, err := w.git(ctx, "checkout", "--quiet", "--detach"); err != nil {
			return nil, err
		}
	}
	keep = true
	planBase := h.prompt
	x.planning = &planning{stage: st, close: func() {
		if w != nil {
			w.remove(context.WithoutCancel(ctx))
		}
	}, revise: func(changes string) error {
		turn, questions = turn+1, 0
		if session != "" && len(h.resume) > 0 {
			argv, vars.Prompt, vars.Session = h.resume, changesPrompt(changes, x.full, x.red), session
		} else {
			h.prompt = replanPrompt(planBase, x.plan, changes, x.full, x.red)
			argv, vars.Prompt, vars.Session = h.argv, h.prompt, ""
			if len(asked) > 0 {
				vars.Prompt = conversationPrompt(h.prompt, asked, x.red)
			}
		}
		_, err := converse()
		return err
	}}
	return pr, nil
}

// deliver takes what a finished harness of the local executor left: the plan, or the
// changes, which it commits, pushes and puts in a pull request (nil: nothing changed).
func (x *execution) deliver(ctx context.Context, st stageDef, snap *snapshot, repo *RepoConfig, w *worktree, base, summary string) (*pullRequest, error) {
	var err error
	if st.Plan {
		if x.plan, err = takePlan(x.dir(w)); err == nil && x.plan == nil {
			err = errors.New("the plan stage wrote no plan")
		}
		return nil, err
	}
	if w == nil {
		return nil, nil
	}
	key, title := snap.Issue.Key, snap.Issue.Title
	changed, err := w.commit(ctx, x.run.AgentName, x.cfg.CommitEmail, fmt.Sprintf("%s: %s\n\nSchoty agent run %s, stage %s.", key, title, x.run.ID, st.ID))
	if err != nil {
		return nil, err
	}
	if err := x.report(ctx, summary, false); err != nil {
		return nil, err
	}
	head, err := w.git(ctx, "rev-parse", "HEAD")
	if err != nil || !changed || head == x.head {
		return nil, err
	}
	if err := w.push(ctx, repo.Remote); err != nil {
		return nil, err
	}
	x.head = head
	return x.openPR(ctx, repo, w.branch, base, key, title, summary)
}

// openPR opens the run's pull request once, with auto-merge when it applies (ADR 0080).
// summary is the harness's final message (its description of the change); it is untrusted
// model output, redacted and bounded by prBody.
func (x *execution) openPR(ctx context.Context, repo *RepoConfig, branch, base, key, title, summary string) (*pullRequest, error) {
	var err error
	if x.pr == nil {
		auto := x.wantsAutoMerge(ctx, repo)
		issueURL := fmt.Sprintf("%s/?workspace=%s&issue=%s", x.cfg.Server, url.QueryEscape(x.cfg.WorkspaceID), url.QueryEscape(key))
		body := prBody(summary, x.red, x.run.AgentName, key, issueURL, x.run.ID, auto)
		if x.pr, err = openPullRequest(ctx, x.cfg.http, repo, branch, base, truncate(key+": "+title, 250), body); err != nil {
			return nil, err
		}
		if auto {
			msg := fmt.Sprintf("Auto-merge (%s) enabled for pull request #%d; the provider merges it once branch protection allows.", repo.AutoMerge.Method, x.pr.Number)
			if err := enableAutoMerge(ctx, x.cfg.http, repo, x.pr); err != nil {
				msg = fmt.Sprintf("Auto-merge was not enabled for pull request #%d: %v. It waits for review.", x.pr.Number, err)
			}
			if err := x.event(ctx, event{Message: msg}); err != nil {
				return nil, err
			}
		}
	}
	return x.pr, nil
}

// prSummaryLimit bounds the agent's summary in a pull request body (GitHub allows 65,536
// characters; the rest of the body is a few hundred).
const prSummaryLimit = 16000

// prBody is the pull request description: the agent's own summary of the change, then
// where it came from and the merge gate. The summary is redacted of known secrets and
// bounded; without one the body says so instead of being empty.
func prBody(summary string, red *redactor, agent, key, issueURL, runID string, auto bool) string {
	summary = strings.TrimSpace(red.redact(summary))
	if summary == "" {
		summary = "_The agent gave no summary of its change; see the commits and the Schoty run._"
	}
	gate := "The agent never merges: merging needs a person's review under the repository's branch protection."
	if auto {
		gate = "A person approved the agent's plan in Schoty (see the run), so this pull request is set to merge automatically once the repository's branch protection allows; the agent itself never merges."
	}
	return fmt.Sprintf("%s\n\n---\n\nOpened by the Schoty agent %q for issue [%s](%s) (run %s). The summary above is the agent's own account of its change: review the diff, not just the summary. %s",
		truncate(summary, prSummaryLimit), agent, key, issueURL, runID, gate)
}

func tail(s string, n int) string {
	if len(s) > n {
		return s[len(s)-n:]
	}
	return s
}
