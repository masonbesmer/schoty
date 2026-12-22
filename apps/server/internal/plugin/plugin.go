// Package plugin holds what plugin installs and their webhook deliveries need without
// the database: manifest and configuration validation, issue-link URLs, webhook payloads
// and signatures, the delivery job's arguments and the SSRF-guarded client (V6-2, ADR 0053).
// Plugins are external services: nothing here loads or runs plugin code.
package plugin

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"schoty/internal/git"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"golang.org/x/net/idna"
)

// Token scopes a manifest may request (ADR 0044).
var Scopes = []string{"issues:read", "issues:write", "agent", "mcp"}

// Webhook event types.
const (
	EventIssueCreated      = "issue.created"
	EventIssueUpdated      = "issue.updated"
	EventIssueTransitioned = "issue.transitioned"
	EventIssueDeleted      = "issue.deleted"
	EventCommentCreated    = "comment.created"
	EventPing              = "plugin.ping"
)

var Events = []string{EventIssueCreated, EventIssueUpdated, EventIssueTransitioned, EventIssueDeleted, EventCommentCreated, EventPing}

// WebhookEvent maps an outbox event type to the webhook event it delivers, or "".
// Trashing is the deletion users can do, so issue.trashed is delivered as issue.deleted.
func WebhookEvent(outboxType string) string {
	switch outboxType {
	case "issue.created", "issue.updated", "issue.transitioned", "comment.created":
		return outboxType
	case "issue.trashed":
		return EventIssueDeleted
	}
	return ""
}

// Limits.
const (
	MaxManifestBytes     = 64 << 10
	MaxConfigSchemaBytes = 16 << 10
	MaxConfigProperties  = 50
	MaxLinks             = 5
	MaxEnumValues        = 50
	MaxStringLength      = 10000
	defaultStringLength  = 1000
)

type Manifest struct {
	ManifestVersion int          `json:"manifestVersion"`
	ID              string       `json:"id"`
	Name            string       `json:"name"`
	Publisher       string       `json:"publisher"`
	Version         string       `json:"version"`
	Description     string       `json:"description"`
	APIVersion      int          `json:"apiVersion"`
	Endpoint        string       `json:"endpoint"`
	Scopes          []string     `json:"scopes"`
	Events          []string     `json:"events"`
	ConfigSchema    ConfigSchema `json:"configSchema"`
	Links           []Link       `json:"links"`
}

type ConfigSchema struct {
	Type       string                    `json:"type"`
	Properties map[string]ConfigProperty `json:"properties"`
	Required   []string                  `json:"required,omitempty"`
}

type ConfigProperty struct {
	Type        string   `json:"type"`
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Enum        []string `json:"enum,omitempty"`
	MinLength   *int     `json:"minLength,omitempty"`
	MaxLength   *int     `json:"maxLength,omitempty"`
	Minimum     *float64 `json:"minimum,omitempty"`
	Maximum     *float64 `json:"maximum,omitempty"`
}

type Link struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

// FieldError names the first invalid member (a JSON path such as "links[1].url").
type FieldError struct{ Field, Code string }

func (e *FieldError) Error() string { return "plugin: invalid " + e.Field + " (" + e.Code + ")" }

// clip bounds a path made of the manifest's own names, which a refusal sends back.
func clip(path string) string {
	if r := []rune(path); len(r) > 200 {
		return string(r[:200]) + "…"
	}
	return path
}

func invalid(field, code string) error { return &FieldError{Field: field, Code: code} }

var (
	idPattern       = regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}(\.[a-z0-9][a-z0-9-]{0,62})+$`)
	versionPattern  = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$`)
	propertyPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)
)

// ParseManifest strictly decodes and validates a manifest (unknown members are refused)
// and returns it with its normalized JSON.
func ParseManifest(raw []byte) (Manifest, []byte, error) {
	var m Manifest
	if len(raw) > MaxManifestBytes {
		return m, nil, invalid("manifest", "too_large")
	}
	var members any
	if json.Unmarshal(raw, &members) == nil {
		if unknown := unknownMember(members, reflect.TypeFor[Manifest](), ""); unknown != "" {
			return m, nil, invalid(clip(unknown), "unknown_field")
		}
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		var typed *json.UnmarshalTypeError
		if errors.As(err, &typed) && typed.Field != "" {
			return m, nil, invalid(typed.Field, "wrong_type")
		}
		return m, nil, invalid("manifest", "invalid")
	}
	if dec.More() {
		return m, nil, invalid("manifest", "invalid")
	}
	if m.Events == nil {
		m.Events = []string{}
	}
	if m.Links == nil {
		m.Links = []Link{}
	}
	if m.ConfigSchema.Properties == nil {
		m.ConfigSchema.Properties = map[string]ConfigProperty{}
	}
	if err := m.validate(); err != nil {
		return m, nil, err
	}
	normal, err := json.Marshal(m)
	return m, normal, err
}

// unknownMember returns the path of the first member of v that t does not have, or "". Names count in their exact
// letter case; encoding/json would also accept others.
func unknownMember(v any, t reflect.Type, path string) string {
	switch t.Kind() {
	case reflect.Slice:
		items, _ := v.([]any)
		for i, item := range items {
			if unknown := unknownMember(item, t.Elem(), path+"["+strconv.Itoa(i)+"]"); unknown != "" {
				return unknown
			}
		}
	case reflect.Map, reflect.Struct:
		members, _ := v.(map[string]any)
		for _, name := range slices.Sorted(maps.Keys(members)) {
			at := strings.TrimPrefix(path+"."+name, ".")
			inner := t
			if t.Kind() == reflect.Map {
				inner = t.Elem()
			} else if f, ok := fieldByTag(t, name); ok {
				inner = f.Type
			} else {
				return at
			}
			if unknown := unknownMember(members[name], inner, at); unknown != "" {
				return unknown
			}
		}
	case reflect.Pointer:
		return unknownMember(v, t.Elem(), path)
	}
	return ""
}

func fieldByTag(t reflect.Type, name string) (reflect.StructField, bool) {
	for f := range t.Fields() {
		if tag, _, _ := strings.Cut(f.Tag.Get("json"), ","); tag == name {
			return f, true
		}
	}
	return reflect.StructField{}, false
}

// endsInNumber reports whether a URL parser following the WHATWG URL standard would read
// host as an IPv4 address (last label decimal or 0x hex); such hosts are refused unless
// they are a plain dotted-decimal address.
func endsInNumber(host string) bool {
	labels := strings.Split(strings.TrimSuffix(host, "."), ".")
	last := strings.ToLower(labels[len(labels)-1])
	if hex, ok := strings.CutPrefix(last, "0x"); ok {
		last = strings.Trim(hex, "0123456789abcdef")
		return last == ""
	}
	return last != "" && strings.Trim(last, "0123456789") == ""
}

func text(s string, min, max int) bool {
	n := utf8.RuneCountInString(s)
	return n >= min && n <= max && utf8.ValidString(s) && !strings.ContainsRune(s, 0)
}

// display is text shown to reviewers and users: no control or format characters
// (Cc, Cf: line breaks, zero-width and bidi controls), which could disguise it.
func display(s string, min, max int) bool {
	return text(s, min, max) && !strings.ContainsFunc(s, func(r rune) bool { return unicode.In(r, unicode.Cc, unicode.Cf) })
}

// origin splits an https URL (or link template) into its authority, with the host in
// IDNA ASCII form, and the rest. The authority may hold no placeholder or credentials.
func origin(raw string) (authority, rest string, ok bool) {
	after, found := strings.CutPrefix(raw, "https://")
	i := strings.IndexAny(after, "/?#")
	if i < 0 {
		i = len(after)
	}
	authority, rest = after[:i], after[i:]
	if !found || authority == "" || strings.ContainsAny(authority, "{}@") {
		return "", "", false
	}
	u, err := url.Parse("https://" + authority)
	if err != nil || u.Hostname() == "" {
		return "", "", false
	}
	host := u.Hostname()
	if a, err := netip.ParseAddr(host); err == nil {
		if a.Is6() {
			host = "[" + host + "]"
		}
	} else if host, err = idna.Lookup.ToASCII(host); err != nil || endsInNumber(host) {
		return "", "", false
	}
	if port := u.Port(); port != "" {
		host += ":" + port
	}
	return host, rest, true
}

func subset(values, allowed []string) bool {
	seen := map[string]bool{}
	for _, v := range values {
		if seen[v] || !slices.Contains(allowed, v) {
			return false
		}
		seen[v] = true
	}
	return true
}

// Endpoint parses an endpoint URL: https, a host, no credentials, query or fragment.
func Endpoint(raw string) (*url.URL, error) {
	u, err := httpsURL(raw)
	if err != nil || u.RawQuery != "" {
		return nil, invalid("endpoint", "https_url_required")
	}
	return u, nil
}

func httpsURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2000 || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.Opaque != "" {
		return nil, invalid("url", "https_url_required")
	}
	return u, nil
}

func (m *Manifest) validate() error {
	switch {
	case m.ManifestVersion != 1:
		return invalid("manifestVersion", "unsupported")
	case len(m.ID) > 200 || !idPattern.MatchString(m.ID):
		return invalid("id", "reverse_dns_required")
	case !display(m.Name, 1, 100):
		return invalid("name", "invalid")
	case !display(m.Publisher, 1, 100):
		return invalid("publisher", "invalid")
	case len(m.Version) > 40 || !versionPattern.MatchString(m.Version):
		return invalid("version", "invalid")
	case utf8.RuneCountInString(m.Description) > 1000:
		return invalid("description", "too_long")
	case !display(m.Description, 0, 1000):
		return invalid("description", "invalid")
	case m.APIVersion != 2:
		return invalid("apiVersion", "unsupported")
	case len(m.Scopes) == 0 || !subset(m.Scopes, Scopes):
		return invalid("scopes", "unknown_or_duplicate")
	case !subset(m.Events, Events):
		return invalid("events", "unknown_or_duplicate")
	}
	// Hosts are compared and shown in IDNA ASCII form, so look-alike names cannot pass.
	authority, rest, ok := origin(m.Endpoint)
	if !ok || strings.ContainsAny(rest, "?#") {
		return invalid("endpoint", "https_url_required")
	}
	m.Endpoint = "https://" + authority + rest
	if _, err := Endpoint(m.Endpoint); err != nil {
		return err
	}
	if err := m.ConfigSchema.validate(); err != nil {
		return err
	}
	if len(m.Links) > MaxLinks {
		return invalid("links", "too_many")
	}
	for i, l := range m.Links {
		field := "links[" + strconv.Itoa(i) + "]"
		if !display(l.Label, 1, 60) {
			return invalid(field+".label", "invalid")
		}
		// Placeholders only in the path and query: the template's own origin must be the
		// endpoint's.
		linkAuthority, linkRest, ok := origin(l.URL)
		filled := strings.NewReplacer("{workspace}", "workspace", "{project}", "project", "{issue}", "issue").Replace(linkRest)
		if _, err := httpsURL("https://" + linkAuthority + filled); !ok || err != nil || strings.ContainsAny(filled, "{}#") {
			return invalid(field+".url", "https_url_required")
		}
		if linkAuthority != authority {
			return invalid(field+".url", "other_origin")
		}
		m.Links[i].URL = "https://" + linkAuthority + linkRest
	}
	return nil
}

func (c ConfigSchema) validate() error {
	raw, _ := json.Marshal(c)
	switch {
	case len(raw) > MaxConfigSchemaBytes:
		return invalid("configSchema", "too_large")
	case c.Type != "object":
		return invalid("configSchema.type", "object_required")
	case len(c.Properties) > MaxConfigProperties:
		return invalid("configSchema.properties", "too_many")
	}
	for name, p := range c.Properties {
		field := "configSchema.properties." + name
		if !propertyPattern.MatchString(name) {
			return invalid(field, "invalid_name")
		}
		if !display(p.Title, 1, 100) || !display(p.Description, 0, 500) {
			return invalid(field+".title", "invalid")
		}
		stringOnly := p.Enum != nil || p.MinLength != nil || p.MaxLength != nil
		numberOnly := p.Minimum != nil || p.Maximum != nil
		switch {
		case p.Type != "string" && p.Type != "number" && p.Type != "boolean":
			return invalid(field+".type", "unsupported")
		case stringOnly && p.Type != "string", numberOnly && p.Type != "number":
			return invalid(field, "keyword_not_allowed")
		case p.Enum != nil && (len(p.Enum) == 0 || len(p.Enum) > MaxEnumValues || slices.ContainsFunc(p.Enum, func(v string) bool { return !display(v, 1, 100) }) ||
			len(slices.Compact(slices.Sorted(slices.Values(p.Enum)))) != len(p.Enum)):
			return invalid(field+".enum", "invalid")
		case p.MinLength != nil && (*p.MinLength < 0 || *p.MinLength > MaxStringLength),
			p.MaxLength != nil && (*p.MaxLength < 0 || *p.MaxLength > MaxStringLength),
			p.MinLength != nil && p.MaxLength != nil && *p.MinLength > *p.MaxLength:
			return invalid(field, "invalid_length")
		case p.Minimum != nil && p.Maximum != nil && *p.Minimum > *p.Maximum:
			return invalid(field, "invalid_range")
		}
	}
	if !subset(c.Required, slices.Collect(maps.Keys(c.Properties))) {
		return invalid("configSchema.required", "unknown_or_duplicate")
	}
	return nil
}

// ValidateConfig checks values against the schema: known keys only, required present,
// types, enum membership and limits.
func ValidateConfig(c ConfigSchema, values map[string]any) error {
	for _, name := range c.Required {
		if _, ok := values[name]; !ok {
			return invalid("config."+name, "required")
		}
	}
	for name, v := range values {
		field := "config." + name
		p, ok := c.Properties[name]
		if !ok {
			return invalid(field, "unknown")
		}
		switch p.Type {
		case "string":
			s, ok := v.(string)
			maxLen := defaultStringLength
			if p.MaxLength != nil {
				maxLen = *p.MaxLength
			}
			minLen := 0
			if p.MinLength != nil {
				minLen = *p.MinLength
			}
			if !ok || !text(s, minLen, maxLen) || p.Enum != nil && !slices.Contains(p.Enum, s) {
				return invalid(field, "invalid")
			}
		case "number":
			n, ok := v.(float64)
			if !ok || math.IsNaN(n) || math.IsInf(n, 0) || p.Minimum != nil && n < *p.Minimum || p.Maximum != nil && n > *p.Maximum {
				return invalid(field, "invalid")
			}
		case "boolean":
			if _, ok := v.(bool); !ok {
				return invalid(field, "invalid")
			}
		}
	}
	return nil
}

// LinkURL fills a link template with ids only.
func LinkURL(template string, workspace, project, issue uuid.UUID) string {
	return strings.NewReplacer("{workspace}", workspace.String(), "{project}", project.String(), "{issue}", issue.String()).Replace(template)
}

// PrivateHostRefused reports whether an endpoint's host is an IP literal outside public
// address space that is not in the allowlist. Names are checked when connecting.
func PrivateHostRefused(endpoint string, privateHosts []string) bool {
	u, err := url.Parse(endpoint)
	if err != nil {
		return true
	}
	host := strings.ToLower(u.Hostname())
	if slices.Contains(privateHosts, host) {
		return false
	}
	if a, err := netip.ParseAddr(host); err == nil {
		return !git.PublicAddr(a)
	}
	return host == "localhost" || strings.HasSuffix(host, ".localhost")
}

// NewSecret returns a webhook secret: "schoty_whs_" and 32 random bytes, base64url.
func NewSecret() string {
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	return "schoty_whs_" + base64.RawURLEncoding.EncodeToString(raw)
}

// Signature is the Schoty-Webhook-Signature value:
// "v1=" + base64(HMAC-SHA256(secret, id + "." + timestamp + "." + body)).
func Signature(secret, id, timestamp string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(id + "." + timestamp + "."))
	mac.Write(body)
	return "v1=" + base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

// Payload is a webhook body: ids only.
type Payload struct {
	ID         uuid.UUID  `json:"id"`
	Type       string     `json:"type"`
	OccurredAt time.Time  `json:"occurredAt"`
	Workspace  uuid.UUID  `json:"workspace"`
	Project    *uuid.UUID `json:"project"`
	Issue      *uuid.UUID `json:"issue"`
	Comment    *uuid.UUID `json:"comment"`
}

// DeliveryArgs is one webhook delivery job: a plugin_deliveries row.
type DeliveryArgs struct {
	Workspace uuid.UUID `json:"workspace"`
	Delivery  uuid.UUID `json:"delivery"`
}

const (
	Queue       = "plugins"
	MaxAttempts = 8
)

func (DeliveryArgs) Kind() string { return "schoty_plugin_webhook" }
func (DeliveryArgs) InsertOpts() river.InsertOpts {
	return river.InsertOpts{Queue: Queue, MaxAttempts: MaxAttempts}
}

// HTTPClient sends webhooks: https only through the Git SSRF policy (public addresses at
// connect time unless the host is in privateHosts), no redirects followed, TLS always
// verified (roots nil means system trust). Connecting, the TLS handshake and waiting for
// the response headers take at most 5 s each, the whole request 10 s.
func HTTPClient(privateHosts []string, roots *x509.CertPool) *http.Client {
	c := git.HTTPClient(privateHosts, roots)
	c.Timeout = 10 * time.Second
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	t := c.Transport.(*http.Transport)
	dial := t.DialContext
	t.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return dial(ctx, network, addr)
	}
	t.TLSHandshakeTimeout, t.ResponseHeaderTimeout = 5*time.Second, 5*time.Second
	return c
}

// Refused reports whether err is the SSRF policy refusing the endpoint's address.
func Refused(err error) bool { return errors.Is(err, git.ErrNonPublic) }

// NoAnswer says why a request got no answer, as a code a delivery keeps: the error's own text can hold addresses of the
// server's network.
func NoAnswer(err error) string {
	var dns *net.DNSError
	var network net.Error
	var authority x509.UnknownAuthorityError
	var certificate x509.CertificateInvalidError
	var hostname x509.HostnameError
	var verification *tls.CertificateVerificationError
	switch {
	case errors.As(err, &dns) && !dns.IsTimeout:
		return "host_not_found"
	case errors.As(err, &authority), errors.As(err, &certificate), errors.As(err, &hostname), errors.As(err, &verification):
		return "tls"
	case errors.As(err, &network) && network.Timeout():
		return "timeout"
	}
	return "unreachable"
}

// EndpointWarning looks up an endpoint's host as a delivery would, and says what would stop one: "private_address" when
// every address is one the policy refuses, "host_not_found" when there is none, "" otherwise. It only informs a reviewer;
// the address is checked again when connecting, which is what enforces the policy.
func EndpointWarning(ctx context.Context, lookup func(context.Context, string) ([]netip.Addr, error), endpoint string, privateHosts []string) string {
	u, err := url.Parse(endpoint)
	if err != nil || slices.Contains(privateHosts, strings.ToLower(u.Hostname())) {
		return ""
	}
	if _, err := netip.ParseAddr(u.Hostname()); err == nil {
		return "" // PrivateHostRefused has checked it
	}
	addresses, err := lookup(ctx, u.Hostname())
	var dns *net.DNSError
	switch {
	case errors.As(err, &dns) && dns.IsNotFound, err == nil && len(addresses) == 0:
		return "host_not_found"
	case err != nil || slices.ContainsFunc(addresses, func(a netip.Addr) bool { return git.PublicAddr(a.Unmap()) }):
		return ""
	}
	return "private_address"
}
