package tenancy

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"schoty/internal/ai"
	"schoty/internal/api"
	"schoty/internal/db"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/ratelimit"
	"schoty/internal/richtext"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// Model providers and AI assist (V4-2, ADR 0045). Workspace owners and admins manage
// providers; keys are sealed with the instance master key and never leave the server
// except to the provider. Any member who can read an issue may send the fields they
// choose (and the provider allows) for a summary or subtask suggestions.

var (
	ErrAIUnavailable    = errors.New("ai: model providers need the instance master key")
	ErrProviderExists   = errors.New("ai: a provider with this name exists")
	ErrProviderDisabled = errors.New("ai: the provider is disabled")
	ErrAIRateLimited    = errors.New("ai: too many assist requests")
)

// AIConfig enables model providers. HTTP is ai.HTTPClient (SSRF-guarded); PrivateHosts
// (SCHOTY_AI_PRIVATE_HOSTS) may use plain http.
type AIConfig struct {
	MasterKey    []byte
	HTTP         *http.Client
	PrivateHosts []string
}

type aiState struct {
	AIConfig
	limit *ratelimit.Limiter // assist calls per user
}

// AssistPerMinute bounds assist calls per user.
const AssistPerMinute = 20

// AssistComments is how many of the newest comments are sent when comments are chosen.
const AssistComments = 20

// EnableAI turns on model providers.

// providerURLRule says why a provider URL was refused (A11-7).
const providerURLRule = "The provider URL must be an https address without user, query or fragment; plain http only for a host the server operator allows (SCHOTY_AI_PRIVATE_HOSTS)."

func (s *Service) EnableAI(c AIConfig) {
	s.ai = &aiState{AIConfig: c, limit: ratelimit.New(AssistPerMinute, time.Minute)}
}

func providerKeyAAD(workspace, id uuid.UUID) string {
	return "model-provider-key:" + workspace.String() + ":" + id.String()
}

var currencyPattern = regexp.MustCompile(`^[A-Z]{3}$`)

type modelProvider struct {
	api.ModelProvider
	key []byte
}

const providerColumns = `id, name, kind, base_url, model, api_key, input_price_minor, output_price_minor, currency, price_version,
	allowed_fields, enabled, created_by, created_at, updated_at, version`

func scanProvider(row pgx.Row) (modelProvider, error) {
	var p modelProvider
	var fields []string
	err := row.Scan(&p.Id, &p.Name, &p.Kind, &p.BaseUrl, &p.Model, &p.key, &p.InputPriceMinor, &p.OutputPriceMinor, &p.Currency,
		&p.PriceVersion, &fields, &p.Enabled, &p.CreatedBy, &p.CreatedAt, &p.UpdatedAt, &p.Version)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	p.HasKey = p.key != nil
	p.AllowedFields = make([]api.AssistField, len(fields))
	for i, f := range fields {
		p.AllowedFields[i] = api.AssistField(f)
	}
	return p, err
}

func getProvider(ctx context.Context, q *tenantTx, workspace, id uuid.UUID, lock bool) (modelProvider, error) {
	query := `SELECT ` + providerColumns + ` FROM model_providers WHERE workspace_id = $1 AND id = $2`
	if lock {
		query += ` FOR UPDATE`
	}
	return scanProvider(q.tx.QueryRow(ctx, query, workspace, id))
}

func fieldList(in []api.AssistField) ([]string, error) {
	out := make([]string, 0, len(in))
	for _, f := range in {
		if !slices.Contains(ai.Fields, string(f)) {
			return nil, IssueFieldError{Field: "allowedFields", Code: "invalid"}
		}
		out = append(out, string(f))
	}
	return slices.Compact(slices.Sorted(slices.Values(out))), nil
}

// validProvider checks p (the merged state) and returns its normalized allowed fields; current is its stored name.
func (s *Service) validProvider(p *modelProvider, current string) ([]string, error) {
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 100 || strings.ContainsRune(p.Name, 0) {
		return nil, IssueFieldError{Field: "name", Code: "invalid_name"}
	}
	if err := lineText("name", p.Name, current); err != nil {
		return nil, err
	}
	if !slices.Contains(ai.Kinds, string(p.Kind)) {
		return nil, IssueFieldError{Field: "kind", Code: "invalid"}
	}
	u, err := ai.ParseBaseURL(p.BaseUrl, s.ai.PrivateHosts)
	if err != nil {
		return nil, IssueFieldError{Field: "baseUrl", Code: "not_allowed", Message: providerURLRule}
	}
	p.BaseUrl = u.String()
	if p.Model == "" || utf8.RuneCountInString(p.Model) > 200 || strings.ContainsFunc(p.Model, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
		return nil, IssueFieldError{Field: "model", Code: "invalid"}
	}
	if p.InputPriceMinor < 0 || p.InputPriceMinor > 1e9 {
		return nil, IssueFieldError{Field: "inputPriceMinor", Code: "out_of_range"}
	}
	if p.OutputPriceMinor < 0 || p.OutputPriceMinor > 1e9 {
		return nil, IssueFieldError{Field: "outputPriceMinor", Code: "out_of_range"}
	}
	if !currencyPattern.MatchString(p.Currency) {
		return nil, IssueFieldError{Field: "currency", Code: "invalid"}
	}
	if utf8.RuneCountInString(p.PriceVersion) > 100 || strings.ContainsRune(p.PriceVersion, 0) {
		return nil, IssueFieldError{Field: "priceVersion", Code: "too_long"}
	}
	if p.key == nil && p.Kind != api.Ollama && p.Kind != api.OpenaiCompatible {
		return nil, IssueFieldError{Field: "apiKey", Code: "required"}
	}
	return fieldList(p.AllowedFields)
}

func validKey(key string) error {
	if key == "" || len(key) > 4000 || strings.ContainsFunc(key, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
		return IssueFieldError{Field: "apiKey", Code: "invalid"}
	}
	return nil
}

func providerTaken(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return ErrProviderExists
	}
	return err
}

func (s *Service) inAI(ctx context.Context, actor, workspace uuid.UUID, write bool, fn func(*tenantTx) error) error {
	if s.ai == nil || len(s.ai.MasterKey) != 32 {
		return ErrAIUnavailable
	}
	return s.inManagedWorkspace(ctx, actor, workspace, write, func(q *tenantTx, _ Workspace) error { return fn(q) })
}

func (s *Service) ListModelProviders(ctx context.Context, actor, workspace uuid.UUID) ([]api.ModelProvider, error) {
	out := []api.ModelProvider{}
	err := s.inAI(ctx, actor, workspace, false, func(q *tenantTx) error {
		rows, err := q.tx.Query(ctx, `SELECT `+providerColumns+` FROM model_providers WHERE workspace_id = $1 ORDER BY name LIMIT 200`, workspace)
		if err != nil {
			return err
		}
		list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (modelProvider, error) { return scanProvider(r) })
		for _, p := range list {
			out = append(out, p.ModelProvider)
		}
		return err
	})
	return out, err
}

// ListAssistProviders lists enabled providers for any workspace member.
func (s *Service) ListAssistProviders(ctx context.Context, actor, workspace uuid.UUID) ([]api.AssistProvider, error) {
	out := []api.AssistProvider{}
	err := s.inWorkspace(ctx, actor, workspace, false, getWorkspace, func(q *tenantTx, _ Workspace) error {
		rows, err := q.tx.Query(ctx, `SELECT `+providerColumns+` FROM model_providers WHERE workspace_id = $1 AND enabled ORDER BY name LIMIT 200`, workspace)
		if err != nil {
			return err
		}
		list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (modelProvider, error) { return scanProvider(r) })
		for _, p := range list {
			out = append(out, api.AssistProvider{Id: p.Id, Name: p.Name, Kind: p.Kind, Model: p.Model, AllowedFields: p.AllowedFields})
		}
		return err
	})
	return out, err
}

func (s *Service) CreateModelProvider(ctx context.Context, actor, workspace uuid.UUID, meta AuditMeta, in api.ModelProviderInput) (api.ModelProvider, error) {
	var out api.ModelProvider
	err := s.inAI(ctx, actor, workspace, true, func(q *tenantTx) error {
		id := uuid.Must(uuid.NewV7())
		p := modelProvider{ModelProvider: api.ModelProvider{Id: id, Name: in.Name, Kind: in.Kind, BaseUrl: in.BaseUrl, Model: in.Model,
			InputPriceMinor: in.InputPriceMinor, OutputPriceMinor: in.OutputPriceMinor, Currency: in.Currency, Enabled: true}}
		if in.PriceVersion != nil {
			p.PriceVersion = *in.PriceVersion
		}
		if in.AllowedFields != nil {
			p.AllowedFields = *in.AllowedFields
		}
		if in.Enabled != nil {
			p.Enabled = *in.Enabled
		}
		if in.ApiKey != nil {
			if err := validKey(*in.ApiKey); err != nil {
				return err
			}
			sealed, err := sealSecret(s.ai.MasterKey, []byte(*in.ApiKey), providerKeyAAD(workspace, id), ErrAIUnavailable)
			if err != nil {
				return err
			}
			p.key = sealed
		}
		fields, err := s.validProvider(&p, "")
		if err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `INSERT INTO model_providers (workspace_id, id, name, kind, base_url, api_key, model, input_price_minor, output_price_minor,
			currency, price_version, allowed_fields, enabled, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
			workspace, id, p.Name, p.Kind, p.BaseUrl, p.key, p.Model, p.InputPriceMinor, p.OutputPriceMinor, p.Currency, p.PriceVersion, fields, p.Enabled, actor); err != nil {
			return providerTaken(err)
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "model_provider.created", "model_provider", id,
			map[string]any{"kind": p.Kind, "base_url": p.BaseUrl, "model": p.Model, "allowed_fields": fields, "key_set": p.key != nil}); err != nil {
			return err
		}
		current, err := getProvider(ctx, q, workspace, id, false)
		out = current.ModelProvider
		return err
	})
	return out, err
}

// UpdateModelProvider changes a provider. Recent authentication for a new base URL or
// key is the HTTP layer's check.
// UpdateModelProvider applies in. requireRecent is called (and its error returned) when the
// change widens the allowed fields or enables or disables the provider.
func (s *Service) UpdateModelProvider(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string, in api.ModelProviderUpdate, requireRecent func() error) (api.ModelProvider, error) {
	var out api.ModelProvider
	err := s.inAI(ctx, actor, workspace, true, func(q *tenantTx) error {
		p, err := getProvider(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, p.Version); err != nil {
			return err
		}
		set := func(dst *string, v *string) {
			if v != nil {
				*dst = *v
			}
		}
		oldOrigin, oldName := urlOrigin(p.BaseUrl), p.Name
		set(&p.Name, in.Name)
		set(&p.BaseUrl, in.BaseUrl)
		set(&p.Model, in.Model)
		set(&p.Currency, in.Currency)
		set(&p.PriceVersion, in.PriceVersion)
		if in.InputPriceMinor != nil {
			p.InputPriceMinor = *in.InputPriceMinor
		}
		if in.OutputPriceMinor != nil {
			p.OutputPriceMinor = *in.OutputPriceMinor
		}
		sensitive := in.Enabled != nil && *in.Enabled != p.Enabled
		if in.AllowedFields != nil {
			for _, f := range *in.AllowedFields {
				sensitive = sensitive || !slices.Contains(p.AllowedFields, f)
			}
			p.AllowedFields = *in.AllowedFields
		}
		if sensitive {
			if err := requireRecent(); err != nil {
				return err
			}
		}
		if in.Enabled != nil {
			p.Enabled = *in.Enabled
		}
		keyChanged := false
		if in.ClearApiKey != nil && *in.ClearApiKey {
			p.key, keyChanged = nil, true
		}
		if in.ApiKey != nil {
			if err := validKey(*in.ApiKey); err != nil {
				return err
			}
			if p.key, err = sealSecret(s.ai.MasterKey, []byte(*in.ApiKey), providerKeyAAD(workspace, id), ErrAIUnavailable); err != nil {
				return err
			}
			keyChanged = true
		}
		// The stored key was given for its host: moving the provider to another scheme, host
		// or port needs the key again (or clearing it), so it cannot be sent somewhere new.
		if p.key != nil && in.ApiKey == nil && urlOrigin(p.BaseUrl) != oldOrigin {
			return IssueFieldError{Field: "apiKey", Code: "required"}
		}
		fields, err := s.validProvider(&p, oldName)
		if err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `UPDATE model_providers SET name = $3, base_url = $4, api_key = $5, model = $6, input_price_minor = $7,
			output_price_minor = $8, currency = $9, price_version = $10, allowed_fields = $11, enabled = $12, updated_at = now(), version = version + 1
			WHERE workspace_id = $1 AND id = $2`, workspace, id, p.Name, p.BaseUrl, p.key, p.Model, p.InputPriceMinor, p.OutputPriceMinor, p.Currency,
			p.PriceVersion, fields, p.Enabled); err != nil {
			return providerTaken(err)
		}
		if err := gitAudit(ctx, q, actor, meta, workspace, "model_provider.updated", "model_provider", id,
			map[string]any{"base_url": p.BaseUrl, "model": p.Model, "allowed_fields": fields, "enabled": p.Enabled, "key_changed": keyChanged}); err != nil {
			return err
		}
		current, err := getProvider(ctx, q, workspace, id, false)
		out = current.ModelProvider
		return err
	})
	return out, err
}

// urlOrigin is the scheme, host and port of raw, lower-cased ("" if it does not parse).
func urlOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return strings.ToLower(u.Scheme + "://" + u.Host)
}

func (s *Service) DeleteModelProvider(ctx context.Context, actor, workspace, id uuid.UUID, meta AuditMeta, tag *string) error {
	return s.inAI(ctx, actor, workspace, true, func(q *tenantTx) error {
		p, err := getProvider(ctx, q, workspace, id, true)
		if err != nil {
			return err
		}
		if err := checkVersion(tag, p.Version); err != nil {
			return err
		}
		if _, err := q.tx.Exec(ctx, `DELETE FROM model_providers WHERE workspace_id = $1 AND id = $2`, workspace, id); err != nil {
			return err
		}
		return gitAudit(ctx, q, actor, meta, workspace, "model_provider.deleted", "model_provider", id, map[string]any{"name": p.Name})
	})
}

// AssistResult is a summary or subtask suggestions with the call's usage.
type AssistResult struct {
	Summary  string
	Subtasks []string
	Usage    api.AssistUsage
}

// Assist sends the chosen fields of a readable issue to a provider. A budget estimate is
// reserved before the call and settled (or released) after it; the result is not stored.
func (s *Service) Assist(ctx context.Context, actor, workspace, issueID uuid.UUID, purpose string, providerID uuid.UUID, chosen []api.AssistField) (AssistResult, error) {
	var res AssistResult
	if s.ai == nil || len(s.ai.MasterKey) != 32 {
		return res, ErrAIUnavailable
	}
	var (
		p           modelProvider
		call        ai.Provider
		request     ai.Request
		reservation uuid.UUID
		invocation  = uuid.Must(uuid.NewV7())
	)
	err := s.inCollaboration(ctx, actor, workspace, issueID, false, func(m issueMutation, issue sqlcdb.Issue, project Project) error {
		var err error
		if p, err = getProvider(ctx, m.q, workspace, providerID, false); err != nil {
			return err
		}
		if !p.Enabled {
			return ErrProviderDisabled
		}
		fields, err := fieldList(chosen)
		if err != nil || len(fields) == 0 {
			return IssueFieldError{Field: "fields", Code: "invalid"}
		}
		for _, f := range fields {
			if !slices.Contains(p.AllowedFields, api.AssistField(f)) {
				return IssueFieldError{Field: "fields", Code: "not_allowed"}
			}
		}
		if !s.ai.limit.Allow(actor.String()) {
			return ErrAIRateLimited
		}
		data, err := m.assistData(ctx, issue, project, fields)
		if err != nil {
			return err
		}
		request = ai.Prompt(purpose, data, fields)
		key := ""
		if p.key != nil {
			raw, err := openSecret(s.ai.MasterKey, p.key, providerKeyAAD(workspace, p.Id), ErrAIUnavailable)
			if err != nil {
				return err
			}
			key = string(raw)
		}
		base, err := ai.ParseBaseURL(p.BaseUrl, s.ai.PrivateHosts)
		if err != nil {
			return IssueFieldError{Field: "baseUrl", Code: "not_allowed", Message: providerURLRule} // the operator narrowed SCHOTY_AI_PRIVATE_HOSTS
		}
		if call, err = ai.New(string(p.Kind), base, p.Model, key, s.ai.HTTP); err != nil {
			return err
		}
		in := ai.EstimateTokens(request)
		reservation, err = Reserve(ctx, m.q.tx, workspace, SubjectModelInvocation, invocation, BudgetScopes{Project: &project.ID, User: &actor},
			Estimate{Minor: ai.CostOf(in, ai.MaxOutputTokens, p.InputPriceMinor, p.OutputPriceMinor), Tokens: in + ai.MaxOutputTokens, Currency: p.Currency})
		return err
	})
	if err != nil {
		return res, err
	}

	out, callErr := call.Complete(ctx, request)
	if callErr == nil && purpose == ai.PurposeSubtasks {
		res.Subtasks, callErr = ai.ParseSubtasks(out.Text)
	} else if callErr == nil {
		res.Summary = strings.TrimSpace(out.Text)
	}
	res.Usage = api.AssistUsage{Currency: p.Currency, PriceVersion: p.PriceVersion}
	var cost, tokens *int64
	if out.Usage.Known {
		c, t := ai.CostOf(out.Usage.InputTokens, out.Usage.OutputTokens, p.InputPriceMinor, p.OutputPriceMinor), out.Usage.InputTokens+out.Usage.OutputTokens
		cost, tokens = &c, &t
		res.Usage.InputTokens, res.Usage.OutputTokens, res.Usage.CostMinor = &out.Usage.InputTokens, &out.Usage.OutputTokens, cost
	}
	status, code := "succeeded", (*string)(nil)
	if callErr != nil {
		status, code = "failed", ptr(assistErrorCode(callErr))
	}
	// Settle even if the caller went away, in its own transaction so that nothing about
	// the log below can leave the reservation open.
	bg := context.WithoutCancel(ctx)
	err = s.inWorkspaceTx(bg, workspace, func(q *tenantTx) error {
		switch {
		case callErr == nil, out.Usage.Known, errors.Is(callErr, ai.ErrUnavailable), errors.Is(callErr, ai.ErrInvalidResponse):
			// The provider may have done (and billed) the work: settle, with unknown cost as null.
			return Settle(bg, q.tx, workspace, reservation, cost, tokens)
		}
		return Release(bg, q.tx, workspace, reservation)
	})
	if err != nil {
		return res, err
	}
	var in, outTokens *int64
	if out.Usage.Known {
		in, outTokens = &out.Usage.InputTokens, &out.Usage.OutputTokens
	}
	// A provider deleted during the call is logged as null.
	err = s.inWorkspaceTx(bg, workspace, func(q *tenantTx) error {
		_, err := q.tx.Exec(bg, `INSERT INTO model_invocations (workspace_id, id, provider_id, user_id, issue_id, purpose, input_tokens, output_tokens,
			cost_minor, currency, price_version, status, error_code) VALUES ($1, $2, (SELECT id FROM model_providers WHERE workspace_id = $1 AND id = $3),
			$4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
			workspace, invocation, p.Id, actor, issueID, purpose, in, outTokens, cost, p.Currency, p.PriceVersion, status, code)
		return err
	})
	if err != nil {
		return res, err
	}
	return res, callErr
}

// staleReservationAge is when an open model call reservation is certainly abandoned: the
// call timeout plus a margin.
const staleReservationAge = ai.Timeout + 5*time.Minute

// SettleStaleReservations settles model call reservations left open (a crash between
// reservation and settlement) at their estimate, since the provider may have billed. Each
// is audited as ai_reservation.expired; agent run reservations are not touched.
func (s *Service) SettleStaleReservations(ctx context.Context) (int, error) {
	rows, err := s.pool.Query(ctx, `SELECT workspace_id, id FROM stale_ai_reservations($1, 100)`, staleReservationAge)
	if err != nil {
		return 0, err
	}
	type stale struct{ workspace, id uuid.UUID }
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (stale, error) {
		var x stale
		return x, r.Scan(&x.workspace, &x.id)
	})
	if err != nil {
		return 0, err
	}
	settled := 0
	var errs []error
	for _, x := range list {
		err := s.inWorkspaceTx(ctx, x.workspace, func(q *tenantTx) error {
			if err := Settle(ctx, q.tx, x.workspace, x.id, nil, nil); err != nil {
				return err
			}
			target, resource := x.id.String(), "ai_reservation"
			return q.InsertAudit(ctx, sqlcdb.InsertAuditParams{WorkspaceID: &x.workspace, Action: "ai_reservation.expired", TargetType: &resource, TargetID: &target, Details: []byte("{}")})
		})
		switch {
		case err == nil:
			settled++
		case !errors.Is(err, ErrNotFound): // settled meanwhile
			errs = append(errs, err)
		}
	}
	return settled, errors.Join(errs...)
}

type staleReservationArgs struct{}

func (staleReservationArgs) Kind() string { return "schoty_ai_stale_reservations" }

type staleReservationWorker struct {
	river.WorkerDefaults[staleReservationArgs]
	s *Service
}

func (w *staleReservationWorker) Work(ctx context.Context, _ *river.Job[staleReservationArgs]) error {
	_, err := w.s.SettleStaleReservations(ctx)
	return err
}

// RegisterAIReconciliation adds a 5-minute tick that settles abandoned reservations.
func (s *Service) RegisterAIReconciliation(cfg *river.Config) {
	river.AddWorker(cfg.Workers, &staleReservationWorker{s: s})
	cfg.Queues["ai_reconcile"] = river.QueueConfig{MaxWorkers: 1}
	cfg.PeriodicJobs = append(cfg.PeriodicJobs, river.NewPeriodicJob(river.PeriodicInterval(5*time.Minute), func() (river.JobArgs, *river.InsertOpts) {
		return staleReservationArgs{}, &river.InsertOpts{Queue: "ai_reconcile", MaxAttempts: 1, UniqueOpts: river.UniqueOpts{ByState: []rivertype.JobState{
			rivertype.JobStateAvailable, rivertype.JobStatePending, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled}}}
	}, &river.PeriodicJobOpts{RunOnStart: true}))
}

func ptr[T any](v T) *T { return &v }

func assistErrorCode(err error) string {
	switch {
	case errors.Is(err, ai.ErrAuth):
		return "provider_auth"
	case errors.Is(err, ai.ErrRateLimited):
		return "provider_rate_limited"
	case errors.Is(err, ai.ErrUnavailable):
		return "provider_unavailable"
	case errors.Is(err, ai.ErrInvalidResponse):
		return "provider_invalid_response"
	}
	return "provider_request_refused"
}

// assistData reads the chosen fields of an issue the actor can read; references the
// reader cannot see are hidden as in every other read.
func (m issueMutation) assistData(ctx context.Context, issue sqlcdb.Issue, project Project, fields []string) (ai.IssueData, error) {
	var d ai.IssueData
	for _, f := range fields {
		switch f {
		case ai.FieldTitle:
			d.Title = issue.Title
		case ai.FieldStatus:
			d.Status = issue.Status
			if def, err := m.boundWorkflow(ctx, project.ID, issue.TypeKey, true); err == nil {
				for _, st := range def.Statuses {
					if st.Id == issue.Status {
						d.Status = st.Name
					}
				}
			}
		case ai.FieldDescription:
			doc, err := m.readDocument(ctx, issue, issue.Description)
			if err != nil {
				return d, err
			}
			d.Description = richtext.Markdown(doc)
		case ai.FieldLabels:
			rows, err := m.q.tx.Query(ctx, `SELECT l.name FROM issue_labels il JOIN labels l ON (l.workspace_id, l.id) = (il.workspace_id, il.label_id)
				WHERE il.workspace_id = $1 AND il.issue_id = $2 ORDER BY 1`, m.workspace, issue.ID)
			if err != nil {
				return d, err
			}
			if d.Labels, err = pgx.CollectRows(rows, pgx.RowTo[string]); err != nil {
				return d, err
			}
		case ai.FieldComments:
			rows, err := m.q.tx.Query(ctx, `SELECT body FROM (SELECT id, body FROM issue_comments WHERE workspace_id = $1 AND issue_id = $2 AND deleted_at IS NULL
				ORDER BY id DESC LIMIT $3) c ORDER BY id`, m.workspace, issue.ID, AssistComments)
			if err != nil {
				return d, err
			}
			bodies, err := pgx.CollectRows(rows, pgx.RowTo[[]byte])
			if err != nil {
				return d, err
			}
			for _, b := range bodies {
				doc, err := m.readDocument(ctx, issue, b)
				if err != nil {
					return d, err
				}
				d.Comments = append(d.Comments, richtext.Markdown(doc))
			}
		}
	}
	return d, nil
}

func (s *Service) inWorkspaceTx(ctx context.Context, workspace uuid.UUID, fn func(*tenantTx) error) error {
	return db.InWorkspaceTx(ctx, s.pool, workspace, func(tx pgx.Tx) error { return fn(s.tenantTx(tx)) })
}
