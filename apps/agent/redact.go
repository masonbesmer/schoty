package main

import (
	"io"
	"regexp"
	"strings"
	"sync"
)

// tokenShapes are credentials the adapter may meet in harness or git output.
var tokenShapes = regexp.MustCompile(`schoty_pat_[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|(?i:bearer|token|private-token:)\s+[A-Za-z0-9._~+/=-]{16,}|://[^/@\s:]+:[^/@\s]+@`)

// redactor replaces known secret values and common token shapes.
type redactor struct {
	mu      sync.RWMutex
	secrets []string
}

func (r *redactor) add(s ...string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, v := range s {
		if len(v) >= 8 {
			r.secrets = append(r.secrets, v)
		}
	}
}

func (r *redactor) redact(s string) string {
	r.mu.RLock()
	for _, v := range r.secrets {
		s = strings.ReplaceAll(s, v, "[redacted]")
	}
	r.mu.RUnlock()
	return tokenShapes.ReplaceAllString(s, "[redacted]")
}

// writer redacts every log line before it reaches w.
func (r *redactor) writer(w io.Writer) io.Writer { return redactWriter{r, w} }

type redactWriter struct {
	r *redactor
	w io.Writer
}

func (w redactWriter) Write(p []byte) (int, error) {
	if _, err := io.WriteString(w.w, w.r.redact(string(p))); err != nil {
		return 0, err
	}
	return len(p), nil
}
