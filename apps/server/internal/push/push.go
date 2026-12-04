// Package push sends notifications to Apple Push Notification service (APNs) directly,
// with token-based (.p8) provider authentication (V5-3, ADR 0051).
package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// APNs hosts. Tests point a Sender at a local TLS server instead.
const (
	ProductionURL = "https://api.push.apple.com"
	SandboxURL    = "https://api.sandbox.push.apple.com"
)

// Apple rejects provider tokens older than an hour and refreshes more often than every
// 20 minutes; 50 minutes keeps a margin on both sides.
const tokenLifetime = 50 * time.Minute

// Delivery outcomes the caller acts on.
var (
	// ErrUnregistered: the device token is no longer valid; delete it.
	ErrUnregistered = errors.New("push: device token unregistered")
	// ErrRetry: temporary failure (429, 5xx, transport, expired provider token); retry later.
	ErrRetry = errors.New("push: temporary failure")
	// ErrInvalidToken: the token is malformed or not for the registered topic or
	// environment (BadDeviceToken, DeviceTokenNotForTopic, BadTopic, TopicDisallowed);
	// delete the registration.
	ErrInvalidToken = errors.New("push: device token invalid for its registration")
	// ErrProviderAuth: APNs refused the provider credentials (key, key ID, team, topic
	// association). An operator must fix the configuration; retry, keep the token.
	ErrProviderAuth = errors.New("push: provider authentication failed")
	// ErrRejected: APNs refused the request permanently; drop it.
	ErrRejected = errors.New("push: rejected")
)

// providerAuthReasons are APNs reasons that mean the server's credentials are at fault.
var providerAuthReasons = map[string]bool{"InvalidProviderToken": true, "MissingProviderToken": true, "MissingTopic": true,
	"BadCertificate": true, "BadCertificateEnvironment": true, "Forbidden": true}

// LiveActivitySuffix turns a bundle ID into the apns-topic of its Live Activities.
const LiveActivitySuffix = ".push-type.liveactivity"

var bundleID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$`)

// ValidBundleID reports whether s can be an app's bundle ID (an alert topic).
func ValidBundleID(s string) bool {
	return bundleID.MatchString(s) && !strings.HasSuffix(s, LiveActivitySuffix)
}

// ParseKey reads an APNs auth key (.p8: PEM-encoded PKCS#8 P-256 private key).
func ParseKey(p8 []byte) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode(p8)
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, errors.New("not a PEM PRIVATE KEY")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	ec, ok := k.(*ecdsa.PrivateKey)
	if !ok || ec.Curve != elliptic.P256() {
		return nil, errors.New("not a P-256 key")
	}
	return ec, nil
}

// Sender signs and sends APNs requests over HTTP/2. It never logs tokens or the key.
type Sender struct {
	keyID, teamID string
	key           *ecdsa.PrivateKey
	topics        map[string]bool
	// Client, ProductionURL and SandboxURL default to an HTTP/2 client with system roots and
	// Apple's hosts; tests replace them (the test server's CA, never skipped verification).
	Client                    *http.Client
	ProductionURL, SandboxURL string
	now                       func() time.Time
	mu                        sync.Mutex
	jwt                       string
	issued                    time.Time
	authFailedAt              time.Time
	authFailure               string
}

// LastAuthFailure is the time and APNs reason of the newest provider authentication
// failure; zero when there was none since start.
func (s *Sender) LastAuthFailure() (time.Time, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.authFailedAt, s.authFailure
}

// New returns a sender for the team's key. topics are the bundle IDs (SCHOTY_APNS_TOPICS)
// devices may register for.
func New(key *ecdsa.PrivateKey, keyID, teamID string, topics []string) *Sender {
	allowed := map[string]bool{}
	for _, t := range topics {
		allowed[t] = true
	}
	return &Sender{keyID: keyID, teamID: teamID, key: key, topics: allowed, ProductionURL: ProductionURL, SandboxURL: SandboxURL, now: time.Now,
		Client: &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{ForceAttemptHTTP2: true,
			TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12}}}}
}

// TopicAllowed reports whether bundle is one of the operator's bundle IDs.
func (s *Sender) TopicAllowed(bundle string) bool { return s.topics[bundle] }

// providerToken returns the cached ES256 provider JWT, signing a new one when it is
// missing or at least 50 minutes old.
func (s *Sender) providerToken() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if s.jwt != "" && now.Sub(s.issued) < tokenLifetime {
		return s.jwt, nil
	}
	enc := base64.RawURLEncoding
	header, _ := json.Marshal(map[string]string{"alg": "ES256", "kid": s.keyID})
	claims, _ := json.Marshal(map[string]any{"iss": s.teamID, "iat": now.Unix()})
	signing := enc.EncodeToString(header) + "." + enc.EncodeToString(claims)
	digest := sha256.Sum256([]byte(signing))
	r, sig, err := ecdsa.Sign(rand.Reader, s.key, digest[:])
	if err != nil {
		return "", err
	}
	raw := make([]byte, 64)
	r.FillBytes(raw[:32])
	sig.FillBytes(raw[32:])
	s.jwt, s.issued = signing+"."+enc.EncodeToString(raw), now
	return s.jwt, nil
}

func (s *Sender) expire(token string) {
	s.mu.Lock()
	if s.jwt == token {
		s.jwt = ""
	}
	s.mu.Unlock()
}

// Request is one push. Topic is the full apns-topic (the bundle ID, with
// ".push-type.liveactivity" for Live Activities).
type Request struct {
	Token, Topic, PushType string
	Sandbox                bool
	CollapseID             string
	Expiration             time.Time
	Priority               int
	Payload                []byte
}

// Send delivers one request and maps the response to nil, ErrUnregistered,
// ErrInvalidToken, ErrProviderAuth, ErrRetry or ErrRejected (wrapped with the status and
// APNs reason, never the token).
func (s *Sender) Send(ctx context.Context, r Request) error {
	jwt, err := s.providerToken()
	if err != nil {
		return err
	}
	base := s.ProductionURL
	if r.Sandbox {
		base = s.SandboxURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/3/device/"+r.Token, bytes.NewReader(r.Payload))
	if err != nil {
		var uerr *url.Error
		if errors.As(err, &uerr) {
			err = uerr.Err // drop the URL, which holds the device token
		}
		return fmt.Errorf("%w: build request: %v", ErrRejected, err)
	}
	req.Header.Set("authorization", "bearer "+jwt)
	req.Header.Set("apns-topic", r.Topic)
	req.Header.Set("apns-push-type", r.PushType)
	req.Header.Set("apns-priority", strconv.Itoa(r.Priority))
	req.Header.Set("apns-expiration", strconv.FormatInt(r.Expiration.Unix(), 10))
	if r.CollapseID != "" {
		req.Header.Set("apns-collapse-id", r.CollapseID)
	}
	req.Header.Set("content-type", "application/json")
	res, err := s.Client.Do(req)
	if err != nil {
		var uerr *url.Error
		if errors.As(err, &uerr) {
			err = uerr.Err // drop the URL, which holds the device token
		}
		return fmt.Errorf("%w: %v", ErrRetry, err)
	}
	defer res.Body.Close()
	var body struct {
		Reason string `json:"reason"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&body)
	err = classify(res.StatusCode, body.Reason, func() { s.expire(jwt) })
	if errors.Is(err, ErrProviderAuth) && !s.TopicAllowed(strings.TrimSuffix(r.Topic, LiveActivitySuffix)) {
		// A registration from before its bundle ID left SCHOTY_APNS_TOPICS: the
		// registration is at fault, not the server's credentials.
		return fmt.Errorf("%w: %d %s (bundle ID not in SCHOTY_APNS_TOPICS)", ErrInvalidToken, res.StatusCode, body.Reason)
	}
	if errors.Is(err, ErrProviderAuth) {
		s.mu.Lock()
		s.authFailedAt, s.authFailure = s.now(), body.Reason
		s.mu.Unlock()
	}
	return err
}

func classify(status int, reason string, expire func()) error {
	switch {
	case status == http.StatusOK:
		return nil
	case status == http.StatusGone, reason == "Unregistered":
		return fmt.Errorf("%w: %d %s", ErrUnregistered, status, reason)
	case reason == "BadDeviceToken", reason == "DeviceTokenNotForTopic", reason == "BadTopic", reason == "TopicDisallowed":
		return fmt.Errorf("%w: %d %s", ErrInvalidToken, status, reason)
	case status == http.StatusForbidden && reason == "ExpiredProviderToken":
		expire()
		return fmt.Errorf("%w: %d %s", ErrRetry, status, reason)
	case status == http.StatusForbidden, providerAuthReasons[reason]:
		return fmt.Errorf("%w: %d %s", ErrProviderAuth, status, reason)
	case status == http.StatusTooManyRequests, status >= 500:
		return fmt.Errorf("%w: %d %s", ErrRetry, status, reason)
	default:
		return fmt.Errorf("%w: %d %s", ErrRejected, status, reason)
	}
}

// Redact shortens a device token for logs.
func Redact(token string) string {
	if len(token) <= 8 {
		return "…"
	}
	return token[:8] + "…"
}
