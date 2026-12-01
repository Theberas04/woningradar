#!/usr/bin/env node
'use strict';
// Controleert het aanbod in de database op vakantieparken, niet-woonbaar aanbod en foto's.
// Handig om een verse database snel netjes te krijgen zonder te wachten op de rondes van de app.
//
//   node scripts/controleer-aanbod.js [--filter="prijs<=300000 AND rijtijd<=2700"] [--park=500] [--foto=500]
//
// De app doet hetzelfde, maar met een maximum per ronde (zie Beheer → Max. parkcontroles).
const path = require('node:path');
const { maak } = require('../server.js');
const { haalDetailTekst, inPloegen } = require('../lib/bron');
const park = require('../lib/park');

function optie(naam, standaard) {
  const treffer = process.argv.find((a) => a.startsWith(`--${naam}=`));
  return treffer ? treffer.split('=').slice(1).join('=') : standaard;
}

const FILTER = optie('filter', 'prijs <= 300000 AND rijtijd <= 2700 AND park = 0 AND weg = 0');
const MAX_PARK = Number(optie('park', 400));
const MAX_FOTO = Number(optie('foto', 400));

(async () => {
  const { ctx } = maak({ dbPad: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'woningradar.db') });

  const teChecken = ctx.db.prepare(
    `SELECT id, url, huisnr, straat, object_type, makelaar FROM woningen WHERE (${FILTER}) AND park_reden IS NULL LIMIT ?`
  ).all(MAX_PARK);
  console.log(`${teChecken.length} woningen controleren op park/niet-woonbaar aanbod`);

  let parken = 0, gedaan = 0;
  await inPloegen(teChecken, 4, async (rij) => {
    let tekst = '';
    try {
      tekst = await haalDetailTekst(rij.url, { timeoutMs: 20000 });
    } catch { /* pagina niet bereikbaar: alleen op eigen gegevens beoordelen */ }
    const oordeel = park.beoordeel(rij, tekst);
    ctx.db.prepare('UPDATE woningen SET park = ?, park_reden = ? WHERE id = ?')
      .run(oordeel.park ? 1 : 0, oordeel.reden || '', rij.id);
    if (oordeel.park) parken++;
    if (++gedaan % 50 === 0) console.log(`  ${gedaan}/${teChecken.length} · ${parken} afgekeurd`);
  });
  console.log(`parkcontrole klaar: ${gedaan} gedaan, ${parken} afgekeurd`);

  const teFotograferen = ctx.db.prepare(
    `SELECT id, img FROM woningen WHERE (${FILTER}) AND foto_ok IS NULL AND img IS NOT NULL LIMIT ?`
  ).all(MAX_FOTO);
  console.log(`${teFotograferen.length} foto's controleren`);
  let ok = 0, weg = 0;
  await inPloegen(teFotograferen, 8, async (rij) => {
    let goede = false;
    for (const methode of ['HEAD', 'GET']) {
      try {
        const r = await fetch(rij.img + '_thumb.jpg', { method: methode, signal: AbortSignal.timeout(12000) });
        if (r.ok) {
          if (methode === 'GET') await r.arrayBuffer().catch(() => null);
          goede = true;
          break;
        }
        if (r.status === 403 || r.status === 404) break;
      } catch { break; }
    }
    ctx.db.prepare('UPDATE woningen SET foto_ok = ? WHERE id = ?').run(goede ? 1 : 0, rij.id);
    goede ? ok++ : weg++;
  });
  console.log(`fotocontrole klaar: ${ok} met foto, ${weg} zonder`);

  const samenvatting = ctx.db.prepare(
    `SELECT COUNT(*) totaal, SUM(park) park, SUM(foto_ok = 1) met_foto FROM woningen WHERE (${FILTER})`
  ).get();
  console.log('stand van zaken binnen het filter:', samenvatting);
  process.exit(0);
})().catch((e) => {
  console.error('fout:', e.message);
  process.exit(1);
});
