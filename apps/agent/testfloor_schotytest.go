//go:build schoty_test_short_timeouts

package main

// Test-only: the integration tests build the adapter with this tag so a session that never
// starts fails within seconds. Release builds (Taskfile, scripts/agent-dist.sh, Dockerfile)
// never pass it; task lint checks that (ADR 0200).
func init() { minStartTimeoutSeconds = 2 }
