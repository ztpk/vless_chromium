package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"unicode/utf8"
)

// Chrome native messaging framing: every message is a UTF-8 JSON document
// prefixed with its length as a 32-bit unsigned integer in native byte order
// (little-endian on every platform we build for).
//
// Messages from the host to the browser are limited to 1 MB, so anything
// bigger is split into "chunk" frames that the extension reassembles.

const (
	maxIncomingMessage = 64 << 20 // Chrome's own limit for browser -> host
	maxOutgoingFrame   = 1000 * 1000
	chunkPayloadBytes  = 400 * 1000 // raw JSON bytes per chunk; escaping can at most double it
)

type Messenger struct {
	r  io.Reader
	w  io.Writer
	mu sync.Mutex
}

func NewMessenger(r io.Reader, w io.Writer) *Messenger {
	return &Messenger{r: r, w: w}
}

// Read blocks until a full message is available.
func (m *Messenger) Read() ([]byte, error) {
	var lenBuf [4]byte
	if _, err := io.ReadFull(m.r, lenBuf[:]); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(lenBuf[:])
	if n > maxIncomingMessage {
		return nil, errors.New("incoming message too large")
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(m.r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

type chunkFrame struct {
	Chunk chunkBody `json:"chunk"`
}

type chunkBody struct {
	ID    string `json:"id"`
	Index int    `json:"index"`
	Total int    `json:"total"`
	Data  string `json:"data"`
}

// Send marshals v and writes it, splitting into chunks when necessary.
func (m *Messenger) Send(v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(data) <= maxOutgoingFrame {
		return m.writeFrame(data)
	}
	pieces := splitUTF8(data, chunkPayloadBytes)
	id := randomID()
	for i, p := range pieces {
		frame, err := json.Marshal(chunkFrame{Chunk: chunkBody{ID: id, Index: i, Total: len(pieces), Data: string(p)}})
		if err != nil {
			return err
		}
		if err := m.writeFrame(frame); err != nil {
			return err
		}
	}
	return nil
}

func (m *Messenger) writeFrame(data []byte) error {
	var lenBuf [4]byte
	binary.LittleEndian.PutUint32(lenBuf[:], uint32(len(data)))
	if _, err := m.w.Write(lenBuf[:]); err != nil {
		return err
	}
	_, err := m.w.Write(data)
	return err
}

// splitUTF8 splits b into pieces of at most size bytes without breaking
// multi-byte UTF-8 sequences.
func splitUTF8(b []byte, size int) [][]byte {
	var out [][]byte
	for len(b) > 0 {
		if len(b) <= size {
			out = append(out, b)
			break
		}
		cut := size
		for cut > 0 && !utf8.RuneStart(b[cut]) {
			cut--
		}
		if cut == 0 {
			cut = size
		}
		out = append(out, b[:cut])
		b = b[cut:]
	}
	return out
}

func randomID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
