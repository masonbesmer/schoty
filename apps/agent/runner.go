package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"sync"
	"time"
	"unicode/utf8"
)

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
	repo, err := x.cfg.selectRepo(snap)
	if err != nil {
		return err
	}
	order, err := topoOrder(snap.Definition.Stages)
	if err != nil {
		return err
	}
	branch, err := renderBranch(x.cfg.BranchTemplate, snap.Issue.Key, snap.Issue.Title, "")
	if err != nil {
		return fmt.Errorf("branch name: %w", err)
	}
	base, err := defaultBranch(ctx, repo)
	if err != nil {
		return err
	}
	succeeded := map[string]bool{}
	for _, s := range snap.Stages {
		succeeded[s.ID] = s.State == "succeeded"
	}
	for _, st := range order {
		if succeeded[st.ID] {
			continue
		}
		if st.Approval {
			if err := x.awaitApproval(ctx, st, snap.Issue.Key, repo, branch); err != nil {
				return err
			}
		}
		for attempt := 0; ; attempt++ {
			if err := x.event(ctx, event{StageID: st.ID, StageState: "running", Message: fmt.Sprintf("Stage %s started (attempt %d).", st.ID, attempt+1)}); err != nil {
				return err
			}
			pr, err := x.runStage(ctx, st, snap, repo, branch, base, attempt)
			if err == nil {
				ev := event{StageID: st.ID, StageState: "succeeded", Message: "Stage " + st.ID + " finished without changes."}
				if pr != nil {
					ev.Message = fmt.Sprintf("Stage %s pushed branch %s; pull request #%d is open for review.", st.ID, branch, pr.Number)
					ev.PullRequest, ev.Artifacts = pr, []artifact{{Kind: "pull_request", URL: pr.URL, Label: branch}}
				}
				if err := x.event(ctx, ev); err != nil {
					return err
				}
				break
			}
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
			if ctx.Err() != nil || attempt >= st.Retries || errors.Is(err, errTampered) {
				return err
			}
		}
	}
	return nil
}

// awaitApproval asks people to approve the stage and heartbeats, which report the latest
// approval of the claim, until a person decides; rejection or expiry also ends the run on
// the server.
func (x *execution) awaitApproval(ctx context.Context, st stageDef, key string, repo *RepoConfig, branch string) error {
	in := x.proof()
	in["kind"], in["stageId"] = "stage", st.ID
	in["summary"] = fmt.Sprintf("Start stage %q for %s in %s.", st.Name, key, repo.ProviderRepo)
	in["payload"] = map[string]any{"stageId": st.ID, "repository": repo.ProviderRepo, "branch": branch}
	x.log.Printf("run %s: waiting for approval of stage %s", x.run.ID, st.ID)
	_, err := x.awaitDecision(ctx, in, "stage "+st.ID+" approval")
	return err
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
// approves it, returning the answer of a question.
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
		case "pending":
		default:
			return "", fmt.Errorf("%s was %s", what, hb.Approval.State)
		}
	}
}

func (x *execution) runStage(ctx context.Context, st stageDef, snap *snapshot, repo *RepoConfig, branch, base string, attempt int) (*pullRequest, error) {
	w, err := newWorktree(ctx, repo, x.cfg.WorkDir, branch, base)
	if err != nil {
		return nil, err
	}
	defer w.remove(context.WithoutCancel(ctx))
	stagePrompt := buildPrompt(st, snap.Issue, repo.ProviderRepo, x.red)
	argv, prompt, session := x.cfg.Harness, stagePrompt, ""
	var asked []exchange
	for turn := 0; ; turn++ {
		// Each call gets the stage's timeout; waiting for an answer does not count.
		stdout, stderr, err := runHarness(ctx, argv, prompt, session, w.dir, harnessEnv(os.Environ(), x.cfg.secrets()), time.Duration(st.TimeoutSeconds)*time.Second)
		u := parseClaudeUsage(stdout)
		if u != nil {
			id := fmt.Sprintf("%s:%d:%d", st.ID, x.lease.Fence, attempt)
			if turn > 0 {
				id += fmt.Sprintf(":%d", turn)
			}
			x.reportUsage(ctx, id, u)
		}
		if err != nil {
			x.log.Printf("run %s: stage %s harness: %v; stderr tail: %s", x.run.ID, st.ID, err, tail(stderr, 2000))
			return nil, fmt.Errorf("harness: %w", err)
		}
		if u != nil && u.IsError {
			return nil, errors.New("harness reported an error")
		}
		question, err := takeQuestion(w.dir)
		if err != nil {
			return nil, err
		}
		if question == "" {
			break
		}
		if turn >= x.cfg.MaxQuestions {
			return nil, errors.New("too many questions")
		}
		answer, err := x.ask(ctx, st, question)
		if err != nil {
			return nil, err
		}
		asked = append(asked, exchange{question, answer})
		if id := parseSessionID(stdout); id != "" && len(x.cfg.ResumeHarness) > 0 {
			argv, prompt, session = x.cfg.ResumeHarness, answerPrompt(answer, x.red), id
		} else {
			argv, prompt, session = x.cfg.Harness, conversationPrompt(stagePrompt, asked, x.red), ""
		}
	}
	key, title := snap.Issue.Key, snap.Issue.Title
	changed, err := w.commit(ctx, x.run.AgentName, x.cfg.CommitEmail, fmt.Sprintf("%s: %s\n\nSchoty agent run %s, stage %s.", key, title, x.run.ID, st.ID))
	if err != nil || !changed {
		return nil, err
	}
	if err := w.push(ctx, repo.Remote); err != nil {
		return nil, err
	}
	if x.pr == nil {
		body := fmt.Sprintf("Opened by the Schoty agent %q for issue %s: %s/?org=%s&issue=%s\n\nRun %s. The agent never merges: merging needs a person's review under the repository's branch protection.",
			x.run.AgentName, key, x.cfg.Server, url.QueryEscape(x.cfg.OrgID), url.QueryEscape(key), x.run.ID)
		if x.pr, err = openPullRequest(ctx, x.cfg.http, repo, branch, base, truncate(key+": "+title, 250), body); err != nil {
			return nil, err
		}
	}
	return x.pr, nil
}

func tail(s string, n int) string {
	if len(s) > n {
		return s[len(s)-n:]
	}
	return s
}
