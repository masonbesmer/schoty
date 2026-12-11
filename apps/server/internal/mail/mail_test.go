package mail_test

import (
	"errors"
	stdmail "net/mail"
	"strings"
	"testing"

	"schoty/internal/mail"
	"schoty/internal/mail/mailtest"
)

func TestConfig(t *testing.T) {
	for _, bad := range [][2]string{
		{"http://smtp.example.com", "a@example.com"},
		{"smtp://user:secret@smtp.example.com", "a@example.com"},
		{"smtp://smtp.example.com", "not an address"},
		{"smtp://smtp.example.com", "a@example.com\r\nBcc: x@example.com"},
		{"smtp://smtp.example.com/path", "a@example.com"},
	} {
		if _, err := mail.New(bad[0], "", bad[1]); !errors.Is(err, mail.ErrConfig) {
			t.Errorf("%v accepted", bad)
		}
	}
}

func TestSendOverStartTLS(t *testing.T) {
	sink, err := mailtest.Start()
	if err != nil {
		t.Fatal(err)
	}
	defer sink.Close()
	s, err := mail.New("smtp://schoty@"+sink.Addr, "pw", "Schoty <schoty@example.test>")
	if err != nil {
		t.Fatal(err)
	}
	// Without trusting the sink's certificate the connection must fail.
	if err := s.Send(t.Context(), stdmail.Address{Address: "a@example.test"}, "x", "y"); err == nil {
		t.Fatal("untrusted certificate accepted")
	}
	s.Roots = sink.Roots
	subject := "[ENG-1] Fix\r\nBcc: evil@example.test"
	if err := s.Send(t.Context(), stdmail.Address{Address: "ada@example.test", Name: "Ada"}, subject, "Hello\nhttps://x.test/?workspace=1"); err != nil {
		t.Fatal(err)
	}
	got := sink.Messages()
	if len(got) != 1 || !got[0].TLS || got[0].To[0] != "ada@example.test" || got[0].From != "schoty@example.test" {
		t.Fatalf("got %+v", got)
	}
	headers, _, _ := strings.Cut(got[0].Data, "\r\n\r\n")
	if strings.Contains(headers, "\r\nBcc:") || !strings.Contains(headers, "Subject: [ENG-1] Fix  Bcc: evil@example.test") {
		t.Fatalf("header injection: %q", headers)
	}
	if err := s.Send(t.Context(), stdmail.Address{Address: "bad\r\naddress@example.test"}, "x", "y"); !errors.Is(err, mail.ErrRecipient) {
		t.Fatal("bad recipient accepted")
	}
	sink.Reject = "550 no such user"
	if err := s.Send(t.Context(), stdmail.Address{Address: "gone@example.test"}, "x", "y"); !errors.Is(err, mail.ErrRejected) {
		t.Fatalf("permanent failure not classified: %v", err)
	}
}
