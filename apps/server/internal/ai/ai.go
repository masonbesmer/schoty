// Package ai calls model providers for short generation tasks (V4-2, ADR 0045): OpenAI
// chat completions (openai, openai_compatible, ollama), Anthropic messages and Gemini
// generateContent. Requests go through the SSRF-guarded client; responses are bounded;
// errors never carry keys, prompts or response bodies.
package ai

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"schoty/internal/git"
)

// Provider kinds.
const (
	KindOpenAI           = "openai"
	KindAnthropic        = "anthropic"
	KindGemini           = "gemini"
	KindOllama           = "ollama"
	KindOpenAICompatible = "openai_compatible"
)

// Kinds lists every provider kind.
var Kinds = []string{KindOpenAI, KindAnthropic, KindGemini, KindOllama, KindOpenAICompatible}

var (
	ErrAuth            = errors.New("ai: the provider rejected the credential")
	ErrRateLimited     = errors.New("ai: the provider is rate limiting requests")
	ErrUnavailable     = errors.New("ai: the provider is unavailable")
	ErrInvalidResponse = errors.New("ai: the provider returned an invalid response")
	ErrRequest         = errors.New("ai: the provider refused the request")
	ErrBadBaseURL      = errors.New("ai: base URL must be https (http only for an allowed private host) without credentials, query or fragment")
)

// MaxResponseBytes bounds a provider response body.
const MaxResponseBytes = 1 << 20

// Timeout bounds one provider call.
const Timeout = 60 * time.Second

// Request is one single-turn completion.
type Request struct {
	System, Prompt string
	MaxTokens      int
}

// Usage is the provider-reported token count; Known is false when it reported none.
type Usage struct {
	InputTokens, OutputTokens int64
	Known                     bool
}

type Response struct {
	Text  string
	Usage Usage
}

// Provider is one configured model endpoint.
type Provider interface {
	Complete(ctx context.Context, r Request) (Response, error)
}

// ParseBaseURL accepts https URLs, or http when the host is in privateHosts
// (SCHOTY_AI_PRIVATE_HOSTS), without credentials, query or fragment.
func ParseBaseURL(raw string, privateHosts []string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" {
		return nil, ErrBadBaseURL
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !slices.ContainsFunc(privateHosts, func(h string) bool { return strings.EqualFold(strings.TrimSpace(h), u.Hostname()) }) {
			return nil, ErrBadBaseURL
		}
	default:
		return nil, ErrBadBaseURL
	}
	return u, nil
}

// HTTPClient is the SSRF-guarded client of internal/git: non-public addresses only for
// privateHosts, roots from SCHOTY_GIT_CA_FILE, TLS always verified. It follows no
// redirects (a POST must not be replayed elsewhere) and gives up after Timeout.
func HTTPClient(privateHosts []string, roots *x509.CertPool) *http.Client {
	c := git.HTTPClient(privateHosts, roots)
	c.Timeout = Timeout
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return errors.New("ai: redirect refused") }
	return c
}

// New returns the adapter for kind. apiKey may be empty for ollama and openai_compatible.
func New(kind string, base *url.URL, model, apiKey string, client *http.Client) (Provider, error) {
	c := caller{base: base, model: model, key: apiKey, http: client}
	switch kind {
	case KindOpenAI:
		return openAI{c, "max_completion_tokens"}, nil // OpenAI's reasoning models refuse max_tokens
	case KindOllama, KindOpenAICompatible:
		return openAI{c, "max_tokens"}, nil
	case KindAnthropic:
		return anthropic{c}, nil
	case KindGemini:
		return gemini{c}, nil
	}
	return nil, fmt.Errorf("ai: unknown provider kind %q", kind)
}

type caller struct {
	base       *url.URL
	model, key string
	http       *http.Client
}

// post sends body as JSON to path under the base URL and decodes a 2xx response into out.
func (c caller) post(ctx context.Context, path string, headers map[string]string, body, out any) error {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base.String()+path, bytes.NewReader(raw))
	if err != nil {
		return ErrRequest
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := c.http.Do(req)
	if err != nil {
		// The URL error would repeat the request URL; report only the class.
		var netErr net.Error
		switch {
		case errors.Is(err, git.ErrNonPublic):
			return fmt.Errorf("%w: host resolves to a non-public address", ErrUnavailable)
		case errors.As(err, &netErr) && netErr.Timeout(), errors.Is(err, context.DeadlineExceeded):
			return fmt.Errorf("%w: timed out", ErrUnavailable)
		}
		return fmt.Errorf("%w: connection failed", ErrUnavailable)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, MaxResponseBytes+1))
	if err != nil {
		return fmt.Errorf("%w: reading the response failed", ErrUnavailable)
	}
	switch {
	case res.StatusCode == 401 || res.StatusCode == 403:
		return ErrAuth
	case res.StatusCode == 429:
		return ErrRateLimited
	case res.StatusCode >= 500:
		return fmt.Errorf("%w: status %d", ErrUnavailable, res.StatusCode)
	case res.StatusCode < 200 || res.StatusCode > 299:
		return fmt.Errorf("%w: status %d", ErrRequest, res.StatusCode)
	}
	if len(data) > MaxResponseBytes {
		return fmt.Errorf("%w: response exceeds %d bytes", ErrInvalidResponse, MaxResponseBytes)
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("%w: not JSON", ErrInvalidResponse)
	}
	return nil
}

func usage(in, out *int64) Usage {
	if in == nil || out == nil || *in < 0 || *out < 0 || *in > 1e9 || *out > 1e9 {
		return Usage{}
	}
	return Usage{InputTokens: *in, OutputTokens: *out, Known: true}
}

func text(s string) (Response, error) {
	if strings.TrimSpace(s) == "" {
		return Response{}, fmt.Errorf("%w: no text", ErrInvalidResponse)
	}
	return Response{Text: s}, nil
}

// openAI speaks chat completions: POST {base}/v1/chat/completions.
type openAI struct {
	caller
	maxTokensField string
}

func (p openAI) Complete(ctx context.Context, r Request) (Response, error) {
	headers := map[string]string{}
	if p.key != "" {
		headers["Authorization"] = "Bearer " + p.key
	}
	body := map[string]any{"model": p.model, p.maxTokensField: r.MaxTokens, "stream": false, "messages": []map[string]string{
		{"role": "system", "content": r.System}, {"role": "user", "content": r.Prompt}}}
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		// completion_tokens already includes completion_tokens_details.reasoning_tokens.
		Usage *struct {
			PromptTokens     *int64 `json:"prompt_tokens"`
			CompletionTokens *int64 `json:"completion_tokens"`
		} `json:"usage"`
	}
	if err := p.post(ctx, "/v1/chat/completions", headers, body, &out); err != nil {
		return Response{}, err
	}
	if len(out.Choices) == 0 {
		return Response{}, fmt.Errorf("%w: no choices", ErrInvalidResponse)
	}
	res, err := text(out.Choices[0].Message.Content)
	if out.Usage != nil {
		res.Usage = usage(out.Usage.PromptTokens, out.Usage.CompletionTokens)
	}
	return res, err
}

// anthropic speaks messages: POST {base}/v1/messages.
type anthropic struct{ caller }

func (p anthropic) Complete(ctx context.Context, r Request) (Response, error) {
	headers := map[string]string{"x-api-key": p.key, "anthropic-version": "2023-06-01"}
	body := map[string]any{"model": p.model, "max_tokens": r.MaxTokens, "system": r.System,
		"messages": []map[string]string{{"role": "user", "content": r.Prompt}}}
	var out struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		// input_tokens excludes prompt cache writes and reads, which are billed too.
		Usage *struct {
			InputTokens              *int64 `json:"input_tokens"`
			OutputTokens             *int64 `json:"output_tokens"`
			CacheCreationInputTokens int64  `json:"cache_creation_input_tokens"`
			CacheReadInputTokens     int64  `json:"cache_read_input_tokens"`
		} `json:"usage"`
	}
	if err := p.post(ctx, "/v1/messages", headers, body, &out); err != nil {
		return Response{}, err
	}
	var b strings.Builder
	for _, c := range out.Content {
		if c.Type == "text" {
			b.WriteString(c.Text)
		}
	}
	res, err := text(b.String())
	if out.Usage != nil {
		u := out.Usage
		res.Usage = usage(plus(u.InputTokens, u.CacheCreationInputTokens+u.CacheReadInputTokens), u.OutputTokens)
	}
	return res, err
}

// plus adds n to a reported count, keeping unknown unknown.
func plus(v *int64, n int64) *int64 {
	if v == nil || n < 0 || n > 1e9 {
		return v
	}
	sum := *v + n
	return &sum
}

// gemini speaks generateContent: POST {base}/v1beta/models/{model}:generateContent.
type gemini struct{ caller }

func (p gemini) Complete(ctx context.Context, r Request) (Response, error) {
	headers := map[string]string{"x-goog-api-key": p.key}
	body := map[string]any{
		"systemInstruction": map[string]any{"parts": []map[string]string{{"text": r.System}}},
		"contents":          []map[string]any{{"role": "user", "parts": []map[string]string{{"text": r.Prompt}}}},
		"generationConfig":  map[string]any{"maxOutputTokens": r.MaxTokens},
	}
	var out struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					Text string `json:"text"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
		// Thinking tokens are reported apart from candidates and billed as output.
		UsageMetadata *struct {
			PromptTokenCount     *int64 `json:"promptTokenCount"`
			CandidatesTokenCount *int64 `json:"candidatesTokenCount"`
			ThoughtsTokenCount   int64  `json:"thoughtsTokenCount"`
		} `json:"usageMetadata"`
	}
	if err := p.post(ctx, "/v1beta/models/"+url.PathEscape(p.model)+":generateContent", headers, body, &out); err != nil {
		return Response{}, err
	}
	if len(out.Candidates) == 0 {
		return Response{}, fmt.Errorf("%w: no candidates", ErrInvalidResponse)
	}
	var b strings.Builder
	for _, part := range out.Candidates[0].Content.Parts {
		b.WriteString(part.Text)
	}
	res, err := text(b.String())
	if out.UsageMetadata != nil {
		u := out.UsageMetadata
		res.Usage = usage(u.PromptTokenCount, plus(u.CandidatesTokenCount, u.ThoughtsTokenCount))
	}
	return res, err
}

// Cost returns the cost in minor units of the given tokens at prices per million
// tokens, rounded up; ok is false when usage is unknown.
func Cost(u Usage, inputPrice, outputPrice int64) (minor int64, ok bool) {
	if !u.Known {
		return 0, false
	}
	return CostOf(u.InputTokens, u.OutputTokens, inputPrice, outputPrice), true
}

// CostOf is ceil((in×inputPrice + out×outputPrice) / 1e6). Tokens are at most 1e9 and
// prices at most 1e9, so the products fit in int64 only per term; each term is split.
func CostOf(in, out, inputPrice, outputPrice int64) int64 {
	const m = 1_000_000
	whole := (in/m)*inputPrice + (out/m)*outputPrice
	rest := (in%m)*inputPrice + (out%m)*outputPrice // < 2e15
	return whole + rest/m + min(rest%m, 1)
}
