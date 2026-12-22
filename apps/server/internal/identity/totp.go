package identity

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1" //nolint:gosec // RFC 6238 default; what authenticator apps implement
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"schoty/internal/db/sqlcdb"

	"github.com/jackc/pgx/v5"
)

var (
	ErrRecentAuthRequired = errors.New("identity: confirm your password again to continue")
	ErrInvalidCode        = errors.New("identity: invalid code")
	ErrNoMasterKey        = errors.New("identity: master key not configured")
	ErrTOTPState          = errors.New("identity: two-step verification is not in the required state")
	ErrNotMFAPending      = errors.New("identity: no second factor pending")
	// ErrSecondFactorRequired: adding or removing a sign-in factor of an account that has one
	// needs a session that signed in with a second factor (ADR 0066).
	ErrSecondFactorRequired = errors.New("identity: sign in with your passkey or authenticator code first")
)

// addingFactor guards enrolling a TOTP factor or a passkey, and removingFactor guards
// removing one. When the account has a factor, the session must have signed in with a second
// factor; otherwise a password alone could add a factor, or remove the only one and enroll
// its own as the first, and then satisfy a workspace's two-factor policy (ADR 0066).
// addingFactor reports whether this is the account's first factor: proving it then gives the
// session its second factor, so enrolling restores access without signing in again (ADR 0057).
func addingFactor(ctx context.Context, q *sqlcdb.Queries, p Principal) (first bool, err error) {
	enrolled, err := q.HasSecondFactor(ctx, p.UserID)
	if err != nil {
		return false, err
	}
	if enrolled && !p.SecondFactor {
		return false, ErrSecondFactorRequired
	}
	return !enrolled, nil
}

func removingFactor(ctx context.Context, q *sqlcdb.Queries, p Principal) error {
	_, err := addingFactor(ctx, q, p)
	return err
}

const (
	RecentAuthWindow  = 10 * time.Minute
	totpPeriod        = 30
	totpDigits        = 6
	recoveryCodeCount = 10
)

// --- master-key encryption (AES-256-GCM, context-bound AAD) ---

func (s *Service) seal(plain []byte, aad string) ([]byte, error) {
	if len(s.masterKey) != 32 {
		return nil, ErrNoMasterKey
	}
	block, _ := aes.NewCipher(s.masterKey)
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plain, []byte(aad)), nil
}

func (s *Service) open(sealed []byte, aad string) ([]byte, error) {
	if len(s.masterKey) != 32 {
		return nil, ErrNoMasterKey
	}
	block, _ := aes.NewCipher(s.masterKey)
	gcm, err := cipher.NewGCM(block)
	if err != nil || len(sealed) < gcm.NonceSize() {
		return nil, errors.New("identity: corrupt sealed value")
	}
	return gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte(aad))
}

// --- RFC 6238 ---

func totpCode(secret []byte, step int64) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	m := hmac.New(sha1.New, secret)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	v := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", v%1_000_000)
}

// matchTOTP returns the matching step within ±1 period, newer than lastStep (anti-replay).
// White space is dropped: apps show the code as "123 456" (A02-1).
func matchTOTP(secret []byte, code string, now time.Time, lastStep int64) (int64, bool) {
	code = strings.Join(strings.Fields(code), "")
	if len(code) != totpDigits {
		return 0, false
	}
	cur := now.Unix() / totpPeriod
	for _, step := range []int64{cur, cur - 1, cur + 1} {
		if step > lastStep && hmac.Equal([]byte(totpCode(secret, step)), []byte(code)) {
			return step, true
		}
	}
	return 0, false
}

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// RequireRecentAuth enforces the step-up window for sensitive actions.
func (s *Service) RequireRecentAuth(p Principal) error {
	if p.MFAPending || s.now().Sub(p.RecentAuth) > RecentAuthWindow {
		return ErrRecentAuthRequired
	}
	return nil
}

// RecentAuthSeconds is for how many more seconds RequireRecentAuth accepts the session; 0 when it refuses it.
func (s *Service) RecentAuthSeconds(p Principal) int {
	if s.RequireRecentAuth(p) != nil {
		return 0
	}
	return int((RecentAuthWindow - s.now().Sub(p.RecentAuth)) / time.Second)
}

// Reauthenticate refreshes recent-auth with the account password. Attempts are limited to 5
// a minute; failures also to 30 an hour and count toward the account's sign-in cap (ID-5),
// reserved before the hash and given back on success, like Login.
func (s *Service) Reauthenticate(ctx context.Context, m Meta, p Principal, password string) error {
	u, err := s.q.GetUser(ctx, p.UserID)
	if err != nil {
		return err
	}
	userKey, acctKey := "reauth:"+p.UserID.String(), "acct:"+u.EmailNormalized
	// Only wrong passwords count: a correct confirmation gives its attempt back to every limit
	// (ADR 0066 amendment, A02-9).
	minuteOK, minuteBack := s.loginUser.Reserve(userKey)
	hourOK, hourBack := s.reauthHourly.Reserve(userKey)
	acctOK, acctBack := s.loginAcct.Reserve(acctKey)
	giveBack := func() { minuteBack(); hourBack(); acctBack() }
	if !minuteOK || !hourOK || !acctOK {
		giveBack() // a refused attempt is not a failed guess
		_ = s.audit(ctx, s.q, m, &p.UserID, "auth.reauth_rate_limited", "", "", nil)
		return ErrRateLimited
	}
	hash, err := s.q.GetPasswordHash(ctx, p.UserID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		giveBack()
		return err
	}
	ok, _, verr := verifyPassword(ctx, hash, password)
	if verr != nil {
		giveBack()
		return verr
	}
	if err != nil || !ok {
		_ = s.audit(ctx, s.q, m, &p.UserID, "auth.reauth_failed", "", "", nil)
		return ErrInvalidLogin
	}
	giveBack()
	return s.q.MarkRecentAuth(ctx, p.SessionID)
}

type TOTPEnrollment struct {
	Secret     string // base32 for manual entry
	OTPAuthURI string // for QR codes
}

// TOTPEnabled reports the caller's confirmed authenticator enrollment.
func (s *Service) TOTPEnabled(ctx context.Context, p Principal) (bool, error) {
	return s.hasConfirmedTOTP(ctx, p.UserID)
}

// BeginTOTP creates (or replaces) an unconfirmed factor. A confirmed factor must be
// disabled first, so an attacker with a hijacked recent session cannot silently swap it.
func (s *Service) BeginTOTP(ctx context.Context, m Meta, p Principal, issuer string) (TOTPEnrollment, error) {
	if err := s.RequireRecentAuth(p); err != nil {
		return TOTPEnrollment{}, err
	}
	u, err := s.q.GetUser(ctx, p.UserID)
	if err != nil {
		return TOTPEnrollment{}, err
	}
	if confirmed, err := s.hasConfirmedTOTP(ctx, p.UserID); err != nil || confirmed {
		if err == nil {
			err = ErrTOTPState
		}
		return TOTPEnrollment{}, err
	}
	if _, err := addingFactor(ctx, s.q, p); err != nil {
		return TOTPEnrollment{}, err
	}
	secret := make([]byte, 20)
	if _, err := rand.Read(secret); err != nil {
		return TOTPEnrollment{}, err
	}
	sealed, err := s.seal(secret, "totp:"+p.UserID.String())
	if err != nil {
		return TOTPEnrollment{}, err
	}
	if err := s.q.UpsertPendingTOTP(ctx, sqlcdb.UpsertPendingTOTPParams{UserID: p.UserID, SecretEnc: sealed}); err != nil {
		return TOTPEnrollment{}, err
	}
	enc := b32.EncodeToString(secret)
	label := url.PathEscape(issuer + ":" + u.Email)
	q := url.Values{"secret": {enc}, "issuer": {issuer}, "algorithm": {"SHA1"}, "digits": {"6"}, "period": {"30"}}
	return TOTPEnrollment{Secret: enc, OTPAuthURI: "otpauth://totp/" + label + "?" + q.Encode()}, nil
}

// ConfirmTOTP activates the factor with a first valid code and returns fresh recovery codes.
func (s *Service) ConfirmTOTP(ctx context.Context, m Meta, p Principal, code string) ([]string, error) {
	if err := s.RequireRecentAuth(p); err != nil {
		return nil, err
	}
	var codes []string
	err := s.tx(ctx, func(q *sqlcdb.Queries) error {
		f, err := q.GetTOTPForUpdate(ctx, p.UserID)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && f.ConfirmedAt != nil) {
			return ErrTOTPState
		} else if err != nil {
			return err
		}
		secret, err := s.open(f.SecretEnc, "totp:"+p.UserID.String())
		if err != nil {
			return err
		}
		first, err := addingFactor(ctx, q, p)
		if err != nil {
			return err
		}
		step, ok := matchTOTP(secret, code, s.now(), f.LastUsedStep)
		if !ok {
			return ErrInvalidCode
		}
		if err := q.ConfirmTOTP(ctx, sqlcdb.ConfirmTOTPParams{UserID: p.UserID, LastUsedStep: step}); err != nil {
			return err
		}
		if first {
			if err := q.MarkSessionSecondFactor(ctx, p.SessionID); err != nil {
				return err
			}
			// Turning two-step verification on ends the other sessions, which signed in without it (ADR 0120).
			if err := s.endOtherSessions(ctx, q, m, p.UserID, p.UserID, p.SessionID, "second_factor_enabled"); err != nil {
				return err
			}
		}
		if codes, err = s.replaceRecoveryCodes(ctx, q, p); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "mfa.totp_enabled", "user", p.UserID.String(), nil)
	})
	return codes, s.sessionsEnded(p.UserID, err)
}

func (s *Service) replaceRecoveryCodes(ctx context.Context, q *sqlcdb.Queries, p Principal) ([]string, error) {
	if err := q.DeleteRecoveryCodes(ctx, p.UserID); err != nil {
		return nil, err
	}
	codes := make([]string, recoveryCodeCount)
	for i := range codes {
		b := make([]byte, 10) // 80 bits
		if _, err := rand.Read(b); err != nil {
			return nil, err
		}
		c := strings.ToLower(b32.EncodeToString(b)) // 16 chars
		codes[i] = c[:4] + "-" + c[4:8] + "-" + c[8:12] + "-" + c[12:]
		if err := q.InsertRecoveryCode(ctx, sqlcdb.InsertRecoveryCodeParams{UserID: p.UserID, CodeHash: HashSecret(normalizeRecovery(codes[i]))}); err != nil {
			return nil, err
		}
	}
	return codes, nil
}

func normalizeRecovery(c string) string {
	return strings.ToLower(strings.NewReplacer("-", "", " ", "").Replace(strings.TrimSpace(c)))
}

// DisableTOTP removes the factor and recovery codes (recent password confirmation required).
func (s *Service) DisableTOTP(ctx context.Context, m Meta, p Principal) error {
	if err := s.RequireRecentAuth(p); err != nil {
		return err
	}
	return s.tx(ctx, func(q *sqlcdb.Queries) error {
		if err := removingFactor(ctx, q, p); err != nil {
			return err
		}
		if err := q.DeleteTOTP(ctx, p.UserID); err != nil {
			return err
		}
		if err := q.DeleteRecoveryCodes(ctx, p.UserID); err != nil {
			return err
		}
		return s.audit(ctx, q, m, &p.UserID, "mfa.totp_disabled", "user", p.UserID.String(), nil)
	})
}

// VerifySecondFactor completes an MFA-pending browser session with a TOTP code or a
// one-time recovery code. Returns the new session secret (the old one stops working).
func (s *Service) VerifySecondFactor(ctx context.Context, m Meta, p Principal, totp, recovery string) (SessionResult, error) {
	if !p.MFAPending {
		return SessionResult{}, ErrNotMFAPending
	}
	if !s.mfaLimiter.Allow(p.UserID.String()) || !s.mfaHourly.Allow(p.UserID.String()) {
		_ = s.audit(ctx, s.q, m, &p.UserID, "mfa.rate_limited", "", "", nil)
		return SessionResult{}, ErrRateLimited
	}
	var res SessionResult
	err := s.tx(ctx, func(q *sqlcdb.Queries) error {
		method := "totp"
		if recovery != "" {
			method = "recovery_code"
			n, err := q.UseRecoveryCode(ctx, sqlcdb.UseRecoveryCodeParams{UserID: p.UserID, CodeHash: HashSecret(normalizeRecovery(recovery))})
			if err != nil {
				return err
			}
			if n != 1 {
				return ErrInvalidCode
			}
		} else {
			f, err := q.GetTOTPForUpdate(ctx, p.UserID)
			if err != nil || f.ConfirmedAt == nil {
				return ErrInvalidCode
			}
			secret, err := s.open(f.SecretEnc, "totp:"+p.UserID.String())
			if err != nil {
				return err
			}
			step, ok := matchTOTP(secret, totp, s.now(), f.LastUsedStep)
			if !ok {
				return ErrInvalidCode
			}
			if err := q.SetTOTPStep(ctx, sqlcdb.SetTOTPStepParams{UserID: p.UserID, LastUsedStep: step}); err != nil {
				return err
			}
		}
		secret, hash := NewSecret()
		now := s.now()
		n, err := q.CompleteMFA(ctx, sqlcdb.CompleteMFAParams{ID: p.SessionID, AuthMethod: method, NewSecretHash: hash, IdleExpiresAt: now.Add(SessionIdle), AbsoluteExpiresAt: now.Add(SessionAbsolute)})
		if err != nil {
			return err
		}
		if n != 1 {
			return ErrNotMFAPending
		}
		u, err := q.GetUser(ctx, p.UserID)
		if err != nil {
			return err
		}
		res = SessionResult{Secret: secret, ExpiresAt: now.Add(SessionAbsolute), User: u}
		return s.audit(ctx, q, m, &p.UserID, "mfa.verified", "session", p.SessionID.String(), map[string]any{"method": method})
	})
	if errors.Is(err, ErrInvalidCode) {
		_ = s.audit(ctx, s.q, m, &p.UserID, "mfa.failed", "", "", nil)
	}
	return res, err
}
