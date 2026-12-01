package realtime

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"errors"

	"github.com/google/uuid"
)

var errCursor = errors.New("realtime: invalid cursor")

// cursors seals staging positions with a per-process key. A cursor is bound to
// one user, session and organization, and stops working after a restart, which
// makes the client resynchronize. Positions are never exposed in plaintext.
type cursors struct{ aead cipher.AEAD }

func newCursors() (*cursors, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &cursors{aead: aead}, nil
}

func scope(user, session, org uuid.UUID) []byte {
	out := make([]byte, 0, 48)
	out = append(out, user[:]...)
	out = append(out, session[:]...)
	return append(out, org[:]...)
}

func (c *cursors) seal(user, session, org uuid.UUID, position int64) string {
	nonce := make([]byte, c.aead.NonceSize())
	_, _ = rand.Read(nonce)
	plain := binary.BigEndian.AppendUint64(nil, uint64(position))
	return base64.RawURLEncoding.EncodeToString(c.aead.Seal(nonce, nonce, plain, scope(user, session, org)))
}

func (c *cursors) open(user, session, org uuid.UUID, cursor string) (int64, error) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
	if err != nil || len(raw) < c.aead.NonceSize() {
		return 0, errCursor
	}
	plain, err := c.aead.Open(nil, raw[:c.aead.NonceSize()], raw[c.aead.NonceSize():], scope(user, session, org))
	if err != nil || len(plain) != 8 {
		return 0, errCursor
	}
	position := int64(binary.BigEndian.Uint64(plain))
	if position < 0 {
		return 0, errCursor
	}
	return position, nil
}
