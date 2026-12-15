package httpserver

import (
	"context"
	"log/slog"
	"time"

	"schoty/internal/push"
	"schoty/internal/realtime"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
)

// opsCollector reads operational state at scrape time. Labels are fixed job kinds and
// states only; never workspace, user, or issue identifiers.
type opsCollector struct {
	pool       *pgxpool.Pool
	hub        *realtime.Hub
	quotaBytes int64
	log        *slog.Logger
	push       *push.Sender
}

var (
	backupLastSuccess = prometheus.NewDesc("schoty_backup_last_success_timestamp_seconds", "Finish time of the newest successful backup.", nil, nil)
	backupLastBytes   = prometheus.NewDesc("schoty_backup_last_success_bytes", "Size of the newest successful backup archive.", nil, nil)
	backupLastFailed  = prometheus.NewDesc("schoty_backup_last_run_failed", "1 when the most recently finished backup failed or was interrupted.", nil, nil)
	jobsByState       = prometheus.NewDesc("schoty_jobs", "Background jobs by kind and state (completed jobs excluded).", []string{"kind", "state"}, nil)
	jobsOldestWait    = prometheus.NewDesc("schoty_jobs_oldest_wait_seconds", "Age of the oldest runnable job by kind; outbox dispatch lag is kind schoty_outbox_dispatch.", []string{"kind"}, nil)
	realtimeClients   = prometheus.NewDesc("schoty_realtime_clients", "Connected event streams on this process.", nil, nil)
	attachmentBytes   = prometheus.NewDesc("schoty_attachment_bytes", "Attachment bytes counted against workspace quotas, all workspaces.", nil, nil)
	quotaBytes        = prometheus.NewDesc("schoty_attachment_quota_bytes", "Attachment quota per workspace.", nil, nil)
	pushAuthFailure   = prometheus.NewDesc("schoty_push_provider_auth_failure_timestamp_seconds", "Time of the newest APNs provider authentication failure on this process, labelled with the APNs reason (ADR 0051).", []string{"reason"}, nil)
	quotaMaxRatio     = prometheus.NewDesc("schoty_attachment_quota_max_used_ratio", "Highest fraction of the quota used by any workspace.", nil, nil)
)

func (opsCollector) Describe(ch chan<- *prometheus.Desc) {
	for _, d := range []*prometheus.Desc{backupLastSuccess, backupLastBytes, backupLastFailed, jobsByState, jobsOldestWait,
		realtimeClients, attachmentBytes, quotaBytes, quotaMaxRatio, pushAuthFailure} {
		ch <- d
	}
}

func (c opsCollector) Collect(ch chan<- prometheus.Metric) {
	if c.push != nil {
		if at, reason := c.push.LastAuthFailure(); !at.IsZero() {
			ch <- prometheus.MustNewConstMetric(pushAuthFailure, prometheus.GaugeValue, float64(at.Unix()), reason)
		}
	}
	if c.hub != nil {
		ch <- prometheus.MustNewConstMetric(realtimeClients, prometheus.GaugeValue, float64(c.hub.Clients()))
	}
	if c.pool == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for name, collect := range map[string]func(context.Context, chan<- prometheus.Metric) error{
		"backup": c.backups, "jobs": c.jobs, "storage": c.storage,
	} {
		if err := collect(ctx, ch); err != nil {
			c.log.Warn("metrics collection failed", "group", name, "err", err)
		}
	}
}

func (c opsCollector) backups(ctx context.Context, ch chan<- prometheus.Metric) error {
	var at *time.Time
	var size *int64
	var failed *bool
	err := c.pool.QueryRow(ctx, `SELECT
		(SELECT finished_at FROM backup_runs WHERE state = 'succeeded' AND error IS NULL ORDER BY finished_at DESC LIMIT 1),
		(SELECT bytes FROM backup_runs WHERE state = 'succeeded' AND error IS NULL ORDER BY finished_at DESC LIMIT 1),
		(SELECT state <> 'succeeded' FROM backup_runs WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1)`).Scan(&at, &size, &failed)
	if err != nil {
		return err
	}
	if at != nil {
		ch <- prometheus.MustNewConstMetric(backupLastSuccess, prometheus.GaugeValue, float64(at.Unix()))
	}
	if size != nil {
		ch <- prometheus.MustNewConstMetric(backupLastBytes, prometheus.GaugeValue, float64(*size))
	}
	if failed != nil {
		v := 0.0
		if *failed {
			v = 1
		}
		ch <- prometheus.MustNewConstMetric(backupLastFailed, prometheus.GaugeValue, v)
	}
	return nil
}

func (c opsCollector) jobs(ctx context.Context, ch chan<- prometheus.Metric) error {
	rows, err := c.pool.Query(ctx, `SELECT kind, state::text, count(*),
		COALESCE(extract(epoch FROM now() - min(scheduled_at) FILTER (WHERE state IN ('available', 'retryable') AND scheduled_at <= now())), 0)::float8
		FROM river_job WHERE state <> 'completed' GROUP BY kind, state`)
	if err != nil {
		return err
	}
	defer rows.Close()
	oldest := map[string]float64{}
	for rows.Next() {
		var kind, state string
		var n int64
		var wait float64
		if err := rows.Scan(&kind, &state, &n, &wait); err != nil {
			return err
		}
		ch <- prometheus.MustNewConstMetric(jobsByState, prometheus.GaugeValue, float64(n), kind, state)
		oldest[kind] = max(oldest[kind], wait)
	}
	for kind, wait := range oldest {
		ch <- prometheus.MustNewConstMetric(jobsOldestWait, prometheus.GaugeValue, wait, kind)
	}
	return rows.Err()
}

func (c opsCollector) storage(ctx context.Context, ch chan<- prometheus.Metric) error {
	var total, top int64
	if err := c.pool.QueryRow(ctx, `SELECT COALESCE(sum(bytes), 0)::bigint, COALESCE(max(bytes), 0)::bigint FROM attachment_usage_by_workspace()`).
		Scan(&total, &top); err != nil {
		return err
	}
	ch <- prometheus.MustNewConstMetric(attachmentBytes, prometheus.GaugeValue, float64(total))
	if c.quotaBytes > 0 {
		ch <- prometheus.MustNewConstMetric(quotaBytes, prometheus.GaugeValue, float64(c.quotaBytes))
		ch <- prometheus.MustNewConstMetric(quotaMaxRatio, prometheus.GaugeValue, float64(top)/float64(c.quotaBytes))
	}
	return nil
}
