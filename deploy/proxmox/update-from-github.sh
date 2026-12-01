#!/usr/bin/env bash
# Werkt een bestaande WoningRadar-container bij naar de nieuwste versie op GitHub.
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/update-from-github.sh) [CTID]
#
# Draait op de Proxmox-host. De database en de instellingen blijven staan.
set -euo pipefail

REPO="${REPO:-Theberas04/woningradar}"
TAK="${TAK:-main}"
CT_HOSTNAME="${CT_HOSTNAME:-woningradar}"
CTID="${1:-${CTID:-}}"
POORT="${POORT:-80}"

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Draai dit als root op de Proxmox-host."
command -v pct >/dev/null 2>&1 || die "pct niet gevonden: dit is geen Proxmox VE-host."

if [ -z "$CTID" ]; then
  CTID="$(pct list 2>/dev/null | awk -v n="$CT_HOSTNAME" '$3==n{print $1; exit}')"
fi
[ -n "$CTID" ] || die "Geen container met hostname '$CT_HOSTNAME' gevonden. Geef het nummer mee: bash $0 <CTID>"
pct status "$CTID" >/dev/null 2>&1 || die "Container $CTID bestaat niet."

OUD="$(pct exec "$CTID" -- curl -s "http://127.0.0.1:$POORT/api/status" 2>/dev/null \
  | grep -o '"versie":"[^"]*"' | head -1 | cut -d'"' -f4 || true)"
log "Huidige versie in de container: ${OUD:-onbekend}"

TARBALL="$(mktemp -t woningradar-update.XXXXXXXX.tar.gz)"
trap 'rm -f "${TARBALL:-}"' EXIT
# ?cb= erbij: de ruwe CDN onthoudt anders een oude versie.
curl -fsSL --retry 3 "https://codeload.github.com/$REPO/tar.gz/refs/heads/$TAK?cb=$(date +%s)" -o "$TARBALL" \
  || die "Kon de nieuwe versie niet ophalen van $REPO."
[ -s "$TARBALL" ] || die "De opgehaalde versie is leeg."

UITPAK="$(mktemp -d)"
trap 'rm -f "${TARBALL:-}"; rm -rf "${UITPAK:-}"' EXIT
tar xzf "$TARBALL" -C "$UITPAK" --strip-components=1
[ -f "$UITPAK/server.js" ] || die "De opgehaalde map bevat geen server.js; klopt de repository?"

log "Nieuwe bestanden naar container $CTID sturen"
PUZZEL="$(mktemp -t woningradar-app.XXXXXXXX.tar.gz)"
trap 'rm -f "${TARBALL:-}"; rm -rf "${UITPAK:-}"; rm -f "${PUZZEL:-}"' EXIT
LIJST=(server.js lib public deploy HANDLEIDING.md README.md)
BESTAAND=()
for deel in "${LIJST[@]}"; do
  if [ -e "$UITPAK/$deel" ]; then BESTAAND+=("$deel"); fi
done
tar czf "$PUZZEL" -C "$UITPAK" "${BESTAAND[@]}"

pct push "$CTID" "$PUZZEL" /tmp/woningradar-app.tar.gz
pct exec "$CTID" -- tar xzf /tmp/woningradar-app.tar.gz -C /opt/woningradar
pct exec "$CTID" -- rm -f /tmp/woningradar-app.tar.gz
pct exec "$CTID" -- chown -R woningradar:woningradar /opt/woningradar

log "Dienst herstarten"
pct exec "$CTID" -- systemctl restart woningradar

NIEUW=""
for i in $(seq 1 30); do
  KOPPEN="$(pct exec "$CTID" -- curl -s -D - -o /dev/null "http://127.0.0.1:$POORT/healthz" 2>/dev/null || true)"
  case "$KOPPEN" in
    *[Xx]-[Ww]oning[Rr]adar:*)
      NIEUW="$(pct exec "$CTID" -- curl -s "http://127.0.0.1:$POORT/api/status" 2>/dev/null \
        | grep -o '"versie":"[^"]*"' | head -1 | cut -d'"' -f4 || true)"
      break ;;
  esac
  sleep 1
done

if [ -z "$NIEUW" ]; then
  warn "De app antwoordt niet na de update. Laatste regels uit het journaal:"
  pct exec "$CTID" -- journalctl -u woningradar -n 25 --no-pager 2>/dev/null | sed 's/^/    /' || true
  die "Bijwerken mislukte. De oude bestanden staan nog in /opt/woningradar; herstel met git of een nieuwe installatie."
fi

if [ "$OUD" = "$NIEUW" ]; then
  log "Klaar. Versie $NIEUW draait (was ook al $NIEUW, dus er was niets nieuws)."
else
  log "Klaar. Bijgewerkt van ${OUD:-onbekend} naar $NIEUW."
fi
IP="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}')"
[ -n "$IP" ] && log "Open: http://$IP/"
