package main

import (
	"sync"
	"time"
)

// ReliableStream: one direction of a reliable byte stream over WireFrames.
type ReliableStream struct {
	mu        sync.Mutex
	sendSeq   uint32
	unacked   map[uint32]*unackedFrame
	recvNext  uint32
	recvBuf   map[uint32][]byte
	keys      *Keys
}

type unackedFrame struct {
	frame WireFrame
	time  time.Time
}

func NewReliableStream(k *Keys) *ReliableStream {
	return &ReliableStream{
		unacked:  map[uint32]*unackedFrame{},
		recvBuf:  map[uint32][]byte{},
		keys:     k,
	}
}

// Queue sends data frames (encrypted), returns wire frames to transmit.
func (r *ReliableStream) Send(data []byte) []WireFrame {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []WireFrame
	for off := 0; off < len(data); off += frameMTU {
		end := off + frameMTU
		if end > len(data) { end = len(data) }
		chunk := data[off:end]
		seq := r.sendSeq
		r.sendSeq++
		f := WireFrame{T: "d", S: seq, P: r.keys.encrypt(seq, chunk)}
		r.unacked[seq] = &unackedFrame{frame: f, time: time.Now()}
		out = append(out, f)
	}
	return out
}

// OnData decrypts+reassembles in-order bytes.
func (r *ReliableStream) OnData(f WireFrame) []byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	if f.T != "d" { return nil }
	plain, err := r.keys.decrypt(f)
	if err != nil { return nil }
	if f.S < r.recvNext { return nil } // duplicate
	r.recvBuf[f.S] = plain
	var out []byte
	for {
		chunk, ok := r.recvBuf[r.recvNext]
		if !ok { break }
		out = append(out, chunk...)
		delete(r.recvBuf, r.recvNext)
		r.recvNext++
	}
	return out
}

// OnAck clears cumulatively-acked seqs (< base) and selective ones.
func (r *ReliableStream) OnAck(f WireFrame) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for seq := range r.unacked {
		if seq < f.S || (f.N != 0 && seq >= f.S && seq < f.S+32 && (f.N&(1<<(seq-f.S))) != 0) {
			delete(r.unacked, seq)
		}
	}
}

// BuildAck returns cumulative base + selective bitmap of out-of-order buffered.
func (r *ReliableStream) BuildAck() WireFrame {
	r.mu.Lock()
	defer r.mu.Unlock()
	var n uint32
	for i := uint32(0); i < 32; i++ {
		if _, ok := r.recvBuf[r.recvNext+i]; ok { n |= 1 << i }
	}
	return WireFrame{T: "a", S: r.recvNext, N: n}
}

// Retransmit returns unacked frames older than timeout.
func (r *ReliableStream) Retransmit(timeout time.Duration) []WireFrame {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []WireFrame
	now := time.Now()
	for _, u := range r.unacked {
		if now.Sub(u.time) >= timeout {
			u.time = now
			out = append(out, u.frame)
		}
	}
	return out
}
