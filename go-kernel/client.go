package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"sync"
	"time"
)

var serverURL = "http://[2a06:de00:401:9428::1]:9178"
const sharedSecret = "latent-kernel-fixture-secret"

type tunnelConn struct {
	keys    *Keys
	sid     string
	target  string
	up      *ReliableStream
	down    *ReliableStream
	mu      sync.Mutex
	pending []WireFrame
	client  net.Conn
	done    chan struct{}
	once    sync.Once
}

func (t *tunnelConn) poll() {
	client := &http.Client{Timeout: 10 * time.Second}
	for {
		select { case <-t.done: return; default: }

		// collect upstream frames: retransmits + pending data + ack
		frames := append([]WireFrame{}, t.down.Retransmit(800*time.Millisecond)...)
		t.mu.Lock()
		frames = append(frames, t.pending...)
		t.pending = nil
		t.mu.Unlock()
		frames = append(frames, t.up.BuildAck())

		body, _ := json.Marshal(embeddingsRequest{Model: "text-embedding-3-large", Input: encodeFramesToInput(frames)})
		req, err := http.NewRequest("POST", serverURL+"/v1/embeddings", bytes.NewReader(body))
		if err != nil { break }
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer sk-PROJECTKEY")
		req.Header.Set("X-Session-Id", t.sid)
		req.Header.Set("X-Target", t.target)
		resp, err := client.Do(req)
		if err != nil { time.Sleep(300 * time.Millisecond); continue }

		if resp.StatusCode == 200 {
			var er embeddingsResponse
			if json.NewDecoder(resp.Body).Decode(&er) == nil {
				for _, d := range er.Data {
					b := embeddingToBytes(d.Embedding)
					var f WireFrame
					if json.Unmarshal(b, &f) == nil {
						if f.T == "a" {
							t.down.OnAck(f); t.up.OnAck(f)
						} else if f.T == "d" {
							if data := t.down.OnData(f); len(data) > 0 {
								_, _ = t.client.Write(data)
							}
						}
					}
				}
			}
		}
		resp.Body.Close()
		time.Sleep(80 * time.Millisecond)
	}
}

func (t *tunnelConn) write(data []byte) {
	for _, f := range t.up.Send(data) {
		t.mu.Lock(); t.pending = append(t.pending, f); t.mu.Unlock()
	}
}

func (t *tunnelConn) close() { t.once.Do(func() { close(t.done) }) }

// socksHandshake returns the target and any bytes read past the handshake
// (curl often pipelines the first TLS record with the CONNECT request).
func socksHandshake(c net.Conn) (host string, port uint16, leftover []byte, err error) {
	buf := make([]byte, 512)
	n, e := c.Read(buf)
	if e != nil || n < 2 || buf[0] != 5 { return "", 0, nil, io.ErrUnexpectedEOF }
	pos := 2
	nmethods := int(buf[1])
	if n < pos+nmethods {
		need := pos + nmethods - n
		extra := make([]byte, need)
		if _, e = io.ReadFull(c, extra); e != nil { return "", 0, nil, e }
		pos = pos + nmethods // methods consumed (beyond buf)
	} else {
		pos += nmethods
	}
	if _, err = c.Write([]byte{5, 0}); err != nil { return }
	// CONNECT request: read exactly 4 header bytes (may be partially in buf).
	hdr := make([]byte, 4)
	got := 0
	for got < 4 {
		if pos < n { hdr[got] = buf[pos]; pos++; got++ } else {
			var one [1]byte
			if _, err = io.ReadFull(c, one[:]); err != nil { return }
			hdr[got] = one[0]; got++
		}
	}
	if hdr[1] != 1 { return "", 0, nil, io.ErrUnexpectedEOF }
	readByte := func() byte {
		if pos < n { b := buf[pos]; pos++; return b }
		var one [1]byte; _, _ = io.ReadFull(c, one[:]); return one[0]
	}
	switch hdr[3] {
	case 1:
		b := make([]byte, 4); for i := range b { b[i] = readByte() }
		host = net.IP(b).String()
	case 3:
		l := int(readByte())
		b := make([]byte, l); for i := range b { b[i] = readByte() }
		host = string(b)
	case 4:
		b := make([]byte, 16); for i := range b { b[i] = readByte() }
		host = net.IP(b).String()
	}
	p := make([]byte, 2); p[0] = readByte(); p[1] = readByte()
	port = binary.BigEndian.Uint16(p)
	_, _ = c.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, 0, 0})
	leftover = append([]byte{}, buf[pos:n]...)
	return
}

func runClient(listen string) error {
	k, _ := NewKeys(sharedSecret)
	ln, err := net.Listen("tcp", listen)
	if err != nil { return err }
	for {
		c, err := ln.Accept()
		if err != nil { continue }
		go func(c net.Conn) {
			host, port, leftover, err := socksHandshake(c)
			if err != nil { log.Printf("socks handshake error: %v", err); c.Close(); return }
			b := make([]byte, 8); _, _ = io.ReadFull(cryptoRand{}, b)
			sid := fmtSid(b)
			target := net.JoinHostPort(host, fmt.Sprintf("%d", port))
			log.Printf("session %s target=%s leftover=%d", sid, target, len(leftover))

			t := &tunnelConn{keys: k, sid: sid, target: target, up: NewReliableStream(k),
				down: NewReliableStream(k), client: c, done: make(chan struct{})}
			go t.poll()
			if len(leftover) > 0 { t.write(leftover) }
			buf := make([]byte, 16384)
			for {
				n, err := c.Read(buf)
				if n > 0 { t.write(buf[:n]) }
				if err != nil { break }
			}
			t.close()
			c.Close()
		}(c)
	}
}
