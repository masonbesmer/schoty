package tenancy

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
	"strings"
	"time"

	"schoty/internal/agentrun"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/push"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
)

// Direct APNs push (V5-3, ADR 0051). Device tokens belong to one user on the instance and
// to the session that registered them. Each push is a River job inserted in the
// transaction of its cause; the job checks access again and sends only opaque fields.

var (
	ErrPushNotConfigured = errors.New("push: not configured on this server")
	ErrPushSession       = errors.New("push: a signed-in session is required")
)

var (
	deviceToken = regexp.MustCompile(`^[0-9a-f]{1,200}$`)
	bundleTopic = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$`)
)

const (
	pushQueue       = "push"
	pushExpiry      = 24 * time.Hour
	liveTopicSuffix = ".push-type.liveactivity"
)

// EnablePush turns on push: registration is accepted, and notifications and run changes
// from now on queue pushes that RegisterPush's workers deliver with sender.
func (s *Service) EnablePush(sender *push.Sender) { s.push = sender }

// PushEnabled reports whether the server has APNs credentials.
func (s *Service) PushEnabled() bool { return s.push != nil }

// PushTarget is a device or Live Activity token as a client registers it.
type PushTarget struct {
	Token, Environment, Topic string
}

func (t *PushTarget) validate() error {
	t.Token = strings.ToLower(t.Token)
	switch {
	case !deviceToken.MatchString(t.Token):
		return IssueFieldError{Field: "token", Code: "invalid"}
	case t.Environment != "sandbox" && t.Environment != "production":
		return IssueFieldError{Field: "environment", Code: "invalid"}
	case !bundleTopic.MatchString(t.Topic) || strings.HasSuffix(t.Topic, liveTopicSuffix):
		return IssueFieldError{Field: "topic", Code: "invalid"}
	}
	return nil
}

// RegisterPushDevice records a device token for the caller's session. A token registered
// by someone else moves to the caller.
func (s *Service) RegisterPushDevice(ctx context.Context, actor, session, org uuid.UUID, meta AuditMeta, t PushTarget) error {
	if s.push == nil {
		return ErrPushNotConfigured
	}
	if session == uuid.Nil {
		return ErrPushSession
	}
	if err := t.validate(); err != nil {
		return err
	}
	return s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, _ Organization) error {
		var id uuid.UUID
		var moved bool
		if err := q.tx.QueryRow(ctx, `INSERT INTO push_devices (token, user_id, session_id, environment, topic) VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id, environment = EXCLUDED.environment,
			topic = EXCLUDED.topic, updated_at = now()
			RETURNING id, coalesce((SELECT user_id <> $2 FROM push_devices WHERE token = $1), false)`,
			t.Token, actor, session, t.Environment, t.Topic).Scan(&id, &moved); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, org, "push_device.registered", "push_device", id, map[string]any{"environment": t.Environment, "moved": moved})
	})
}

// RemovePushDevice deletes one of the caller's device tokens; anyone else's is not found.
func (s *Service) RemovePushDevice(ctx context.Context, actor, org uuid.UUID, meta AuditMeta, token string) error {
	return s.inOrganization(ctx, actor, org, false, getOrganization, func(q *tenantTx, _ Organization) error {
		var id uuid.UUID
		err := q.tx.QueryRow(ctx, `DELETE FROM push_devices WHERE token = $1 AND user_id = $2 RETURNING id`, strings.ToLower(token), actor).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, org, "push_device.removed", "push_device", id, nil)
	})
}

// RegisterLiveActivity records an ActivityKit push token for a run the caller can read.
func (s *Service) RegisterLiveActivity(ctx context.Context, actor, session, org, run uuid.UUID, t PushTarget) error {
	if s.push == nil {
		return ErrPushNotConfigured
	}
	if session == uuid.Nil {
		return ErrPushSession
	}
	if err := t.validate(); err != nil {
		return err
	}
	return s.inHumanRun(ctx, actor, org, run, false, func(q *tenantTx, _ Organization, r *agentRun) error {
		if agentrun.Terminal(r.State) {
			return ErrAgentRunState
		}
		_, err := q.tx.Exec(ctx, `INSERT INTO agent_run_live_activities (org_id, run_id, token, user_id, session_id, environment, topic)
			VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (org_id, token) DO UPDATE SET run_id = EXCLUDED.run_id, user_id = EXCLUDED.user_id,
			session_id = EXCLUDED.session_id, environment = EXCLUDED.environment, topic = EXCLUDED.topic`,
			org, run, t.Token, actor, session, t.Environment, t.Topic)
		return err
	})
}

// RemoveLiveActivity deletes the caller's Live Activity tokens for a run.
func (s *Service) RemoveLiveActivity(ctx context.Context, actor, org, run uuid.UUID) error {
	return s.inHumanRun(ctx, actor, org, run, false, func(q *tenantTx, _ Organization, _ *agentRun) error {
		_, err := q.tx.Exec(ctx, `DELETE FROM agent_run_live_activities WHERE org_id = $1 AND run_id = $2 AND user_id = $3`, org, run, actor)
		return err
	})
}

// --- jobs ---

type pushArgs struct {
	Org          uuid.UUID `json:"org"`
	Notification uuid.UUID `json:"notification"`
	Device       uuid.UUID `json:"device"`
}

func (pushArgs) Kind() string { return "schoty_push_notification" }
func (pushArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: pushQueue, MaxAttempts: 8}
}

type liveActivityArgs struct {
	Org      uuid.UUID `json:"org"`
	Activity uuid.UUID `json:"activity"`
}

func (liveActivityArgs) Kind() string { return "schoty_push_live_activity" }
func (liveActivityArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: pushQueue, MaxAttempts: 8}
}

// enqueuePush queues one job per device of the recipient.
func enqueuePush(ctx context.Context, q *tenantTx, org, notification uuid.UUID, devices []uuid.UUID) error {
	for _, d := range devices {
		if _, err := inserter().InsertTx(ctx, q.tx, pushArgs{Org: org, Notification: notification, Device: d}, nil); err != nil {
			return err
		}
	}
	return nil
}

// pushDevices lists the recipient's devices when push is on.
func pushDevices(ctx context.Context, q *tenantTx, user uuid.UUID) ([]uuid.UUID, error) {
	if !q.push {
		return nil, nil
	}
	rows, err := q.tx.Query(ctx, `SELECT id FROM push_devices WHERE user_id = $1`, user)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

// runPushed queues a Live Activity push for each token on the run. The job reads the
// run's state when it runs, so a late job never sends an older state.
func runPushed(ctx context.Context, q *tenantTx, org, run uuid.UUID) error {
	if !q.push {
		return nil
	}
	rows, err := q.tx.Query(ctx, `SELECT id FROM agent_run_live_activities WHERE org_id = $1 AND run_id = $2`, org, run)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := inserter().InsertTx(ctx, q.tx, liveActivityArgs{Org: org, Activity: id}, nil); err != nil {
			return err
		}
	}
	return nil
}

// sendResult acts on a delivery outcome: an unregistered token is deleted, a temporary
// failure is retried by River, a refusal is logged and dropped.
func sendResult(ctx context.Context, log *slog.Logger, err error, drop func() error, attrs ...any) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, push.ErrUnregistered):
		log.Info("push token unregistered; deleted", append(attrs, "reason", err.Error())...)
		return drop()
	case errors.Is(err, push.ErrRejected):
		log.Warn("push rejected; dropped", append(attrs, "reason", err.Error())...)
		return river.JobCancel(err)
	default:
		return err
	}
}

// deliverPush sends a notification push if the device still belongs to the recipient, who
// can still read the issue and still wants push for the kind.
func (s *Service) deliverPush(ctx context.Context, log *slog.Logger, a pushArgs) error {
	var recipient uuid.UUID
	var kind string
	var target PushTarget
	deliver := false
	err := db.InOrgTx(ctx, s.pool, a.Org, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var project uuid.UUID
		var trashed bool
		err := tx.QueryRow(ctx, `SELECT n.recipient_id, n.kind, i.project_id, i.deleted_at IS NOT NULL, u.status = 'active', d.token, d.environment, d.topic
			FROM notifications n
			JOIN issues i ON (i.org_id, i.id) = (n.org_id, n.issue_id)
			JOIN users u ON u.id = n.recipient_id
			JOIN push_devices d ON d.id = $3 AND d.user_id = n.recipient_id
			WHERE n.org_id = $1 AND n.id = $2`, a.Org, a.Notification, a.Device).
			Scan(&recipient, &kind, &project, &trashed, &deliver, &target.Token, &target.Environment, &target.Topic)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // the device was removed or moved to someone else
		} else if err != nil {
			return err
		}
		readable, err := issueMutation{q: q, org: a.Org, actor: recipient}.canRead(ctx, recipient, project)
		if err != nil {
			return err
		}
		want, err := preference(ctx, q, a.Org, recipient, kind)
		deliver = deliver && readable && want.push && !trashed
		return err
	})
	if err != nil || !deliver {
		return err
	}
	unread, err := s.UnreadNotifications(ctx, recipient, a.Org)
	if err != nil {
		return err
	}
	instance, err := sqlcdb.New(s.pool).GetInstanceIdentity(ctx)
	if err != nil {
		return err
	}
	err = s.push.Send(ctx, push.Request{Token: target.Token, Topic: target.Topic, PushType: "alert", Sandbox: target.Environment == "sandbox",
		CollapseID: a.Notification.String(), Expiration: time.Now().Add(pushExpiry), Priority: 10,
		Payload: push.AlertPayload(kind, unread, instance.String(), a.Org.String(), a.Notification.String())})
	return sendResult(ctx, log, err, func() error {
		_, err := s.pool.Exec(ctx, `DELETE FROM push_devices WHERE id = $1 AND token = $2`, a.Device, target.Token)
		return err
	}, "notification", a.Notification, "device", a.Device, "token", push.Redact(target.Token))
}

// deliverLiveActivity sends the run's current state to one Live Activity token, and ends
// the activity on a terminal state. A holder who can no longer read the run loses the token.
func (s *Service) deliverLiveActivity(ctx context.Context, log *slog.Logger, a liveActivityArgs) error {
	var target PushTarget
	var state string
	var updated time.Time
	var done, total int
	deliver := false
	drop := func() error {
		return db.InOrgTx(ctx, s.pool, a.Org, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `DELETE FROM agent_run_live_activities WHERE org_id = $1 AND id = $2`, a.Org, a.Activity)
			return err
		})
	}
	err := db.InOrgTx(ctx, s.pool, a.Org, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var holder, project uuid.UUID
		var active bool
		err := tx.QueryRow(ctx, `SELECT l.user_id, u.status = 'active', l.token, l.environment, l.topic, r.project_id, r.state, r.updated_at,
			(SELECT count(*) FILTER (WHERE state = 'succeeded') FROM agent_run_stages WHERE org_id = r.org_id AND run_id = r.id),
			(SELECT count(*) FROM agent_run_stages WHERE org_id = r.org_id AND run_id = r.id)
			FROM agent_run_live_activities l JOIN agent_runs r ON (r.org_id, r.id) = (l.org_id, l.run_id) JOIN users u ON u.id = l.user_id
			WHERE l.org_id = $1 AND l.id = $2`, a.Org, a.Activity).
			Scan(&holder, &active, &target.Token, &target.Environment, &target.Topic, &project, &state, &updated, &done, &total)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		} else if err != nil {
			return err
		}
		readable, err := issueMutation{q: q, org: a.Org, actor: holder}.canRead(ctx, holder, project)
		deliver = active && readable
		return err
	})
	if err != nil {
		return err
	}
	if !deliver {
		return drop()
	}
	end := agentrun.Terminal(state)
	priority := 5
	if end {
		priority = 10
	}
	now := time.Now()
	err = s.push.Send(ctx, push.Request{Token: target.Token, Topic: target.Topic + liveTopicSuffix, PushType: "liveactivity",
		Sandbox: target.Environment == "sandbox", Expiration: now.Add(time.Hour), Priority: priority,
		Payload: push.LiveActivityPayload(state, done, total, updated, end, now)})
	if err == nil && end {
		return drop()
	}
	return sendResult(ctx, log, err, drop, "activity", a.Activity, "token", push.Redact(target.Token))
}

type pushWorker struct {
	river.WorkerDefaults[pushArgs]
	s   *Service
	log *slog.Logger
}

func (w *pushWorker) Work(ctx context.Context, job *river.Job[pushArgs]) error {
	return w.s.deliverPush(ctx, w.log, job.Args)
}

type liveActivityWorker struct {
	river.WorkerDefaults[liveActivityArgs]
	s   *Service
	log *slog.Logger
}

func (w *liveActivityWorker) Work(ctx context.Context, job *river.Job[liveActivityArgs]) error {
	return w.s.deliverLiveActivity(ctx, w.log, job.Args)
}

// RegisterPush adds the push workers. Call it only with push enabled.
func (s *Service) RegisterPush(cfg *river.Config) {
	log := cfg.Logger
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	river.AddWorker(cfg.Workers, &pushWorker{s: s, log: log})
	river.AddWorker(cfg.Workers, &liveActivityWorker{s: s, log: log})
	cfg.Queues[pushQueue] = river.QueueConfig{MaxWorkers: 4}
}
