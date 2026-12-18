package httpserver

import "testing"

// A05-8: the quota refusal writes sizes as the web does.
func TestByteSize(t *testing.T) {
	for n, want := range map[int64]string{12: "12 bytes", 1 << 10: "1 KB", 1536: "1.5 KB", 5 << 20: "5 MB", 1<<20 + 1<<19: "1.5 MB"} {
		if got := byteSize(n); got != want {
			t.Errorf("byteSize(%d) = %q, want %q", n, got, want)
		}
	}
}
