package main

import (
	"encoding/json"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"sync"
	"time"
)

// One tunnel session: bridges a disguised HTTP poll to a real TCP target.
type session struct {
	id        string
	keys      *Keys
	up        *ReliableStream // client -> target
	down      *ReliableStream // target -> client
	target    net.Conn
	mu        sync.Mutex
	pending   []WireFrame     // frames to send back to client
	targetCh  chan []byte     // data read from target, to be framed downstream
	done      chan struct{}
	lastSeen  time.Time
}

type Server struct {
	keys     *Keys
	sessions map[string]*session
	mu       sync.Mutex
}

func NewServer(k *Keys) *Server {
	return &Server{keys: k, sessions: map[string]*session{}}
}

func (s *Server) handle(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/embeddings" || r.Method != "POST" {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(404)
		_, _ = io.WriteString(w, `{"error":{"message":"Invalid URL","type":"invalid_request_error","code":null,"param":null}}`)
		return
	}
	body, _ := io.ReadAll(io.LimitReader(r.Body, 64<<20))
	var req embeddingsRequest
	if json.Unmarshal(body, &req) != nil {
		w.WriteHeader(400); _, _ = io.WriteString(w, `{}`); return
	}
	sid := r.Header.Get("X-Session-Id")
	if sid == "" { sid = "default" }

	s.mu.Lock()
	ses, ok := s.sessions[sid]
	if !ok {
		ses = &session{id: sid, keys: s.keys, up: NewReliableStream(s.keys),
			down: NewReliableStream(s.keys), targetCh: make(chan []byte, 64), done: make(chan struct{})}
		s.sessions[sid] = ses
		go ses.runTarget(r.Header.Get("X-Target"))
	}
	s.mu.Unlock()
	ses.lastSeen = time.Now()

	inFrames := decodeInputFrames(req.Input)

	// Feed incoming frames (client -> target).
	for _, f := range inFrames {
		if f.T == "a" {
			ses.up.OnAck(f)   // ack for client's upstream data
			ses.down.OnAck(f) // ack for our downstream data
		} else if f.T == "d" {
			if data := ses.up.OnData(f); len(data) > 0 && ses.target != nil {
				_, _ = ses.target.Write(data)
			}
		}
	}

	// Retransmit our unacked downstream frames + piggyback ACK.
	ses.mu.Lock()
	frames := append([]WireFrame{}, ses.pending...)
	ses.pending = nil
	ses.mu.Unlock()
	frames = append(frames, ses.down.Retransmit(800*time.Millisecond)...)
	frames = append(frames, ses.up.BuildAck()) // ack client's upstream

	resp := embeddingsResponse{Object: "list", Model: "text-embedding-3-large"}
	resp.Data = make([]embeddingItem, len(frames))
	for i, f := range frames {
		b, _ := json.Marshal(f)
		// Hide each frame as a small "embedding" vector via low digits,
		// but keep it simple/reliable: base64 string in a float bucket is
		// impossible, so put the doc string in an extra field-free vector.
		// We use the ONE field the API tolerates: embedding floats. Frame bytes
		// are mapped 1 byte -> 1 float magnitude below 0.01 (like v1 carrier).
		resp.Data[i] = embeddingItem{Object: "embedding", Index: i,
			Embedding: bytesToEmbedding(b)}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (ses *session) runTarget(target string) {
	defer close(ses.done)
	if target == "" { target = "example.com:443" }
	conn, err := net.DialTimeout("tcp", target, 10*time.Second)
	if err != nil { log.Printf("session %s dial error: %v", ses.id, err); return }
	ses.mu.Lock(); ses.target = conn; ses.mu.Unlock()
	defer conn.Close()
	buf := make([]byte, frameMTU)
	for {
		n, err := conn.Read(buf)
		if n > 0 {
			data := append([]byte{}, buf[:n]...)
			// Frame it downstream.
			for _, f := range ses.down.Send(data) {
				ses.mu.Lock(); ses.pending = append(ses.pending, f); ses.mu.Unlock()
			}
		}
		if err != nil { return }
	}
}

// bytesToEmbedding: 1 payload byte per float dimension, small magnitude.
func bytesToEmbedding(b []byte) []float32 {
	v := make([]float32, 3072)
	for i := range v {
		if i < len(b) { v[i] = float32(b[i]) / 255.0 * 0.01 } else { v[i] = 0 }
	}
	return v
}

func embeddingToBytes(v []float32) []byte {
	out := make([]byte, 0, len(v))
	for _, x := range v {
		if x <= 0 { break }
		out = append(out, byte(math.Round(float64(x)/0.01*255)))
	}
	return out
}

func (s *Server) run(addr string) error {
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handle)
	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	return srv.ListenAndServe()
}
