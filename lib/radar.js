'use strict';
// De radar: één ronde haalt het aanbod van het zoekgebied op, werkt de database bij,
// beoordeelt nieuwe woningen en meldt wat er nieuw is.

const { haalPc4, haalDetailTekst, inPloegen } = require('./bron');
const { rijtijdenVoorAdressen, secondenVoorPostcode, MEDIAPARK } = require('./ritten');
const park = require('./park');
const filters = require('./filters');
const notify = require('./notify');
const { zetInstelling } = require('./db');

const STANDAARD_INSTELLINGEN = {
  harvest_radius: '60',        // minuten: welke postcodes halen we op
  harvest_richting: 'zuid',    // zuid | alles
  gelijktijdig: '3',
  max_park_checks: '150',
  max_foto_checks: '150',
  max_osrm_verzoeken: '6',
  interval_uur: '12',
  notificatie_aan: '1',
  slack_webhook: '',
  smtp_host: '', smtp_poort: '587', smtp_gebruiker: '', smtp_wachtwoord: '', mail_naar: '',
  beheer_hash: null
};

const toestand = {
  bezig: false,
  gestart: null,
  klaar: null,
  gedaan: 0,
  totaal: 0,
  gevonden: 0,
  nieuw: 0,
  fouten: 0,
  verslag: 'Nog niet gedraaid.',
  afbreken: false
};

function postcodesVoorRonde(ctx) {
  const radius = Number(ctx.inst('harvest_radius')) || 60;
  const richting = ctx.inst('harvest_richting') || 'zuid';
  const uit = [];
  for (const [pc4, v] of Object.entries(ctx.tabel)) {
    if (v.min > radius) continue;
    if (richting === 'zuid' && v.lat > MEDIAPARK.lat) continue;
    if (richting === 'noord' && v.lat < MEDIAPARK.lat) continue;
    uit.push(pc4);
  }
  // dichtstbij eerst: bij een afgebroken ronde is het belangrijkste deel al binnen
  uit.sort((a, b) => ctx.tabel[a].min - ctx.tabel[b].min);
  return uit;
}

function upsert(ctx, p) {
  const db = ctx.db;
  const nu = new Date().toISOString();
  const bestaand = db.prepare('SELECT id, prijs, eerst_gezien, park, park_reden FROM woningen WHERE id = ?').get(p.id);
  if (!bestaand) {
    db.prepare(`INSERT INTO woningen
      (id, url, straat, huisnr, postcode, pc4, plaats, lat, lon, prijs, prijs_label, market_label,
       ml_prijs, m2, perceel, kamers, bouwjaar, energie, object_type, status, makelaar, office_id,
       img, fotos, rijtijd, rijtijd_bron, park, park_reden, weg, eerst_gezien, laatst_gezien, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,0,?,?,?)`)
      .run(p.id, p.url, p.straat, p.huisnr, p.postcode, p.pc4, p.plaats, p.lat, p.lon, p.prijs,
        p.prijs_label, p.market_label, p.ml_prijs, p.m2, p.perceel, p.kamers, p.bouwjaar, p.energie,
        p.object_type, p.status, p.makelaar, p.office_id, p.img, p.fotos,
        secondenVoorPostcode(ctx.tabel, p.postcode), 'postcode', nu, nu, p.updated_at);
    return 'nieuw';
  }
  // prijswijziging vastleggen
  if (bestaand.prijs !== p.prijs) {
    db.prepare('INSERT INTO prijzen (woning_id, prijs, wanneer) VALUES (?, ?, ?)').run(p.id, p.prijs, nu);
  }
  db.prepare(`UPDATE woningen SET
      url=?, straat=?, huisnr=?, postcode=?, pc4=?, plaats=?, lat=?, lon=?, prijs=?, prijs_label=?,
      market_label=?, ml_prijs=?, m2=?, perceel=?, kamers=?, bouwjaar=?, energie=?, object_type=?,
      status=?, makelaar=?, office_id=?, img=?, fotos=?, prijs_eerder=?, laatst_gezien=?, weg=0, updated_at=?
    WHERE id=?`)
    .run(p.url, p.straat, p.huisnr, p.postcode, p.pc4, p.plaats, p.lat, p.lon, p.prijs, p.prijs_label,
      p.market_label, p.ml_prijs, p.m2, p.perceel, p.kamers, p.bouwjaar, p.energie, p.object_type,
      p.status, p.makelaar, p.office_id, p.img, p.fotos,
      bestaand.prijs !== p.prijs ? bestaand.prijs : null, nu, p.updated_at, p.id);
  return 'bijgewerkt';
}

// Bestaat de foto nog bij de bron? (CloudFront geeft 403 voor opgeruimde beelden.)
async function fotoBestaat(url) {
  for (const methode of ['HEAD', 'GET']) {
    try {
      const r = await fetch(url, { method: methode, signal: AbortSignal.timeout(12000) });
      if (r.ok) {
        if (methode === 'GET') await r.arrayBuffer().catch(() => null);
        return true;
      }
      if (r.status === 403 || r.status === 404) return false;
    } catch {
      return false;
    }
  }
  return false;
}

async function ronde(ctx, { opnieuw = false } = {}) {
  if (toestand.bezig) return { bezig: true, verslag: 'Er loopt al een ronde.' };
  const db = ctx.db;
  const begin = Date.now();
  const sindsIso = new Date(begin).toISOString();
  toestand.bezig = true;
  toestand.gestart = new Date().toISOString();
  toestand.klaar = null;
  toestand.gedaan = 0;
  toestand.gevonden = 0;
  toestand.nieuw = 0;
  toestand.fouten = 0;
  toestand.afbreken = false;

  const pc4s = postcodesVoorRonde(ctx);
  toestand.totaal = pc4s.length;
  const gezien = new Set();
  const gelukt = new Set();
  const fouten = [];

  const gelijktijdig = Math.max(1, Math.min(6, Number(ctx.inst('gelijktijdig')) || 3));
  const uit = await inPloegen(pc4s, gelijktijdig, async (pc4) => {
    if (toestand.afbreken) return null;
    const r = await haalPc4(pc4);
    toestand.gedaan++;
    if (!r.ok) {
      toestand.fouten++;
      if (fouten.length < 8) fouten.push(`${pc4}: ${r.reden}`);
      return null;
    }
    gelukt.add(pc4);
    toestand.gevonden += r.panden.length;
    const nieuwHier = [];
    for (const p of r.panden) {
      const soort = upsert(ctx, p);
      gezien.add(p.id);
      if (soort === 'nieuw') {
        toestand.nieuw++;
        nieuwHier.push(p);
      }
    }
    return nieuwHier;
  });

  const nieuw = uit.filter(Boolean).flat();

  // Nieuwe woningen nauwkeuriger in de tijd zetten (per adres, OSRM).
  const maxOsrm = Number(ctx.inst('max_osrm_verzoeken')) || 6;
  const teVerfijnen = nieuw.filter((p) => p.lat && p.lon).slice(0, maxOsrm * 90);
  if (teVerfijnen.length) {
    try {
      const tijden = await rijtijdenVoorAdressen(teVerfijnen, { maxVerzoeken: maxOsrm });
      for (let i = 0; i < teVerfijnen.length; i++) {
        if (tijden[i] !== null) {
          db.prepare('UPDATE woningen SET rijtijd = ?, rijtijd_bron = ? WHERE id = ?')
            .run(tijden[i], 'osrm', teVerfijnen[i].id);
        }
      }
    } catch { /* postcodetijd blijft staan */ }
  }

  // Nieuwe woningen controleren op vakantiepark-aanbod.
  const maxChecks = Number(ctx.inst('max_park_checks')) || 150;
  const teChecken = db.prepare(
    'SELECT id, url, huisnr, straat, object_type, makelaar FROM woningen WHERE park_reden IS NULL AND weg = 0 ORDER BY eerst_gezien DESC LIMIT ?'
  ).all(maxChecks);
  if (teChecken.length) {
    await inPloegen(teChecken, 3, async (rij) => {
      let tekst = '';
      try {
        tekst = await haalDetailTekst(rij.url, { timeoutMs: 20000 });
      } catch { /* pagina niet bereikbaar: alleen op eigen gegevens beoordelen */ }
      const oordeel = park.beoordeel(rij, tekst);
      db.prepare('UPDATE woningen SET park = ?, park_reden = ? WHERE id = ?')
        .run(oordeel.park ? 1 : 0, oordeel.reden || '', rij.id);
    });
  }

  // Controleren of de bron nog een foto bij de woning heeft (verdwenen foto's geven lege vakken).
  const maxFotos = Number(ctx.inst('max_foto_checks')) || 150;
  const teFotograferen = db.prepare(
    'SELECT id, img FROM woningen WHERE foto_ok IS NULL AND img IS NOT NULL AND weg = 0 ORDER BY eerst_gezien DESC LIMIT ?'
  ).all(maxFotos);
  if (teFotograferen.length) {
    await inPloegen(teFotograferen, 6, async (rij) => {
      const ok = await fotoBestaat(rij.img + '_thumb.jpg');
      db.prepare('UPDATE woningen SET foto_ok = ? WHERE id = ?').run(ok ? 1 : 0, rij.id);
    });
  }

  // Woningen waarvan de postcode deze ronde wél gelukt is maar die niet meer in het aanbod
  // staan: na drie gemiste rondes als 'weg' markeren (verkocht of uit de verkoop gehaald).
  const nu = new Date().toISOString();
  const pc4Lijst = [...gelukt];
  for (let i = 0; i < pc4Lijst.length; i += 400) {
    const deel = pc4Lijst.slice(i, i + 400);
    const plaats = deel.map(() => '?').join(',');
    db.prepare(`UPDATE woningen SET gemist = gemist + 1, weg = CASE WHEN gemist + 1 >= 3 THEN 1 ELSE weg END
                WHERE pc4 IN (${plaats}) AND laatst_gezien < ?`).run(...deel, nu);
  }
  if (gezien.size) {
    const ids = [...gezien];
    for (let i = 0; i < ids.length; i += 400) {
      const deel = ids.slice(i, i + 400);
      db.prepare(`UPDATE woningen SET gemist = 0, weg = 0 WHERE id IN (${deel.map(() => '?').join(',')})`)
        .run(...deel);
    }
  }

  const geduurd = Math.round((Date.now() - begin) / 1000);
  const verslag = `${toestand.gedaan}/${toestand.totaal} postcodes · ${toestand.gevonden} woningen gezien · ` +
    `${toestand.nieuw} nieuw${toestand.fouten ? ` · ${toestand.fouten} postcodes mislukt` : ''}`;
  toestand.verslag = verslag;
  toestand.klaar = new Date().toISOString();
  toestand.bezig = false;

  db.prepare('INSERT INTO runs (wanneer, geduurd, postcodes, gevonden, nieuw, verslag) VALUES (?,?,?,?,?,?)')
    .run(nu, geduurd, toestand.gedaan, toestand.gevonden, toestand.nieuw, verslag);
  db.prepare('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT 200)').run();

  zetInstelling(db, 'laatste_run', nu);
  zetInstelling(db, 'laatste_verslag', verslag);
  if (fouten.length) zetInstelling(db, 'laatste_fouten', fouten.join(' | '));
  else zetInstelling(db, 'laatste_fouten', '');

  let gemeld = 0;
  if (ctx.inst('notificatie_aan') === '1') {
    try {
      gemeld = await notify.meld(ctx, sindsIso);
    } catch (e) {
      zetInstelling(db, 'laatste_melding_fout', String(e && e.message ? e.message : e));
    }
  }
  return { bezig: false, verslag, nieuw: toestand.nieuw, geduurd, gemeld };
}

// Hervat een ronde voor één postcode (gebruikt door /api/ververs?pc4=1234).
async function rondeVoorPostcode(ctx, pc4) {
  const r = await haalPc4(pc4);
  if (!r.ok) return { ok: false, reden: r.reden };
  let nieuw = 0;
  for (const p of r.panden) {
    if (upsert(ctx, p) === 'nieuw') nieuw++;
  }
  return { ok: true, gevonden: r.panden.length, nieuw };
}

module.exports = { ronde, rondeVoorPostcode, toestand, postcodesVoorRonde, STANDAARD_INSTELLINGEN };
