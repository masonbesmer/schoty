package realtime

import (
	"testing"

	"github.com/google/uuid"
)

func TestCursorsBindScopeAndRejectTampering(t *testing.T) {
	c, err := newCursors()
	if err != nil {
		t.Fatal(err)
	}
	user, session, workspace := uuid.New(), uuid.New(), uuid.New()
	sealed := c.seal(user, session, workspace, 42, "access")
	if got, access, err := c.open(user, session, workspace, sealed); err != nil || got != 42 || access != "access" {
		t.Fatalf("round trip: %d %q %v", got, access, err)
	}
	// Sealed before cursors carried the access: the position counts, and the access reads as changed.
	if got, access, err := c.open(user, session, workspace, c.seal(user, session, workspace, 42, "")); err != nil || got != 42 || access != "" {
		t.Fatalf("cursor without an access fingerprint: %d %q %v", got, access, err)
	}
	for name, scope := range map[string][3]uuid.UUID{
		"user": {uuid.New(), session, workspace}, "session": {user, uuid.New(), workspace}, "workspace": {user, session, uuid.New()},
	} {
		if _, _, err := c.open(scope[0], scope[1], scope[2], sealed); err == nil {
			t.Fatalf("cursor accepted for another %s", name)
		}
	}
	tampered := []byte(sealed)
	tampered[len(tampered)-2] ^= 1
	if _, _, err := c.open(user, session, workspace, string(tampered)); err == nil {
		t.Fatal("tampered cursor accepted")
	}
	other, _ := newCursors()
	if _, _, err := other.open(user, session, workspace, sealed); err == nil {
		t.Fatal("cursor survived a key change")
	}
	if sealed == c.seal(user, session, workspace, 42, "access") {
		t.Fatal("cursors are not randomized")
	}
}
