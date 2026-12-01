#!/usr/bin/env bash
# Zoekt uit waarom de WoningRadar-container niet start, en zegt wat je moet doen.
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/diagnose-woningradar.sh)
#   CTID=110 bash diagnose-woningradar.sh
set -uo pipefail

CT_HOSTNAME="${CT_HOSTNAME:-woningradar}"
CTID="${CTID:-${1:-}}"

printf '\033[1;34m==>\033[0m WoningRadar-diagnose\n\n'

if ! command -v pct >/dev/null 2>&1; then
  printf 'Dit is geen Proxmox-host (pct ontbreekt).\n'
  exit 1
fi

if [ -z "$CTID" ]; then
  CTID="$(pct list 2>/dev/null | awk -v n="$CT_HOSTNAME" '$3==n{print $1; exit}')"
fi
if [ -z "$CTID" ]; then
  printf 'Geen container met hostnaam %s gevonden.\n' "$CT_HOSTNAME"
  pct list 2>/dev/null
  exit 1
fi

printf 'Container %s\n\n' "$CTID"
printf -- '--- host ---\n'
printf 'pveversion : %s\n' "$(pveversion 2>/dev/null | head -1)"
printf 'kernel     : %s\n' "$(uname -r)"
printf 'lxc-start  : %s\n' "$(lxc-start --version 2>/dev/null)"
printf 'cgroup     : %s\n' "$(stat -fc %T /sys/fs/cgroup 2>/dev/null)"
printf 'apparmor   : %s\n' "$(aa-status --enabled 2>/dev/null && echo aan || echo uit/onbekend)"
printf 'opslag     :\n'
pvesm status --content rootdir 2>/dev/null | sed 's/^/             /'
printf 'ruimte     :\n'
df -h /var/lib/lxc 2>/dev/null | sed 's/^/             /'

printf '\n--- poging met uitleg ---\n'
LOG="$(pct start "$CTID" --debug 2>&1 || true)"
printf '%s\n' "$LOG" | tail -25 | sed 's/^/  /'
printf '%s\n' "$LOG" > "/tmp/woningradar-start-$CTID.log"
printf '\n(volledige log bewaard op /tmp/woningradar-start-%s.log)\n\n' "$CTID"

ADVIES=""
case "$LOG" in
  *'Failed to exec "/sbin/init"'*|*'/etc not present in CT'*|*'unexpected ostype'*)
    ADVIES="De schijf van de container is leeg of niet uitgepakt. Dat komt bijna altijd door de opslag.
   Doe:  pct destroy $CTID   en draai de installatie opnieuw met een andere opslag, bijvoorbeeld
         OPSLAG=local-lvm bash <(curl -fsSL .../deploy/proxmox/install.sh)" ;;
  *'symlink encountered'*)
    ADVIES="De opslagmap is een koppeling (komt voor bij iSCSI/LVM op Proxmox 9). Kies een andere opslag voor de schijf." ;;
  *'Failed to clone a new set of namespaces'*|*'Failed to mount "proc"'*|*'Failed to load bpf program'*)
    ADVIES="De host houdt alle containers tegen (kernel- of lxc-update nodig). Doe op de host:
   apt-get install -y --reinstall lxc-pve apparmor
   systemctl restart apparmor     (of herstart de host)" ;;
  *'Failed to set up id mapping'*|*'newuidmap failed'*)
    ADVIES="De id-mapping op de host mist een regel. Zet in zowel /etc/subuid als /etc/subgid:
   root:100000:65536" ;;
  *'autodev hooks'*|*'Script exited with status'*|*apparmor*)
    ADVIES="Een AppArmor-profiel of hook houdt de container tegen. Probeer:
   pct set $CTID --features \"\"    en daarna  aa-status" ;;
  *'Failed to mount'*)
    ADVIES="Er verwijst een koppeling (bind mount) naar iets dat niet bestaat. Kijk na:
   pct config $CTID | grep -E '^(mp|lxc.mount)'" ;;
  *'already exists'*)
    ADVIES="Het containernummer is al in gebruik (containers en virtuele machines delen de nummers).
   Geef een ander nummer mee:  bash create-woningradar-lxc.sh 130" ;;
esac

if [ -n "$ADVIES" ]; then
  printf -- '--- wat je kunt doen ---\n%s\n' "$ADVIES"
else
  printf -- '--- wat je kunt doen ---\nGeen bekend patroon herkend. Stuur de regels hierboven door, of kijk in
/tmp/woningradar-start-%s.log voor de volledige uitleg.\n' "$CTID"
fi

if pct status "$CTID" 2>/dev/null | grep -q running; then
  printf '\nDe container draait inmiddels. Controleer de app met:\n'
  printf '  pct exec %s -- journalctl -u woningradar -n 40 --no-pager\n' "$CTID"
fi
