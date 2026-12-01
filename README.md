![WoningRadar · Werdens Media](docs/img/omslag.png)

# WoningRadar · Werdens Media

[![Node.js 22](https://img.shields.io/badge/Node.js-22-2ea3f2?logo=nodejs&logoColor=white)](https://nodejs.org)
[![geen npm-afhankelijkheden](https://img.shields.io/badge/npm--afhankelijkheden-geen-5ff0e8)](package.json)
[![tests 38 groen](https://img.shields.io/badge/tests-38%20groen-2ea3f2)](test/app.test.js)
[![Proxmox LXC](https://img.shields.io/badge/Proxmox-LXC-1e73be)](deploy/proxmox)
[![licentie: alle rechten voorbehouden](https://img.shields.io/badge/licentie-alle%20rechten%20voorbehouden-94a3b8)](#licentie)

Zelfgehoste woningradar: houdt het koopaanbod bij binnen een rijtijd die jij instelt vanaf het
Mediapark in Hilversum, met eigen filters, kaart, favorieten en meldingen. Eén Node-service,
SQLite, geen externe pakketten en geen cloud die meeleest.

Gebruik van de app zelf staat in [HANDLEIDING.md](HANDLEIDING.md). Dit bestand gaat over
installeren, bijwerken en beheer op de server.

## Wat de app doet

**Zoeken en filteren** — prijs, oppervlakte, perceel, kamers, bouwjaar, energielabel, soort
woning, plaats, postcodegebied, rijtijd, en een zelfgetekend gebied op de kaart. Sorteren op
vraagprijs, prijs per m², oppervlak, rijtijd, bouwjaar of nieuw in het aanbod. Bewaarde
zoekopdrachten komen als knoppen terug en kunnen je melden bij nieuwe woningen.

**Beoordelen** — per woning de vraagprijs, de prijs per m² én het gemiddelde van de plaats met
het verschil in procenten, de bruto maandlasten bij de rente en looptijd die jij instelt, de
rijtijd, de prijsgeschiedenis, en wat er in de buurt is (supermarkt, school, station, groen)
uit OpenStreetMap.

**Vergelijken** — zet tot vier woningen naast elkaar; de app licht per regel de gunstigste
waarde uit.

**Bijhouden** — favorieten met notities, een tijdlijn per woning voor biedingen, tegenbods,
reacties en bezichtigingen, en een bellijst met prijsdalingen. Meldingen gaan naar Slack, naar de
mail en rechtstreeks naar je telefoon via web-push.

**Kaart** — alle treffers binnen de filters, een warmtebeeld van waar het meeste aanbod staat,
en de mogelijkheid zelf een gebied te tekenen waarbinnen je zoekt.

**Beheer** — rondes met verslag, instellingen, gebruikersaccounts met rollen, back-ups, het
PDF-rapport en het CSV-bestand van je selectie, en de foto's die de app zelf bewaart.

## Zo ziet het eruit

![Woningenlijst](docs/img/woningen.png)

![Demo van WoningRadar](docs/img/demo.gif)

*De hele demo als video: [docs/img/demo.mp4](docs/img/demo.mp4) (40 s).*

| | |
|---|---|
| ![Vergelijken](docs/img/vergelijk.png) | ![Detail](docs/img/detail.png) |
| **Vergelijken** — tot vier woningen naast elkaar, met de gunstigste waarde uitgelicht | **Woningdetail** — kenmerken, maandlasten, bod en traject, en de buurt erbij |
| ![Kaart met warmtebeeld](docs/img/kaart-warmte.png) | ![Filters](docs/img/filters.png) |
| **Kaart met warmtebeeld** — waar staat het meeste aanbod? | **Filters** — prijs, maandlasten, oppervlakte, energie, zelfgetekend gebied en bron |
| ![Beheer](docs/img/beheer.png) | ![Telefoon](docs/img/woningen-telefoon.png) |
| **Beheer** — rondes, instellingen, gebruikers, foto's en meldingen | **Telefoon** — dezelfde app, installeerbaar als PWA, met web-push |

## Installeren op Proxmox

Draai dit als root op de Proxmox-host. Het script haalt de kit op, maakt een Debian-container,
installeert Node.js en zet de app als systemd-dienst op poort 80.

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/install.sh)
```

Aan het eind noemt het script het adres, bijvoorbeeld `http://192.168.1.100/`. De eerste ronde
begint automatisch en duurt enkele minuten; daarna vult de lijst zich. Stel in de app onder
**Beheer** een wachtwoord in.

Handige variabelen:

| variabele | standaard | waarvoor |
|---|---|---|
| `CTID` | eerste vrije nummer | containernummer |
| `BRIDGE` | `vmbr0` | netwerkbrug |
| `OPSLAG` | automatisch | opslag voor de containerschijf |
| `GEHEUGEN` | `1024` | geheugen in MB |
| `SCHIJF` | `8` | schijf in GB |
| `DROOG=1` | – | alleen ophalen en tonen wat er zou gebeuren |

Bijvoorbeeld: `BRIDGE=vmbr1 GEHEUGEN=512 bash <(curl -fsSL …/install.sh)`

## Bijwerken

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/update-from-github.sh) <CTID>
```

De database, je favorieten en je instellingen blijven staan.

## Controleren of alles draait

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/check-woningradar.sh)
```

Start de container niet, dan zoekt het diagnosescript de oorzaak op en zegt wat je kunt doen:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/woningradar/main/deploy/proxmox/diagnose-woningradar.sh)
```

## Op de server

- **Programma:** `/opt/woningradar`
- **Database:** `/opt/woningradar/data/woningradar.db` (SQLite)
- **Back-ups:** `/opt/woningradar/backup` (aan te passen onder Beheer)
- **Dienst:** `systemctl status woningradar`, journaal met `journalctl -u woningradar -f`
- **Poort:** 80 (aan te passen met `POORT=` in `/etc/systemd/system/woningradar.service`)

Wachtwoord vergeten? Zet de beheerder terug naar "nog niet ingesteld":

```bash
pct exec <CTID> -- systemctl stop woningradar
pct exec <CTID> -- su -s /bin/bash woningradar -c \
  "node -e \"const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/opt/woningradar/data/woningradar.db');d.prepare('DELETE FROM instellingen WHERE sleutel=?').run('beheer_hash');d.prepare('DELETE FROM sessies').run();\""
pct exec <CTID> -- systemctl start woningradar
```

## Hoe het werkt

Eén Node.js-service zonder externe pakketten, met SQLite via `node:sqlite`. De browser krijgt één
pagina; Leaflet is meegeleverd, dus de app doet geen beroep op een CDN.

- `server.js` — HTTP, router, API, statische bestanden, de klok die verversingen en back-ups plant
- `lib/bron.js` — haalt het aanbod per postcodegebied op (met curl, omdat Cloudflare de
  TLS-vingerafdruk van Node's fetch blokkeert)
- `lib/ritten.js` — rijtijden vanaf het Mediapark: een meegeleverde postcodetabel plus OSRM per adres
- `lib/park.js` — haalt vakantieparken, parkeerplaatsen, bedrijfsruimte en losse grond uit de lijst
- `lib/radar.js` — de ronde: ophalen, bijwerken, nieuwe woningen beoordelen, melden; houdt per
  postcodegebied bij wat er veranderde, zodat lege gebieden minder vaak langsgelopen worden
- `lib/filters.js` — één filterdefinitie voor lijst, kaart, CSV en meldingen, inclusief het
  zelfgetekende gebied en het filter op maandlasten
- `lib/lasten.js` — bruto maandlasten (annuïteit) en de omgekeerde berekening
- `lib/gebied.js` — punt-in-veelhoek voor zelfgetekende zoekgebieden
- `lib/fotos.js` — foto's één keer ophalen en zelf bewaren, plus opruimen
- `lib/meldingen.js` — de bellijst en het doorsturen van prijsdalingen
- `lib/buurt.js` — buurtgegevens uit OpenStreetMap, per postcodegebied bewaard
- `lib/pdf.js` — klein PDF-schrijvertje voor het rapport (tekst, kaders en JPEG-foto's)
- `lib/push.js` — web-push: VAPID en aes128gcm-versleuteling, zonder pakketten
- `lib/gebruikers.js` — accounts met rollen (beheerder of kijker)
- `lib/bronnen/marktplaats.js` — tweede bron, als aanvulling en achtervang
- `lib/beheer.js` — wachtwoord (scrypt), sessies en rollen
- `lib/notify.js` — Slack en e-mail (SMTP zonder pakketten)
- `lib/backup.js` — dagelijkse back-up van eigen gegevens
- `data/postcodes.json` — 2.546 postcodegebieden met coördinaten en rijtijd vanaf het Mediapark
- `scripts/controleer-aanbod.js` — haalt de park- en fotocontrole over een bestaande database heen

Beheerder en gewone gebruiker zijn gescheiden op één plek in de router: lezen (`GET`) is open,
alles wat gegevens of de machine verandert loopt langs de poortwachter in `lib/beheer.js`.

## Wat de radar uit de lijst houdt

Het aanbod van de bron bevat veel dat geen woning is. De radar beoordeelt elke nieuwe woning en
haalt eruit wat niet klopt:

- **Vakantieparken en recreatiewoningen** — op woorden in de advertentie (`recreatiewoning`,
  `jaarplaats`, `permanente bewoning`), op makelaars die alleen parken verkopen en op
  eenheidscodes als `22-AGP03`.
- **Parkeerplaatsen, bedrijfsruimte en losse grond** — op woordgroepen die een gewone
  woningbeschrijving nooit gebruikt (`parkeerplaats te koop`, `bedrijfsruimte`, `ligplaats`).
- **Woningen waar de bron geen foto meer bij heeft** — de radar controleert bij elke woning of het
  beeld nog bestaat en zet dat in `foto_ok`. Het filter *alleen woningen met een werkende foto*
  gebruikt dat; in de praktijk is ongeveer een vijfde van de beelden inmiddels verdwenen.
- **Onder de € 50.000** — daar zit in dit gebied geen enkel huis, wel losse garages en
  parkeerplekken. De ondergrens staat standaard in het prijsfilter en is aan te passen.

Onder **Beheer** bepaal je per ronde hoeveel woningen er op park en op foto gecontroleerd worden.

## Testen

```bash
node --test test/app.test.js
```

De tests zetten zelf woningen in een tijdelijke database; er wordt niets van internet gehaald. Ze
controleren onder meer dat de poortwachter dicht zit, dat het wachtwoord nooit naar buiten lekt, dat
de pagina-scripts compileren, dat de park- en fotofilters doen wat ze beloven, dat een oudere
database de nieuwe kolommen erbij krijgt en dat alle installatiescripts heel zijn.

## Schermafbeeldingen en video opnieuw maken

```bash
python3 scripts/schiet-schermen.py http://127.0.0.1:8137     # docs/img/*.png
BASE=http://127.0.0.1:8137 node scripts/neem-demo-op.js /tmp/wr-frames
ffmpeg -y -f concat -safe 0 -i /tmp/wr-frames.txt -vf "scale=1440:900:flags=lanczos,fps=15" \
  -c:v libx264 -preset slower -crf 24 -pix_fmt yuv420p -movflags +faststart -an docs/img/demo.mp4
python3 -m http.server 8138 --directory . &                    # voor het omslagbeeld
python3 scripts/maak-omslag.py http://127.0.0.1:8138/docs/omslag.html docs/img/omslag.png
```

## Licentie

Alle rechten voorbehouden. Gebruik binnen Werdens Media.
