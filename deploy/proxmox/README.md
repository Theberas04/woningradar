# Deploykit voor Proxmox

Alles wat je nodig hebt om WoningRadar op een Proxmox VE-host te zetten. Je draait normaal
alleen `install.sh`; de rest wordt vanzelf gebruikt.

| bestand | waarvoor |
|---|---|
| `install.sh` | de one-liner: haalt de kit op naar `/opt/woningradar-kit` en start het maakscript |
| `create-woningradar-lxc.sh` | maakt de container aan (of hervat een half-ingerichte) en richt hem in |
| `provision-woningradar.sh` | draait ín de container: Node.js, gebruiker, bestanden, systemd-dienst |
| `check-woningradar.sh` | controleert of de app echt draait en antwoordt |
| `update-from-github.sh` | werkt een bestaande container bij naar de nieuwste versie |
| `diagnose-woningradar.sh` | zoekt uit waarom een container niet start |

## Draaien

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/install.sh)
```

## Proeven zonder Proxmox-host

`pct` bestaat alleen op een Proxmox-host, dus op elke andere machine kun je de one-liner wel
testen tot en met het ophalen van de kit:

```bash
FETCH_ONLY=1 KIT_DIR=/tmp/kit-proef bash deploy/proxmox/install.sh
for f in /tmp/kit-proef/deploy/proxmox/*.sh; do bash -n "$f"; done
```

`DROOG=1` doet hetzelfde en vertelt welk maakscript er zou draaien. Wat je hiermee **niet**
bewijst is dat `pct create` en het inrichten op jouw host werken — dat zie je pas op de host
zelf, en daar is `check-woningradar.sh` het vangnet voor.

## Wat het maakscript zelf uitzoekt

- **Opslag:** de schijf van de container uit `pvesm status --content rootdir`, het sjabloon uit
  `--content vztmpl` — dat zijn op een standaardhost twee verschillende opslagen. Alleen
  beschrijfbare opslag wordt gekozen (een NAS met `root_squash` laat `pct create` anders sterven).
- **Sjabloon:** de nieuwste Debian voor de architectuur van de host (`amd64` of `arm64`); een
  verkeerde architectuur geeft een container die niet start.
- **Containernummer:** uit `pvesh get /cluster/nextid`, en bij "already exists" schuift het op —
  containers en virtuele machines delen dezelfde nummers.
- **Hervatten:** een container met dezelfde hostnaam wordt niet opnieuw aangemaakt maar verder
  ingericht. Zo hoef je na één mislukte stap niet met de hand op te ruimen.
- **Node.js:** uit de NodeSource-bron, met de officiële tarball als terugval. De app heeft Node 22
  of nieuwer nodig (`node:sqlite`); staat het te oud, dan faalt de inrichting met uitleg in plaats
  van een half werkende app.

## Poort 80 en geen nginx

De app serveert zijn eigen bestanden en bindt poort 80 via `CAP_NET_BIND_SERVICE` in de
systemd-dienst. Er staat bewust geen nginx voor: een proxy die zijn eigen `/healthz` beantwoordt
laat de controle slagen terwijl de pagina niet bestaat. De eigen gezondheidsroute draagt daarom het
kenmerk `x-woningradar: app`, en `check-woningradar.sh` eist dat kenmerk én dat de poort van `node`
is.
