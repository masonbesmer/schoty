// Package mail sends notification email over SMTP (V2-5, ADR 0037). Connections use
// implicit TLS (smtps://) or STARTTLS (smtp://); plain SMTP is accepted only for a
// loopback relay. Certificates are always verified.
package mail

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"net/url"
	"strings"
	"time"
)

var (
	ErrConfig    = errors.New("mail: invalid SMTP configuration")
	ErrRecipient = errors.New("mail: invalid recipient")
	// ErrRejected is a permanent (5xx) refusal; retrying will not help.
	ErrRejected = errors.New("mail: rejected by server")
)

type Sender struct {
	host, port, user, password string
	implicitTLS, loopback      bool
	from                       mail.Address
	// Roots overrides the system certificate roots (tests, private CAs).
	Roots *x509.CertPool
}

// New parses smtp[s]://[user@]host[:port]. The password comes from a secret file.
func New(raw, password, from string) (*Sender, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.Fragment != "" {
		return nil, ErrConfig
	}
	if _, set := u.User.Password(); set {
		return nil, ErrConfig // passwords only via the secret file
	}
	s := &Sender{host: u.Hostname(), port: u.Port(), password: password}
	if u.User != nil {
		s.user = u.User.Username()
	}
	switch u.Scheme {
	case "smtps":
		s.implicitTLS = true
		if s.port == "" {
			s.port = "465"
		}
	case "smtp":
		if s.port == "" {
			s.port = "587"
		}
	default:
		return nil, ErrConfig
	}
	ip := net.ParseIP(s.host)
	s.loopback = s.host == "localhost" || ip != nil && ip.IsLoopback()
	addr, err := mail.ParseAddress(from)
	if err != nil || strings.ContainsAny(from, "\r\n") {
		return nil, ErrConfig
	}
	s.from = *addr
	return s, nil
}

func (s *Sender) tlsConfig() *tls.Config {
	return &tls.Config{ServerName: s.host, MinVersion: tls.VersionTLS12, RootCAs: s.Roots}
}

// clean keeps header text on one line.
func clean(v string) string {
	return strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' || r < 0x20 && r != '\t' {
			return ' '
		}
		return r
	}, v)
}

// Send delivers one plain-text message. A 5xx answer is reported as ErrRejected.
func (s *Sender) Send(ctx context.Context, to mail.Address, subject, body string) error {
	if strings.ContainsAny(to.Address, "\r\n<>") {
		return ErrRecipient
	}
	if _, err := mail.ParseAddress(to.Address); err != nil {
		return ErrRecipient
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	addr := net.JoinHostPort(s.host, s.port)
	var conn net.Conn
	var err error
	if s.implicitTLS {
		conn, err = (&tls.Dialer{Config: s.tlsConfig()}).DialContext(ctx, "tcp", addr)
	} else {
		conn, err = (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return err
	}
	defer conn.Close()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	c, err := smtp.NewClient(conn, s.host)
	if err != nil {
		return err
	}
	defer c.Close()
	if !s.implicitTLS {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(s.tlsConfig()); err != nil {
				return err
			}
		} else if !s.loopback {
			return errors.New("mail: server does not offer STARTTLS")
		}
	}
	if s.user != "" {
		if err := c.Auth(smtp.PlainAuth("", s.user, s.password, s.host)); err != nil {
			return classify(err)
		}
	}
	if err := c.Mail(s.from.Address); err != nil {
		return classify(err)
	}
	if err := c.Rcpt(to.Address); err != nil {
		return classify(err)
	}
	w, err := c.Data()
	if err != nil {
		return classify(err)
	}
	if _, err := w.Write(message(s.from, to, subject, body)); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return classify(err)
	}
	return c.Quit()
}

func classify(err error) error {
	var reply *textproto.Error
	if errors.As(err, &reply) && reply.Code >= 500 {
		return fmt.Errorf("%w: %v", ErrRejected, err)
	}
	return err
}

func message(from, to mail.Address, subject, body string) []byte {
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	domain := from.Address[strings.LastIndexByte(from.Address, '@')+1:]
	var b strings.Builder
	header := func(k, v string) { b.WriteString(k + ": " + v + "\r\n") }
	header("From", from.String())
	header("To", (&mail.Address{Address: to.Address, Name: clean(to.Name)}).String())
	header("Subject", mime.QEncoding.Encode("utf-8", clean(subject)))
	header("Date", time.Now().UTC().Format(time.RFC1123Z))
	header("Message-ID", "<"+hex.EncodeToString(id)+"@"+domain+">")
	header("Auto-Submitted", "auto-generated")
	header("MIME-Version", "1.0")
	header("Content-Type", "text/plain; charset=utf-8")
	// 8bit keeps links intact; callers keep lines short (issue titles are at most 500 characters).
	header("Content-Transfer-Encoding", "8bit")
	b.WriteString("\r\n")
	b.WriteString(strings.ReplaceAll(strings.ReplaceAll(body, "\r", ""), "\n", "\r\n"))
	return []byte(b.String())
}
