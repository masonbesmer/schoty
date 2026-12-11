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
	"github.com/riverqueue/river/rivertype"
)

// Direct APNs push (V5-3, ADR 0051). Device tokens belong to one user on the instance and
// to the session that registered them. Each push is a River job inserted in the
// transaction of its cause; the job checks access again and sends only opaque fields.

var (
	ErrPushNotConfigured = errors.New("push: not configured on this server")
	ErrPushSession       = errors.New("push: a signed-in session is required")
	// ErrPushTopic: the bundle ID is not one of the operator's (SCHOTY_APNS_TOPICS).
	ErrPushTopic = errors.New("push: bundle ID not allowed on this server")
)

var deviceToken = regexp.MustCompile(`^[0-9a-f]{1,200}$`)

const (
	pushQueue  = "push"
	pushExpiry = 24 * time.Hour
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

// validate checks the fields and that the topic is one of the operator's bundle IDs. A
// Live Activity's topic is derived from it when sending, never taken from the client.
func (t *PushTarget) validate(sender *push.Sender) error {
	t.Token = strings.ToLower(t.Token)
	switch {
	case !deviceToken.MatchString(t.Token):
		return IssueFieldError{Field: "token", Code: "invalid"}
	case t.Environment != "sandbox" && t.Environment != "production":
		return IssueFieldError{Field: "environment", Code: "invalid"}
	case !push.ValidBundleID(t.Topic):
		return IssueFieldError{Field: "topic", Code: "invalid"}
	case !sender.TopicAllowed(t.Topic):
		return ErrPushTopic
	}
	return nil
}

// Abuse caps (ADR 0051): registering past them evicts the oldest registration.
const (
	maxPushDevices        = 20 // per user
	maxLiveActivityTokens = 2  // per run and user
)

// liveSession is the realtime rule for a session that may still receive data
// (LockOutboxRecipient): not revoked, not waiting for MFA, not idle or absolutely expired.
const liveSession = `s.revoked_at IS NULL AND NOT s.mfa_pending AND LEAST(s.idle_expires_at, s.absolute_expires_at) > clock_timestamp()`

// RegisterPushDevice records a device token for the caller's session. A token registered
// by someone else moves to the caller.
func (s *Service) RegisterPushDevice(ctx context.Context, actor, session, workspace uuid.UUID, meta AuditMeta, t PushTarget) error {
	if s.push == nil {
		return ErrPushNotConfigured
	}
	if session == uuid.Nil {
		return ErrPushSession
	}
	if err := t.validate(s.push); err != nil {
		return err
	}
	return s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		if _, err := q.tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('push_devices:' || $1::text, 0))`, actor); err != nil {
			return err
		}
		var id uuid.UUID
		var moved bool
		if err := q.tx.QueryRow(ctx, `INSERT INTO push_devices (token, user_id, session_id, environment, topic) VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id, environment = EXCLUDED.environment,
			topic = EXCLUDED.topic, updated_at = now()
			RETURNING id, coalesce((SELECT user_id <> $2 FROM push_devices WHERE token = $1), false)`,
			t.Token, actor, session, t.Environment, t.Topic).Scan(&id, &moved); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `DELETE FROM push_devices WHERE id IN (SELECT id FROM push_devices WHERE user_id = $1
			ORDER BY updated_at DESC, id DESC OFFSET $2)`, actor, maxPushDevices); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "push_device.registered", "push_device", id, map[string]any{"environment": t.Environment, "moved": moved})
	})
}

// RemovePushDevice deletes one of the caller's device tokens; anyone else's is not found.
func (s *Service) RemovePushDevice(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, token string) error {
	return s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		var id uuid.UUID
		err := q.tx.QueryRow(ctx, `DELETE FROM push_devices WHERE token = $1 AND user_id = $2 RETURNING id`, strings.ToLower(token), actor).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		} else if err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "push_device.removed", "push_device", id, nil)
	})
}

// RegisterLiveActivity records an ActivityKit push token for a run the caller can read.
func (s *Service) RegisterLiveActivity(ctx context.Context, actor, session, workspace, run uuid.UUID, t PushTarget) error {
	if s.push == nil {
		return ErrPushNotConfigured
	}
	if session == uuid.Nil {
		return ErrPushSession
	}
	if err := t.validate(s.push); err != nil {
		return err
	}
	return s.inHumanRun(ctx, actor, workspace, run, false, func(q *tenantTx, _ Workspace, _ *agentRun) error {
		// Hold the run's state so a run that ends concurrently cannot keep a token.
		var state string
		if err := q.tx.QueryRow(ctx, `SELECT state FROM agent_runs WHERE workspace_id = $1 AND id = $2 FOR SHARE`, workspace, run).Scan(&state); err != nil {
			return err
		}
		if agentrun.Terminal(state) {
			return ErrAgentRunState
		}
		if _, err := q.tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('live_activities:' || $1::text || ':' || $2::text, 0))`, run, actor); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `INSERT INTO agent_run_live_activities (workspace_id, run_id, token, user_id, session_id, environment, topic)
			VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (workspace_id, token) DO UPDATE SET run_id = EXCLUDED.run_id, user_id = EXCLUDED.user_id,
			session_id = EXCLUDED.session_id, environment = EXCLUDED.environment, topic = EXCLUDED.topic, created_at = now()`,
			workspace, run, t.Token, actor, session, t.Environment, t.Topic); err != nil {
			return err
		}
		_, err := q.tx.Exec(ctx, `DELETE FROM agent_run_live_activities WHERE workspace_id = $1 AND id IN (SELECT id FROM agent_run_live_activities
			WHERE workspace_id = $1 AND run_id = $2 AND user_id = $3 ORDER BY created_at DESC, id DESC OFFSET $4)`, workspace, run, actor, maxLiveActivityTokens)
		return err
	})
}

// RemoveLiveActivity deletes the caller's Live Activity tokens for a run.
func (s *Service) RemoveLiveActivity(ctx context.Context, actor, workspace, run uuid.UUID) error {
	return s.inHumanRun(ctx, actor, workspace, run, false, func(q *tenantTx, _ Workspace, _ *agentRun) error {
		_, err := q.tx.Exec(ctx, `DELETE FROM agent_run_live_activities WHERE workspace_id = $1 AND run_id = $2 AND user_id = $3`, workspace, run, actor)
		return err
	})
}

// --- jobs ---

type pushArgs struct {
	Workspace    uuid.UUID `json:"workspace"`
	Notification uuid.UUID `json:"notification"`
	Device       uuid.UUID `json:"device"`
}

func (pushArgs) Kind() string { return "schoty_push_notification" }
func (pushArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: pushQueue, MaxAttempts: 8}
}

type liveActivityArgs struct {
	Workspace uuid.UUID `json:"workspace"`
	Activity  uuid.UUID `json:"activity"`
}

func (liveActivityArgs) Kind() string { return "schoty_push_live_activity" }
func (liveActivityArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: pushQueue, MaxAttempts: 8}
}

// enqueuePush queues one job per device of the recipient.
func enqueuePush(ctx context.Context, q *tenantTx, workspace, notification uuid.UUID, devices []uuid.UUID) error {
	for _, d := range devices {
		if _, err := inserter().InsertTx(ctx, q.tx, pushArgs{Workspace: workspace, Notification: notification, Device: d}, nil); err != nil {
			return err
		}
	}
	return nil
}

// pushDevices lists the recipient's devices whose session is still live, when push is on.
func pushDevices(ctx context.Context, q *tenantTx, user uuid.UUID) ([]uuid.UUID, error) {
	if !q.push {
		return nil, nil
	}
	rows, err := q.tx.Query(ctx, `SELECT d.id FROM push_devices d JOIN sessions s ON s.id = d.session_id
		WHERE d.user_id = $1 AND s.user_id = $1 AND `+liveSession, user)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}

// runPushed queues a Live Activity push for each token on the run. The job reads the
// run's state when it runs, so a late job never sends an older state. Without push, the
// tokens of a run that just ended are deleted here, since no job will end them.
func runPushed(ctx context.Context, q *tenantTx, workspace uuid.UUID, r *agentRun) error {
	if !q.push {
		if !agentrun.Terminal(r.State) {
			return nil
		}
		_, err := q.tx.Exec(ctx, `DELETE FROM agent_run_live_activities WHERE workspace_id = $1 AND run_id = $2`, workspace, r.ID)
		return err
	}
	rows, err := q.tx.Query(ctx, `SELECT id FROM agent_run_live_activities WHERE workspace_id = $1 AND run_id = $2`, workspace, r.ID)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := inserter().InsertTx(ctx, q.tx, liveActivityArgs{Workspace: workspace, Activity: id}, nil); err != nil {
			return err
		}
	}
	return nil
}

// sendResult acts on a delivery outcome: an unregistered or invalid token is deleted (as
// is one whose bundle ID left SCHOTY_APNS_TOPICS and got a 403), a provider
// authentication failure is logged as an error and retried (the configuration is at
// fault, not the token), a temporary failure is retried by River, a refusal is logged
// and dropped.
func sendResult(ctx context.Context, log *slog.Logger, err error, environment string, drop func() error, attrs ...any) error {
	attrs = append(attrs, "environment", environment)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, push.ErrUnregistered), errors.Is(err, push.ErrInvalidToken):
		attrs = append(attrs, "reason", err.Error())
		if derr := drop(); derr != nil {
			log.Error("push token rejected; deleting it failed", append(attrs, "err", derr)...)
			return derr
		}
		if errors.Is(err, push.ErrInvalidToken) {
			log.Warn("push token invalid for its registration; deleted", attrs...)
		} else {
			log.Info("push token unregistered; deleted", attrs...)
		}
		return nil
	case errors.Is(err, push.ErrProviderAuth):
		log.Error("APNs refused the provider credentials; check SCHOTY_APNS_KEY_FILE, SCHOTY_APNS_KEY_ID, SCHOTY_APNS_TEAM_ID and the app's bundle ID",
			append(attrs, "reason", err.Error())...)
		return err
	case errors.Is(err, push.ErrRejected):
		log.Warn("push rejected; dropped", append(attrs, "reason", err.Error())...)
		return river.JobCancel(err)
	default:
		return err
	}
}

// deliverPush sends a notification push if the device still belongs to the recipient
// through a live session, and the recipient can still read the issue and still wants
// push (and in-app) for the kind.
func (s *Service) deliverPush(ctx context.Context, log *slog.Logger, a pushArgs) error {
	var recipient uuid.UUID
	var kind string
	var target PushTarget
	var skip string
	attrs := []any{"workspace", a.Workspace, "notification", a.Notification, "device", a.Device}
	err := db.InWorkspaceTx(ctx, s.pool, a.Workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var project uuid.UUID
		var trashed, active, live, refused bool
		err := tx.QueryRow(ctx, `SELECT n.recipient_id, n.kind, i.project_id, i.deleted_at IS NOT NULL, u.status = 'active', d.token, d.environment, d.topic,
			coalesce((SELECT `+liveSession+` FROM sessions s WHERE s.id = d.session_id AND s.user_id = d.user_id), false),
			o.require_two_factor AND (NOT two_factor_compliant(u.id)
				OR NOT coalesce((SELECT s.second_factor FROM sessions s WHERE s.id = d.session_id), false))
			FROM notifications n
			JOIN workspaces o ON o.id = n.workspace_id
			JOIN issues i ON (i.workspace_id, i.id) = (n.workspace_id, n.issue_id)
			JOIN users u ON u.id = n.recipient_id
			JOIN push_devices d ON d.id = $3 AND d.user_id = n.recipient_id
			WHERE n.workspace_id = $1 AND n.id = $2`, a.Workspace, a.Notification, a.Device).
			Scan(&recipient, &kind, &project, &trashed, &active, &target.Token, &target.Environment, &target.Topic, &live, &refused)
		if errors.Is(err, pgx.ErrNoRows) {
			skip = "device removed or moved to another user"
			return nil
		} else if err != nil {
			return err
		}
		if !live {
			skip = "session ended; device deleted"
			_, err := tx.Exec(ctx, `DELETE FROM push_devices WHERE id = $1`, a.Device)
			return err
		}
		readable, err := issueMutation{q: q, workspace: a.Workspace, actor: recipient}.canRead(ctx, recipient, project)
		if err != nil {
			return err
		}
		want, err := preference(ctx, q, a.Workspace, recipient, kind)
		switch {
		case err != nil:
			return err
		case !active:
			skip = "recipient not active"
		case refused:
			skip = "two-factor policy refuses the recipient"
		case !readable:
			skip = "recipient cannot read the issue"
		case trashed:
			skip = "issue deleted"
		case !want.push || !want.inApp:
			skip = "push off for the kind"
		}
		return nil
	})
	if err != nil {
		return err
	}
	if skip != "" {
		log.Debug("push skipped: "+skip, append(attrs, "token", push.Redact(target.Token))...)
		return nil
	}
	unread, err := s.UnreadNotifications(ctx, recipient, a.Workspace)
	if err != nil {
		return err
	}
	instance, err := sqlcdb.New(s.pool).GetInstanceIdentity(ctx)
	if err != nil {
		return err
	}
	err = s.push.Send(ctx, push.Request{Token: target.Token, Topic: target.Topic, PushType: "alert", Sandbox: target.Environment == "sandbox",
		CollapseID: a.Notification.String(), Expiration: time.Now().Add(pushExpiry), Priority: 10,
		Payload: push.AlertPayload(kind, unread, instance.String(), a.Workspace.String(), a.Notification.String())})
	return sendResult(ctx, log, err, target.Environment, func() error {
		_, err := s.pool.Exec(ctx, `DELETE FROM push_devices WHERE id = $1 AND token = $2`, a.Device, target.Token)
		return err
	}, append(attrs, "token", push.Redact(target.Token))...)
}

// deliverLiveActivity sends the run's current state to one Live Activity token, and ends
// the activity on a terminal state; the token is deleted then whatever the outcome. A
// holder who can no longer read the run, or whose session ended, loses the token.
func (s *Service) deliverLiveActivity(ctx context.Context, log *slog.Logger, a liveActivityArgs) error {
	var target PushTarget
	var state string
	var updated time.Time
	var done, total int
	var skip string
	attrs := []any{"workspace", a.Workspace, "activity", a.Activity}
	drop := func() error {
		return db.InWorkspaceTx(ctx, s.pool, a.Workspace, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `DELETE FROM agent_run_live_activities WHERE workspace_id = $1 AND id = $2`, a.Workspace, a.Activity)
			return err
		})
	}
	err := db.InWorkspaceTx(ctx, s.pool, a.Workspace, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var holder, project uuid.UUID
		var active, live, refused bool
		err := tx.QueryRow(ctx, `SELECT l.user_id, u.status = 'active',
			o.require_two_factor AND (NOT two_factor_compliant(u.id) OR NOT coalesce((SELECT s.second_factor FROM sessions s WHERE s.id = l.session_id), false)),
			l.token, l.environment, l.topic, r.project_id, r.state, r.updated_at,
			(SELECT count(*) FILTER (WHERE state = 'succeeded') FROM agent_run_stages WHERE workspace_id = r.workspace_id AND run_id = r.id),
			(SELECT count(*) FROM agent_run_stages WHERE workspace_id = r.workspace_id AND run_id = r.id),
			coalesce((SELECT `+liveSession+` FROM sessions s WHERE s.id = l.session_id AND s.user_id = l.user_id), false)
			FROM agent_run_live_activities l JOIN agent_runs r ON (r.workspace_id, r.id) = (l.workspace_id, l.run_id) JOIN users u ON u.id = l.user_id
			JOIN workspaces o ON o.id = l.workspace_id
			WHERE l.workspace_id = $1 AND l.id = $2`, a.Workspace, a.Activity).
			Scan(&holder, &active, &refused, &target.Token, &target.Environment, &target.Topic, &project, &state, &updated, &done, &total, &live)
		if errors.Is(err, pgx.ErrNoRows) {
			skip = "token removed"
			return nil
		} else if err != nil {
			return err
		}
		readable, err := issueMutation{q: q, workspace: a.Workspace, actor: holder}.canRead(ctx, holder, project)
		switch {
		case err != nil:
			return err
		case !live:
			skip = "session ended; token deleted"
		case !active:
			skip = "holder not active; token deleted"
		case !readable:
			skip = "holder cannot read the run; token deleted"
		case refused:
			skip = "two-factor policy refuses the holder"
			return nil
		default:
			return nil
		}
		_, err = tx.Exec(ctx, `DELETE FROM agent_run_live_activities WHERE workspace_id = $1 AND id = $2`, a.Workspace, a.Activity)
		return err
	})
	if err != nil {
		return err
	}
	if skip != "" {
		log.Debug("live activity push skipped: "+skip, append(attrs, "token", push.Redact(target.Token))...)
		return nil
	}
	end := agentrun.Terminal(state)
	priority := 5
	if end {
		priority = 10
	}
	now := time.Now()
	err = s.push.Send(ctx, push.Request{Token: target.Token, Topic: target.Topic + push.LiveActivitySuffix, PushType: "liveactivity",
		Sandbox: target.Environment == "sandbox", Expiration: now.Add(time.Hour), Priority: priority,
		Payload: push.LiveActivityPayload(state, done, total, updated, end, now)})
	attrs = append(attrs, "token", push.Redact(target.Token))
	if end {
		// The run is over: one attempt, then the token goes whatever happened.
		if derr := drop(); derr != nil {
			log.Error("deleting an ended live activity token failed", append(attrs, "err", derr)...)
			return derr
		}
		if err != nil {
			log.Warn("live activity end push failed; token deleted", append(attrs, "environment", target.Environment, "reason", err.Error())...)
		}
		return nil
	}
	return sendResult(ctx, log, err, target.Environment, drop, attrs...)
}

const pushTimeout = 35 * time.Second

type pushWorker struct {
	river.WorkerDefaults[pushArgs]
	s   *Service
	log *slog.Logger
}

func (*pushWorker) Timeout(*river.Job[pushArgs]) time.Duration { return pushTimeout }

func (w *pushWorker) Work(ctx context.Context, job *river.Job[pushArgs]) error {
	if w.s.push == nil {
		return river.JobCancel(ErrPushNotConfigured)
	}
	return w.s.deliverPush(ctx, w.log, job.Args)
}

type liveActivityWorker struct {
	river.WorkerDefaults[liveActivityArgs]
	s   *Service
	log *slog.Logger
}

func (*liveActivityWorker) Timeout(*river.Job[liveActivityArgs]) time.Duration { return pushTimeout }

func (w *liveActivityWorker) Work(ctx context.Context, job *river.Job[liveActivityArgs]) error {
	if w.s.push == nil {
		return river.JobCancel(ErrPushNotConfigured)
	}
	return w.s.deliverLiveActivity(ctx, w.log, job.Args)
}

// SweepPushTokens deletes device and Live Activity tokens whose session is no longer live
// (expired, revoked or waiting for MFA), including devices that never get a push.
func (s *Service) SweepPushTokens(ctx context.Context) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, `SELECT sweep_push_tokens()`).Scan(&n)
	return n, err
}

type pushSweepArgs struct{}

func (pushSweepArgs) Kind() string { return "schoty_sweep_push_tokens" }

type pushSweepWorker struct {
	river.WorkerDefaults[pushSweepArgs]
	s   *Service
	log *slog.Logger
}

func (w *pushSweepWorker) Work(ctx context.Context, _ *river.Job[pushSweepArgs]) error {
	n, err := w.s.SweepPushTokens(ctx)
	if n > 0 {
		w.log.Info("push tokens of ended sessions deleted", "count", n)
	}
	return err
}

// RegisterPush adds the push workers and the token sweep (every 15 minutes, with or
// without push). Without push enabled the workers cancel leftover jobs (queued while
// push was configured), so they do not pile up.
func (s *Service) RegisterPush(cfg *river.Config) {
	log := cfg.Logger
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	river.AddWorker(cfg.Workers, &pushWorker{s: s, log: log})
	river.AddWorker(cfg.Workers, &liveActivityWorker{s: s, log: log})
	river.AddWorker(cfg.Workers, &pushSweepWorker{s: s, log: log})
	cfg.Queues[pushQueue] = river.QueueConfig{MaxWorkers: 4}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(15*time.Minute), func() (river.JobArgs, *river.InsertOpts) {
		return pushSweepArgs{}, &river.InsertOpts{Queue: pushQueue, MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}
