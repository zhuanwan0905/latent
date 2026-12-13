package main

import (
	"crypto/rand"
	"encoding/hex"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
)

type cryptoRand struct{}
func (cryptoRand) Read(p []byte) (int, error) { return rand.Read(p) }
func fmtSid(b []byte) string { return hex.EncodeToString(b) }

func main() {
	mode := flag.String("mode", "client", "client|server")
	listen := flag.String("listen", "127.0.0.1:1080", "listen addr (client socks5 / server http)")
	secret := flag.String("secret", "latent-kernel-fixture-secret", "shared secret")
	server := flag.String("server", "http://[2a06:de00:401:9428::1]:9178", "server base URL (client mode)")
	flag.Parse()
	serverURL = *server

	keys, err := NewKeys(*secret)
	if err != nil { log.Fatal(err) }
	if *mode == "server" {
		log.Printf("LATENT kernel server on %s", *listen)
		srv := &Server{keys: keys, sessions: map[string]*session{}}
		if err := srv.run(*listen); err != nil { log.Fatal(err) }
	} else if *mode == "client" {
		log.Printf("LATENT kernel SOCKS5 on %s", *listen)
		if err := runClient(*listen); err != nil { log.Fatal(err) }
	} else {
		fmt.Fprintln(os.Stderr, "mode must be client or server")
		os.Exit(1)
	}
	_ = io.EOF
}
