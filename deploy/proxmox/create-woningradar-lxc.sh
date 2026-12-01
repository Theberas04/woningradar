#!/usr/bin/env bash
# Maakt (of hervat) de WoningRadar-container op een Proxmox VE-host en richt hem in.
# Wordt normaal gestart door install.sh, dat de kit al in /opt/woningradar-kit heeft gezet.
#
#   bash create-woningradar-lxc.sh [CTID]
#
# Nuttige variabelen: BRIDGE, GEHEUGEN, SCHIJF, OPSLAG, DEBIAN_MAJOR, CT_HOSTNAME, DROOG=1
set -euo pipefail

KIT="${KIT_DIR:-${THUIS_KIT_DIR:-/opt/woningradar-kit}}"
CT_HOSTNAME="${CT_HOSTNAME:-woningradar}"
BRIDGE="${BRIDGE:-vmbr0}"
GEHEUGEN="${GEHEUGEN:-1024}"
SCHIJF="${SCHIJF:-8}"
CPU="${CPU:-1}"
DEBIAN_MAJOR="${DEBIAN_MAJOR:-13}"
ARCH="${ARCH:-$(dpkg --print-architecture 2>/dev/null || echo amd64)}"
CTID="${1:-${CTID:-}}"

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Draai dit als root op de Proxmox-host."
command -v pct >/dev/null 2>&1 || die "pct niet gevonden: dit is geen Proxmox VE-host."
[ -d "$KIT" ] || die "De kit staat niet in $KIT. Draai eerst install.sh."

# ---------------------------------------------------------------- opslag kiezen

opslag_kandidaten() {
  pvesm status --content "$1" 2>/dev/null | awk 'NR>1 && $3=="active"{
      t=$2
      p = (t=="lvmthin" || t=="zfspool" || t=="btrfs") ? 1 : (t=="lvm" || t=="dir") ? 2 : 3
      printf "%d %019d %s\n", p, 999999999999999999-$6, $1
    }' | sort | awk '{print $3}'
}

opslag_pad() {
  local s="$1" t pad
  t="$(pvesm status 2>/dev/null | awk -v s="$s" 'NR>1 && $1==s{print $2}')"
  pad="$(awk -v s="$s" '$1 ~ /:$/ {naam=$2} naam==s && $1=="path" {print $2; exit}' \
    /etc/pve/storage.cfg 2>/dev/null || true)"
  if [ -z "$pad" ]; then
    case "$t" in nfs|cifs|glusterfs) pad="/mnt/pve/$s" ;; esac
  fi
  printf '%s' "$pad"
}

opslag_schrijfbaar() {
  local pad; pad="$(opslag_pad "$1")"
  [ -n "$pad" ] || return 0
  [ -d "$pad" ] || return 1
  local proef="$pad/.schrijfproef.$$"
  touch "$proef" 2>/dev/null || return 1
  rm -f "$proef"
}

if [ -z "${OPSLAG:-}" ]; then
  for kandidaat in $(opslag_kandidaten rootdir); do
    if opslag_schrijfbaar "$kandidaat"; then OPSLAG="$kandidaat"; break; fi
  done
fi
[ -n "${OPSLAG:-}" ] || die "Geen beschrijfbare opslag voor containers gevonden.
Controleer:  pvesm status --content rootdir
Op een NAS-opslag helpt 'no_root_squash' in de export, of kies een lokale opslag met OPSLAG=<naam>."

SJABLOON_OPSLAG="${SJABLOON_OPSLAG:-}"
if [ -z "$SJABLOON_OPSLAG" ]; then
  for kandidaat in $(opslag_kandidaten vztmpl); do SJABLOON_OPSLAG="$kandidaat"; break; done
fi
[ -n "$SJABLOON_OPSLAG" ] || die "Geen opslag gevonden die sjablonen kan bewaren (content vztmpl).
Controleer:  pvesm status --content vztmpl"

# ------------------------------------------------------------- sjabloon kiezen

sjabloon_aanwezig() {
  pvesm list "$1" --content vztmpl 2>/dev/null | grep -qF "$1:vztmpl/$2"
}

beschikbaar() {
  pveam available --section system 2>/dev/null \
    | grep -oE "[A-Za-z0-9._+-]+\.tar\.(zst|gz|xz)" \
    | grep -E "^debian-${1}-standard_.*_${ARCH}\." | sort -V | tail -1 || true
}

TEMPLATE="${TEMPLATE:-}"
if [ -z "$TEMPLATE" ]; then
  TEMPLATE="$(beschikbaar "$DEBIAN_MAJOR")"
fi
if [ -z "$TEMPLATE" ]; then
  warn "Geen Debian $DEBIAN_MAJOR-sjabloon voor $ARCH gevonden; ik zoek een andere versie."
  TEMPLATE="$(pveam available --section system 2>/dev/null \
    | grep -oE "[A-Za-z0-9._+-]+\.tar\.(zst|gz|xz)" \
    | grep -E "^debian-[0-9]+-standard_.*_${ARCH}\." | sort -V | tail -1 || true)"
fi
[ -n "$TEMPLATE" ] || die "Geen Debian-sjabloon beschikbaar voor $ARCH.
Draai:  pveam update && pveam available --section system | grep debian"

case "$TEMPLATE" in
  *_${ARCH}.tar*) : ;;
  *) die "Sjabloon $TEMPLATE hoort niet bij architectuur $ARCH." ;;
esac

if sjabloon_aanwezig "$SJABLOON_OPSLAG" "$TEMPLATE"; then
  log "Sjabloon $TEMPLATE staat al op '$SJABLOON_OPSLAG'"
else
  log "Sjabloon $TEMPLATE downloaden naar '$SJABLOON_OPSLAG' (kan even duren)"
  pveam download "$SJABLOON_OPSLAG" "$TEMPLATE" >/dev/null 2>&1 || true
  if ! sjabloon_aanwezig "$SJABLOON_OPSLAG" "$TEMPLATE"; then
    ALTERNATIEF="$(pveam list "$SJABLOON_OPSLAG" --content vztmpl 2>/dev/null \
      | grep -oE "debian-[0-9]+-standard_[^ ]*_${ARCH}\.tar\.(zst|gz|xz)" | sort -V | tail -1 || true)"
    if [ -n "$ALTERNATIEF" ]; then
      warn "Downloaden mislukte; ik gebruik wat er al staat: $ALTERNATIEF"
      TEMPLATE="$ALTERNATIEF"
    else
      die "Sjabloon $TEMPLATE kon niet gedownload worden en er staat geen andere Debian-versie klaar.
Draai:  pveam update && pveam available --section system | grep debian"
    fi
  fi
fi
TEMPLATE_PAD="$SJABLOON_OPSLAG:vztmpl/$TEMPLATE"
log "Sjabloon: $TEMPLATE_PAD"

# ------------------------------------------------------- bestaande container?

onze_container() {
  pct status "$1" >/dev/null 2>&1 || return 1
  local naam
  naam="$(pct config "$1" 2>/dev/null | sed -n 's/^hostname:[[:space:]]*//p' | head -1)"
  [ -n "$naam" ] && [ "$naam" = "$CT_HOSTNAME" ]
}

if [ -n "$CTID" ] && pct status "$CTID" >/dev/null 2>&1; then
  if onze_container "$CTID"; then
    log "Container $CTID bestaat al als '$CT_HOSTNAME'; ik hervat de inrichting."
    HERVATTEN=1
  else
    die "Container $CTID bestaat al en heet niet '$CT_HOSTNAME'. Kies een ander nummer of verwijder hem met: pct destroy $CTID"
  fi
else
  HERVATTEN=0
fi

if [ "$HERVATTEN" -eq 0 ]; then
  if [ -z "$CTID" ]; then
    CTID="$(pvesh get /cluster/nextid 2>/dev/null | tr -dc '0-9' || true)"
  fi
  if [ -z "$CTID" ]; then
    CTID="$(for i in $(seq 100 999); do
      pct status "$i" >/dev/null 2>&1 || [ -e "/etc/pve/lxc/$i.conf" ] || { echo "$i"; break; }
    done)"
  fi
  [ -n "$CTID" ] || die "Geen vrij containernummer gevonden."

  ip -o link show "$BRIDGE" >/dev/null 2>&1 || die "Bridge $BRIDGE bestaat niet op deze host.
Beschikbaar: $(ip -o link show | awk -F': ' '{print $2}' | grep -E '^vmbr' | tr '\n' ' ')
Geef de juiste mee met:  BRIDGE=vmbr1 bash $0"

  log "Container $CTID aanmaken op '$OPSLAG' (${GEHEUGEN} MB, ${SCHIJF} GB, $BRIDGE)"
  GELUKT=0
  for poging in $(seq 1 10); do
    if pct create "$CTID" "$TEMPLATE_PAD" \
        --hostname "$CT_HOSTNAME" \
        --cores "$CPU" --memory "$GEHEUGEN" --swap "$GEHEUGEN" \
        --rootfs "$OPSLAG:$SCHIJF" \
        --net0 "name=eth0,bridge=$BRIDGE,ip=dhcp" \
        --features nesting=1 \
        --unprivileged 1 \
        --onboot 1 \
        --description "WoningRadar — woningaanbod binnen 45 minuten van het Mediapark (Werdens Media)" \
        >/dev/null 2>&1; then
      GELUKT=1
      break
    fi
    warn "Container $CTID kon niet aangemaakt worden (mogelijk al in gebruik); ik probeer $((CTID + 1))"
    CTID=$((CTID + 1))
  done
  [ "$GELUKT" -eq 1 ] || die "Aanmaken van de container lukte niet. Controleer: pvesm status --content rootdir"
fi

if ! pct start "$CTID" 2>/dev/null; then
  if [ "$(pct status "$CTID" 2>/dev/null | awk '{print $2}')" != "running" ]; then
    warn "Container $CTID startte niet. Dit is de volledige uitleg van de laatste poging:"
    pct start "$CTID" --debug 2>&1 | tail -25 | sed 's/^/    /'
    die "De container is aangemaakt maar draait niet.
Diagnose in gewone taal:
  CTID=$CTID bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/diagnose-woningradar.sh)\"
Weghalen kan met: pct destroy $CTID"
  fi
fi
log "Container $CTID draait"

# ------------------------------------------------------------------ netwerk-IP

IP=""
for i in $(seq 1 60); do
  IP="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}' || true)"
  if [ -n "$IP" ]; then break; fi
  sleep 1
done
if [ -z "$IP" ]; then
  warn "Nog geen IP-adres gezien; de inrichting gaat door en de app is straks te vinden via de DHCP-reservering."
fi

# ------------------------------------------------------------ bestanden erin

log "App-bestanden naar de container sturen"
PUZZEL="$(mktemp -t woningradar-app.XXXXXXXX.tar.gz)"
trap 'rm -f "${PUZZEL:-}"' EXIT

LIJST=(server.js lib public data deploy HANDLEIDING.md README.md)
BESTAAND=()
for deel in "${LIJST[@]}"; do
  if [ -e "$KIT/$deel" ]; then BESTAAND+=("$deel"); fi
done
[ "${#BESTAAND[@]}" -gt 0 ] || die "Geen app-bestanden gevonden in $KIT."

tar czf "$PUZZEL" -C "$KIT" "${BESTAAND[@]}"

pct exec "$CTID" -- mkdir -p /opt/woningradar 2>/dev/null || true
pct push "$CTID" "$PUZZEL" /tmp/woningradar-app.tar.gz

log "Container inrichten (dit duurt een paar minuten)"
pct push "$CTID" "$KIT/deploy/proxmox/provision-woningradar.sh" /tmp/provision-woningradar.sh
pct exec "$CTID" -- chmod +x /tmp/provision-woningradar.sh
pct exec "$CTID" -- bash /tmp/provision-woningradar.sh

if [ -n "$IP" ]; then
  log "Klaar. Open WoningRadar op:  http://$IP/"
else
  log "Klaar. Zoek het adres met:  pct exec $CTID -- hostname -I"
fi
log "De eerste ronde begint automatisch en duurt enkele minuten; daarna vult de lijst zich."
log "Wachtwoord instellen doe je in de app onder het tabblad Beheer."
