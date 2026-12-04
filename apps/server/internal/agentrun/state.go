package agentrun

import (
	"regexp"
	"slices"
)

// Run states (docs/08 "AI control plane").
const (
	Queued          = "queued"
	Ready           = "ready"
	Leased          = "leased"
	Running         = "running"
	WaitingApproval = "waiting_approval"
	CancelRequested = "cancel_requested"
	Succeeded       = "succeeded"
	Failed          = "failed"
	Canceled        = "canceled"
	Unknown         = "unknown"
)

// States lists every run state.
var States = []string{Queued, Ready, Leased, Running, WaitingApproval, CancelRequested, Succeeded, Failed, Canceled, Unknown}

// transitions is the complete run state machine. Requeue takes a failed or unknown run
// back to queued (start approval) or ready; nothing re-dispatches a run on its own.
var transitions = map[string][]string{
	Queued:          {Ready, Failed, Canceled},
	Ready:           {Leased, Canceled},
	Leased:          {Running, WaitingApproval, CancelRequested, Succeeded, Failed, Canceled, Unknown},
	Running:         {WaitingApproval, CancelRequested, Succeeded, Failed, Canceled, Unknown},
	WaitingApproval: {Running, CancelRequested, Failed, Canceled, Unknown},
	CancelRequested: {Succeeded, Failed, Canceled, Unknown},
	Unknown:         {Queued, Ready, Canceled},
	Failed:          {Queued, Ready},
}

// CanTransition reports whether a run may move from one state to another.
func CanTransition(from, to string) bool { return slices.Contains(transitions[from], to) }

// Leased states hold a lease: they count against the profile's concurrency, accept agent
// writes, and become unknown when the lease expires.
func HoldsLease(state string) bool {
	return state == Leased || state == Running || state == WaitingApproval || state == CancelRequested
}

// Terminal states end a run.
func Terminal(state string) bool { return state == Succeeded || state == Failed || state == Canceled }

// Stage states.
const (
	StagePending   = "pending"
	StageRunning   = "running"
	StageSucceeded = "succeeded"
	StageFailed    = "failed"
	StageCanceled  = "canceled" // the agent stopped it on a cancellation request
)

// StageTransition reports whether an agent may move a stage from one state to another.
// attempts counts earlier starts; a failed stage may start again while attempts <= retries.
func StageTransition(from, to string, attempts, retries int) bool {
	switch {
	case from == StagePending && to == StageRunning:
		return true
	case from == StageRunning && (to == StageSucceeded || to == StageFailed || to == StageCanceled):
		return true
	case from == StageFailed && to == StageRunning:
		return attempts <= retries
	}
	return false
}

// secretPatterns match common credential shapes; Redact replaces them before an agent
// message is stored. It is a backstop, not a guarantee: agents must not send secrets.
var secretPatterns = []*regexp.Regexp{
	regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)`),
	regexp.MustCompile(`\bschoty_pat_[A-Za-z0-9_-]+`),
	regexp.MustCompile(`\bschoty_whs_[A-Za-z0-9_-]+`),
	regexp.MustCompile(`\bschoty_pub_[A-Za-z0-9_-]+`),
	regexp.MustCompile(`\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})`),
	regexp.MustCompile(`\bglpat-[A-Za-z0-9_-]{20,}`),
	regexp.MustCompile(`\bsk-[A-Za-z0-9_-]{16,}`),
	regexp.MustCompile(`\bxox[abprs]-[A-Za-z0-9-]{10,}`),
	regexp.MustCompile(`\b(AKIA|ASIA)[0-9A-Z]{16}\b`),
	regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`),
	regexp.MustCompile(`(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{16,}`),
	regexp.MustCompile(`(?i)\b([a-z0-9_]*(password|passwd|secret|token|api[_-]?key))(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)`),
	regexp.MustCompile(`(?i)\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@`),
}

// Redacted replaces each match.
const Redacted = "[redacted]"

// Redact replaces obvious secrets (tokens, keys, credentials in URLs and assignments).
func Redact(s string) string {
	for i, p := range secretPatterns {
		switch i {
		case len(secretPatterns) - 2: // keep the name: "password=[redacted]"
			s = p.ReplaceAllString(s, "${1}${3}"+Redacted)
		default:
			s = p.ReplaceAllString(s, Redacted)
		}
	}
	return s
}
