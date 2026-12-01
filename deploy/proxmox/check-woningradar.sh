#!/usr/bin/env bash
# Controleert of WoningRadar goed draait op de Proxmox-host.
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/check-woningradar.sh)
#   CTID=110 bash check-woningradar.sh
set -uo pipefail

CT_HOSTNAME="${CT_HOSTNAME:-woningradar}"
CTID="${CTID:-${1:-}}"
POORT="${POORT:-80}"

goed() { printf '\033[1;32m  ok  \033[0m %s\n' "$*"; }
mis()  { printf '\033[1;31m  !!  \033[0m %s\n' "$*"; }
info() { printf '       %s\n' "$*"; }

if ! command -v pct >/dev/null 2>&1; then
  mis "pct niet gevonden: draai dit op de Proxmox-host."
  exit 1
fi

if [ -z "$CTID" ]; then
  CTID="$(pct list 2>/dev/null | awk -v n="$CT_HOSTNAME" '$3==n{print $1; exit}')"
fi
if [ -z "$CTID" ]; then
  mis "Geen container met hostnaam '$CT_HOSTNAME' gevonden."
  info "Beschikbaar:"
  pct list 2>/dev/null | sed 's/^/         /'
  exit 1
fi

printf 'WoningRadar op container %s\n\n' "$CTID"

STATUS="$(pct status "$CTID" 2>/dev/null | awk '{print $2}')"
if [ "$STATUS" = "running" ]; then goed "container draait"; else
  mis "container is '$STATUS'"
  info "Start hem met: pct start $CTID"
  exit 1
fi

DIENST="$(pct exec "$CTID" -- systemctl is-active woningradar 2>/dev/null || true)"
if [ "$DIENST" = "active" ]; then goed "dienst woningradar is actief"; else
  mis "dienst woningradar is '$DIENST'"
  info "Journaal: pct exec $CTID -- journalctl -u woningradar -n 40 --no-pager"
fi

KOPPEN="$(pct exec "$CTID" -- curl -s -D - -o /dev/null "http://127.0.0.1:$POORT/healthz" 2>/dev/null || true)"
case "$KOPPEN" in
  *[Xx]-[Ww]oning[Rr]adar:*) goed "de app antwoordt op poort $POORT (met eigen kenmerk)" ;;
  *)
  mis "de app antwoordt niet op poort $POORT"
  info "Luistert er iets anders? pct exec $CTID -- ss -ltnp | head"
  ;;
esac

POORTBAAS="$(pct exec "$CTID" -- ss -ltnpH "sport = :$POORT" 2>/dev/null || true)"
case "$POORTBAAS" in
  *node*) goed "poort $POORT is van node" ;;
  *) mis "poort $POORT is niet van node"
     printf '%s\n' "$POORTBAAS" | sed 's/^/         /' ;;
esac

IP="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}')"
if [ -n "$IP" ]; then
  goed "adres: http://$IP/"
else
  mis "geen IP-adres gevonden (staat de netwerkkoppeling goed?)"
fi

AANTAL="$(pct exec "$CTID" -- curl -s "http://127.0.0.1:$POORT/api/status" 2>/dev/null \
  | grep -o '"totaal":[0-9]*' | head -1 | cut -d: -f2 || true)"
if [ -n "$AANTAL" ]; then
  goed "woningen in de database: $AANTAL"
  if [ "$AANTAL" = "0" ]; then
    info "Nog niets opgehaald. De eerste ronde duurt enkele minuten; kijk met:"
    info "  pct exec $CTID -- curl -s http://127.0.0.1:$POORT/api/status"
  fi
else
  mis "de database is niet uit te lezen"
fi

VERSIE="$(pct exec "$CTID" -- curl -s "http://127.0.0.1:$POORT/api/status" 2>/dev/null \
  | grep -o '"versie":"[^"]*"' | head -1 | cut -d'"' -f4 || true)"
[ -n "$VERSIE" ] && goed "versie in de container: $VERSIE"

OPSTART="$(pct exec "$CTID" -- systemctl is-enabled woningradar 2>/dev/null || true)"
if [ "$OPSTART" = "enabled" ]; then goed "start automatisch mee na een herstart"; else
  mis "start niet automatisch mee (systemctl enable woningradar)"
fi

printf '\nKlaar met controleren.\n'
