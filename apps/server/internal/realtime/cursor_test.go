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
	user, session, org := uuid.New(), uuid.New(), uuid.New()
	sealed := c.seal(user, session, org, 42)
	if got, err := c.open(user, session, org, sealed); err != nil || got != 42 {
		t.Fatalf("round trip: %d %v", got, err)
	}
	for name, scope := range map[string][3]uuid.UUID{
		"user": {uuid.New(), session, org}, "session": {user, uuid.New(), org}, "org": {user, session, uuid.New()},
	} {
		if _, err := c.open(scope[0], scope[1], scope[2], sealed); err == nil {
			t.Fatalf("cursor accepted for another %s", name)
		}
	}
	tampered := []byte(sealed)
	tampered[len(tampered)-2] ^= 1
	if _, err := c.open(user, session, org, string(tampered)); err == nil {
		t.Fatal("tampered cursor accepted")
	}
	other, _ := newCursors()
	if _, err := other.open(user, session, org, sealed); err == nil {
		t.Fatal("cursor survived a key change")
	}
	if sealed == c.seal(user, session, org, 42) {
		t.Fatal("cursors are not randomized")
	}
}
