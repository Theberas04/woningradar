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
const lasten = require('./lib/lasten');
const gebiedLib = require('./lib/gebied');
const fotos = require('./lib/fotos');
const meldingen = require('./lib/meldingen');
const buurt = require('./lib/buurt');
const push = require('./lib/push');
const gebruikers = require('./lib/gebruikers');
const { Pdf } = require('./lib/pdf');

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

  // Prijs per m² tegen het gemiddelde van dezelfde plaats, en de maandlasten erbij.
  function verrijkRijen(rijen, hypotheek) {
    if (!rijen.length) return rijen;
    const gemiddelden = new Map();
    for (const r of database.prepare(
      `SELECT plaats, AVG(CAST(prijs AS REAL) / m2) AS gemiddelde, COUNT(*) AS aantal
         FROM woningen WHERE m2 > 0 AND prijs > 0 AND weg = 0 AND plaats IS NOT NULL
        GROUP BY plaats`
    ).all()) {
      if (r.aantal >= 5 && r.gemiddelde) gemiddelden.set(r.plaats, r.gemiddelde);
    }
    return rijen.map((w) => {
      const perM2 = w.m2 ? Math.round(w.prijs / w.m2) : null;
      const gem = gemiddelden.get(w.plaats) || null;
      const verschil = gem && perM2 ? Math.round(((perM2 - gem) / gem) * 100) : null;
      const maand = lasten.vanWoning(w, hypotheek);
      return {
        ...w,
        prijs_per_m2: perM2,
        plaats_gemiddelde_m2: gem ? Math.round(gem) : null,
        plaats_verschil_procent: verschil,
        maandlasten: maand.bruto,
        hypotheek: { rente: maand.rente, looptijd: maand.looptijd, inleg: maand.inleg },
        foto_lokaal: w.foto_lokaal === 1,
        heeft_prijsdaling: w.prijs_eerder !== null && w.prijs_eerder !== undefined && w.prijs < w.prijs_eerder,
        prijsverschil: w.prijs_eerder ? w.prijs - w.prijs_eerder : null
      };
    });
  }

  function gebiedVan(id) {
    if (!id) return null;
    const rij = database.prepare('SELECT * FROM gebieden WHERE id = ?').get(Number(id));
    if (!rij) return null;
    return { ...rij, punten: gebiedLib.schoonPunten(rij.punten) };
  }

  function hypotheekInstellingen() {
    return lasten.instellingenVan(ctx);
  }

  function woningLijst(query) {
    const f = filters.normaliseer(query);
    const hypotheek = hypotheekInstellingen();
    // Maandlasten als filter: reken om naar de vraagprijs die erbij hoort.
    if (f.maandlasten_max) {
      const grens = lasten.prijsVoorMaandbedrag(f.maandlasten_max, hypotheek);
      f.prijs_max = f.prijs_max === null ? grens : Math.min(f.prijs_max, grens);
    }
    const { sql, params } = filters.bouwWhere(f, ritten.MEDIAPARK.lat);
    const grenzen = database.prepare(
      'SELECT MIN(prijs) AS pmin, MAX(prijs) AS pmax, MIN(m2) AS mmin, MAX(m2) AS mmax FROM woningen WHERE weg = 0'
    ).get();

    const gebied = gebiedVan(f.gebied_id);
    let rijen, totaal;
    if (gebied) {
      // Een zelfgetekend gebied kan SQL niet; we halen de treffers op en filteren na.
      const alles = database.prepare(
        `SELECT * FROM woningen ${sql} ORDER BY ${filters.SORTEER[f.sortering]} LIMIT 5000`
      ).all(...params);
      const binnen = filters.pasGebiedToe(alles, gebied, gebiedLib.inVeelhoek);
      totaal = binnen.length;
      rijen = binnen.slice(f.offset, f.offset + f.limiet);
    } else {
      totaal = database.prepare(`SELECT COUNT(*) AS n FROM woningen ${sql}`).get(...params).n;
      rijen = database.prepare(
        `SELECT * FROM woningen ${sql} ORDER BY ${filters.SORTEER[f.sortering]} LIMIT ? OFFSET ?`
      ).all(...params, f.limiet, f.offset);
    }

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
      filter: f, totaal, rijen: verrijkRijen(rijen, hypotheek), gebied,
      facetten: {
        plaatsen, types, labels,
        prijs_min: grenzen.pmin, prijs_max: grenzen.pmax,
        m2_min: grenzen.mmin, m2_max: grenzen.mmax
      },
      hypotheek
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
    const biedingen = database.prepare(
      'SELECT * FROM biedingen WHERE woning_id = ? ORDER BY COALESCE(datum, wanneer) DESC, id DESC LIMIT 100'
    ).all(id);
    const [verrijkt] = verrijkRijen([w], hypotheekInstellingen());
    return {
      ...verrijkt,
      prijzen,
      favoriet: Boolean(fav),
      notitie: fav ? fav.notitie : null,
      biedingen,
      // Buurtgegevens komen uit de bewaarde kopie; ophalen gebeurt apart, zodat dit venster
      // nooit blijft hangen op een trage Overpass-server.
      buurt: buurt.uitCache(ctx, w.pc4) || null
    };
  }

  // Koers verloop: is de woning in prijs gedaald, en hoe verhoudt de m²-prijs zich tot de buurt?
  function prijsOntwikkeling(id) {
    const rijen = database.prepare('SELECT prijs, wanneer FROM prijzen WHERE woning_id = ? ORDER BY id ASC').all(id);
    if (!rijen.length) return null;
    const eerste = rijen[0].prijs;
    const laatste = rijen[rijen.length - 1].prijs;
    return {
      vanaf: rijen[0].wanneer,
      eerste_prijs: eerste,
      laatste_prijs: laatste,
      verschil: laatste - eerste,
      aantal_wijzigingen: rijen.length,
      punten: rijen
    };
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
    const sessieToken = beheer.koekjeVan(req);
    const sessieWie = beheer.wieIs(database, sessieToken);
    const isBeheerder = Boolean(sessieWie && sessieWie.rol === 'beheerder');
    if (beheer.beheerNodig(pad, methode) && !isBeheerder) {
      json(res, 403, {
        fout: sessieWie
          ? 'Dit kan alleen een beheerder.'
          : 'Dit kan alleen de beheerder. Stel onder Beheer een wachtwoord in of log in.',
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
      const wie = beheer.wieIs(database, beheer.koekjeVan(req));
      json(res, 200, {
        ingesteld: Boolean(hash) || gebruikers.heeftGebruikers(database),
        ingelogd: Boolean(wie),
        wie: wie ? { naam: wie.naam, rol: wie.rol } : null,
        gebruikers: gebruikers.heeftGebruikers(database),
        magBeheren: Boolean(wie && wie.rol === 'beheerder'),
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
      // Met accounts: inloggen met naam en wachtwoord. Zonder accounts: het oude beheerderswachtwoord.
      if (gebruikers.heeftGebruikers(database)) {
        const naam = String(body.naam || '').trim();
        if (!naam) { json(res, 400, { fout: 'Vul je naam in.' }); return; }
        const account = gebruikers.inloggen(database, naam, body.wachtwoord);
        if (!account) {
          rij.n++; foutTeller.set(ip, rij);
          json(res, 401, { fout: 'Naam of wachtwoord klopt niet.' });
          return;
        }
        foutTeller.delete(ip);
        beheer.ruimSessiesOp(database);
        const token = beheer.nieuwToken();
        beheer.maakSessie(database, token, account.id);
        json(res, 200, { ok: true, ingelogd: true, wie: account },
          { 'set-cookie': beheer.koekjeHeader(token, beheer.SESSIE_DAGEN * 86400) });
        return;
      }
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
      if (f.maandlasten_max) {
        const grens = lasten.prijsVoorMaandbedrag(f.maandlasten_max, hypotheekInstellingen());
        f.prijs_max = f.prijs_max === null ? grens : Math.min(f.prijs_max, grens);
      }
      const { sql, params } = filters.bouwWhere(f, ritten.MEDIAPARK.lat);
      const waar = sql ? `${sql} AND lat IS NOT NULL AND lon IS NOT NULL` : 'WHERE lat IS NOT NULL AND lon IS NOT NULL';
      let punten = database.prepare(
        `SELECT id, lat, lon, prijs, m2, plaats, straat, huisnr, rijtijd, park, eerst_gezien
         FROM woningen ${waar} LIMIT 4000`
      ).all(...params);
      const gebied = gebiedVan(f.gebied_id);
      if (gebied) punten = filters.pasGebiedToe(punten, gebied, gebiedLib.inVeelhoek);
      json(res, 200, { punten, totaal: punten.length, mediapark: ritten.MEDIAPARK, gebied });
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
        'max_foto_checks', 'max_foto_downloads', 'gerichte_verversing', 'lege_beurt',
        'bron_marktplaats', 'melden_prijsdaling', 'prijsdaling_drempel',
        'hypotheek_rente', 'hypotheek_looptijd', 'hypotheek_inleg',
        'max_osrm_verzoeken', 'interval_uur', 'notificatie_aan', 'slack_webhook',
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

    // ---- foto's uit eigen huis -------------------------------------------------
    let fm = /^\/api\/foto\/(\d+)$/.exec(pad);
    if (fm && methode === 'GET') {
      const beeld = fotos.lees(Number(fm[1]));
      if (!beeld) { json(res, 404, { fout: 'Geen foto bewaard.' }); return; }
      res.writeHead(200, {
        'content-type': 'image/jpeg',
        'cache-control': 'public, max-age=604800',
        'content-length': beeld.length
      });
      res.end(beeld);
      return;
    }
    if (pad === '/api/fotos' && methode === 'GET') {
      json(res, 200, { ...fotos.stand(ctx), instelling: ctx.inst('max_foto_downloads') });
      return;
    }
    if (pad === '/api/fotos/bewaren' && methode === 'POST') {
      const body = await leesLichaam(req);
      const max = Math.max(1, Math.min(2000, Number(body.max) || Number(ctx.inst('max_foto_downloads')) || 250));
      const r = await fotos.haalBij(ctx, { max });
      json(res, 200, { ok: true, ...r });
      return;
    }
    if (pad === '/api/fotos/opruimen' && methode === 'POST') {
      const body = await leesLichaam(req);
      json(res, 200, { ok: true, ...fotos.ruimOp(ctx, { dagen: Number(body.dagen) || 90 }) });
      return;
    }

    // ---- vergelijken -----------------------------------------------------------
    if (pad === '/api/vergelijk' && methode === 'GET') {
      const ids = String(query.ids || '')
        .split(/[^\d]+/).filter(Boolean).map(Number).slice(0, 4);
      if (!ids.length) { json(res, 400, { fout: 'Geen woningen opgegeven.' }); return; }
      const hypotheek = hypotheekInstellingen();
      const rijen = ids
        .map((id) => database.prepare('SELECT * FROM woningen WHERE id = ?').get(id))
        .filter(Boolean);
      const verrijkt = verrijkRijen(rijen, hypotheek);
      // Per regel het beste van de vier, zodat de app kan uitlichten wie wint.
      const velden = ['prijs', 'm2', 'prijs_per_m2', 'maandlasten', 'rijtijd', 'bouwjaar', 'perceel'];
      const beste = {};
      for (const veld of velden) {
        const waarden = verrijkt.map((w) => w[veld]).filter((v) => Number.isFinite(v) && v > 0);
        if (waarden.length < 2) continue;
        beste[veld] = veld === 'rijtijd' || veld === 'prijs' || veld === 'prijs_per_m2' || veld === 'maandlasten'
          ? Math.min(...waarden)
          : Math.max(...waarden);
      }
      json(res, 200, { woningen: verrijkt, beste, hypotheek });
      return;
    }

    // ---- zelfgetekende zoekgebieden -------------------------------------------
    if (pad === '/api/gebieden' && methode === 'GET') {
      const rijen = database.prepare('SELECT * FROM gebieden ORDER BY naam').all()
        .map((g) => ({
          ...g,
          punten: gebiedLib.schoonPunten(g.punten),
          oppervlakte_km2: Math.round(gebiedLib.oppervlakteKm2(gebiedLib.schoonPunten(g.punten)) * 10) / 10
        }));
      json(res, 200, { gebieden: rijen });
      return;
    }
    if (pad === '/api/gebieden' && methode === 'POST') {
      const body = await leesLichaam(req);
      const naam = String(body.naam || '').trim().slice(0, 60);
      const punten = gebiedLib.schoonPunten(body.punten);
      if (!naam) { json(res, 400, { fout: 'Geef het gebied een naam.' }); return; }
      if (punten.length < 3) { json(res, 400, { fout: 'Een gebied heeft minstens drie punten nodig.' }); return; }
      const bestaand = database.prepare('SELECT id FROM gebieden WHERE lower(naam) = lower(?)').get(naam);
      if (bestaand) {
        database.prepare('UPDATE gebieden SET punten = ?, wanneer = ? WHERE id = ?')
          .run(JSON.stringify(punten), new Date().toISOString(), bestaand.id);
        json(res, 200, { ok: true, id: bestaand.id });
      } else {
        const r = database.prepare('INSERT INTO gebieden (naam, punten, wanneer) VALUES (?,?,?)')
          .run(naam, JSON.stringify(punten), new Date().toISOString());
        json(res, 200, { ok: true, id: Number(r.lastInsertRowid) });
      }
      return;
    }
    if (pad === '/api/gebieden/weg' && methode === 'POST') {
      const body = await leesLichaam(req);
      database.prepare('DELETE FROM gebieden WHERE id = ?').run(Number(body.id));
      json(res, 200, { ok: true });
      return;
    }

    // ---- meldingen (de bellijst) ----------------------------------------------
    if (pad === '/api/meldingen' && methode === 'GET') {
      json(res, 200, meldingen.lijst(database, {
        limiet: Number(query.limiet) || 50,
        alleenOngelezen: query.ongelezen === '1'
      }));
      return;
    }
    if (pad === '/api/meldingen/gelezen' && methode === 'POST') {
      const body = await leesLichaam(req);
      meldingen.markeerGelezen(database, body.id ? Number(body.id) : null);
      json(res, 200, meldingen.lijst(database, { limiet: 50 }));
      return;
    }

    // ---- buurtgegevens (OpenStreetMap) ----------------------------------------
    let bm = /^\/api\/buurt\/(\d+)$/.exec(pad);
    if (bm && methode === 'GET') {
      const woning = database.prepare('SELECT * FROM woningen WHERE id = ?').get(Number(bm[1]));
      if (!woning) { json(res, 404, { fout: 'Woning niet gevonden.' }); return; }
      const bewaard = buurt.uitCache(ctx, woning.pc4);
      if (bewaard && query.forceer !== '1') {
        json(res, 200, { ...bewaard, uit_cache: true, pc4: woning.pc4 });
        return;
      }
      try {
        const gegevens = await buurt.voorWoning(ctx, woning, { forceer: query.forceer === '1' });
        if (!gegevens) { json(res, 400, { fout: 'Deze woning heeft geen coördinaten.' }); return; }
        json(res, 200, { ...gegevens, pc4: woning.pc4 });
      } catch (e) {
        json(res, 503, { fout: String(e.message), tijdelijk: true });
      }
      return;
    }

    // ---- bod en traject --------------------------------------------------------
    let dm = /^\/api\/biedingen\/(\d+)$/.exec(pad);
    if (dm && methode === 'GET') {
      const id = Number(dm[1]);
      json(res, 200, {
        biedingen: database.prepare(
          'SELECT * FROM biedingen WHERE woning_id = ? ORDER BY COALESCE(datum, wanneer) DESC, id DESC'
        ).all(id),
        ontwikkeling: prijsOntwikkeling(id)
      });
      return;
    }
    if (dm && methode === 'POST') {
      const id = Number(dm[1]);
      const body = await leesLichaam(req);
      const soort = ['bod', 'tegenbod', 'reactie', 'bezichtiging', 'notitie'].includes(body.soort)
        ? body.soort : 'notitie';
      const bedrag = Number.isFinite(Number(body.bedrag)) && Number(body.bedrag) > 0
        ? Math.round(Number(body.bedrag)) : null;
      database.prepare(
        'INSERT INTO biedingen (woning_id, soort, bedrag, datum, tekst, wanneer) VALUES (?,?,?,?,?,?)'
      ).run(id, soort, bedrag, body.datum || null, String(body.tekst || '').slice(0, 2000),
        new Date().toISOString());
      json(res, 200, {
        ok: true,
        biedingen: database.prepare(
          'SELECT * FROM biedingen WHERE woning_id = ? ORDER BY COALESCE(datum, wanneer) DESC, id DESC'
        ).all(id)
      });
      return;
    }
    if (pad === '/api/biedingen/weg' && methode === 'POST') {
      const body = await leesLichaam(req);
      database.prepare('DELETE FROM biedingen WHERE id = ?').run(Number(body.id));
      json(res, 200, { ok: true });
      return;
    }

    // ---- gebruikers ------------------------------------------------------------
    if (pad === '/api/gebruikers' && methode === 'GET') {
      json(res, 200, { gebruikers: gebruikers.lijst(database), rollen: gebruikers.ROLLEN });
      return;
    }
    if (pad === '/api/gebruikers' && methode === 'POST') {
      const body = await leesLichaam(req);
      try {
        gebruikers.voegToe(database, {
          naam: body.naam, wachtwoord: body.wachtwoord, rol: body.rol || 'kijker'
        });
        json(res, 200, { ok: true, gebruikers: gebruikers.lijst(database) });
      } catch (e) {
        json(res, 400, { fout: String(e.message) });
      }
      return;
    }
    if (pad === '/api/gebruikers/wijzig' && methode === 'POST') {
      const body = await leesLichaam(req);
      try {
        gebruikers.wijzig(database, body.id, {
          naam: body.naam, wachtwoord: body.wachtwoord, rol: body.rol
        });
        json(res, 200, { ok: true, gebruikers: gebruikers.lijst(database) });
      } catch (e) {
        json(res, 400, { fout: String(e.message) });
      }
      return;
    }
    if (pad === '/api/gebruikers/weg' && methode === 'POST') {
      const body = await leesLichaam(req);
      try {
        gebruikers.verwijder(database, body.id);
        json(res, 200, { ok: true, gebruikers: gebruikers.lijst(database) });
      } catch (e) {
        json(res, 400, { fout: String(e.message) });
      }
      return;
    }

    // ---- web-push ---------------------------------------------------------------
    if (pad === '/api/push/sleutel' && methode === 'GET') {
      const sleutels = push.zorgVoorSleutels(ctx);
      json(res, 200, { publiekeSleutel: sleutels.publiek, abonnementen: push.aantal(ctx) });
      return;
    }
    if (pad === '/api/push/abonneren' && methode === 'POST') {
      const body = await leesLichaam(req);
      try {
        push.abonneer(ctx, body.abonnement || body, sessieWie ? sessieWie.id : null);
        json(res, 200, { ok: true, abonnementen: push.aantal(ctx) });
      } catch (e) {
        json(res, 400, { fout: String(e.message) });
      }
      return;
    }
    if (pad === '/api/push/weg' && methode === 'POST') {
      const body = await leesLichaam(req);
      push.verwijder(ctx, (body.abonnement && body.abonnement.endpoint) || body.eindpunt);
      json(res, 200, { ok: true, abonnementen: push.aantal(ctx) });
      return;
    }
    if (pad === '/api/push/proef' && methode === 'POST') {
      const r = await push.stuurAlles(ctx, {
        titel: 'WoningRadar',
        lichaam: 'Meldingen werken. Je krijgt bericht bij nieuwe woningen en prijsdalingen.',
        url: '/'
      });
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---- warmtebeeld -------------------------------------------------------------
    if (pad === '/api/warmtebeeld' && methode === 'GET') {
      const f = filters.normaliseer({ ...query, limiet: 500, offset: 0 });
      const { sql, params } = filters.bouwWhere(f, ritten.MEDIAPARK.lat);
      const waar = sql ? `${sql} AND lat IS NOT NULL AND lon IS NOT NULL` : 'WHERE lat IS NOT NULL AND lon IS NOT NULL';
      const rijen = database.prepare(`SELECT lat, lon, prijs, m2 FROM woningen ${waar} LIMIT 6000`).all(...params);
      const cel = Math.max(0.005, Math.min(0.05, Number(query.cel) || 0.01));
      const vakken = new Map();
      for (const w of rijen) {
        const sleutel = `${Math.round(w.lat / cel)}:${Math.round(w.lon / cel)}`;
        let vak = vakken.get(sleutel);
        if (!vak) {
          vak = {
            lat: Math.round(w.lat / cel) * cel,
            lon: Math.round(w.lon / cel) * cel,
            aantal: 0, som_m2: 0, som_prijs: 0
          };
          vakken.set(sleutel, vak);
        }
        vak.aantal++;
        if (w.m2 > 0) vak.som_m2++;
        vak.som_prijs += w.prijs;
      }
      const punten = [...vakken.values()].map((v) => ({
        lat: v.lat, lon: v.lon, aantal: v.aantal,
        gemiddelde_prijs: Math.round(v.som_prijs / v.aantal)
      }));
      const hoogste = punten.reduce((m, p) => Math.max(m, p.aantal), 0);
      json(res, 200, { cel, punten, hoogste, totaal: rijen.length });
      return;
    }

    // ---- PDF-rapport -------------------------------------------------------------
    if (pad === '/api/rapport.pdf' && methode === 'GET') {
      const pdf = maakRapport(query);
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': 'attachment; filename="woningradar-selectie.pdf"',
        'cache-control': 'no-store'
      });
      res.end(pdf);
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

  // PDF-rapport van de huidige selectie: foto, adres, prijs, m², rijtijd en maandlasten per woning.
  function maakRapport(query) {
    const gevraagd = String(query.ids || '').split(/[^\d]+/).filter(Boolean).map(Number).slice(0, 60);
    let rijen, totaal, filter;
    if (gevraagd.length) {
      const hypotheek = hypotheekInstellingen();
      rijen = verrijkRijen(
        gevraagd.map((id) => database.prepare('SELECT * FROM woningen WHERE id = ?').get(id)).filter(Boolean),
        hypotheek
      );
      totaal = rijen.length;
      filter = { rijtijd_max: '-' };
    } else {
      const lijst = woningLijst({ ...query, limiet: 40, offset: 0 });
      rijen = lijst.rijen;
      totaal = lijst.totaal;
      filter = lijst.filter;
    }

    const M = 48;
    const rechts = 595.28 - M;
    const pdf = new Pdf({ titel: 'WoningRadar · woningselectie' });
    const blauw = [0.18, 0.64, 0.95];
    const grijs = [0.42, 0.49, 0.57];
    const donker = [0.06, 0.09, 0.16];
    const nu = new Date().toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });

    const kop = () => {
      pdf.tekst(M, M + 12, 'WoningRadar · woningselectie', { grootte: 19, vet: true, kleur: donker });
      pdf.tekst(M, M + 32, `${totaal} woning${totaal === 1 ? '' : 'en'} · binnen ${filter.rijtijd_max} minuten ` +
        `rijden van het Mediapark Hilversum · ${nu}`, { grootte: 9.5, kleur: grijs });
      pdf.lijn(M, M + 42, rechts, M + 42, { kleur: blauw, dikte: 1.4 });
    };

    let y = M + 66;
    kop();

    const euro = (n) => (Number.isFinite(n) ? '€ ' + Number(n).toLocaleString('nl-NL') : '–');
    for (const w of rijen) {
      const hoogte = 96;
      if (y + hoogte > 800) { pdf.nieuwePagina(); y = M + 20; }
      pdf.kader(M, y, rechts - M, hoogte, { vulling: [0.973, 0.98, 0.988] });

      const beeld = fotos.lees(w.id);
      const metBeeld = beeld ? pdf.afbeelding(beeld, M + 6, y + 6, 132, hoogte - 12) : false;

      const tx = metBeeld ? M + 148 : M + 16;
      pdf.tekst(tx, y + 20, `${w.straat || ''} ${w.huisnr || ''}`.trim() || 'Adres onbekend',
        { grootte: 12.5, vet: true, kleur: donker });
      pdf.tekst(tx, y + 36, `${w.postcode || ''} ${w.plaats || ''}`.trim(), { grootte: 10, kleur: grijs });

      const regel1 = [
        euro(w.prijs),
        w.m2 ? `${w.m2} m²` : null,
        w.prijs_per_m2 ? `${euro(w.prijs_per_m2)} per m²` : null,
        w.maandlasten ? `${euro(w.maandlasten)} per maand` : null
      ].filter(Boolean).join('  ·  ');
      pdf.tekst(tx, y + 56, regel1, { grootte: 10.5, kleur: donker, vet: true });

      const regel2 = [
        w.rijtijd ? `${Math.round(w.rijtijd / 60)} min rijden` : null,
        w.kamers ? `${w.kamers} kamers` : null,
        w.bouwjaar ? `bouwjaar ${w.bouwjaar}` : null,
        w.energie ? `label ${w.energie}` : null,
        w.plaats_verschil_procent !== null && w.plaats_verschil_procent !== undefined
          ? `${w.plaats_verschil_procent > 0 ? '+' : ''}${w.plaats_verschil_procent}% t.o.v. ${w.plaats}`
          : null
      ].filter(Boolean).join('  ·  ');
      pdf.tekst(tx, y + 72, regel2, { grootte: 9, kleur: grijs });

      if (w.heeft_prijsdaling && w.prijs_eerder) {
        pdf.tekst(tx, y + 86, `Prijs gedaald van ${euro(w.prijs_eerder)} naar ${euro(w.prijs)}`,
          { grootte: 9, kleur: [0.13, 0.6, 0.35] });
      }
      y += hoogte + 12;
    }

    if (!rijen.length) {
      pdf.tekst(M, y + 10, 'Geen woningen in deze selectie.', { grootte: 11, kleur: grijs });
    }

    // Voettekst met de bron per woning, zodat je ze kunt terugvinden.
    pdf.nieuwePagina();
    let fy = M + 20;
    pdf.tekst(M, fy, 'Links naar de bron', { grootte: 13, vet: true, kleur: donker });
    fy += 20;
    for (const w of rijen) {
      if (fy > 800) { pdf.nieuwePagina(); fy = M + 20; }
      const regel = `${[w.straat, w.huisnr].filter(Boolean).join(' ')}, ${w.plaats || ''}`.trim();
      pdf.tekst(M, fy, regel, { grootte: 9, vet: true, kleur: donker });
      pdf.tekst(M + 4, fy + 11, String(w.url || ''), { grootte: 8, kleur: [0.12, 0.45, 0.78] });
      fy += 26;
    }
    return pdf.klaar();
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
