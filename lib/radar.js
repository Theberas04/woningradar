'use strict';
// De radar: één ronde haalt het aanbod van het zoekgebied op, werkt de database bij,
// beoordeelt nieuwe woningen en meldt wat er nieuw is.

const { haalPc4, haalPlaats, haalDetailTekst, inPloegen } = require('./bron');
const { rijtijdenVoorAdressen, secondenVoorPostcode, MEDIAPARK } = require('./ritten');
const park = require('./park');
const filters = require('./filters');
const notify = require('./notify');
const fotos = require('./fotos');
const meldingen = require('./meldingen');
const { zetInstelling } = require('./db');

const STANDAARD_INSTELLINGEN = {
  harvest_radius: '60',        // minuten: welke postcodes halen we op
  harvest_richting: 'zuid',    // zuid | alles
  gelijktijdig: '3',
  max_park_checks: '150',
  max_foto_checks: '150',
  max_foto_downloads: '250',   // foto's per ronde zelf ophalen en bewaren
  gerichte_verversing: '1',    // 1 = postcodegebieden zonder aanbod minder vaak bekijken
  lege_beurt: '3',             // hoe vaak zo'n leeg gebied alsnog aan bod komt
  bron_marktplaats: '0',       // 1 = Marktplaats als tweede bron meenemen
  melden_prijsdaling: '1',
  prijsdaling_drempel: '5000', // vanaf dit bedrag doorsturen (Slack, mail, push)
  hypotheek_rente: '4.0',
  hypotheek_looptijd: '30',
  hypotheek_inleg: '0',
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

// Welke postcodegebieden horen bij het zoekgebied (radius + richting)?
function kandidatenVoorRonde(ctx) {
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

// Gerichte verversing: postcodegebieden waar al rondes lang niets staat, hoeven niet elke keer
// opnieuw langsgelopen te worden. Gebieden waar iets veranderde gaan juist voor.
function planVoorRonde(ctx) {
  const kandidaten = kandidatenVoorRonde(ctx);
  if (ctx.inst('gerichte_verversing') !== '1') {
    return { postcodes: kandidaten, overgeslagen: 0, kandidaten: kandidaten.length, actief: kandidaten.length };
  }
  const beurt = Math.max(1, Math.min(12, Number(ctx.inst('lege_beurt')) || 3));
  const teller = Number(ctx.inst('ronde_teller')) || 0;
  const stats = new Map(
    ctx.db.prepare('SELECT pc4, laatst, wijziging, leeg FROM pc4_ronde').all().map((r) => [r.pc4, r])
  );

  const actief = [];
  const leeg = [];
  for (const pc4 of kandidaten) {
    const s = stats.get(pc4);
    if (!s || !s.laatst) actief.push(pc4);                       // nog nooit gedaan
    else if (s.leeg >= beurt && s.wijziging === 0) leeg.push(pc4); // al vaak leeg
    else actief.push(pc4);
  }
  // De lege gebieden komen alleen mee als ze aan de beurt zijn. Ronde 0 is de allereerste
  // ronde: dan is er nog niets bekend en loopt alles mee.
  const meedoen = teller > 0 && teller % beurt === 0 ? leeg : [];
  actief.sort((a, b) => {
    const sa = stats.get(a), sb = stats.get(b);
    const wa = sa ? sa.wijziging : 99, wb = sb ? sb.wijziging : 99;
    if (wa !== wb) return wb - wa;
    const la = sa && sa.laatst ? sa.laatst : '';
    const lb = sb && sb.laatst ? sb.laatst : '';
    return la < lb ? -1 : la > lb ? 1 : 0;
  });
  meedoen.sort((a, b) => ctx.tabel[a].min - ctx.tabel[b].min);
  return {
    postcodes: [...actief, ...meedoen],
    overgeslagen: leeg.length - meedoen.length,
    kandidaten: kandidaten.length,
    actief: actief.length
  };
}

function postcodesVoorRonde(ctx) {
  return planVoorRonde(ctx).postcodes;
}

function upsert(ctx, p) {
  const db = ctx.db;
  const nu = new Date().toISOString();
  const bestaand = db.prepare('SELECT id, prijs, eerst_gezien, park, park_reden FROM woningen WHERE id = ?').get(p.id);
  if (!bestaand) {
    db.prepare(`INSERT INTO woningen
      (id, url, straat, huisnr, postcode, pc4, plaats, gemeente, lat, lon, prijs, prijs_label,
       market_label, ml_prijs, m2, perceel, kamers, bouwjaar, energie, object_type, status, makelaar,
       office_id, img, fotos, rijtijd, rijtijd_bron, bron, park, park_reden, weg, eerst_gezien,
       laatst_gezien, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,0,?,?,?)`)
      .run(p.id, p.url, p.straat, p.huisnr, p.postcode, p.pc4, p.plaats, p.gemeente || null, p.lat, p.lon,
        p.prijs, p.prijs_label, p.market_label, p.ml_prijs, p.m2, p.perceel, p.kamers, p.bouwjaar,
        p.energie, p.object_type, p.status, p.makelaar, p.office_id, p.img, p.fotos,
        secondenVoorPostcode(ctx.tabel, p.postcode), 'postcode', p.bron || 'huispedia', nu, nu, p.updated_at);
    return { soort: 'nieuw', oud: null, nieuw: p.prijs };
  }
  // prijswijziging vastleggen
  const gewijzigd = bestaand.prijs !== p.prijs;
  if (gewijzigd) {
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
      gewijzigd ? bestaand.prijs : null, nu, p.updated_at, p.id);
  if (gewijzigd) {
    return { soort: 'prijs', oud: bestaand.prijs, nieuw: p.prijs, woning: { ...p, park: bestaand.park } };
  }
  return { soort: 'bijgewerkt', oud: null, nieuw: p.prijs };
}

// Bestaat de foto nog bij de bron? (CloudFront geeft 403 voor opgeruimde beelden.)
// Beeld-URL: bij de hoofdbron plakken we de kleine variant erachter; een volledige
// afbeeldingsurl (tweede bron) gebruiken we zoals hij is.
function beeldUrl(img) {
  const url = String(img || '');
  return /\.(jpe?g|png|webp)(\?|$)/i.test(url) ? url : `${url}_thumb.jpg`;
}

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

async function ronde(ctx, { opnieuw = false, stil = false } = {}) {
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

  const plan = planVoorRonde(ctx);
  const pc4s = plan.postcodes;
  toestand.totaal = pc4s.length;
  toestand.overgeslagen = plan.overgeslagen;
  const gezien = new Set();
  const gelukt = new Set();
  const fouten = [];
  const perPc4 = new Map();          // pc4 -> { gevonden, nieuw, wijziging, plaats, plaats_slug }
  const prijsdalingen = [];

  const gelijktijdig = Math.max(1, Math.min(6, Number(ctx.inst('gelijktijdig')) || 3));
  const uit = await inPloegen(pc4s, gelijktijdig, async (pc4) => {
    if (toestand.afbreken) return null;
    let r = await haalPc4(pc4);
    let via = 'postcode';
    if (!r.ok) {
      // Terugvalroute: de stedenpagina van dezelfde plaats dekt ook deze postcode.
      const bekend = ctx.db.prepare('SELECT plaats_slug FROM pc4_ronde WHERE pc4 = ?').get(pc4);
      if (bekend && bekend.plaats_slug) {
        const alternatief = await haalPlaats(bekend.plaats_slug, pc4);
        if (alternatief.ok) { r = alternatief; via = 'plaats'; }
      }
    }
    toestand.gedaan++;
    if (!r.ok) {
      toestand.fouten++;
      if (fouten.length < 8) fouten.push(`${pc4}: ${r.reden}`);
      const mis = perPc4.get(pc4) || { gevonden: 0, nieuw: 0, wijziging: 0 };
      mis.mislukt = 1;
      perPc4.set(pc4, mis);
      return null;
    }
    gelukt.add(pc4);
    toestand.gevonden += r.panden.length;
    const hier = perPc4.get(pc4) || { gevonden: 0, nieuw: 0, wijziging: 0, mislukt: 0 };
    hier.gevonden += r.panden.length;
    hier.mislukt = 0;
    hier.via = via;
    const nieuwHier = [];
    for (const p of r.panden) {
      const u = upsert(ctx, p);
      gezien.add(p.id);
      if (u.soort === 'nieuw') {
        toestand.nieuw++;
        hier.nieuw++;
        nieuwHier.push(p);
      } else if (u.soort === 'prijs') {
        hier.wijziging++;
        prijsdalingen.push({ woning: u.woning || p, oud: u.oud, nieuw: u.nieuw });
      }
      if (p.plaats) { hier.plaats = p.plaats; hier.plaats_slug = p.plaats_slug || hier.plaats_slug; }
    }
    perPc4.set(pc4, hier);
    return nieuwHier;
  });

  // Prijsveranderingen vastleggen en (boven de drempel) doorsturen.
  for (const daling of prijsdalingen) {
    try {
      await meldingen.prijsWijziging(ctx, daling);
    } catch (e) {
      if (!stil) console.error('[prijsmelding]', e.message);
    }
  }

  // Wat we per postcodegebied zagen, stuurt de volgende gerichte verversing.
  {
    const nuIso = new Date().toISOString();
    const bewaar = ctx.db.prepare(
      `INSERT INTO pc4_ronde (pc4, plaats, plaats_slug, laatst, gevonden, nieuw, wijziging, leeg, mislukt)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(pc4) DO UPDATE SET
         plaats = COALESCE(excluded.plaats, pc4_ronde.plaats),
         plaats_slug = COALESCE(excluded.plaats_slug, pc4_ronde.plaats_slug),
         laatst = excluded.laatst, gevonden = excluded.gevonden, nieuw = excluded.nieuw,
         wijziging = excluded.wijziging, leeg = excluded.leeg, mislukt = excluded.mislukt`
    );
    for (const pc4 of pc4s) {
      const h = perPc4.get(pc4);
      if (!h) continue;
      const leeg = h.gevonden === 0 && !h.mislukt ? 1 : 0;
      bewaar.run(pc4, h.plaats || null, h.plaats_slug || null, nuIso, h.gevonden, h.nieuw,
        h.wijziging, leeg, h.mislukt || 0);
    }
    zetInstelling(ctx.db, 'ronde_teller', String((Number(ctx.inst('ronde_teller')) || 0) + 1));
  }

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
      const ok = await fotoBestaat(beeldUrl(rij.img));
      db.prepare('UPDATE woningen SET foto_ok = ? WHERE id = ?').run(ok ? 1 : 0, rij.id);
    });
  }

  // Foto's die nog goed zijn één keer zelf ophalen, zodat ze niet meer kunnen verdwijnen.
  const maxDownloads = Number(ctx.inst('max_foto_downloads'));
  let fotoVerslag = { gedaan: 0, gelukt: 0, mislukt: 0 };
  if (Number.isFinite(maxDownloads) && maxDownloads > 0) {
    try {
      fotoVerslag = await fotos.haalBij(ctx, { max: maxDownloads });
    } catch (e) {
      if (!stil) console.error('[fotos]', e.message);
    }
  }

  // Tweede bron (Marktplaats), als die aanstaat. Levert weinig op maar houdt het aanbod
  // compleet als de hoofdbron geblokkeerd raakt.
  let tweedeBron = null;
  if (ctx.inst('bron_marktplaats') === '1') {
    try {
      const marktplaats = require('./bronnen/marktplaats');
      const r = await marktplaats.haalAlles({
        maxPaginas: 6,
        lat: MEDIAPARK.lat,
        lon: MEDIAPARK.lon,
        stil
      });
      let overgenomen = 0;
      for (const w of r.woningen) {
        if (secondenVoorPostcode(ctx.tabel, w.postcode) > (Number(ctx.inst('harvest_radius')) || 60) * 60) continue;
        const u = upsert(ctx, w);
        if (u.soort === 'nieuw') { overgenomen++; toestand.nieuw++; }
      }
      tweedeBron = { gezien: r.woningen.length, overgenomen, overgeslagen: r.overgeslagen };
    } catch (e) {
      if (!stil) console.error('[marktplaats]', e.message);
      tweedeBron = { fout: String(e && e.message ? e.message : e) };
    }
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
  const stukken = [
    `${toestand.gedaan}/${toestand.totaal} postcodes`,
    `${toestand.gevonden} woningen gezien`,
    `${toestand.nieuw} nieuw`
  ];
  if (toestand.overgeslagen) stukken.push(`${toestand.overgeslagen} lege gebieden overgeslagen`);
  if (prijsdalingen.length) stukken.push(`${prijsdalingen.length} prijswijzigingen`);
  if (fotoVerslag.gelukt) stukken.push(`${fotoVerslag.gelukt} foto's bewaard`);
  if (tweedeBron) {
    stukken.push(tweedeBron.fout
      ? 'tweede bron mislukt'
      : `tweede bron: ${tweedeBron.gezien} gezien, ${tweedeBron.overgenomen} overgenomen`);
  }
  if (toestand.fouten) stukken.push(`${toestand.fouten} postcodes mislukt`);
  const verslag = stukken.join(' · ');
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
    if (upsert(ctx, p).soort === 'nieuw') nieuw++;
  }
  return { ok: true, gevonden: r.panden.length, nieuw };
}

module.exports = {
  ronde, rondeVoorPostcode, toestand, postcodesVoorRonde, planVoorRonde,
  kandidatenVoorRonde, beeldUrl, STANDAARD_INSTELLINGEN
};
