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

// cursors seals staging positions, and the access fingerprint they were sent
// under, with a per-process key. A cursor is bound to one user, session and
// workspace, and stops working after a restart, which makes the client
// resynchronize. Neither value is ever exposed in plaintext.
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

func scope(user, session, workspace uuid.UUID) []byte {
	out := make([]byte, 0, 48)
	out = append(out, user[:]...)
	out = append(out, session[:]...)
	return append(out, workspace[:]...)
}

func (c *cursors) seal(user, session, workspace uuid.UUID, position int64, fingerprint string) string {
	nonce := make([]byte, c.aead.NonceSize())
	_, _ = rand.Read(nonce)
	plain := append(binary.BigEndian.AppendUint64(nil, uint64(position)), fingerprint...)
	return base64.RawURLEncoding.EncodeToString(c.aead.Seal(nonce, nonce, plain, scope(user, session, workspace)))
}

// open returns the position and the fingerprint. A cursor sealed without one has
// an empty fingerprint, which matches no access.
func (c *cursors) open(user, session, workspace uuid.UUID, cursor string) (int64, string, error) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
	if err != nil || len(raw) < c.aead.NonceSize() {
		return 0, "", errCursor
	}
	plain, err := c.aead.Open(nil, raw[:c.aead.NonceSize()], raw[c.aead.NonceSize():], scope(user, session, workspace))
	if err != nil || len(plain) < 8 {
		return 0, "", errCursor
	}
	position := int64(binary.BigEndian.Uint64(plain))
	if position < 0 {
		return 0, "", errCursor
	}
	return position, string(plain[8:]), nil
}
