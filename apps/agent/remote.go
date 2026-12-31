package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"
)

// Running a stage in a Claude Code self-hosted environment (ADR 0079). The adapter keeps
// every Schoty duty and the provider token; only the harness moves to a runner.

// maxRemoteTimeout is the session token's lifetime per runner assignment: a stop after it
// could not be verified.
const maxRemoteTimeout = 4 * 60 * 60

// Code stages always may commit and push their working branch.
var remoteGitRules = []string{"Bash(git status:*)", "Bash(git diff:*)", "Bash(git add:*)", "Bash(git commit:*)", "Bash(git push:*)"}

// remoteBranchRules let a stage that goes on with the run's branch check it out.
var remoteBranchRules = []string{"Bash(git fetch:*)", "Bash(git checkout:*)"}

// remoteEditRules are acceptEdits' edits for a session in dontAsk: the session's clone.
var remoteEditRules = []string{"Edit(./**)", "Write(./**)", "NotebookEdit(./**)"}

var remoteBranch = regexp.MustCompile(`^claude/[A-Za-z0-9._/-]{1,200}$`)

// remoteSettings are the claude flags the exec wrapper pins for the stage.
func (x *execution) remoteSettings(st stageDef, h stageHarness) sessionSettings {
	sh := x.cfg.SelfHosted
	s := sessionSettings{Model: sh.Model, PermissionMode: "dontAsk", AllowedTools: h.allowed}
	if x.full {
		// Nothing prompts: a prompt in a remote session waits for a person in claude.ai. Before
		// the approval Claude Code's auto mode judges each call; after it everything is allowed.
		if st.Plan {
			s.PermissionMode = "auto"
		}
		return s
	}
	if st.Workspace != workspaceNone && !st.Plan {
		s.PermissionMode = sh.PermissionMode
		s.AllowedTools = append(append(append([]string{}, remoteGitRules...), harnessFileRules...), sh.Allow...)
		if x.remoteBranch != "" {
			s.AllowedTools = append(s.AllowedTools, remoteBranchRules...)
		}
		if sh.PermissionMode == "acceptEdits" {
			// In a remote session a permission prompt waits for a person in claude.ai, and
			// the stage stalls until its timeout (seen live: a stray `xxd`). As `claude -p`
			// does on this host, deny what is not allowed; edits in the clone are allowed.
			s.PermissionMode = "dontAsk"
			s.AllowedTools = append(append([]string{}, remoteEditRules...), s.AllowedTools...)
		}
	}
	if st.Workspace == workspaceNone && x.mcpServers != nil && len(h.allowed) > 0 {
		s.MCPServers = x.mcpServers
	}
	return s
}

// remotePrompt tells the session what to do with its branch: its own claude/… branch, or
// the run's branch from an earlier stage. A full-access prompt says it itself, but for the
// run's branch.
func remotePrompt(st stageDef, base, runBranch string, full bool) string {
	switch {
	case full && (st.Plan || st.Workspace == workspaceNone || runBranch == ""):
		return base
	case st.Plan || st.Workspace == workspaceNone:
		return base + "\nYou run in a session of a self-hosted environment. Do not commit or push anything. " + schotyDir + "\n"
	case runBranch != "":
		return base + fmt.Sprintf("\nYou run in a session of a self-hosted environment, unlike the note above: first check out the existing branch %s (git fetch origin %s, then git checkout %s) and work there, whatever other branch this session was set up with: you may push to it. When you are done, commit your changes and push that branch to origin. Push no other branch and open no pull request. After pushing, end with the summary asked for above.\n", runBranch, runBranch, runBranch)
	}
	return base + "\nYou run in a session of a self-hosted environment, unlike the note above: when you are done, commit your changes and push your current working branch (claude/…) to origin. Push no other branch and open no pull request: Schoty opens it for review. After pushing, end with the summary asked for above: your last message becomes the pull request description.\n"
}

// schotyDir says where the files the Stop hook takes belong: a session without a repository of
// its own starts in the checkout of another, and has taken its parent for the scratch directory.
const schotyDir = "Files under .schoty/ belong in the directory this session started in, the root of its Git checkout, whatever that repository is: nothing reads them anywhere else."

// missingPlanPrompt asks a plan stage that stopped without its plan file for it.
const missingPlanPrompt = "There is no plan at " + planFile + " in the directory this session started in, so nobody can read or approve one. " + schotyDir + " Write the complete plan there now, in the JSON form asked for, then stop. If you wrote it somewhere else, move it. You are still planning: carry nothing out."

type dispatchResult struct {
	OK        bool   `json:"ok"`
	SessionID string `json:"session_id"`
	URL       string `json:"url"`
	Error     string `json:"error"`
}

func (x *execution) runRemote(ctx context.Context, st stageDef, snap *snapshot, repo *RepoConfig, base string, attempt int, h stageHarness) (*pullRequest, error) {
	sh := x.cfg.SelfHosted
	if st.TimeoutSeconds > maxRemoteTimeout {
		return nil, fmt.Errorf("the self-hosted executor allows stage timeouts of at most %d seconds (the session token's lifetime)", maxRemoteTimeout)
	}
	dir, ref := sh.WorkspaceRepository, ""
	if st.Workspace != workspaceNone {
		dir, ref = repo.Path, cmp.Or(x.remoteBranch, base)
	}
	if dir == "" {
		return nil, errors.New("selfHosted.workspaceRepository is required for stages without a repository")
	}
	timeout := time.Duration(st.TimeoutSeconds) * time.Second
	args := []string{"--environment", sh.Environment}
	if ref != "" {
		args = append(args, "--ref", ref)
	}
	done := x.sessions.dispatching(x.remoteSettings(st, h))
	res, err := x.dispatch(ctx, dir, remotePrompt(st, h.prompt, x.remoteBranch, x.full), "", args)
	if err != nil {
		done("")
		return nil, err
	}
	sess := done(res.SessionID)
	stopped := false // it stopped, and was sent nothing since
	keep := false    // the plan's conversation goes on in the session
	defer func() {
		if !keep {
			x.sessions.end(res.SessionID, stopped)
		}
	}()
	ev := event{Message: "Stage " + st.ID + " runs in a self-hosted session: " + truncate(res.URL, 500)}
	if strings.HasPrefix(res.URL, "https://") && len(res.URL) <= 2000 {
		ev.Artifacts = []artifact{{Kind: "session", URL: res.URL, Label: "Claude Code session"}}
	}
	if err := x.event(ctx, ev); err != nil {
		return nil, err
	}
	// A session whose runner setup fails never starts, and nothing reports that: give it
	// startTimeout to ask for its settings. Follow-ups may resume a process that is running.
	startTimeout := time.Duration(sh.StartTimeoutSeconds) * time.Second
	started, startBy := sess.started, time.After(startTimeout)
	send := func(prompt string) error {
		for len(sess.stops) > 0 { // late duplicates of the stop just handled
			<-sess.stops
		}
		stopped = false
		_, err := x.dispatch(ctx, dir, prompt, res.SessionID, []string{"--cloud", "{session}"})
		return err
	}
	turn, questions := 0, 0
	converse := func() (*pullRequest, error) {
		x.stage = st.ID
		reminded := false
		for ; ; turn++ {
			x.reportUsage(ctx, usageID(st.ID, x.lease.Fence, attempt, turn), &usage{}) // charged to the Claude organization; unknown here
			var stop stopResult
			wait := time.After(timeout)
			for got := false; !got; {
				select {
				case stop = <-sess.stops:
					got, stopped = true, true
				case <-started:
					started, startBy = nil, nil
				case <-startBy:
					return nil, fmt.Errorf("the self-hosted session did not start within %s: no runner took it, or the runner's setup failed (such as cloning the repository; see the runner's log): %s", startTimeout, res.URL)
				case <-ctx.Done():
					return nil, fmt.Errorf("%w; the session may still be running: %s", context.Cause(ctx), res.URL)
				case <-wait:
					return nil, fmt.Errorf("no result from the self-hosted session within %s; it may still be running: %s", timeout, res.URL)
				}
			}
			if stop.Error != "" {
				return nil, errors.New(truncate(x.red.redact(stop.Error), 500))
			}
			if st.Plan && stop.Question == "" && len(stop.Plan) == 0 && !reminded {
				reminded = true
				if err := x.event(ctx, event{Message: "Stage " + st.ID + " stopped without a plan in " + planFile + " and was asked for it once more."}); err != nil {
					return nil, err
				}
				if err := send(missingPlanPrompt); err != nil {
					return nil, err
				}
				continue
			}
			if stop.Question == "" {
				pr, err := x.finishRemote(ctx, st, snap, repo, base, stop)
				if err != nil || !x.followsCI(st) {
					return pr, err
				}
				failed, err := x.awaitCI(ctx)
				if err != nil || len(failed) == 0 {
					return x.pr, err
				}
				questions = 0
				if err := send(ciPrompt(failed, true, x.red)); err != nil {
					return nil, err
				}
				continue
			}
			if questions++; questions > x.cfg.MaxQuestions {
				return nil, errors.New("too many questions")
			}
			answer, err := x.ask(ctx, st, stop.Question)
			if err != nil {
				return nil, err
			}
			if err := send(answerPrompt(answer, x.full, x.red)); err != nil {
				return nil, err
			}
		}
	}
	pr, err := converse()
	if err == nil && st.Plan {
		keep = true
		x.planning = &planning{stage: st, close: func() { x.sessions.end(res.SessionID, stopped) }, revise: func(changes string) error {
			turn, questions = turn+1, 0
			if err := send(changesPrompt(changes, x.full, x.red)); err != nil {
				return err
			}
			_, err := converse()
			return err
		}}
	}
	return pr, err
}

func usageID(stage string, fence int64, attempt, turn int) string {
	id := fmt.Sprintf("%s:%d:%d", stage, fence, attempt)
	if turn > 0 {
		id += fmt.Sprintf(":%d", turn)
	}
	return id
}

// dispatch starts a session (or, with session, sends it a follow-up) with the claude CLI.
func (x *execution) dispatch(ctx context.Context, dir, prompt, session string, args []string) (dispatchResult, error) {
	argv := append(append([]string{x.cfg.SelfHosted.Claude, "-p", "{prompt}"}, args...), "--output-format", "json")
	stdout, stderr, err := runHarness(ctx, argv, harnessVars{Prompt: prompt, Session: session, Dir: dir},
		harnessEnv(os.Environ(), x.cfg.secrets()), 2*time.Minute)
	var res dispatchResult
	if json.Unmarshal([]byte(strings.TrimSpace(stdout)), &res) == nil && res.OK && sessionKey(res.SessionID) != "" {
		return res, nil
	}
	detail := strings.TrimSpace(x.red.redact(tail(res.Error+" "+stdout+" "+stderr, 500)))
	x.log.Printf("run %s: dispatch: %v: %s", x.run.ID, err, detail)
	lower := strings.ToLower(detail)
	if strings.Contains(lower, "log in") || strings.Contains(lower, "login") || strings.Contains(lower, "authenticat") {
		return res, errors.New("the dispatcher's Claude login expired or is missing: run `claude /login` as the adapter's user")
	}
	return res, fmt.Errorf("dispatch to the self-hosted environment failed: %s", detail)
}

// finishRemote takes the stage's result: the plan, or the pushed branch for a pull request.
func (x *execution) finishRemote(ctx context.Context, st stageDef, snap *snapshot, repo *RepoConfig, base string, stop stopResult) (*pullRequest, error) {
	if st.Plan {
		if len(stop.Plan) == 0 {
			return nil, errors.New("the plan stage wrote no plan")
		}
		p, err := parsePlan(stop.Plan)
		if err == nil && x.full { // the approval shows what it really allows
			p.Grants = fullAccessGrants
		}
		x.plan = p
		return nil, err
	}
	if st.Workspace == workspaceNone {
		return nil, x.report(ctx, stop.Message, x.full)
	}
	if stop.Upstream == "" && stop.Unpushed {
		return nil, errors.New("the session left commits or changes it did not push")
	}
	if err := x.report(ctx, stop.Message, x.full && stop.Upstream == ""); err != nil {
		return nil, err
	}
	if stop.Upstream == "" {
		return nil, nil
	}
	if !remoteBranch.MatchString(stop.Branch) || strings.Contains(stop.Branch, "..") {
		return nil, fmt.Errorf("the session pushed a branch outside claude/: %q", truncate(stop.Branch, 100))
	}
	if x.remoteBranch != "" && stop.Branch != x.remoteBranch {
		return nil, fmt.Errorf("the session pushed %s instead of the run's branch %s", stop.Branch, x.remoteBranch)
	}
	if stop.Head != stop.Upstream || stop.Unpushed {
		return nil, fmt.Errorf("the session did not push its last changes on %s", stop.Branch)
	}
	// The session's report is not trusted for what the pull request will hold.
	out, err := repo.git(ctx, "ls-remote", repo.Remote, "refs/heads/"+stop.Branch)
	if err != nil {
		return nil, err
	}
	if sha, _, _ := strings.Cut(out, "\t"); sha != stop.Head {
		return nil, fmt.Errorf("%s on %s is not the commit the session reported", stop.Branch, repo.Remote)
	}
	x.remoteBranch = stop.Branch
	if stop.Head == x.head && (x.onPullRequest() || x.ciFixes > 0) {
		return nil, nil // the pull request is as it was
	}
	x.head = stop.Head
	pr, err := x.openPR(ctx, repo, stop.Branch, base, snap.Issue.Key, snap.Issue.Title, stop.Message)
	if pr != nil && pr.branch == "" {
		pr.branch = stop.Branch
	}
	return pr, err
}
