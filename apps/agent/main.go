// Command schoty-agent is the reference external adapter for Schoty agent runs (ADR 0048).
// It polls the runs ready for its agent-scoped token, claims one, heartbeats, runs a harness
// command (Claude Code by default) for each pipeline stage in a fresh git worktree of an
// operator-provided clone, pushes a branch, opens a pull request and reports progress. It
// never merges: the merge gate is the repository's branch protection and a person's review.
//
//	schoty-agent -config /etc/schoty-agent.json [-once]
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"
)

func main() {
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
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	a := &agent{cfg: cfg, api: &client{base: cfg.Server, org: cfg.OrgID, token: cfg.token, http: cfg.http}, red: red, log: logger}
	a.serve(ctx, *once)
}
