#!/usr/bin/env bash
# Richt de WoningRadar-container in. Draait binnen de container (aangeroepen door
# create-woningradar-lxc.sh) en is ook los te draaien:
#   bash provision-woningradar.sh
set -euo pipefail

APP="woningradar"
DOEL="/opt/$APP"
GEBRUIKER="$APP"
POORT="${POORT:-80}"
NODE_MAJOR="${NODE_MAJOR:-22}"

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Dit script moet als root in de container draaien."

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  amd64) NODE_ARCH="x64" ;;
  arm64) NODE_ARCH="arm64" ;;
  *) die "Onbekende architectuur $ARCH." ;;
esac

# ------------------------------------------------------------------ basispakketten

if ! command -v curl >/dev/null 2>&1; then
  log "curl ontbreekt (het standaard Debian-sjabloon heeft hem niet); ik installeer hem"
  apt-get update -qq 2>/dev/null || true
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl >/dev/null 2>&1 || true
fi
command -v curl >/dev/null 2>&1 || die "curl ontbreekt en kon niet geïnstalleerd worden (geen internet in de container?)."

apt-get update -qq 2>/dev/null || true
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl tzdata >/dev/null 2>&1 || true

# ------------------------------------------------------------------------ Node.js

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local groot
  groot="$(node -v | sed 's/^v//' | cut -d. -f1)"
  [ "${groot:-0}" -ge 22 ] || return 1
  node -e "require('node:sqlite')" >/dev/null 2>&1 || return 1
}

if node_ok; then
  log "Node $(node -v) staat al klaar"
else
  log "Node.js $NODE_MAJOR installeren"
  if curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o /tmp/nodesource.sh 2>/dev/null; then
    bash /tmp/nodesource.sh >/dev/null 2>&1 || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs >/dev/null 2>&1 || true
  fi
fi

if ! node_ok; then
  warn "De pakketbron lukte niet; ik haal de officiële Node-tarball op"
  NODE_VERSIE="$(curl -fsSL "https://nodejs.org/dist/latest-v${NODE_MAJOR}.x/" 2>/dev/null \
    | grep -oE "node-v${NODE_MAJOR}\.[0-9]+\.[0-9]+-linux-${NODE_ARCH}\.tar\.xz" | head -1 || true)"
  if [ -z "$NODE_VERSIE" ]; then
    die "Kon geen Node.js $NODE_MAJOR vinden. Controleer de internetverbinding van de container."
  fi
  log "Node-tarball: $NODE_VERSIE"
  curl -fsSL "https://nodejs.org/dist/latest-v${NODE_MAJOR}.x/$NODE_VERSIE" -o /tmp/node.tar.xz \
    || die "Kon de Node-tarball niet ophalen."
  tar xJf /tmp/node.tar.xz -C /opt
  rm -rf /usr/local/node
  mv "/opt/${NODE_VERSIE%.tar.xz}" /usr/local/node
  ln -sf /usr/local/node/bin/node /usr/local/bin/node
  ln -sf /usr/local/node/bin/npm /usr/local/bin/npm
  rm -f /tmp/node.tar.xz
fi

command -v node >/dev/null 2>&1 || die "Node.js kon niet geïnstalleerd worden."
log "Node $(node -v)"

# Node 22 heeft node:sqlite nog achter een vlag op sommige versies.
NODE_VLAG=""
if ! node -e "require('node:sqlite')" >/dev/null 2>&1; then
  if node --experimental-sqlite -e "require('node:sqlite')" >/dev/null 2>&1; then
    NODE_VLAG="--experimental-sqlite"
    warn "Deze Node-versie wil --experimental-sqlite; ik zet dat in de dienst."
  else
    die "Deze Node-versie kan geen SQLite aan. Installeer Node 22 of nieuwer."
  fi
fi

# -------------------------------------------------------------------- gebruiker

if ! id "$GEBRUIKER" >/dev/null 2>&1; then
  log "Gebruiker $GEBRUIKER aanmaken"
  adduser --system --group --home "$DOEL" --no-create-home --shell /usr/sbin/nologin "$GEBRUIKER" >/dev/null
fi

# --------------------------------------------------------------------- bestanden

if [ -f /tmp/woningradar-app.tar.gz ]; then
  log "App-bestanden uitpakken naar $DOEL"
  mkdir -p "$DOEL"
  tar xzf /tmp/woningradar-app.tar.gz -C "$DOEL"
  rm -f /tmp/woningradar-app.tar.gz
fi

[ -f "$DOEL/server.js" ] || die "server.js staat niet in $DOEL: de bestanden zijn niet aangekomen."

mkdir -p "$DOEL/data" "$DOEL/backup"
chown -R "$GEBRUIKER:$GEBRUIKER" "$DOEL"
chmod 750 "$DOEL/data" "$DOEL/backup"

# ------------------------------------------------------------------------ dienst

log "Systemd-dienst schrijven"
cat > /etc/systemd/system/woningradar.service <<DIENST
[Unit]
Description=WoningRadar — woningaanbod binnen 45 minuten van het Mediapark
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$GEBRUIKER
Group=$GEBRUIKER
WorkingDirectory=$DOEL
Environment=NODE_ENV=production
Environment=POORT=$POORT
Environment=DB_PATH=$DOEL/data/woningradar.db
Environment=POSTCODE_TABEL=$DOEL/data/postcodes.json
Environment=TZ=Europe/Amsterdam
${NODE_VLAG:+Environment=NODE_OPTIONS=$NODE_VLAG}
ExecStart=$(command -v node) server.js
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
DIENST

# Een achtergebleven webserver op poort 80 zou de controle laten slagen terwijl de app onzichtbaar is.
if command -v ss >/dev/null 2>&1; then
  if ss -ltnpH "sport = :$POORT" 2>/dev/null | grep -qv node; then
    warn "Er luistert al iets anders op poort $POORT; ik ruim het op"
    command -v fuser >/dev/null 2>&1 && fuser -k -n tcp "$POORT" >/dev/null 2>&1 || true
    pkill -f nginx >/dev/null 2>&1 || true
  fi
fi

systemctl daemon-reload
systemctl enable woningradar >/dev/null 2>&1 || true
systemctl restart woningradar

log "Controle van de app"
GELUKT=0
for i in $(seq 1 30); do
  KOPPEN="$(curl -s -D - -o /dev/null "http://127.0.0.1:$POORT/healthz" 2>/dev/null || true)"
  case "$KOPPEN" in
    *[Xx]-[Ww]oning[Rr]adar:*) GELUKT=1; break ;;
  esac
  sleep 1
done

if [ "$GELUKT" -ne 1 ]; then
  warn "De app antwoordt nog niet. Laatste regels uit het journaal:"
  journalctl -u woningradar -n 20 --no-pager 2>/dev/null | sed 's/^/    /' || true
  die "WoningRadar startte niet. Bekijk het volledige journaal met: journalctl -u woningradar -n 100"
fi

log "De app antwoordt op poort $POORT"
systemctl is-active --quiet woningradar || die "De dienst is niet actief."

# Een unprivileged container mag niet pingen; dit zet dat goed (en houdt het na een herstart).
if [ -w /proc/sys/net/ipv4/ping_group_range ]; then
  sysctl -q -w net.ipv4.ping_group_range="0 2147483647" 2>/dev/null || true
  printf 'net.ipv4.ping_group_range = 0 2147483647\n' > /etc/sysctl.d/90-woningradar-ping.conf 2>/dev/null || true
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
log "Klaar. Open WoningRadar op http://${IP:-<container-ip>}/"
log "De eerste ronde begint binnen een minuut en duurt enkele minuten."
