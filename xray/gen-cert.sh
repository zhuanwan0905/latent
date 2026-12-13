#!/usr/bin/env bash
# Generate a self-signed TLS cert for the LATENT relay fixture.
# In a real deployment this is replaced by a cert for RELAY_DOMAIN issued by
# a public CA (the SNI must match what clients expect to see).
set -euo pipefail

DOMAIN="${1:-api.example-relay.test}"
OUT="${2:-/etc/latent/tls}"
mkdir -p "$OUT"

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$OUT/privkey.pem" \
  -out "$OUT/fullchain.pem" \
  -days 365 \
  -subj "/CN=${DOMAIN}" \
  -addext "subjectAltName=DNS:${DOMAIN}" \
  -addext "basicConstraints=CA:FALSE" \
  -addext "keyUsage=digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth" 2>/dev/null

echo "cert -> $OUT/fullchain.pem"
echo "key  -> $OUT/privkey.pem"
echo "domain (SNI) -> $DOMAIN"
