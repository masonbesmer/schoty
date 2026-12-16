// Command schoty-agent is the reference external adapter for Schoty agent runs (ADR 0048).
// It polls the runs ready for its agent-scoped token, claims one, heartbeats, runs a harness
// command (Claude Code by default) for each pipeline stage in a fresh git worktree of an
// operator-provided clone, pushes a branch, opens a pull request and reports progress. It
// never merges: the merge gate is the repository's branch protection and a person's review.
//
//	schoty-agent -config /etc/schoty-agent.json [-once]
//	schoty-agent permission-prompt <socket>   (started by Claude Code, ADR 0078)
//	schoty-agent exec-wrapper …               (on self-hosted runners, ADR 0079)
//	schoty-agent hook stop …                  (on self-hosted runners, ADR 0079)
//	schoty-agent version                      (prints the release it was built from, ADR 0132)
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
)

// version is the release this binary was built from, set by scripts/agent-dist.sh
// (-ldflags "-X main.version=…"); "dev" for other builds (ADR 0132).
var version = "dev"

func main() {
	if len(os.Args) == 2 && (os.Args[1] == "version" || os.Args[1] == "-version" || os.Args[1] == "--version") {
		fmt.Println("schoty-agent", version)
		return
	}
	// Started by Claude Code from a run's MCP config (ADR 0078).
	if len(os.Args) == 3 && os.Args[1] == "permission-prompt" {
		if err := permissionPrompt(os.Args[2], os.Stdin, os.Stdout); err != nil {
			os.Exit(1)
		}
		return
	}
	// On self-hosted runners (ADR 0079).
	if len(os.Args) > 1 && os.Args[1] == "exec-wrapper" {
		os.Exit(execWrapper(os.Args[2:], os.Stderr))
	}
	if len(os.Args) > 2 && os.Args[1] == "hook" && os.Args[2] == "stop" {
		os.Exit(hookStop(os.Args[3:], os.Stdin, os.Stderr))
	}
	configPath := flag.String("config", os.Getenv("SCHOTY_AGENT_CONFIG"), "JSON configuration file (default $SCHOTY_AGENT_CONFIG)")
	once := flag.Bool("once", false, "handle the runs that are ready now, then exit")
	flag.Parse()
	red := &redactor{}
	logger := log.New(red.writer(os.Stderr), "schoty-agent: ", log.LstdFlags)
	if *configPath == "" {
		logger.Print("-config is required")
		os.Exit(2)
	}
	cfg, err := loadConfig(*configPath)
	if err != nil {
		logger.Printf("invalid configuration:\n%v", err)
		os.Exit(2)
	}
	red.add(cfg.secrets()...)
	logger.Printf("version %s", version)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	a := &agent{cfg: cfg, api: &client{base: cfg.Server, workspace: cfg.WorkspaceID, token: cfg.token, http: cfg.http}, red: red, log: logger}
	if cfg.Executor == "self_hosted" {
		ln, err := net.Listen("tcp", cfg.SelfHosted.CallbackListen)
		if err != nil {
			logger.Printf("callback listener: %v", err)
			os.Exit(2)
		}
		if a.sessions, err = newSessions(filepath.Join(cfg.WorkDir, "self-hosted-sessions.json"), logger); err != nil {
			logger.Printf("self-hosted sessions: %v", err)
			os.Exit(2)
		}
		go func() {
			if err := a.serveCallbacks(ctx, ln); err != nil {
				logger.Printf("callback server failed, shutting down: %v", err)
				stop() // runs end as failed by shutdown; nothing new is claimed
			}
		}()
	}
	a.serve(ctx, *once)
}
