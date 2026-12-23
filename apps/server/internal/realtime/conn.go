package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"schoty/internal/identity"
	"schoty/internal/outbox"
	"schoty/internal/tenancy"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const (
	writeTimeout  = 5 * time.Second
	readLimit     = 4 << 10
	outboundQueue = 32
	// A client says little: a subscription, then one presence message per issue it opens and per
	// heartbeat. Each message costs database lookups, so beyond a burst they are read at this pace; the
	// rest waits in the client's connection (P26-013).
	inboundBurst = 20
	inboundEvery = 200 * time.Millisecond
)

// Handler upgrades GET /api/v2/events. The surrounding middleware has already
// authenticated the cookie or bearer credential.
type Handler struct {
	Log       *slog.Logger
	Hub       *Hub
	Delivery  *outbox.Delivery
	Tenancy   *tenancy.Service
	Identity  *identity.Service
	Origin    string
	Principal func(context.Context) (identity.Principal, bool)
	Heartbeat time.Duration
	cursors   *cursors
}

// NewHandler returns a handler with a fresh per-process cursor key.
func NewHandler(h Handler) (*Handler, error) {
	c, err := newCursors()
	if err != nil {
		return nil, err
	}
	h.cursors = c
	if h.Heartbeat <= 0 {
		h.Heartbeat = 20 * time.Second
	}
	return &h, nil
}

type presenceViewer struct {
	UserID      uuid.UUID `json:"userId"`
	DisplayName string    `json:"displayName"`
}

type serverMessage struct {
	Type          string           `json:"type"`
	Workspace     *uuid.UUID       `json:"workspace,omitempty"`
	Cursor        string           `json:"cursor,omitempty"`
	Reason        string           `json:"reason,omitempty"`
	Code          string           `json:"code,omitempty"`
	HeartbeatMs   int64            `json:"heartbeatMs,omitempty"`
	PresenceTTLMs int64            `json:"presenceTtlMs,omitempty"`
	EventID       *uuid.UUID       `json:"eventId,omitempty"`
	EventType     string           `json:"eventType,omitempty"`
	OccurredAt    *time.Time       `json:"occurredAt,omitempty"`
	ResourceType  string           `json:"resourceType,omitempty"`
	ResourceID    *uuid.UUID       `json:"resourceId,omitempty"`
	Version       *int64           `json:"version,omitempty"`
	IssueID       *uuid.UUID       `json:"issueId,omitempty"`
	Viewers       []presenceViewer `json:"viewers,omitempty"`
}

type clientMessage struct {
	Type      string     `json:"type"`
	Workspace uuid.UUID  `json:"workspace"`
	Cursor    *string    `json:"cursor"`
	IssueID   *uuid.UUID `json:"issueId"`
}

func presenceMessage(key presenceKey, viewers []presenceViewer) serverMessage {
	return serverMessage{Type: "presence", Workspace: &key.workspace, IssueID: &key.issue, Viewers: viewers}
}

type client struct {
	user, session uuid.UUID
	secondFactor  bool // the sign-in used a second factor (ADR 0066)
	recipient     outbox.Recipient
	name          string
	workspace     uuid.UUID
	viewing       uuid.UUID // the issue this client is present on, if any
	position      int64
	fingerprint   string
	wake          chan struct{}
	out           chan serverMessage
	overflow      chan struct{}
}

// push queues a message from another goroutine. A client that cannot keep up is
// disconnected and resynchronizes on reconnect.
func (c *client) push(m serverMessage) {
	select {
	case c.out <- m:
	default:
		select {
		case c.overflow <- struct{}{}:
		default:
		}
	}
}

var errRevoked = errors.New("realtime: permission revoked")

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p, ok := h.Principal(r.Context())
	if !ok || p.MFAPending {
		http.Error(w, "Sign in required.", http.StatusUnauthorized)
		return
	}
	// Browsers send cookies on cross-site WebSocket handshakes; only the exact
	// instance origin may use a cookie session. Bearer clients carry no ambient credential.
	if scheme, _, found := strings.Cut(r.Header.Get("Authorization"), " "); !(found && strings.EqualFold(scheme, "bearer")) && r.Header.Get("Origin") != h.Origin {
		http.Error(w, "Cross-site request refused.", http.StatusForbidden)
		return
	}
	user, err := h.Identity.User(r.Context(), p.UserID)
	if err != nil {
		http.Error(w, "Sign in required.", http.StatusUnauthorized)
		return
	}
	// The HTTP server's request deadlines would otherwise end the stream.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Time{})
	// InsecureSkipVerify only disables the library's own Origin check (not TLS);
	// the exact instance-origin check above replaces it, including behind proxies.
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	conn.SetReadLimit(readLimit)
	c := &client{user: p.UserID, session: p.SessionID, secondFactor: p.TwoFactorSession(), name: user.DisplayName,
		recipient: outbox.Recipient{UserID: p.UserID, SessionID: p.SessionID, AccessExpiresAt: p.AccessExpiresAt},
		wake:      make(chan struct{}, 1), out: make(chan serverMessage, outboundQueue), overflow: make(chan struct{}, 1)}
	defer h.Hub.remove(c)
	// serve's reader goroutine reads with ctx, and the library drops the connection without a
	// close frame as soon as a read context ends. So ctx must outlive the Close calls below, or
	// a revoked client can see a bare EOF instead of 4403 (it decides what the client shows).
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	err = h.serve(ctx, conn, c)
	switch {
	case errors.Is(err, errRevoked):
		_ = conn.Close(4403, "permission revoked")
	case err != nil && websocket.CloseStatus(err) == -1 && !errors.Is(err, context.Canceled):
		h.Log.Debug("event stream closed", "err", err)
		_ = conn.Close(websocket.StatusInternalError, "stream error")
	default:
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}
}

// serve runs the stream until it ends. The caller cancels ctx only after it has closed conn,
// which also stops the reader goroutine.
func (h *Handler) serve(ctx context.Context, conn *websocket.Conn, c *client) error {
	incoming := make(chan clientMessage)
	readErr := make(chan error, 1)
	go func() {
		pace := newPace(inboundBurst, inboundEvery)
		for {
			if !pace.wait(ctx) {
				return
			}
			_, raw, err := conn.Read(ctx)
			if err != nil {
				readErr <- err
				return
			}
			var m clientMessage
			if json.Unmarshal(raw, &m) != nil {
				m = clientMessage{Type: "invalid"}
			}
			select {
			case incoming <- m:
			case <-ctx.Done():
				return
			}
		}
	}()
	write := func(m serverMessage) error {
		wctx, done := context.WithTimeout(ctx, writeTimeout)
		defer done()
		raw, err := json.Marshal(m)
		if err != nil {
			return err
		}
		return conn.Write(wctx, websocket.MessageText, raw)
	}
	if err := write(serverMessage{Type: "hello", HeartbeatMs: h.Heartbeat.Milliseconds(), PresenceTTLMs: h.Hub.ttl.Milliseconds()}); err != nil {
		return err
	}
	heartbeat := time.NewTicker(h.Heartbeat)
	defer heartbeat.Stop()
	for {
		var err error
		select {
		case err = <-readErr:
			return err
		case <-h.Hub.done:
			return conn.Close(websocket.StatusGoingAway, "server shutting down")
		case <-c.overflow:
			return conn.Close(websocket.StatusTryAgainLater, "client too slow")
		case m := <-c.out:
			err = write(m)
		case m := <-incoming:
			err = h.handle(ctx, c, m, write)
		case <-c.wake:
			err = h.sync(ctx, c, write)
		case <-heartbeat.C:
			if err = write(serverMessage{Type: "heartbeat"}); err == nil {
				err = h.sync(ctx, c, write)
			}
		}
		if err != nil {
			return err
		}
	}
}

// pace is a token bucket for one reader: burst at once, then one every interval.
type pace struct {
	tokens, burst float64
	every         time.Duration
	last          time.Time
}

func newPace(burst int, every time.Duration) *pace {
	return &pace{tokens: float64(burst), burst: float64(burst), every: every, last: time.Now()}
}

// delay takes a token at now and says how long to wait before using it.
func (p *pace) delay(now time.Time) time.Duration {
	p.tokens = min(p.burst, p.tokens+float64(now.Sub(p.last))/float64(p.every))
	p.last = now
	p.tokens--
	return max(0, time.Duration(-p.tokens*float64(p.every)))
}

// wait takes a token, waiting for one when there is none; false when ctx ended first.
func (p *pace) wait(ctx context.Context) bool {
	d := p.delay(time.Now())
	if d == 0 {
		return true
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return true
	case <-ctx.Done():
		return false
	}
}

func (h *Handler) handle(ctx context.Context, c *client, m clientMessage, write func(serverMessage) error) error {
	switch m.Type {
	case "subscribe":
		if m.Workspace == uuid.Nil {
			return write(serverMessage{Type: "error", Code: "invalid_message"})
		}
		h.leave(c)
		head, err := h.Delivery.Head(ctx, m.Workspace, c.recipient)
		if errors.Is(err, outbox.ErrDeliveryDenied) {
			// Unknown and inaccessible workspaces look the same.
			h.Hub.remove(c)
			c.viewing = uuid.Nil
			c.workspace = uuid.Nil
			return write(serverMessage{Type: "permission_revoked", Workspace: &m.Workspace})
		} else if err != nil {
			return err
		}
		c.workspace, c.position = m.Workspace, head
		c.fingerprint, err = h.Tenancy.AccessFingerprint(ctx, c.user, c.workspace, c.secondFactor)
		if err != nil {
			return h.revokedOr(ctx, c, err, write)
		}
		h.Hub.subscribe(c, c.workspace)
		resumed := false
		if m.Cursor != nil {
			position, fingerprint, err := h.cursors.open(c.user, c.session, c.workspace, *m.Cursor)
			if err == nil && position <= head {
				// The access the client last heard of: sync reports a change made while it was away.
				c.position, c.fingerprint, resumed = position, fingerprint, true
			} else if err := write(serverMessage{Type: "resync_required", Workspace: &c.workspace, Reason: "cursor_invalid", Cursor: h.seal(c, head)}); err != nil {
				return err
			}
		}
		reason := "subscribed"
		if resumed {
			reason = "resumed"
		}
		if err := write(serverMessage{Type: "subscribed", Workspace: &c.workspace, Reason: reason, Cursor: h.seal(c, c.position)}); err != nil {
			return err
		}
		return h.sync(ctx, c, write)
	case "presence":
		if c.workspace == uuid.Nil {
			return write(serverMessage{Type: "error", Code: "not_subscribed"})
		}
		if m.IssueID == nil {
			h.leave(c)
			return nil
		}
		// A person the two-factor policy has just refused must not join presence before the
		// next delivery pass notices (AZ-3).
		current, err := h.Tenancy.GetWorkspace(ctx, c.user, c.workspace)
		if err != nil && !errors.Is(err, tenancy.ErrNotFound) {
			return err
		} else if err == nil && current.SessionBlocked(c.secondFactor) {
			return h.revokedWith(c, "two_factor_required", write)
		}
		if _, err := h.Tenancy.GetIssue(ctx, c.user, c.workspace, *m.IssueID); err != nil {
			h.leave(c)
			if errors.Is(err, tenancy.ErrNotFound) || errors.Is(err, tenancy.ErrForbidden) {
				return write(serverMessage{Type: "error", Code: "presence_denied", IssueID: m.IssueID})
			}
			return err
		}
		h.Hub.join(c, presenceKey{workspace: c.workspace, issue: *m.IssueID}, c.name, current.IsGuest())
		c.viewing = *m.IssueID
		return nil
	default:
		return write(serverMessage{Type: "error", Code: "invalid_message"})
	}
}

// seal returns the client's cursor at a position, with the access it knows about.
func (h *Handler) seal(c *client, position int64) string {
	return h.cursors.seal(c.user, c.session, c.workspace, position, c.fingerprint)
}

// sync reports an access change, then delivers staged events after the client's
// position. Every call re-verifies the session and membership.
func (h *Handler) sync(ctx context.Context, c *client, write func(serverMessage) error) error {
	if c.workspace == uuid.Nil {
		return nil
	}
	fingerprint, err := h.Tenancy.AccessFingerprint(ctx, c.user, c.workspace, c.secondFactor)
	if err != nil {
		return h.revokedOr(ctx, c, err, write)
	}
	if fingerprint != c.fingerprint {
		c.fingerprint = fingerprint
		h.leave(c)
		if err := write(serverMessage{Type: "resync_required", Workspace: &c.workspace, Reason: "access_changed", Cursor: h.seal(c, c.position)}); err != nil {
			return err
		}
	}
	// A move, trash, or grant change can hide the issue this client is present on;
	// drop it before it sees (or is seen by) the issue's other viewers.
	if c.viewing != uuid.Nil {
		if _, err := h.Tenancy.GetIssue(ctx, c.user, c.workspace, c.viewing); errors.Is(err, tenancy.ErrNotFound) || errors.Is(err, tenancy.ErrForbidden) {
			issue := c.viewing
			h.leave(c)
			if err := write(serverMessage{Type: "error", Code: "presence_denied", IssueID: &issue}); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
	}
	for {
		before := c.position
		position, err := h.Delivery.Deliver(ctx, c.workspace, c.recipient, c.position, func(_ context.Context, e outbox.Event) error {
			return write(serverMessage{Type: "event", Workspace: &c.workspace, EventID: &e.ID, EventType: e.Type, OccurredAt: &e.OccurredAt,
				ResourceType: e.ResourceType, ResourceID: &e.ResourceID, Version: e.Version, Cursor: h.seal(c, e.Position)})
		})
		c.position = max(c.position, position)
		if errors.Is(err, outbox.ErrDeliveryDenied) {
			return h.revoked(c, write)
		}
		if err != nil || position == before {
			return err
		}
	}
}

// leave removes c from presence.
func (h *Handler) leave(c *client) {
	h.Hub.leave(c)
	c.viewing = uuid.Nil
}

// revokedOr ends the subscription on a denial; a person refused by the workspace's
// two-factor policy (ADR 0057) gets code two_factor_required.
func (h *Handler) revokedOr(_ context.Context, c *client, err error, write func(serverMessage) error) error {
	if errors.Is(err, tenancy.ErrTwoFactorRequired) {
		return h.revokedWith(c, "two_factor_required", write)
	}
	if errors.Is(err, tenancy.ErrNotFound) || errors.Is(err, tenancy.ErrForbidden) {
		return h.revoked(c, write)
	}
	return err
}

func (h *Handler) revoked(c *client, write func(serverMessage) error) error {
	return h.revokedWith(c, "", write)
}

func (h *Handler) revokedWith(c *client, code string, write func(serverMessage) error) error {
	h.Hub.remove(c)
	c.viewing = uuid.Nil
	workspace := c.workspace
	c.workspace = uuid.Nil
	if err := write(serverMessage{Type: "permission_revoked", Workspace: &workspace, Code: code}); err != nil {
		return err
	}
	return errRevoked
}
