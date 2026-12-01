'use strict';
// Tests voor WoningRadar. Draaien met:  node --test test/
// Er wordt niets van internet gehaald: de tests zetten zelf woningen in de database.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const { maak } = require('../server.js');
const beheer = require('../lib/beheer.js');
const filters = require('../lib/filters.js');
const park = require('../lib/park.js');
const db = require('../lib/db.js');

const WORTEL = path.join(__dirname, '..');

function proefWoning(id, extra = {}) {
  return Object.assign({
    id,
    url: `https://www.huispedia.nl/voorbeeld/1234ab/voorbeeldstraat/${id}`,
    straat: 'Voorbeeldstraat',
    huisnr: String(id),
    postcode: '1234AB',
    pc4: '1234',
    plaats: 'Zeist',
    lat: 52.09,
    lon: 5.23,
    prijs: 250000 + id,
    prijs_label: 'PRICE_INITIAL',
    market_label: 'NEW_ON_THE_MARKET',
    ml_prijs: 260000,
    m2: 70,
    perceel: 100,
    kamers: 3,
    bouwjaar: 1970,
    energie: 'B',
    object_type: 'woonhuis',
    status: 'TE KOOP',
    makelaar: 'Voorbeeld Makelaars',
    office_id: 1,
    img: 'https://voorbeeld.invalid/beeld',
    fotos: 5,
    foto_ok: null,
    rijtijd: 1500,
    rijtijd_bron: 'postcode',
    park: 0,
    park_reden: '',
    weg: 0,
    eerst_gezien: new Date().toISOString(),
    laatst_gezien: new Date().toISOString(),
    updated_at: 1700000000
  }, extra);
}

async function start() {
  const dbPad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wr-')), 'proef.db');
  const { server, ctx } = maak({ dbPad, stil: true });
  await new Promise((k) => server.listen(0, '127.0.0.1', k));
  const basis = `http://127.0.0.1:${server.address().port}`;

  const zet = (w) => ctx.db.prepare(`INSERT INTO woningen
    (id,url,straat,huisnr,postcode,pc4,plaats,lat,lon,prijs,prijs_label,market_label,ml_prijs,m2,perceel,
     kamers,bouwjaar,energie,object_type,status,makelaar,office_id,img,fotos,foto_ok,rijtijd,rijtijd_bron,
     park,park_reden,weg,eerst_gezien,laatst_gezien,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(w.id, w.url, w.straat, w.huisnr, w.postcode, w.pc4, w.plaats, w.lat, w.lon, w.prijs,
      w.prijs_label, w.market_label, w.ml_prijs, w.m2, w.perceel, w.kamers, w.bouwjaar, w.energie,
      w.object_type, w.status, w.makelaar, w.office_id, w.img, w.fotos, w.foto_ok, w.rijtijd,
      w.rijtijd_bron, w.park, w.park_reden, w.weg, w.eerst_gezien, w.laatst_gezien, w.updated_at);

  const haal = async (pad, opties = {}) => {
    const r = await fetch(basis + pad, opties);
    const tekst = await r.text();
    let lichaam = tekst;
    try { lichaam = JSON.parse(tekst); } catch { /* tekst laten staan */ }
    return { code: r.status, lichaam, koppen: r.headers, tekst };
  };
  const post = (pad, lichaam, koekje) => haal(pad, {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, koekje ? { cookie: koekje } : {}),
    body: JSON.stringify(lichaam || {})
  });
  const alsBeheerder = async (wachtwoord = 'eenlangwachtwoord') => {
    let r = await post('/api/beheer/wachtwoord', { nieuw: wachtwoord });
    if (r.code === 403) r = await post('/api/beheer/inloggen', { wachtwoord });
    assert.equal(r.code, 200, 'beheerder instellen lukt niet');
    return r.koppen.getSetCookie ? r.koppen.getSetCookie()[0].split(';')[0] : r.koppen.get('set-cookie').split(';')[0];
  };

  return { basis, ctx, server, zet, haal, post, alsBeheerder, sluit: () => new Promise((k) => server.close(k)) };
}

// ---------------------------------------------------------------- filters

test('filters: normaliseren en WHERE-bouw', () => {
  const f = filters.normaliseer({ prijs_max: '300000', m2_min: 50, energie: ['a', 'B'], type: 'woonhuis' });
  assert.equal(f.prijs_max, 300000);
  assert.equal(f.m2_min, 50);
  assert.deepEqual(f.energie, ['A', 'B']);
  assert.deepEqual(f.type, ['woonhuis']);
  assert.equal(f.richting, 'zuid');
  const { sql, params } = filters.bouwWhere(f, 52.2388);
  assert.match(sql, /prijs <= \?/);
  assert.match(sql, /lat <= \?/);
  assert.match(sql, /park = 0/);
  assert.equal(params[params.length - 1], 52.2388);
});

test('filters: standaard sluit vakantieparken uit en sorteert op prijs', () => {
  const f = filters.normaliseer({});
  assert.equal(f.prijs_max, 300000);
  assert.equal(f.rijtijd_max, 45);
  assert.equal(f.sortering, 'prijs');
  assert.equal(f.toon_park, false);
});

test('filters: onzin wordt opgevangen', () => {
  const f = filters.normaliseer({ prijs_max: 'abc', rijtijd_max: 9999, sortering: 'bestaat-niet', limiet: -5 });
  assert.equal(f.prijs_max, 300000, 'onzin valt terug op de standaardgrens');
  assert.equal(f.rijtijd_max, 120);
  assert.equal(f.sortering, 'prijs');
  assert.equal(f.limiet, 60);
});

// ---------------------------------------------------------------- parkfilter

test('filters: alleen woningen met een werkende foto', () => {
  const f = filters.normaliseer({ alleen_met_foto: 1 });
  const { sql } = filters.bouwWhere(f, 52.2388);
  assert.match(sql, /foto_ok = 1/);
});

test('een oudere database krijgt de nieuwe kolommen erbij', () => {
  const pad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wr-oud-')), 'oud.db');
  const { DatabaseSync } = require('node:sqlite');
  const oud = new DatabaseSync(pad);
  // De tabel zoals een vorige versie hem aanmaakte: zonder foto_ok en zonder gemist.
  const oudSchema = db.SCHEMA
    .replace('\n  foto_ok       INTEGER,', '')
    .replace('\n  gemist        INTEGER NOT NULL DEFAULT 0,', '');
  oud.exec(oudSchema);
  oud.close();
  const db2 = db.open(pad);
  const kolommen = db2.prepare('PRAGMA table_info(woningen)').all().map((k) => k.name);
  assert.ok(kolommen.includes('foto_ok'), 'foto_ok hoort erbij te komen');
  assert.ok(kolommen.includes('gemist'), 'gemist hoort erbij te komen');
});

test('parkfilter: vakantieparkwoorden en makelaars', () => {
  assert.equal(park.beoordeel({ huisnr: '12' }, 'deze recreatiewoning staat op een vakantiepark met een jaarplaats').park, true);
  assert.equal(park.beoordeel({ huisnr: '12', makelaar: 'Vakantieparken Makelaar' }, '').park, true);
  assert.equal(park.beoordeel({ huisnr: '12' }, 'een gewone hoekwoning met tuin en een schuur').park, false);
});

test('parkfilter: eenheidscodes', () => {
  assert.equal(park.beoordeel({ huisnr: '22-AGP03' }, '').park, true, 'lettercode is een parkeenheid');
  assert.equal(park.beoordeel({ huisnr: '13-59' }, 'recreatiewoning op een vakantiepark').park, true);
  assert.equal(park.beoordeel({ huisnr: '13-59' }, '').park, false, 'een hoog huisnummer alleen zegt niets');
  assert.equal(park.beoordeel({ huisnr: '16-10' }, '').park, false, 'gewoon appartementencomplex');
  assert.equal(park.beoordeel({ huisnr: '26-A2' }, '').park, false, 'gewone portiekwoning');
  assert.equal(park.beoordeel({ straat: 'Park Boswijk', huisnr: '719' }, '').park, true, 'parkadres');
  assert.equal(park.beoordeel({ straat: 'Parkweg', huisnr: '12' }, '').park, false, 'Parkweg is geen park');
  assert.equal(
    park.beoordeel({ huisnr: '16-86' }, 'ruime flat met eigen parkeergelegenheid en berging').park,
    false, 'parkeergelegenheid in de tekst betekent nog geen parkeerplaats als woning');
});

// ---------------------------------------------------------------- wachtwoord

test('wachtwoord: scrypt-afdruk met eigen zout', () => {
  const a = beheer.hashWachtwoord('geheim123');
  const b = beheer.hashWachtwoord('geheim123');
  assert.notEqual(a, b, 'twee keer hetzelfde wachtwoord moet een andere afdruk geven');
  assert.ok(!a.includes('geheim123'), 'het wachtwoord mag niet in de afdruk staan');
  assert.ok(beheer.controleer('geheim123', a));
  assert.ok(!beheer.controleer('geheim124', a));
  assert.ok(!beheer.sterkGenoeg('kort'));
  assert.ok(beheer.sterkGenoeg('langgenoeg'));
});

test('poortwachter: lezen open, schrijven dicht', () => {
  assert.equal(beheer.beheerNodig('/api/woningen', 'GET'), false);
  assert.equal(beheer.beheerNodig('/api/woning/5', 'GET'), false);
  assert.equal(beheer.beheerNodig('/api/ververs', 'POST'), true);
  assert.equal(beheer.beheerNodig('/api/instellingen', 'POST'), true);
  assert.equal(beheer.beheerNodig('/api/filters', 'POST'), true);
  assert.equal(beheer.beheerNodig('/api/woning/5', 'POST'), true);
  assert.equal(beheer.beheerNodig('/api/favoriet', 'POST'), false, 'favorieten zijn eigen spul');
  assert.equal(beheer.beheerNodig('/api/beheer/inloggen', 'POST'), false);
});

// ---------------------------------------------------------------- server

test('gezondheid en eigen kenmerk', async () => {
  const o = await start();
  try {
    const r = await o.haal('/healthz');
    assert.equal(r.code, 200);
    assert.equal(r.tekst, 'ok');
    assert.equal(r.koppen.get('x-woningradar'), 'app');
  } finally { await o.sluit(); }
});

test('lijst, sortering en filters', async () => {
  const o = await start();
  try {
    o.zet(proefWoning(1, { prijs: 300000, m2: 100 }));
    o.zet(proefWoning(2, { prijs: 200000, m2: 50, plaats: 'Utrecht' }));
    o.zet(proefWoning(3, { prijs: 250000, m2: 70, park: 1, park_reden: 'vakantiepark' }));
    o.zet(proefWoning(5, { prijs: 260000, foto_ok: 1 }));
    o.zet(proefWoning(4, { prijs: 150000, lat: 52.5, plaats: 'Amsterdam' }));

    let r = await o.haal('/api/woningen');
    assert.equal(r.code, 200);
    assert.equal(r.lichaam.totaal, 3, 'park en noordkant horen er niet in');
    assert.deepEqual(r.lichaam.rijen.map((w) => w.prijs), [200000, 260000, 300000], 'op prijs, laag naar hoog');

    r = await o.haal('/api/woningen?toon_park=1');
    assert.equal(r.lichaam.totaal, 4);

    r = await o.haal('/api/woningen?richting=alles');
    assert.equal(r.lichaam.totaal, 4);

    r = await o.haal('/api/woningen?prijs_max=250000');
    assert.equal(r.lichaam.totaal, 1);
    assert.equal(r.lichaam.rijen[0].plaats, 'Utrecht');

    r = await o.haal('/api/woningen?m2_min=80');
    assert.equal(r.lichaam.totaal, 1);

    r = await o.haal('/api/woningen?alleen_met_foto=1');
    assert.equal(r.lichaam.totaal, 1, 'alleen de woning met een werkende foto');
    assert.equal(r.lichaam.rijen[0].id, 5);

    r = await o.haal('/api/woningen?q=utrecht');
    assert.equal(r.lichaam.totaal, 1);

    r = await o.haal('/api/woningen?plaatsen_niet=Utrecht');
    assert.equal(r.lichaam.totaal, 2, 'de twee woningen in Zeist blijven over');

    r = await o.haal('/api/woningen?sortering=m2');
    assert.deepEqual(r.lichaam.rijen.map((w) => w.m2), [100, 70, 50]);
  } finally { await o.sluit(); }
});

test('detail, favorieten en notities', async () => {
  const o = await start();
  try {
    o.zet(proefWoning(1));
    let r = await o.haal('/api/woning/1');
    assert.equal(r.code, 200);
    assert.equal(r.lichaam.woning.straat, 'Voorbeeldstraat');
    assert.equal(r.lichaam.woning.favoriet, false);

    assert.equal((await o.post('/api/favoriet', { id: 1, aan: true })).code, 200);
    r = await o.haal('/api/woning/1');
    assert.equal(r.lichaam.woning.favoriet, true);

    assert.equal((await o.post('/api/favoriet/notitie', { id: 1, notitie: 'mooie tuin' })).code, 200);
    r = await o.haal('/api/favorieten');
    assert.equal(r.lichaam.rijen.length, 1);
    assert.equal(r.lichaam.rijen[0].notitie, 'mooie tuin');

    assert.equal((await o.post('/api/favoriet', { id: 1, aan: false })).code, 200);
    assert.equal((await o.haal('/api/favorieten')).lichaam.rijen.length, 0);

    assert.equal((await o.haal('/api/woning/9999')).code, 404);
  } finally { await o.sluit(); }
});

test('kaart, facetten en CSV', async () => {
  const o = await start();
  try {
    o.zet(proefWoning(1));
    o.zet(proefWoning(2, { plaats: 'Utrecht' }));
    const k = await o.haal('/api/kaart');
    assert.equal(k.code, 200);
    assert.equal(k.lichaam.punten.length, 2);
    assert.equal(k.lichaam.mediapark.lat, 52.2388011);

    const f = await o.haal('/api/facetten');
    assert.equal(f.lichaam.plaatsen.length, 2);

    const csv = await o.haal('/api/export.csv');
    assert.equal(csv.code, 200);
    assert.match(csv.tekst, /bron_link/);
    assert.match(csv.tekst, /huispedia\.nl/);
  } finally { await o.sluit(); }
});

test('de beheerder zit overal voor', async () => {
  const o = await start();
  try {
    o.zet(proefWoning(1));
    const dicht = [
      ['/api/ververs', {}],
      ['/api/instellingen', { harvest_radius: '90' }],
      ['/api/filters', { naam: 'x', filter: {} }],
      ['/api/filters/weg', { id: 1 }],
      ['/api/woning/1', { actie: 'park', aan: true }],
      ['/api/backup', {}]
    ];
    for (const [pad, lichaam] of dicht) {
      const r = await o.post(pad, lichaam);
      assert.equal(r.code, 403, `${pad} hoort dicht te zitten`);
      assert.equal(r.lichaam.beheer, true);
      assert.equal(r.lichaam.ingelogd, false);
    }
    for (const pad of ['/api/woningen', '/api/status', '/api/favorieten', '/api/instellingen', '/api/beheer', '/api/handleiding']) {
      assert.equal((await o.haal(pad)).code, 200, `${pad} hoort open te zijn`);
    }

    const koekje = await o.alsBeheerder();
    assert.equal((await o.post('/api/instellingen', { harvest_radius: '90' }, koekje)).code, 200);
    const inst = await o.haal('/api/instellingen');
    assert.equal(inst.lichaam.instellingen.harvest_radius, '90');
    assert.ok(!('beheer_hash' in inst.lichaam.instellingen), 'het wachtwoord mag nooit naar buiten');
    assert.ok(!('smtp_wachtwoord' in inst.lichaam.instellingen), 'het smtp-wachtwoord mag nooit naar buiten');

    const f = await o.post('/api/filters', { naam: 'Rijtijd 45', filter: { prijs_max: 250000 }, notificeren: true }, koekje);
    assert.equal(f.code, 200);
    const lijst = await o.haal('/api/filters');
    assert.equal(lijst.lichaam.filters.length, 1);
    assert.equal(lijst.lichaam.filters[0].filter.prijs_max, 250000);

    assert.equal((await o.post('/api/filters/weg', { id: lijst.lichaam.filters[0].id }, koekje)).code, 200);
    assert.equal((await o.haal('/api/filters')).lichaam.filters.length, 0);

    assert.equal((await o.post('/api/backup', {}, koekje)).code, 200);
  } finally { await o.sluit(); }
});

test('inloggen: fout wachtwoord, wachtwoord wijzigen, uitloggen', async () => {
  const o = await start();
  try {
    const koekje = await o.alsBeheerder('eenlangwachtwoord');
    assert.equal((await o.post('/api/beheer/inloggen', { wachtwoord: 'fout' })).code, 401);
    assert.equal((await o.haal('/api/beheer', { headers: { cookie: koekje } })).lichaam.ingelogd, true);

    // Wijzigen zonder het oude wachtwoord, en met een te kort nieuw wachtwoord.
    assert.equal((await o.post('/api/beheer/wachtwoord', { oud: 'fout', nieuw: 'weereenlangewachtwoord' }, koekje)).code, 401);
    assert.equal((await o.post('/api/beheer/wachtwoord', { oud: 'eenlangwachtwoord', nieuw: 'kort' }, koekje)).code, 400);

    const w = await o.post('/api/beheer/wachtwoord', { oud: 'eenlangwachtwoord', nieuw: 'weereenlangewachtwoord' }, koekje);
    assert.equal(w.code, 200);
    const nieuwKoekje = w.koppen.getSetCookie ? w.koppen.getSetCookie()[0].split(';')[0] : w.koppen.get('set-cookie').split(';')[0];
    assert.equal((await o.haal('/api/beheer', { headers: { cookie: nieuwKoekje } })).lichaam.ingelogd, true,
      'je hoort meteen ingelogd te blijven na het wijzigen');
    assert.equal((await o.haal('/api/beheer', { headers: { cookie: koekje } })).lichaam.ingelogd, false,
      'oude sessies horen te vervallen na het wijzigen');

    assert.equal((await o.post('/api/beheer/uitloggen', {}, nieuwKoekje)).code, 200);
    assert.equal((await o.haal('/api/beheer', { headers: { cookie: nieuwKoekje } })).lichaam.ingelogd, false,
      'na uitloggen hoort die sessie ongeldig te zijn');
  } finally { await o.sluit(); }
});

test('back-up bevat eigen spul en geen geheimen', async () => {
  const o = await start();
  try {
    const koekje = await o.alsBeheerder();
    o.zet(proefWoning(1));
    await o.post('/api/favoriet', { id: 1, aan: true, notitie: 'leuk' });
    await o.post('/api/filters', { naam: 'Mijn zoekopdracht', filter: { prijs_max: 200000 } }, koekje);
    const r = await o.post('/api/backup', {}, koekje);
    assert.equal(r.code, 200);
    const inhoud = JSON.parse(fs.readFileSync(r.lichaam.bestand, 'utf8'));
    assert.equal(inhoud.favorieten.length, 1);
    assert.equal(inhoud.filters.length, 1);
    const tekst = JSON.stringify(inhoud);
    assert.ok(!tekst.includes('beheer_hash'), 'geen wachtwoordafdruk in de back-up');
    assert.ok(!/scrypt\$/.test(tekst), 'geen wachtwoordafdruk in de back-up');
  } finally { await o.sluit(); }
});

// ---------------------------------------------------------------- bestanden

test('de pagina heeft een eigen script dat compileert', async () => {
  const o = await start();
  try {
    const r = await o.haal('/');
    assert.equal(r.code, 200);
    const blokken = r.tekst.match(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g) || [];
    assert.ok(blokken.length >= 1, 'de pagina hoort eigen script te hebben');
    blokken.forEach((blok, i) => {
      const code = blok.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
      assert.doesNotThrow(() => new vm.Script(code), `scriptblok ${i} compileert niet`);
    });
    const bronnen = r.tekst.match(/<script[^>]*\bsrc="([^"]+)"/g) || [];
    bronnen.forEach((tag) => {
      const pad = /src="([^"]+)"/.exec(tag)[1];
      assert.ok(fs.existsSync(path.join(WORTEL, 'public', pad.replace(/^\//, ''))),
        `het bestand achter ${pad} bestaat niet in public/`);
    });
  } finally { await o.sluit(); }
});

test('vaste bestanden en paden', async () => {
  const o = await start();
  try {
    const vaste = [
      ['/favicon.svg', 'image/svg+xml'],
      ['/icon-192.png', 'image/png'],
      ['/icon-512.png', 'image/png'],
      ['/manifest.webmanifest', 'application/manifest+json'],
      ['/sw.js', 'text/javascript'],
      ['/assets/werdens-media-logo.png', 'image/png'],
      ['/vendor/leaflet/leaflet.js', 'text/javascript'],
      ['/data/zoekgebied.json', 'application/json']
    ];
    for (const [pad, soort] of vaste) {
      const r = await o.haal(pad);
      assert.equal(r.code, 200, `${pad} hoort te bestaan`);
      assert.ok(r.koppen.get('content-type').startsWith(soort), `${pad} heeft een verkeerd content-type`);
    }
    assert.ok([403, 404].includes((await o.haal('/../server.js')).code), 'padtrucs horen geweigerd te worden');
    assert.ok([403, 404].includes((await o.haal('/..%2Fserver.js')).code), 'padtrucs horen geweigerd te worden');
    assert.equal((await o.haal('/api/bestaat-niet')).code, 404);
  } finally { await o.sluit(); }
});

test('een kapotte aanvraag laat de app niet vallen', async () => {
  const o = await start();
  try {
    const r = await fetch(o.basis + '//', { method: 'GET' });
    assert.ok([200, 404].includes(r.status));
    assert.equal((await o.haal('/healthz')).code, 200, 'de app hoort daarna nog te antwoorden');
  } finally { await o.sluit(); }
});

// ---------------------------------------------------------------- deelscripts

test('alle installatiescripts zijn heel en noemen bestaande bestanden', () => {
  const map = path.join(WORTEL, 'deploy', 'proxmox');
  const scripts = fs.readdirSync(map).filter((n) => n.endsWith('.sh'));
  assert.ok(scripts.length >= 5, 'de kit hoort meerdere scripts te hebben');
  for (const naam of scripts) {
    const pad = path.join(map, naam);
    assert.doesNotThrow(() => execFileSync('bash', ['-n', pad], { stdio: 'pipe' }), `${naam} heeft een syntaxfout`);
    const inhoud = fs.readFileSync(pad, 'utf8');
    // Een ingeslikte afsluitende quote laat het aantal oneven achter. Per regel telt dat niet
    // betrouwbaar (berichten lopen over meerdere regels), per bestand wel.
    assert.equal((inhoud.match(/"/g) || []).length % 2, 0,
      `${naam}: oneven aantal dubbele aanhalingstekens — waarschijnlijk een ingeslikte quote`);
    assert.ok(inhoud.includes('set -euo pipefail') || inhoud.includes('set -uo pipefail'),
      `${naam} hoort streng te staan (set -euo pipefail)`);
  }
  // Elk pad dat de kit naar de container stuurt, moet echt bestaan en één pad per element zijn.
  const provision = fs.readFileSync(path.join(map, 'create-woningradar-lxc.sh'), 'utf8');
  const lijst = /LIJST=\(([^)]+)\)/.exec(provision);
  assert.ok(lijst, 'geen bestandslijst gevonden in create-woningradar-lxc.sh');
  const delen = lijst[1].split(/\s+/).filter(Boolean);
  assert.ok(delen.length >= 4, 'de bestandslijst hoort meerdere mappen te bevatten');
  for (const deel of delen) {
    assert.ok(!/\s/.test(deel), `"${deel}" bevat een spatie: bestandsnamen zijn aan elkaar geplakt`);
    assert.ok(fs.existsSync(path.join(WORTEL, deel)), `${deel} bestaat niet in de repo`);
  }
  // Dezelfde lijst zit ook in het bijwerkscript.
  const update = fs.readFileSync(path.join(map, 'update-from-github.sh'), 'utf8');
  const lijst2 = /LIJST=\(([^)]+)\)/.exec(update);
  assert.ok(lijst2, 'geen bestandslijst gevonden in update-from-github.sh');
  for (const deel of lijst2[1].split(/\s+/).filter(Boolean)) {
    assert.ok(fs.existsSync(path.join(WORTEL, deel)), `${deel} bestaat niet in de repo (update)`);
  }
});

test('de app-bestanden die de kit nodig heeft bestaan', () => {
  for (const f of ['server.js', 'lib/db.js', 'lib/beheer.js', 'lib/bron.js', 'lib/radar.js',
    'lib/ritten.js', 'lib/park.js', 'lib/notify.js', 'lib/backup.js', 'lib/filters.js',
    'public/index.html', 'data/postcodes.json', 'public/data/zoekgebied.json',
    'HANDLEIDING.md', 'README.md']) {
    assert.ok(fs.existsSync(path.join(WORTEL, f)), `${f} ontbreekt`);
  }
});

test('de postcodetabel is bruikbaar', () => {
  const tabel = require('../lib/ritten.js').laadTabel(path.join(WORTEL, 'data', 'postcodes.json'));
  const sleutels = Object.keys(tabel);
  assert.ok(sleutels.length > 500, 'te weinig postcodes in de tabel');
  for (const sleutel of sleutels.slice(0, 50)) {
    assert.match(sleutel, /^\d{4}$/);
    assert.ok(tabel[sleutel].min > 0 && tabel[sleutel].min <= 100);
    assert.ok(tabel[sleutel].lat && tabel[sleutel].lon);
  }
});

// ---------------------------------------------------------------- maandlasten

test('maandlasten: annuïteit en de omgekeerde weg', () => {
  const lasten = require('../lib/lasten.js');
  // 300.000 tegen 4% over 30 jaar is ongeveer 1.432 euro per maand.
  const maand = lasten.maandbedrag(300000, { rente: 4, looptijd: 30, inleg: 0 });
  assert.ok(maand > 1420 && maand < 1445, `onverwachte maandlast: ${maand}`);

  // Bij een heel lage rente nadert het de lening gedeeld door het aantal maanden (1000).
  const bijnaRenteloos = lasten.maandbedrag(360000, { rente: 0.01, looptijd: 30 });
  assert.ok(Math.abs(bijnaRenteloos - 1000) < 5, `onverwacht: ${bijnaRenteloos}`);

  // Eigen inleg verlaagt de lening.
  const metInleg = lasten.maandbedrag(300000, { rente: 4, looptijd: 30, inleg: 50000 });
  assert.ok(metInleg < maand, 'eigen inleg zou de maandlast moeten verlagen');

  // En de omgekeerde berekening komt uit op dezelfde prijs.
  for (const bedrag of [800, 1100, 1500]) {
    const prijs = lasten.prijsVoorMaandbedrag(bedrag, { rente: 4, looptijd: 30, inleg: 0 });
    const terug = lasten.maandbedrag(prijs, { rente: 4, looptijd: 30, inleg: 0 });
    assert.ok(Math.abs(terug - bedrag) < 1, `rondje klopt niet: ${bedrag} -> ${prijs} -> ${terug}`);
  }
});

test('maandlasten: onzin wordt binnen de perken getrokken', () => {
  const lasten = require('../lib/lasten.js');
  const schoon = lasten.schoon({ rente: -5, looptijd: 999, inleg: -100 });
  assert.ok(schoon.rente >= 0.01);
  assert.ok(schoon.looptijd <= 50);
  assert.equal(schoon.inleg, 0);
});

// ---------------------------------------------------------------- zelfgetekend gebied

test('zoekgebied: punt in veelhoek', () => {
  const gebied = require('../lib/gebied.js');
  // Een vierkant rond Zeist.
  const vierkant = [[52.05, 5.20], [52.05, 5.30], [52.12, 5.30], [52.12, 5.20]];
  assert.equal(gebied.inVeelhoek(52.09, 5.25, vierkant), true, 'punt binnen hoort binnen te zijn');
  assert.equal(gebied.inVeelhoek(52.09, 5.40, vierkant), false, 'punt buiten hoort buiten te zijn');
  assert.equal(gebied.inVeelhoek(52.09, 5.25, []), true, 'zonder gebied mag alles mee');

  const g = gebied.grenzen(vierkant);
  assert.equal(g.noord, 52.12);
  assert.equal(g.west, 5.20);
  assert.ok(gebied.oppervlakteKm2(vierkant) > 50 && gebied.oppervlakteKm2(vierkant) < 70);

  // Onbruikbare punten worden weggegooid.
  assert.equal(gebied.schoonPunten([[52, 5], ['x', 'y'], [999, 5]]).length, 1);
});

// ---------------------------------------------------------------- PDF

test('pdf: levert een geldig bestand met de juiste tekst', () => {
  const { Pdf } = require('../lib/pdf.js');
  const p = new Pdf({ titel: 'Proef' });
  p.tekst(50, 60, 'WoningRadar — proef met accenten: één, twee, € 235.000', { grootte: 12 });
  p.lijn(50, 70, 500, 70, {});
  p.kader(50, 80, 400, 40, { vulling: [0.9, 0.9, 0.9] });
  p.nieuwePagina();
  p.tekst(50, 60, 'Tweede blad', {});
  const buf = p.klaar();

  assert.equal(buf.subarray(0, 8).toString(), '%PDF-1.4');
  assert.equal(buf.subarray(-6).toString(), '%%EOF\n');
  assert.match(buf.toString('latin1'), /\/Count 2/);
  assert.match(buf.toString('latin1'), /startxref/);
  assert.match(buf.toString('latin1'), /Tweede blad/);
});

test('pdf: haalt de afmetingen uit een jpeg', () => {
  const { jpegMaat } = require('../lib/pdf.js');
  // Kleinste geldige JPEG-kop met SOF0 van 12x7.
  const kop = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x07, 0x00, 0x0c, 0x03]);
  assert.deepEqual(jpegMaat(kop), { hoogte: 7, breedte: 12 });
  assert.equal(jpegMaat(Buffer.from([1, 2, 3])), null);
});

// ---------------------------------------------------------------- web-push

test('web-push: versleutelen en weer openmaken', () => {
  const crypto = require('node:crypto');
  const push = require('../lib/push.js');
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16).toString('base64url');
  const bericht = JSON.stringify({ titel: 'Test', lichaam: 'Prijsdaling', url: '/woning/1' });

  const pakket = push.versleutel(bericht, ua.getPublicKey().toString('base64url'), auth);
  assert.ok(pakket.length > bericht.length, 'versleuteld bericht hoort groter te zijn');
  assert.equal(push.ontsleutel(pakket, ua, auth), bericht, 'bericht komt er niet heel uit');

  // Met de verkeerde sleutel mag het niet lukken.
  const ander = crypto.createECDH('prime256v1');
  ander.generateKeys();
  assert.throws(() => push.ontsleutel(pakket, ander, auth), 'verkeerde sleutel werd geaccepteerd');
});

test('web-push: VAPID-token is met de publieke sleutel te controleren', () => {
  const crypto = require('node:crypto');
  const push = require('../lib/push.js');
  const dbPad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wr-push-')), 'proef.db');
  const database = db.open(dbPad);
  const ctx = { db: database, inst: () => null };

  const sleutels = push.zorgVoorSleutels(ctx);
  assert.equal(Buffer.from(sleutels.publiek, 'base64url').length, 65, 'publieke sleutel hoort 65 bytes te zijn');

  const token = push.maakToken(ctx, 'https://push.example.org/abc');
  const [kop, lichaam, handtekening] = token.split('.');
  const pub = Buffer.from(sleutels.publiek, 'base64url');
  const sleutel = crypto.createPublicKey({
    key: {
      kty: 'EC', crv: 'P-256',
      x: pub.subarray(1, 33).toString('base64url'),
      y: pub.subarray(33, 65).toString('base64url')
    },
    format: 'jwk'
  });
  const goed = crypto.verify('sha256', Buffer.from(`${kop}.${lichaam}`),
    { key: sleutel, dsaEncoding: 'ieee-p1363' }, Buffer.from(handtekening, 'base64url'));
  assert.ok(goed, 'VAPID-handtekening klopt niet');
  assert.equal(JSON.parse(Buffer.from(lichaam, 'base64url')).aud, 'https://push.example.org');
  database.close();
});

// ---------------------------------------------------------------- gebruikers

test('gebruikers: aanmaken, inloggen en rollen', () => {
  const gebruikers = require('../lib/gebruikers.js');
  const dbPad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wr-geb-')), 'proef.db');
  const database = db.open(dbPad);

  assert.equal(gebruikers.heeftGebruikers(database), false);
  gebruikers.voegToe(database, { naam: 'Tom', wachtwoord: 'eenlangwachtwoord', rol: 'beheerder' });
  gebruikers.voegToe(database, { naam: 'Sanne', wachtwoord: 'ooklanggenoeg', rol: 'kijker' });
  assert.equal(gebruikers.heeftGebruikers(database), true);

  assert.deepEqual(gebruikers.inloggen(database, 'tom', 'eenlangwachtwoord'),
    { id: 1, naam: 'Tom', rol: 'beheerder' }, 'inloggen is hoofdletterongevoelig');
  assert.equal(gebruikers.inloggen(database, 'Tom', 'fout'), null);
  assert.equal(gebruikers.inloggen(database, 'Onbekend', 'eenlangwachtwoord'), null);

  assert.throws(() => gebruikers.voegToe(database, { naam: 'tom', wachtwoord: 'eenlangwachtwoord' }),
    /bestaat al/, 'dubbele naam werd toegestaan');
  assert.throws(() => gebruikers.voegToe(database, { naam: 'Kort', wachtwoord: 'kort' }),
    /minimaal 8/, 'zwak wachtwoord werd toegestaan');

  // De laatste beheerder mag niet weg.
  assert.throws(() => gebruikers.verwijder(database, 1), /beheerder/, 'laatste beheerder kon weg');
  gebruikers.wijzig(database, 2, { rol: 'beheerder' });
  gebruikers.verwijder(database, 1);
  assert.equal(gebruikers.lijst(database).length, 1);
  database.close();
});

test('een kijker mag geen instellingen veranderen, een beheerder wel', async () => {
  const o = await start();
  try {
    await o.zet(proefWoning(1));
    // Eerst een account aanmaken via het beheerderswachtwoord.
    const koek = await o.alsBeheerder();
    let r = await o.post('/api/gebruikers', { naam: 'Kijker', wachtwoord: 'eenlangwachtwoord', rol: 'kijker' }, koek);
    assert.equal(r.code, 200, 'account aanmaken lukte niet');

    // Zonder sessie niets mogen veranderen.
    r = await o.post('/api/instellingen', { interval_uur: '1' });
    assert.equal(r.code, 403);

    // Als kijker inloggen: lezen mag, instellingen niet.
    r = await o.post('/api/beheer/inloggen', { naam: 'Kijker', wachtwoord: 'eenlangwachtwoord' });
    assert.equal(r.code, 200);
    const kijkerKoek = (r.koppen.getSetCookie ? r.koppen.getSetCookie()[0] : r.koppen.get('set-cookie')).split(';')[0];
    r = await o.post('/api/instellingen', { interval_uur: '1' }, kijkerKoek);
    assert.equal(r.code, 403, 'kijker mocht instellingen aanpassen');
    r = await o.haal('/api/woningen?limiet=1', { headers: { cookie: kijkerKoek } });
    assert.equal(r.code, 200, 'kijker mocht niet zoeken');

    // Favorieten bijhouden mag een kijker wel.
    r = await o.post('/api/favoriet', { id: 1, aan: true }, kijkerKoek);
    assert.equal(r.code, 200, 'kijker mocht geen favoriet bewaren');

    // Als beheerder (via het account) mag het wel.
    r = await o.post('/api/beheer/inloggen', { naam: 'Kijker', wachtwoord: 'eenlangwachtwoord' });
    const kijkerId = r.lichaam.wie.id;
    r = await o.post('/api/gebruikers/wijzig', { id: kijkerId, rol: 'beheerder' }, koek);
    assert.equal(r.code, 200, 'rol wijzigen lukte niet');
    r = await o.post('/api/beheer/inloggen', { naam: 'Kijker', wachtwoord: 'eenlangwachtwoord' });
    const nuBeheerder = (r.koppen.getSetCookie ? r.koppen.getSetCookie()[0] : r.koppen.get('set-cookie')).split(';')[0];
    r = await o.post('/api/instellingen', { interval_uur: '1' }, nuBeheerder);
    assert.equal(r.code, 200, 'beheerder mocht instellingen niet aanpassen');
  } finally {
    await o.sluit();
  }
});

// ---------------------------------------------------------------- nieuwe routes

test('vergelijk, warmtebeeld en meldingen werken', async () => {
  const o = await start();
  try {
    await o.zet(proefWoning(1, { prijs: 200000, m2: 80 }));
    await o.zet(proefWoning(2, { prijs: 260000, m2: 120, rijtijd: 900 }));
    await o.zet(proefWoning(3, { prijs: 300000, m2: 60 }));

    let r = await o.haal('/api/vergelijk?ids=1,2');
    assert.equal(r.code, 200);
    assert.equal(r.lichaam.woningen.length, 2);
    // Goedkoopste prijs is 200.000, grootste oppervlak 120.
    assert.equal(r.lichaam.beste.prijs, 200000);
    assert.equal(r.lichaam.beste.m2, 120);
    assert.ok(r.lichaam.woningen[0].maandlasten > 0, 'maandlasten ontbreken');

    r = await o.haal('/api/warmtebeeld');
    assert.equal(r.code, 200);
    assert.ok(r.lichaam.punten.length >= 1, 'geen warmtecellen');
    assert.ok(r.lichaam.hoogste >= 1);

    r = await o.haal('/api/meldingen');
    assert.equal(r.code, 200);
    assert.equal(r.lichaam.ongelezen, 0);
  } finally {
    await o.sluit();
  }
});

test('een prijsdaling komt in de meldingenlijst', async () => {
  const o = await start();
  try {
    await o.zet(proefWoning(7, { prijs: 300000 }));
    const meldingen = require('../lib/meldingen.js');
    const id = await meldingen.prijsWijziging(o.ctx, {
      woning: { id: 7, straat: 'Voorbeeldstraat', huisnr: '7', plaats: 'Zeist', url: 'https://voorbeeld.invalid/7' },
      oud: 300000, nieuw: 275000
    });
    assert.ok(id > 0, 'geen melding vastgelegd');
    const lijst = meldingen.lijst(o.ctx.db, {});
    assert.equal(lijst.ongelezen, 1);
    assert.equal(lijst.rijen[0].soort, 'prijsdaling');
    assert.match(lijst.rijen[0].tekst, /300\.000/);
    meldingen.markeerGelezen(o.ctx.db, null);
    assert.equal(meldingen.lijst(o.ctx.db, {}).ongelezen, 0);
  } finally {
    await o.sluit();
  }
});

test('een zelfgetekend gebied filtert de lijst', async () => {
  const o = await start();
  try {
    await o.zet(proefWoning(1, { lat: 52.09, lon: 5.23 }));      // Zeist
    await o.zet(proefWoning(2, { lat: 52.36, lon: 4.90 }));      // Amsterdam
    const koek = await o.alsBeheerder();

    // Vierkant dat alleen Zeist omsluit.
    let r = await o.post('/api/gebieden', {
      naam: 'Alleen Zeist',
      punten: [[52.00, 5.15], [52.00, 5.35], [52.20, 5.35], [52.20, 5.15]]
    }, koek);
    assert.equal(r.code, 200);
    const gebiedId = r.lichaam.id;

    r = await o.haal('/api/woningen?gebied_id=' + gebiedId);
    assert.equal(r.lichaam.totaal, 1, 'het gebied filtert niet');
    assert.equal(r.lichaam.rijen[0].id, 1);

    r = await o.haal('/api/kaart?gebied_id=' + gebiedId);
    assert.equal(r.lichaam.punten.length, 1, 'de kaart houdt zich niet aan het gebied');

    r = await o.post('/api/gebieden/weg', { id: gebiedId }, koek);
    assert.equal(r.code, 200);
    r = await o.haal('/api/gebieden');
    assert.equal(r.lichaam.gebieden.length, 0);
  } finally {
    await o.sluit();
  }
});

test('bod en traject per woning vastleggen', async () => {
  const o = await start();
  try {
    await o.zet(proefWoning(5));
    const koek = await o.alsBeheerder();

    let r = await o.post('/api/biedingen/5', { soort: 'bod', bedrag: 240000, tekst: 'Bod uitgebracht' }, koek);
    assert.equal(r.code, 200);
    assert.equal(r.lichaam.biedingen.length, 1);
    assert.equal(r.lichaam.biedingen[0].bedrag, 240000);

    r = await o.post('/api/biedingen/5', { soort: 'tegenbod', bedrag: 247500 }, koek);
    assert.equal(r.lichaam.biedingen.length, 2);

    r = await o.haal('/api/woning/5');
    assert.equal(r.lichaam.woning.biedingen.length, 2, 'biedingen zitten niet aan de woning');

    r = await o.post('/api/biedingen/weg', { id: r.lichaam.woning.biedingen[0].id }, koek);
    assert.equal(r.code, 200);
    r = await o.haal('/api/biedingen/5');
    assert.equal(r.lichaam.biedingen.length, 1);
  } finally {
    await o.sluit();
  }
});

test('het PDF-rapport van een selectie komt eruit als PDF', async () => {
  const o = await start();
  try {
    await o.zet(proefWoning(1));
    await o.zet(proefWoning(2));
    const r = await o.haal('/api/rapport.pdf?ids=1,2');
    assert.equal(r.code, 200);
    assert.match(String(r.koppen.get('content-type')), /application\/pdf/);
    assert.equal(r.tekst.slice(0, 8), '%PDF-1.4');
    assert.ok(r.tekst.length > 2000, 'rapport is verdacht klein');
    assert.match(r.tekst.slice(-20), /%%EOF/);
  } finally {
    await o.sluit();
  }
});

test('foto\'s bewaren: een bestaand beeld komt in de eigen map', async () => {
  const fotos = require('../lib/fotos.js');
  const proefMap = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-fotos-'));
  process.env.FOTO_MAP = proefMap;
  delete require.cache[require.resolve('../lib/fotos.js')];
  const vers = require('../lib/fotos.js');

  assert.equal(vers.heeft(42), false, 'er zou nog geen foto moeten staan');
  // Een te klein bestand (foutpagina) mag niet als foto tellen.
  fs.writeFileSync(path.join(proefMap, '42.jpg'), Buffer.alloc(10));
  assert.equal(vers.heeft(42), false, 'te klein bestand werd goedgekeurd');
  // Een nep-jpeg van voldoende grootte wel.
  fs.writeFileSync(path.join(proefMap, '42.jpg'), Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(2000)]));
  assert.equal(vers.heeft(42), true);
  assert.ok(vers.lees(42).length > 1000);
  vers.verwijder(42);
  assert.equal(vers.heeft(42), false);
  fs.rmSync(proefMap, { recursive: true, force: true });
});

test('gerichte verversing slaat lege postcodegebieden over', () => {
  const radar = require('../lib/radar.js');
  const dbPad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wr-plan-')), 'proef.db');
  const database = db.open(dbPad);
  const tabel = {};
  for (let i = 0; i < 30; i++) {
    tabel[String(1200 + i)] = { min: 10 + i, lat: 52.0 + i * 0.01, lon: 5.0 };
  }
  const instellingen = { gerichte_verversing: '1', lege_beurt: '3', harvest_radius: '90', harvest_richting: 'alles' };
  const ctx = { db: database, tabel, inst: (s) => (s in instellingen ? instellingen[s] : null) };

  let plan = radar.planVoorRonde(ctx);
  assert.equal(plan.postcodes.length, 30, 'de eerste keer moeten alle gebieden mee');
  assert.equal(plan.overgeslagen, 0);

  // Tien gebieden blijven leeg; de rest levert aanbod.
  for (let i = 0; i < 30; i++) {
    database.prepare(
      'INSERT INTO pc4_ronde (pc4, laatst, gevonden, nieuw, wijziging, leeg, mislukt) VALUES (?,?,?,?,?,?,0)'
    ).run(String(1200 + i), new Date().toISOString(), i < 10 ? 0 : 5, 0, 0, i < 10 ? 3 : 0);
  }
  plan = radar.planVoorRonde(ctx);
  assert.equal(plan.postcodes.length, 20, 'lege gebieden horen overgeslagen te worden');
  assert.equal(plan.overgeslagen, 10);

  // Bij de derde ronde komen ze weer langs.
  database.prepare("INSERT INTO instellingen (sleutel, waarde) VALUES ('ronde_teller', '3') " +
    'ON CONFLICT(sleutel) DO UPDATE SET waarde = 3').run();
  ctx.inst = (s) => (s === 'ronde_teller' ? '3' : instellingen[s] ?? null);
  plan = radar.planVoorRonde(ctx);
  assert.equal(plan.postcodes.length, 30, 'lege gebieden komen niet aan hun beurt');
  database.close();
});
