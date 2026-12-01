#!/usr/bin/env bash
# WoningRadar — one-liner voor op de Proxmox-host.
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/install.sh)
#
# Dit script haalt de hele kit op naar /opt/woningradar-kit en draait daarna het maakscript.
# Proeven zonder host:  FETCH_ONLY=1 bash install.sh
set -euo pipefail

REPO="${REPO:-Theberas04/woningradar}"
TAK="${TAK:-main}"
KIT="${KIT_DIR:-${THUIS_KIT_DIR:-/opt/woningradar-kit}}"
TARBALL_URL="${TARBALL_URL:-https://codeload.github.com/$REPO/tar.gz/refs/heads/$TAK}"
MARKEREN="deploy/proxmox/create-woningradar-lxc.sh"

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

# Token alleen als de repo privé zou zijn; nooit printen.
KOPPEN=()
for naam in GH_TOKEN GITHUB_TOKEN TOKEN; do
  if [ -n "${!naam:-}" ]; then
    KOPPEN=(-H "Authorization: Bearer ${!naam}")
    break
  fi
done

log "WoningRadar-kit ophalen van $REPO ($TAK)"

TARBALL="$(mktemp -t woningradar-kit.XXXXXXXX.tar.gz)"
trap 'rm -f "${TARBALL:-}"' EXIT

if [ "${TARBALL_URL#file://}" != "$TARBALL_URL" ]; then
  cp "${TARBALL_URL#file://}" "$TARBALL" || die "Kon $TARBALL_URL niet lezen."
else
  curl -fsSL --retry 3 "${KOPPEN[@]+"${KOPPEN[@]}"}" "$TARBALL_URL" -o "$TARBALL" \
    || die "Kon de kit niet ophalen van $TARBALL_URL (is de repository openbaar?)"
fi

[ -s "$TARBALL" ] || die "De opgehaalde kit is leeg."

if [ -e "$KIT" ]; then
  if [ ! -f "$KIT/$MARKEREN" ]; then
    die "$KIT bestaat al en is niet de kit van WoningRadar. Verplaats of verwijder die map eerst."
  fi
  log "Oude kit in $KIT vervangen"
  rm -rf "$KIT"
fi

mkdir -p "$KIT"
tar xzf "$TARBALL" -C "$KIT" --strip-components=1 || die "Kon de kit niet uitpakken."

ONTBREEKT=0
for f in server.js lib/db.js lib/bron.js lib/radar.js lib/filters.js lib/park.js lib/lasten.js \
         lib/gebied.js lib/fotos.js lib/meldingen.js lib/buurt.js lib/push.js lib/pdf.js \
         lib/gebruikers.js lib/bronnen/marktplaats.js public/index.html public/sw.js \
         data/postcodes.json deploy/proxmox/provision-woningradar.sh "$MARKEREN"; do
  if [ ! -f "$KIT/$f" ]; then
    warn "De kit is onvolledig: $f ontbreekt."
    ONTBREEKT=1
  fi
done
[ "$ONTBREEKT" -eq 0 ] || die "De kit is onvolledig; probeer het opnieuw of meld dit."

log "Kit compleet in $KIT"

if [ "${FETCH_ONLY:-0}" = "1" ]; then
  log "FETCH_ONLY=1: de kit is opgehaald en compleet; ik maak niets aan en stop hier."
  exit 0
fi

if [ "${DROOG:-0}" = "1" ]; then
  log "DROOG=1: ik zou nu $KIT/$MARKEREN draaien. Er is niets aangemaakt."
  exit 0
fi

[ "$(id -u)" -eq 0 ] || die "Draai dit als root op de Proxmox-host."
command -v pct   >/dev/null 2>&1 || die "pct niet gevonden: dit is geen Proxmox VE-host."
command -v pveam >/dev/null 2>&1 || die "pveam niet gevonden: dit is geen Proxmox VE-host."

exec bash "$KIT/$MARKEREN" "$@"
