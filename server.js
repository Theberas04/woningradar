'use strict';
// WoningRadar: één Node-service met HTTP, API, SQLite en de bestanden uit public/.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const db = require('./lib/db');
const beheer = require('./lib/beheer');
const filters = require('./lib/filters');
const radar = require('./lib/radar');
const ritten = require('./lib/ritten');
const backup = require('./lib/backup');

const VERSIE = '1.0.0';
const PUBLIEK = path.join(__dirname, 'public');
const DB_PAD = process.env.DB_PATH || path.join(__dirname, 'data', 'woningradar.db');
const POSTCODE_TABEL = process.env.POSTCODE_TABEL || path.join(__dirname, 'data', 'postcodes.json');
const POORT = Number(process.env.POORT || process.env.PORT || 80);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function maak({ dbPad = DB_PAD, tabelPad = POSTCODE_TABEL, stil = false } = {}) {
  const database = db.open(dbPad);
  let tabel = {};
  try {
    tabel = ritten.laadTabel(tabelPad);
  } catch (e) {
    if (!stil) console.error('[woningradar] postcodetabel niet gelezen:', e.message);
  }

  // standaardinstellingen één keer neerzetten
  for (const [sleutel, waarde] of Object.entries(radar.STANDAARD_INSTELLINGEN)) {
    if (waarde === null) continue;
    if (db.instelling(database, sleutel) === null) db.zetInstelling(database, sleutel, waarde);
  }
  if (db.instelling(database, 'versie') === null) db.zetInstelling(database, 'versie', VERSIE);

  const ctx = {
    db: database,
    tabel,
    inst: (sleutel) => {
      const v = db.instelling(database, sleutel);
      if (v !== null && v !== undefined) return v;
      return radar.STANDAARD_INSTELLINGEN[sleutel] ?? null;
    }
  };

  // ---- hulpjes --------------------------------------------------------------

  function json(res, code, data, extraKoppen = {}) {
    const lichaam = JSON.stringify(data);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraKoppen
    });
    res.end(lichaam);
  }

  async function leesLichaam(req, max = 200000) {
    const delen = [];
    let lengte = 0;
    for await (const brok of req) {
      lengte += brok.length;
      if (lengte > max) throw new Error('lichaam te groot');
      delen.push(brok);
    }
    if (!delen.length) return {};
    const tekst = Buffer.concat(delen).toString('utf8');
    try {
      return JSON.parse(tekst);
    } catch {
      return {};
    }
  }

  const foutTeller = new Map();

  function teVeelFouten(ip) {
    const nu = Date.now();
    const rij = foutTeller.get(ip) || { n: 0, sinds: nu };
    if (nu - rij.sinds > 900000) { rij.n = 0; rij.sinds = nu; }
    return rij;
  }

  // ---- API ------------------------------------------------------------------

  function woningLijst(query) {
    const f = filters.normaliseer(query);
    const { sql, params } = filters.bouwWhere(f, ritten.MEDIAPARK.lat);
    const totaal = database.prepare(`SELECT COUNT(*) AS n FROM woningen ${sql}`).get(...params).n;
    const rijen = database.prepare(
      `SELECT * FROM woningen ${sql} ORDER BY ${filters.SORTEER[f.sortering]} LIMIT ? OFFSET ?`
    ).all(...params, f.limiet, f.offset);
    const grenzen = database.prepare(
      'SELECT MIN(prijs) AS pmin, MAX(prijs) AS pmax, MIN(m2) AS mmin, MAX(m2) AS mmax FROM woningen WHERE weg = 0'
    ).get();
    const plaatsen = database.prepare(
      `SELECT plaats, COUNT(*) AS aantal FROM woningen ${sql} GROUP BY plaats ORDER BY aantal DESC LIMIT 40`
    ).all(...params);
    const types = database.prepare(
      `SELECT lower(object_type) AS type, COUNT(*) AS aantal FROM woningen ${sql} GROUP BY type ORDER BY aantal DESC LIMIT 20`
    ).all(...params);
    const labels = database.prepare(
      `SELECT energie, COUNT(*) AS aantal FROM woningen ${sql} GROUP BY energie ORDER BY aantal DESC LIMIT 20`
    ).all(...params);
    return {
      filter: f, totaal, rijen,
      facetten: {
        plaatsen, types, labels,
        prijs_min: grenzen.pmin, prijs_max: grenzen.pmax,
        m2_min: grenzen.mmin, m2_max: grenzen.mmax
      }
    };
  }

  function csvVan(query) {
    const f = filters.normaliseer({ ...query, limiet: 500, offset: 0 });
    const { sql, params } = filters.bouwWhere(f, ritten.MEDIAPARK.lat);
    const rijen = database.prepare(
      `SELECT * FROM woningen ${sql} ORDER BY ${filters.SORTEER[f.sortering]} LIMIT 5000`
    ).all(...params);
    const kop = ['nr', 'straat', 'huisnr', 'postcode', 'plaats', 'vraagprijs', 'prijs_per_m2',
      'type', 'woonoppervlak_m2', 'kamers', 'bouwjaar', 'energielabel', 'rijtijd_minuten',
      'eerst_gezien', 'makelaar', 'bron_link'];
    const regels = [kop.join(';')];
    rijen.forEach((w, i) => {
      regels.push([
        i + 1, w.straat, w.huisnr, w.postcode, w.plaats, w.prijs,
        w.m2 ? Math.round(w.prijs / w.m2) : '', w.object_type, w.m2, w.kamers, w.bouwjaar,
        w.energie, w.rijtijd ? Math.round(w.rijtijd / 60) : '',
        (w.eerst_gezien || '').slice(0, 10), w.makelaar, w.url
      ].map((v) => (v === null || v === undefined ? '' : String(v).replace(/;/g, ','))).join(';'));
    });
    return '\uFEFF' + regels.join('\r\n');
  }

  function woningDetail(id) {
    const w = database.prepare('SELECT * FROM woningen WHERE id = ?').get(id);
    if (!w) return null;
    const prijzen = database.prepare('SELECT prijs, wanneer FROM prijzen WHERE woning_id = ? ORDER BY id DESC LIMIT 30').all(id);
    const fav = database.prepare('SELECT notitie FROM favorieten WHERE woning_id = ?').get(id);
    return { ...w, prijzen, favoriet: Boolean(fav), notitie: fav ? fav.notitie : null };
  }

  // ---- router ---------------------------------------------------------------

  async function verwerk(req, res) {
    // Let op: een pad als '//' is protocol-relatief en laat new URL() gooien.
    // Daarom eerst de leidende schuine strepen normaliseren.
    const ruw = String(req.url || '/').replace(/^\/{2,}/, '/');
    let adres;
    try {
      adres = new URL(ruw, 'http://intern');
    } catch {
      json(res, 400, { fout: 'ongeldige aanvraag' });
      return;
    }
    const pad = adres.pathname.replace(/\/{2,}/g, '/');
    const methode = req.method || 'GET';
    const query = {};
    for (const [k, v] of adres.searchParams) {
      if (k.endsWith('[]')) {
        const sleutel = k.slice(0, -2);
        query[sleutel] = query[sleutel] ? [].concat(query[sleutel], v) : [v];
      } else query[k] = v;
    }

    // poortwachter: lezen is open, veranderen hoort bij de beheerder
    if (beheer.beheerNodig(pad, methode) && !beheer.geldigeSessie(database, beheer.koekjeVan(req))) {
      json(res, 403, {
        fout: 'Dit kan alleen de beheerder. Stel onder Beheer een wachtwoord in of log in.',
        beheer: true, ingelogd: false
      });
      return;
    }

    if (pad === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-woningradar': 'app' });
      res.end('ok');
      return;
    }

    // ---- beheer (account) ----
    if (pad === '/api/beheer' && methode === 'GET') {
      const hash = db.instelling(database, 'beheer_hash');
      json(res, 200, {
        ingesteld: Boolean(hash), ingelogd: beheer.geldigeSessie(database, beheer.koekjeVan(req)),
        minLengte: 8, versie: VERSIE
      });
      return;
    }
    if (pad === '/api/beheer/wachtwoord' && methode === 'POST') {
      const body = await leesLichaam(req);
      const hash = db.instelling(database, 'beheer_hash');
      const ingelogd = beheer.geldigeSessie(database, beheer.koekjeVan(req));
      if (hash && !ingelogd) { json(res, 403, { fout: 'Log eerst in om het wachtwoord te wijzigen.' }); return; }
      if (hash && !beheer.controleer(body.oud || '', hash)) {
        json(res, 401, { fout: 'Het oude wachtwoord klopt niet.' });
        return;
      }
      if (!beheer.sterkGenoeg(body.nieuw)) {
        json(res, 400, { fout: 'Kies een wachtwoord van minimaal 8 tekens.' });
        return;
      }
      db.zetInstelling(database, 'beheer_hash', beheer.hashWachtwoord(body.nieuw));
      beheer.wisSessies(database);
      const token = beheer.nieuwToken();
      beheer.maakSessie(database, token);
      json(res, 200, { ok: true, ingelogd: true },
        { 'set-cookie': beheer.koekjeHeader(token, beheer.SESSIE_DAGEN * 86400) });
      return;
    }
    if (pad === '/api/beheer/inloggen' && methode === 'POST') {
      const ip = req.socket.remoteAddress || '?';
      const rij = teVeelFouten(ip);
      if (rij.n >= 10) { json(res, 429, { fout: 'Te veel foute pogingen. Probeer het over een kwartier opnieuw.' }); return; }
      const body = await leesLichaam(req);
      const hash = db.instelling(database, 'beheer_hash');
      if (!hash) { json(res, 400, { fout: 'Er is nog geen wachtwoord ingesteld.' }); return; }
      if (!beheer.controleer(body.wachtwoord || '', hash)) {
        rij.n++; foutTeller.set(ip, rij);
        json(res, 401, { fout: 'Dat wachtwoord klopt niet.' });
        return;
      }
      foutTeller.delete(ip);
      beheer.ruimSessiesOp(database);
      const token = beheer.nieuwToken();
      beheer.maakSessie(database, token);
      json(res, 200, { ok: true, ingelogd: true },
        { 'set-cookie': beheer.koekjeHeader(token, beheer.SESSIE_DAGEN * 86400) });
      return;
    }
    if (pad === '/api/beheer/uitloggen' && methode === 'POST') {
      const token = beheer.koekjeVan(req);
      if (token) database.prepare('DELETE FROM sessies WHERE token = ?').run(token);
      json(res, 200, { ok: true, ingelogd: false }, { 'set-cookie': beheer.koekjeHeader('', 0) });
      return;
    }

    // ---- woningen ----
    if (pad === '/api/woningen' && methode === 'GET') { json(res, 200, woningLijst(query)); return; }

    if (pad === '/api/kaart' && methode === 'GET') {
      const f = filters.normaliseer({ ...query, limiet: 500, offset: 0 });
      const { sql, params } = filters.bouwWhere(f, ritten.MEDIAPARK.lat);
      const waar = sql ? `${sql} AND lat IS NOT NULL AND lon IS NOT NULL` : 'WHERE lat IS NOT NULL AND lon IS NOT NULL';
      const punten = database.prepare(
        `SELECT id, lat, lon, prijs, m2, plaats, straat, huisnr, rijtijd, park, eerst_gezien
         FROM woningen ${waar} LIMIT 4000`
      ).all(...params);
      json(res, 200, { punten, totaal: punten.length, mediapark: ritten.MEDIAPARK });
      return;
    }

    if (pad === '/api/facetten' && methode === 'GET') {
      const f = filters.normaliseer(query);
      const { sql, params } = filters.bouwWhere(f, ritten.MEDIAPARK.lat);
      json(res, 200, {
        plaatsen: database.prepare(
          `SELECT plaats, COUNT(*) AS aantal FROM woningen ${sql} GROUP BY plaats ORDER BY aantal DESC LIMIT 60`
        ).all(...params)
      });
      return;
    }

    if (pad === '/api/export.csv' && methode === 'GET') {
      const csv = csvVan(query);
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="woningradar.csv"',
        'cache-control': 'no-store'
      });
      res.end(csv);
      return;
    }

    let m = /^\/api\/woning\/(\d+)$/.exec(pad);
    if (m && methode === 'GET') {
      const d = woningDetail(Number(m[1]));
      if (!d) { json(res, 404, { fout: 'Woning niet gevonden.' }); return; }
      json(res, 200, { woning: d, beheer: beheer.geldigeSessie(database, beheer.koekjeVan(req)) });
      return;
    }
    if (m && methode === 'POST') {
      const body = await leesLichaam(req);
      const id = Number(m[1]);
      if (body.actie === 'park') {
        database.prepare('UPDATE woningen SET park = ?, park_reden = ? WHERE id = ?')
          .run(body.aan ? 1 : 0, body.aan ? 'handmatig als park aangemerkt' : 'handmatig goedgekeurd', id);
      } else if (body.actie === 'weg') {
        database.prepare('UPDATE woningen SET weg = ? WHERE id = ?').run(body.aan ? 1 : 0, id);
      }
      json(res, 200, { ok: true, woning: woningDetail(id) });
      return;
    }

    // ---- favorieten ----
    if (pad === '/api/favorieten' && methode === 'GET') {
      const rijen = database.prepare(
        `SELECT w.*, f.notitie FROM favorieten f JOIN woningen w ON w.id = f.woning_id ORDER BY f.id DESC`
      ).all();
      json(res, 200, { rijen });
      return;
    }
    if (pad === '/api/favoriet' && methode === 'POST') {
      const body = await leesLichaam(req);
      const id = Number(body.id);
      if (!id) { json(res, 400, { fout: 'Geen woning opgegeven.' }); return; }
      if (body.aan === false) {
        database.prepare('DELETE FROM favorieten WHERE woning_id = ?').run(id);
      } else {
        database.prepare(
          'INSERT INTO favorieten (woning_id, notitie, wanneer) VALUES (?, ?, ?) ' +
          'ON CONFLICT(woning_id) DO NOTHING'
        ).run(id, body.notitie || null, new Date().toISOString());
      }
      json(res, 200, { ok: true });
      return;
    }
    if (pad === '/api/favoriet/notitie' && methode === 'POST') {
      const body = await leesLichaam(req);
      const id = Number(body.id);
      database.prepare('UPDATE favorieten SET notitie = ? WHERE woning_id = ?')
        .run(String(body.notitie || '').slice(0, 2000), id);
      json(res, 200, { ok: true });
      return;
    }

    // ---- filters (bewaarde zoekopdrachten) ----
    if (pad === '/api/filters' && methode === 'GET') {
      const rijen = database.prepare('SELECT * FROM filters ORDER BY naam').all()
        .map((r) => ({ ...r, filter: JSON.parse(r.json) }));
      json(res, 200, { filters: rijen });
      return;
    }
    if (pad === '/api/filters' && methode === 'POST') {
      const body = await leesLichaam(req);
      const naam = String(body.naam || '').trim().slice(0, 60);
      if (!naam) { json(res, 400, { fout: 'Geef de zoekopdracht een naam.' }); return; }
      const f = filters.normaliseer(body.filter);
      const notificeren = body.notificeren ? 1 : 0;
      const bestaand = database.prepare('SELECT id FROM filters WHERE lower(naam) = lower(?)').get(naam);
      if (bestaand) {
        database.prepare('UPDATE filters SET json = ?, notificeren = ?, wanneer = ? WHERE id = ?')
          .run(JSON.stringify(f), notificeren, new Date().toISOString(), bestaand.id);
      } else {
        database.prepare('INSERT INTO filters (naam, json, notificeren, wanneer) VALUES (?,?,?,?)')
          .run(naam, JSON.stringify(f), notificeren, new Date().toISOString());
      }
      json(res, 200, { ok: true });
      return;
    }
    if (pad === '/api/filters/weg' && methode === 'POST') {
      const body = await leesLichaam(req);
      database.prepare('DELETE FROM filters WHERE id = ?').run(Number(body.id));
      json(res, 200, { ok: true });
      return;
    }

    // ---- instellingen ----
    if (pad === '/api/instellingen' && methode === 'GET') {
      const alles = db.alleInstellingen(database);
      delete alles.beheer_hash;
      delete alles.smtp_wachtwoord;
      json(res, 200, {
        instellingen: alles,
        postcodes_in_gebied: Object.keys(tabel).length,
        mediapark: ritten.MEDIAPARK,
        versie: VERSIE
      });
      return;
    }
    if (pad === '/api/instellingen' && methode === 'POST') {
      const body = await leesLichaam(req);
      const mag = ['harvest_radius', 'harvest_richting', 'gelijktijdig', 'max_park_checks',
        'max_foto_checks', 'max_osrm_verzoeken', 'interval_uur', 'notificatie_aan', 'slack_webhook',
        'smtp_host', 'smtp_poort', 'smtp_gebruiker', 'mail_naar', 'backup_map', 'backup_aan'];
      for (const sleutel of mag) {
        if (body[sleutel] !== undefined) db.zetInstelling(database, sleutel, String(body[sleutel]).slice(0, 300));
      }
      if (body.smtp_wachtwoord) db.zetInstelling(database, 'smtp_wachtwoord', String(body.smtp_wachtwoord).slice(0, 300));
      json(res, 200, { ok: true });
      return;
    }

    // ---- status en verversen ----
    if (pad === '/api/status' && methode === 'GET') {
      const runs = database.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 10').all();
      const telling = database.prepare(
        'SELECT COUNT(*) AS totaal, SUM(park) AS park, SUM(weg) AS weg, SUM(gemist > 0) AS gemist FROM woningen'
      ).get();
      json(res, 200, {
        versie: VERSIE,
        bezig: radar.toestand.bezig,
        gedaan: radar.toestand.gedaan,
        totaal_postcodes: radar.toestand.totaal,
        nieuw: radar.toestand.nieuw,
        gevonden: radar.toestand.gevonden,
        verslag: db.instelling(database, 'laatste_verslag', 'Nog niet gedraaid.'),
        fouten: db.instelling(database, 'laatste_fouten', ''),
        laatste_run: db.instelling(database, 'laatste_run'),
        melding_fout: db.instelling(database, 'laatste_melding_fout', ''),
        runs, telling,
        postcodes_in_gebied: radar.postcodesVoorRonde(ctx).length,
        interval_uur: ctx.inst('interval_uur'),
        volgende_run: volgendeRun()
      });
      return;
    }

    if (pad === '/api/ververs' && methode === 'POST') {
      const body = await leesLichaam(req);
      if (radar.toestand.bezig) { json(res, 200, { bezig: true, verslag: 'Er loopt al een ronde.' }); return; }
      if (body.pc4) {
        radar.rondeVoorPostcode(ctx, String(body.pc4).replace(/\D/g, '').slice(0, 4))
          .then((r) => json(res, 200, r))
          .catch((e) => json(res, 500, { fout: String(e.message) }));
        return;
      }
      radar.ronde(ctx).catch((e) => { if (!stil) console.error('[ronde]', e); });
      json(res, 202, { bezig: true, verslag: 'Ronde gestart.' });
      return;
    }

    // ---- back-up ----
    if (pad === '/api/backup' && methode === 'POST') {
      try {
        const r = await backup.maakBackup(ctx);
        json(res, 200, r);
      } catch (e) {
        json(res, 500, { fout: String(e.message) });
      }
      return;
    }

    if (pad === '/api/backup' && methode === 'GET') {
      json(res, 200, { aan: ctx.inst('backup_aan') === '1', map: backup.mapVan(ctx), bestanden: backup.lijst(ctx) });
      return;
    }

    // ---- handleiding ----
    if (pad === '/api/handleiding' && methode === 'GET') {
      try {
        json(res, 200, { tekst: fs.readFileSync(path.join(__dirname, 'HANDLEIDING.md'), 'utf8') });
      } catch {
        json(res, 404, { fout: 'Geen handleiding gevonden.' });
      }
      return;
    }

    if (pad.startsWith('/api/')) { json(res, 404, { fout: 'Onbekende route.' }); return; }

    // ---- statische bestanden ----
    serveerBestand(pad, res);
  }

  function serveerBestand(pad, res) {
    let naam = pad === '/' ? '/index.html' : pad;
    if (naam.includes('..')) { json(res, 403, { fout: 'Niet toegestaan.' }); return; }
    const volledig = path.join(PUBLIEK, naam);
    const ext = path.extname(volledig).toLowerCase();
    if (!TYPES[ext]) { json(res, 404, { fout: 'Onbekend bestand.' }); return; }
    fs.readFile(volledig, (fout, data) => {
      if (fout) { json(res, 404, { fout: 'Niet gevonden.' }); return; }
      res.writeHead(200, {
        'content-type': TYPES[ext],
        'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
      });
      res.end(data);
    });
  }

  function volgendeRun() {
    const laatste = db.instelling(database, 'laatste_run');
    const uren = Math.max(1, Math.min(72, Number(ctx.inst('interval_uur')) || 12));
    if (!laatste) return new Date().toISOString();
    return new Date(new Date(laatste).getTime() + uren * 3600000).toISOString();
  }

  const server = http.createServer((req, res) => {
    verwerk(req, res).catch((e) => {
      try { json(res, 500, { fout: 'Interne fout: ' + String(e && e.message ? e.message : e) }); } catch { /* niets */ }
    });
  });

  // ---- klok: verversen en back-up -------------------------------------------

  let timer = null;
  function startKlok(intervalMs = 60000) {
    if (timer) clearInterval(timer);
    timer = setInterval(async () => {
      try {
        const laatste = db.instelling(database, 'laatste_run');
        const uren = Math.max(1, Math.min(72, Number(ctx.inst('interval_uur')) || 12));
        const moet = !laatste || Date.now() - new Date(laatste).getTime() >= uren * 3600000;
        if (moet && !radar.toestand.bezig) await radar.ronde(ctx);
        if (ctx.inst('backup_aan') === '1') await backup.dagelijkseBackup(ctx);
      } catch (e) {
        if (!stil) console.error('[klok]', e.message);
      }
    }, intervalMs);
    timer.unref?.();
  }

  return { server, ctx, db: database, startKlok, volgendeRun, tabel };
}

if (require.main === module) {
  const { server, startKlok } = maak();
  startKlok();
  server.listen(POORT, () => {
    console.log(`WoningRadar ${VERSIE} luistert op http://0.0.0.0:${POORT}`);
  });
}

module.exports = { maak, VERSIE };
