// LATENT kernel protocol: encrypted frames carried in a fake embeddings API.
package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
)

// JSON wrapper (base64 ciphertext) expands payload by ~4/3; keep frames
// comfortably under the 3072-float embedding carrier.
const frameMTU = 2048

type Keys struct{ aead cipher.AEAD }

func NewKeys(secret string) (*Keys, error) {
	key := sha256.Sum256([]byte(secret))
	b, err := aes.NewCipher(key[:])
	if err != nil { return nil, err }
	a, err := cipher.NewGCM(b)
	if err != nil { return nil, err }
	return &Keys{aead: a}, nil
}

// WireFrame is the encrypted unit transported in input[]/embedding.
type WireFrame struct {
	T string `json:"t"` // "d" data, "a" ack
	S uint32 `json:"s"` // seq (data) or ack base
	N uint32 `json:"n"` // selective ack bitmap
	P string `json:"p"` // base64 ciphertext (data only)
}

func (k *Keys) encrypt(seq uint32, plain []byte) string {
	nonce := make([]byte, k.aead.NonceSize())
	_, _ = io.ReadFull(rand.Reader, nonce)
	aad := make([]byte, 4)
	binary.BigEndian.PutUint32(aad, seq)
	out := k.aead.Seal(nonce, nonce, plain, aad)
	return base64.StdEncoding.EncodeToString(out)
}

func (k *Keys) decrypt(f WireFrame) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(f.P)
	if err != nil { return nil, err }
	if len(raw) < k.aead.NonceSize()+16 { return nil, errors.New("short ciphertext") }
	nonce, ct := raw[:k.aead.NonceSize()], raw[k.aead.NonceSize():]
	aad := make([]byte, 4)
	binary.BigEndian.PutUint32(aad, f.S)
	return k.aead.Open(nil, nonce, ct, aad)
}

// The outward-facing bodies: look exactly like an embeddings call.

type embeddingsRequest struct {
	Model string   `json:"model"`
	Input []string `json:"input"`
}

type embeddingItem struct {
	Object    string    `json:"object"`
	Index     int       `json:"index"`
	Embedding []float32 `json:"embedding"`
}
type embeddingsResponse struct {
	Object string          `json:"object"`
	Data   []embeddingItem `json:"data"`
	Model  string          `json:"model"`
}

// encodeFramesToInput: each WireFrame -> a base64 "document" string in input[].
func encodeFramesToInput(frames []WireFrame) []string {
	out := make([]string, 0, len(frames))
	for _, f := range frames {
		b, _ := json.Marshal(f)
		out = append(out, "doc_" + base64.StdEncoding.EncodeToString(b))
	}
	return out
}

func decodeInputFrames(input []string) []WireFrame {
	out := []WireFrame{}
	for _, s := range input {
		if len(s) < 4 || s[:4] != "doc_" { continue }
		b, err := base64.StdEncoding.DecodeString(s[4:])
		if err != nil { continue }
		var f WireFrame
		if json.Unmarshal(b, &f) == nil { out = append(out, f) }
	}
	return out
}
