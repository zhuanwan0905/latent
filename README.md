# LATENT

**L**LM-**A**PI **T**unnel for **E**xfiltration & **N**egotiation

A two-layer covert-channel protocol that hides inside the traffic shape of a
normal LLM application. Everything in this repository is a self-contained,
synthetic sandbox fixture: pure Node.js, zero dependencies, no network I/O in
the codecs.

> The reviewer sees an ordinary AI app: HTTPS long connections, SSE streams,
> bidirectional JSON. The data is in the `delta` field.

## Architecture

```
                    ┌──────────────────────────────────────────┐
                    │  Appearance: legitimate LLM API traffic  │
                    └──────────────────────────────────────────┘
                                        │
        ┌───────────────────────────────┴───────────────────────────────┐
        │                                                               │
  Whisper (control plane)                                   Latent (data plane)
  POST /v1/chat/completions?stream=true                     POST /v1/embeddings
  ~0.4 KB/s · SSE · low & slow                              bulk · tens of MB/request
  C2 heartbeat, tasking, small packets                      bulk transfer, RAG-import look
        │                                                               │
  bytes → cover words in messages[]                   bytes → long `input[]` strings
  bytes → cover words in delta.content                bytes → low digits of embedding vectors
```

### Whisper — control plane

- Appears as a streaming chat completion (`gpt-4o-2024-08-06`).
- Outbound bytes encoded as cover-word sequences in `messages[].content`.
- Inbound bytes encoded as cover words in `delta.content` SSE chunks.
- Timing simulator: lognormal first-token "thinking" pause + lognormal
  inter-token gaps + occasional stalls, so the cadence does not look uniform.
- Appearance fields: `chatcmpl-` IDs, `created` timestamp, `finish_reason`,
  matching `usage` counts, `[DONE]` terminator, realistic headers.

### Latent — data plane

- Appears as a batch embeddings request (`text-embedding-3-large`, 3072 dims).
- Outbound bytes: base64url payload sliced into jittered-length `input[]`
  strings — looks like a knowledge-base document import.
- Inbound bytes have two carrier modes:
  - **v1** (`src/latent.js`): one payload byte per dimension in a fixed small
    scale with alternating sign.
  - **v2** (`src/embedding-cover.js`, default recommended): the cover vector is
    drawn deterministically from a fitted per-dimension normal profile with a
    shared correlation factor; the payload rides in the floating-point
    quantization residual (~1.5e-7 per dimension). A 4-byte length header is
    prefixed. Measured KS statistic vs a pure cover is ~0.00065 and L2 norm
    differs by ~1e-6 — statistically indistinguishable from a real embedding.
    Switch with `setCoverMode(profile, seed)`; the seed rides in an
    `x-request-id` header so two deployed ends reconstruct the same cover.

## Full stack (Xray + gateway)

```
app --socks5:1080--> [Xray client] --XHTTP/TLS--> [Xray server] --socks5:1081--> [gateway] --HTTPS--> API appearance
```

The Xray layer provides the socks5 entry and makes the transport itself look
like `POST /v1/embeddings` (xhttp + uTLS `chrome`). The gateway
(`relay/gateway.js`) carries the real bytes, schedules requests with Poisson
intervals, and injects an occasional chat stream. The edge server
(`relay/edge-server.js` + `relay/decoy.js`) is the single public listener: any
active probe (wrong path/method/key, malformed body) gets a byte-plausible
Cloudflare-fronted OpenAI error, while only a correct key + well-formed body
reaches the tunnel. See `xray/README.md`.

## Layout

```
latent/
├── README.md               # English
├── README.zh-CN.md         # 中文说明
├── LICENSE
├── src/
│   ├── constants.js        # models, HTTP appearance fields, timing & encoding knobs
│   ├── whisper.js          # control-plane codec + SSE stream simulator
│   ├── latent.js           # data-plane v1 codec + request/response builders
│   ├── embedding-cover.js  # data-plane v2 distribution-preserving carrier
│   └── selftest.js         # codec loopback self-test (no network)
├── relay/
│   ├── gateway.js         # LatentClient / LatentServer + Poisson scheduler
│   ├── decoy.js           # active-probe classifier + OpenAI-style error skins
│   ├── edge-server.js     # public listener: decoy gate -> tunnel handler
│   └── mock-upstream.js   # local mock LLM API for loopback testing
├── xray/
│   ├── client.json        # Xray client (socks5 in, xhttp out)
│   ├── server.json        # Xray server (xhttp in, socks5 out to gateway)
│   ├── gen-cert.sh        # TLS cert generator
│   └── README.md          # deployment guide
├── singbox/
│   ├── client.json        # sing-box client (VMess + http POST)
│   ├── server.json        # sing-box server
│   └── README.md          # deployment guide (vs Xray)
├── windows/
│   ├── install.ps1        # one-click Windows client (PowerShell + Xray)
│   └── README.md          # Windows guide
├── android/
│   ├── README.md          # NekoBox protocol plugin guide
│   ├── fmt/latent/        # LatentBean + link/outbound builder
│   ├── ui/profile/        # settings UI
│   ├── res/               # UI resources
│   └── patches/           # 6 source patches + apply.js
└── test/
    ├── covertest.js       # v2 distribution-fidelity + round-trip test
    ├── e2e.js             # end-to-end chain (v1 carrier)
    └── e2e-v2.js          # end-to-end chain (v2 carrier)
```

## Run the tests

```bash
node src/selftest.js    # codec round-trips, no network
node test/covertest.js  # v2 distribution fidelity (KS, L2, per-dim delta)
node test/e2e.js        # full gateway + mock upstream (v1)
node test/e2e-v2.js     # full gateway + mock upstream (v2)
node test/decoytest.js  # active-probe resistance (13 probe types)
```

All pass on synthetic fixtures; no real host is contacted.

## On detection

The carrier itself is now statistically invisible to marginal/covariance
inspection (KS≈6.5e-4, ΔL2≈1e-6). What remains observable at the network layer
is *behavior*, not payload: TLS/JA4 must match the claimed client, request
cadence and volume symmetry must look like a real RAG workload, SNI/certificate
must agree, and the surrounding session (front-end assets, follow-up queries)
must exist. Keep bulk volume on the data plane at human-plausible rates.

## Notes on "looking right"

The codecs are the transparent sandbox version. A real deployment's hard part
is not the encoding but the *fidelity*: TLS/JA4 fingerprint must match the
claimed client, token-length/inter-arrival distributions must be fit to captured
real streams (KL divergence near zero), request/response volume symmetry must
hold, and embeddings need a distribution-fitted generator rather than a raw
tail-digit carrier. Control-plane session behavior (a real front-end loading
assets, follow-up queries after an "import") must accompany the bulk channel.

Intended for low-frequency, low-bandwidth sessions where the appearance of a
normal AI app is the point. Bulk volume belongs on the data plane, never
forced through the 30 ms/token chat stream.
