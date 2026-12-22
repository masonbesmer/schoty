// Package realtime serves the authenticated WebSocket event stream: replay and
// live delivery through outbox.Delivery, sealed resume cursors, access-change and
// revocation signals, and ephemeral issue presence.
package realtime

import (
	"context"
	"slices"
	"strings"
	"sync"
	"time"

	"schoty/internal/tenancy"

	"github.com/google/uuid"
)

type presenceKey struct{ workspace, issue uuid.UUID }

type viewer struct {
	user    uuid.UUID
	name    string
	guest   bool // reads no names but their own (ADR 0143)
	expires time.Time
}

// Hub tracks local subscribers for wake-ups and issue presence. Presence lives in
// memory only and is advisory: it never grants access and is not a lock.
type Hub struct {
	mu         sync.Mutex
	workspaces map[uuid.UUID]map[*client]struct{}
	presence   map[presenceKey]map[*client]viewer
	ttl        time.Duration
	now        func() time.Time
	done       chan struct{}
}

// NewHub returns a hub whose presence entries expire after ttl without a heartbeat.
func NewHub(ttl time.Duration) *Hub {
	return &Hub{workspaces: map[uuid.UUID]map[*client]struct{}{}, presence: map[presenceKey]map[*client]viewer{}, ttl: ttl, now: time.Now, done: make(chan struct{})}
}

// Notify wakes local subscribers of a workspace. It never blocks.
func (h *Hub) Notify(workspace uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.workspaces[workspace] {
		select {
		case c.wake <- struct{}{}:
		default:
		}
	}
}

// NotifyUser wakes a person's local subscribers, which check their session again and end if it is gone.
// It never blocks.
func (h *Hub) NotifyUser(user uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, clients := range h.workspaces {
		for c := range clients {
			if c.user != user {
				continue
			}
			select {
			case c.wake <- struct{}{}:
			default:
			}
		}
	}
}

// Clients counts subscribed event streams on this process.
func (h *Hub) Clients() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, clients := range h.workspaces {
		n += len(clients)
	}
	return n
}

func (h *Hub) subscribe(c *client, workspace uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.unsubscribeLocked(c)
	if h.workspaces[workspace] == nil {
		h.workspaces[workspace] = map[*client]struct{}{}
	}
	h.workspaces[workspace][c] = struct{}{}
}

func (h *Hub) unsubscribeLocked(c *client) {
	for workspace, clients := range h.workspaces {
		delete(clients, c)
		if len(clients) == 0 {
			delete(h.workspaces, workspace)
		}
	}
}

// remove forgets a closed or revoked client and updates presence lists it was in.
func (h *Hub) remove(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.unsubscribeLocked(c)
	h.leaveLocked(c)
}

// join records that c views an issue the server has just authorized it to read.
func (h *Hub) join(c *client, key presenceKey, name string, guest bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.leaveLocked(c, key)
	if h.presence[key] == nil {
		h.presence[key] = map[*client]viewer{}
	}
	_, known := h.presence[key][c]
	h.presence[key][c] = viewer{user: c.user, name: name, guest: guest, expires: h.now().Add(h.ttl)}
	if !known {
		h.broadcastLocked(key)
	} else {
		// A heartbeat refreshes the expiry; the viewer list is unchanged, but the
		// sender gets the current list so a reconnecting client is up to date.
		c.push(presenceMessage(key, viewersFor(h.presence[key][c], h.viewersLocked(key))))
	}
}

func (h *Hub) leave(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.leaveLocked(c)
}

// leaveLocked removes c from every presence entry except keep.
func (h *Hub) leaveLocked(c *client, keep ...presenceKey) {
	for key, viewers := range h.presence {
		if _, ok := viewers[c]; !ok || slices.Contains(keep, key) {
			continue
		}
		delete(viewers, c)
		if len(viewers) == 0 {
			delete(h.presence, key)
		} else {
			h.broadcastLocked(key)
		}
	}
}

func (h *Hub) viewersLocked(key presenceKey) []presenceViewer {
	seen := map[uuid.UUID]bool{}
	list := []presenceViewer{}
	for _, v := range h.presence[key] {
		if !seen[v.user] {
			seen[v.user] = true
			list = append(list, presenceViewer{UserID: v.user, DisplayName: v.name})
		}
	}
	slices.SortFunc(list, func(a, b presenceViewer) int { return strings.Compare(a.UserID.String(), b.UserID.String()) })
	return list
}

func (h *Hub) broadcastLocked(key presenceKey) {
	list := h.viewersLocked(key)
	for c, v := range h.presence[key] {
		c.push(presenceMessage(key, viewersFor(v, list)))
	}
}

// viewersFor is the viewer list as one of the viewers may read it: a guest gets everyone else
// without their name.
func viewersFor(to viewer, list []presenceViewer) []presenceViewer {
	if !to.guest {
		return list
	}
	out := slices.Clone(list)
	for i := range out {
		if out[i].UserID != to.user {
			out[i].DisplayName = tenancy.HiddenName
		}
	}
	return out
}

// Run expires presence entries whose clients stopped sending heartbeats. When ctx
// ends, open streams close so clients reconnect to the next server process.
func (h *Hub) Run(ctx context.Context) {
	defer close(h.done)
	interval := min(h.ttl/4, 5*time.Second)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			h.expire()
		}
	}
}

func (h *Hub) expire() {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	for key, viewers := range h.presence {
		changed := false
		for c, v := range viewers {
			if now.After(v.expires) {
				delete(viewers, c)
				changed = true
			}
		}
		if len(viewers) == 0 {
			delete(h.presence, key)
		} else if changed {
			h.broadcastLocked(key)
		}
	}
}
