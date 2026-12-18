package outbox

import (
	"log/slog"
	"testing"
)

// A02-12: the app role may not REINDEX River's tables, so the app's client reindexes nothing.
func TestQueueConfigSkipsReindex(t *testing.T) {
	cfg := queueConfig(slog.New(slog.DiscardHandler))
	if cfg.ReindexerIndexNames == nil || len(cfg.ReindexerIndexNames) != 0 {
		t.Fatalf("ReindexerIndexNames = %v, want an empty, non-nil list", cfg.ReindexerIndexNames)
	}
}
