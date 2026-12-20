package identity

import (
	"testing"
	"time"
)

// RFC 6238 Appendix B (SHA-1 seed), truncated to 6 digits.
func TestTOTPVectors(t *testing.T) {
	secret := []byte("12345678901234567890")
	for _, c := range []struct {
		unix int64
		want string
	}{{59, "287082"}, {1111111109, "081804"}, {1234567890, "005924"}, {2000000000, "279037"}} {
		if got := totpCode(secret, c.unix/totpPeriod); got != c.want {
			t.Errorf("T=%d: %s want %s", c.unix, got, c.want)
		}
	}
}

func TestTOTPWindowAndReplay(t *testing.T) {
	secret := []byte("12345678901234567890")
	now := time.Unix(1234567890, 0)
	step := now.Unix() / totpPeriod
	if _, ok := matchTOTP(secret, totpCode(secret, step-1), now, 0); !ok {
		t.Fatal("previous step should match")
	}
	if _, ok := matchTOTP(secret, totpCode(secret, step-2), now, 0); ok {
		t.Fatal("two steps old must not match")
	}
	if _, ok := matchTOTP(secret, totpCode(secret, step), now, step); ok {
		t.Fatal("replayed step must not match")
	}
	if c := totpCode(secret, step); c != "" {
		if _, ok := matchTOTP(secret, " "+c[:3]+" "+c[3:]+"\t", now, 0); !ok {
			t.Fatal("a code typed with spaces should match")
		}
	}
	if _, ok := matchTOTP(secret, "28708", now, 0); ok {
		t.Fatal("wrong length")
	}
}

func TestSealBindsContext(t *testing.T) {
	s := &Service{masterKey: make([]byte, 32)}
	sealed, err := s.seal([]byte("secret"), "totp:a")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.open(sealed, "totp:b"); err == nil {
		t.Fatal("ciphertext moved to another user must not decrypt")
	}
	if got, err := s.open(sealed, "totp:a"); err != nil || string(got) != "secret" {
		t.Fatal("round trip failed")
	}
	if _, err := (&Service{}).seal([]byte("x"), "a"); err != ErrNoMasterKey {
		t.Fatal("missing key must fail closed")
	}
}
