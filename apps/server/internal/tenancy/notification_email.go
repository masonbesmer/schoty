package tenancy

import (
	"context"
	"errors"
	stdmail "net/mail"
	"net/url"
	"time"

	"schoty/internal/db"
	"schoty/internal/mail"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// Mailer sends one plain-text message; *mail.Sender implements it.
type Mailer interface {
	Send(ctx context.Context, to stdmail.Address, subject, body string) error
}

// EnableEmail turns on notification email: notifications written from now on are queued
// for email when the recipient wants it, and RunNotificationEmails delivers them.
func (s *Service) EnableEmail(m Mailer, base *url.URL) {
	s.mail, s.mailer, s.baseURL = true, m, base
}

const emailMaxAttempts = 5

var emailVerbs = map[string]string{
	"assigned": "assigned you to", "mentioned": "mentioned you on", "commented": "commented on", "status_changed": "changed the status of", "automation": "sent an automated notice about",
	"agent": "reported on an agent run for", "approval": "asked for an approval on", "approved": "approved", "created": "created",
}

type pendingEmail struct {
	to                      stdmail.Address
	key, title, kind, actor string
	org                     uuid.UUID
	attempts                int16
}

// RunNotificationEmails sends up to 50 pending notification emails. Each one is checked
// again at send time: the recipient must still be an active member who can read the
// issue and still want email for the kind. Delivery is at least once.
func (s *Service) RunNotificationEmails(ctx context.Context) error {
	if s.mailer == nil {
		return nil
	}
	rows, err := s.pool.Query(ctx, `SELECT org_id, id FROM pending_notification_emails(50)`)
	if err != nil {
		return err
	}
	type due struct{ org, id uuid.UUID }
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (due, error) {
		var d due
		return d, r.Scan(&d.org, &d.id)
	})
	if err != nil {
		return err
	}
	var errs []error
	for _, d := range list {
		if err := s.sendNotificationEmail(ctx, d.org, d.id); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (s *Service) setEmailState(ctx context.Context, org, id uuid.UUID, state string, attempts int16) error {
	return db.InOrgTx(ctx, s.pool, org, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE notifications SET email_state = $3, email_attempts = $4 WHERE org_id = $1 AND id = $2 AND email_state = 'pending'`,
			org, id, state, attempts)
		return err
	})
}

func (s *Service) sendNotificationEmail(ctx context.Context, org, id uuid.UUID) error {
	var p pendingEmail
	deliver := false
	err := db.InOrgTx(ctx, s.pool, org, func(tx pgx.Tx) error {
		q := s.tenantTx(tx)
		var recipient, project uuid.UUID
		var name, address string
		var trashed bool
		err := tx.QueryRow(ctx, `SELECT n.recipient_id, n.kind, n.email_attempts, u.email, u.display_name, u.status = 'active' AND u.kind = 'person'
				AND NOT (o.require_two_factor AND NOT two_factor_compliant(u.id)),
			pr.id, pr.key || '-' || i.number, i.title, i.deleted_at IS NOT NULL, a.display_name
			FROM notifications n
			JOIN organizations o ON o.id = n.org_id
			JOIN users u ON u.id = n.recipient_id
			JOIN users a ON a.id = n.actor_id
			JOIN issues i ON (i.org_id, i.id) = (n.org_id, n.issue_id)
			JOIN projects pr ON (pr.org_id, pr.id) = (i.org_id, i.project_id) AND pr.deleted_at IS NULL
			WHERE n.org_id = $1 AND n.id = $2 AND n.email_state = 'pending' FOR UPDATE OF n`, org, id).
			Scan(&recipient, &p.kind, &p.attempts, &address, &name, &deliver, &project, &p.key, &p.title, &trashed, &p.actor)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		m := issueMutation{q: q, org: org, actor: recipient}
		readable, err := m.canRead(ctx, recipient, project)
		if err != nil {
			return err
		}
		want := notificationDefaults[p.kind].email
		var inApp bool
		if err := tx.QueryRow(ctx, `SELECT in_app, email FROM notification_preferences WHERE org_id = $1 AND user_id = $2 AND kind = $3`,
			org, recipient, p.kind).Scan(&inApp, &want); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		deliver = deliver && readable && want && !trashed
		if !deliver {
			_, err := tx.Exec(ctx, `UPDATE notifications SET email_state = 'dropped' WHERE org_id = $1 AND id = $2`, org, id)
			return err
		}
		p.org, p.to = org, stdmail.Address{Name: name, Address: address}
		return nil
	})
	if err != nil || !deliver {
		return err
	}
	link := s.baseURL.JoinPath("/")
	link.RawQuery = url.Values{"org": {org.String()}, "issue": {p.key}}.Encode()
	subject := "[" + p.key + "] " + p.title
	body := p.actor + " " + emailVerbs[p.kind] + " " + p.key + ": " + p.title + "\n\n" + link.String() +
		"\n\nYou receive this email because of your notification settings in Schoty.\n"
	sendErr := s.mailer.Send(ctx, p.to, subject, body)
	switch {
	case sendErr == nil:
		return s.setEmailState(ctx, org, id, "sent", p.attempts+1)
	case errors.Is(sendErr, mail.ErrRejected), errors.Is(sendErr, mail.ErrRecipient), p.attempts+1 >= emailMaxAttempts:
		return errors.Join(sendErr, s.setEmailState(ctx, org, id, "dropped", p.attempts+1))
	default:
		return errors.Join(sendErr, s.setEmailState(ctx, org, id, "pending", p.attempts+1))
	}
}

type emailArgs struct{}

func (emailArgs) Kind() string { return "schoty_notification_email" }

type emailWorker struct {
	river.WorkerDefaults[emailArgs]
	s *Service
}

func (*emailWorker) Timeout(*river.Job[emailArgs]) time.Duration { return 5 * time.Minute }

func (w *emailWorker) Work(ctx context.Context, _ *river.Job[emailArgs]) error {
	return w.s.RunNotificationEmails(ctx)
}

// RegisterNotificationEmail adds a 15-second tick that sends pending notification email.
func (s *Service) RegisterNotificationEmail(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &emailWorker{s: s})
	cfg.Queues["email"] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(15*time.Second), func() (river.JobArgs, *river.InsertOpts) {
		return emailArgs{}, &river.InsertOpts{Queue: "email", MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}
