#!/usr/bin/env bash
# LATENT production server bootstrap (Debian/Ubuntu).
# Installs Node runtime, Caddy reverse proxy with automatic TLS, and a
# systemd service for the production gateway. Run as root.
set -euo pipefail

DOMAIN="${1:-RELAY_DOMAIN}"
GW_PORT="${GW_PORT:-8080}"
APP_DIR="${APP_DIR:-/opt/latent}"
SECRET="${LATENT_SECRET:-$(openssl rand -hex 32)}"

echo "=== LATENT production install ==="
echo "domain: $DOMAIN  gateway: 127.0.0.1:$GW_PORT"

apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg openssl >/dev/null

# Node.js 22 LTS (native fetch, stable streams)
if ! command -v node >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1
  apt-get install -y -qq nodejs >/dev/null
fi

# Caddy (automatic HTTPS via Let's Encrypt)
apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https >/dev/null
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg 2>/dev/null || true
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
apt-get update -qq && apt-get install -y -qq caddy >/dev/null

mkdir -p "$APP_DIR"
cp -r "$(dirname "$0")/../src" "$APP_DIR/"
cp "$(dirname "$0")/../server.js" "$APP_DIR/"

cat > "$APP_DIR/launch.js" <<EOF
const { ProdServer } = require('./src/server');
const net = require('net');
const gw = new ProdServer({
  secret: '$SECRET',
  // onSession: connect to the real target from x-forwarded-for header.
  onSession: (session, sid, headers) => {
    const [host, port] = (headers['x-forwarded-for'] || '').split(':');
    if (!host) { session.close(); return; }
    const sock = net.connect(parseInt(port, 10), host);
    sock.on('data', (d) => session.write(d, 'down'));
    (async () => { try { while (true) sock.write(await session.read()); } catch {} })();
    sock.on('close', () => session.close());
    sock.on('error', () => session.close());
  },
});
gw.listen($GW_PORT, '127.0.0.1', () => console.log('LATENT gateway on :$GW_PORT'));
EOF

cat > /etc/systemd/system/latent-gateway.service <<EOF
[Unit]
Description=LATENT production gateway
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node $APP_DIR/launch.js
Restart=always
RestartSec=2
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

# Caddy config from template
sed "s/RELAY_DOMAIN/$DOMAIN/g; s/8080/$GW_PORT/g" \
  "$(dirname "$0")/Caddyfile" > /etc/caddy/Caddyfile

systemctl daemon-reload
systemctl enable --now latent-gateway caddy

echo "=== done ==="
echo "secret saved to $APP_DIR/launch.js (keep private!)"
echo "check: systemctl status latent-gateway caddy"
echo "logs:  journalctl -u latent-gateway -f"
