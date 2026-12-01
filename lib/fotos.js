'use strict';
// Foto's van de bron één keer ophalen en zelf bewaren.
//
// De CDN van de bron ruimt beelden op: van ongeveer een vijfde van de woningen geeft de
// thumbnail inmiddels 403. Wat je zelf in huis haalt, blijft staan. We bewaren de kleine
// variant (_thumb.jpg, ~38 kB) onder data/fotos/<id>.jpg en serveren die via /api/foto/<id>.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAP = process.env.FOTO_MAP || path.join(__dirname, '..', 'data', 'fotos');
const MAX_BYTES = 3 * 1024 * 1024;
const MIN_BYTES = 800;          // kleinere bestanden zijn een foutpagina, geen foto

function zorgVoorMap() {
  fs.mkdirSync(MAP, { recursive: true });
  return MAP;
}

function pad(id) {
  return path.join(MAP, `${Number(id)}.jpg`);
}

function heeft(id) {
  try {
    return fs.statSync(pad(id)).size >= MIN_BYTES;
  } catch {
    return false;
  }
}

function lees(id) {
  try {
    return fs.readFileSync(pad(id));
  } catch {
    return null;
  }
}

function verwijder(id) {
  try { fs.unlinkSync(pad(id)); } catch { /* niets */ }
}

// Met curl naar een bestand, want Cloudflare laat Node's fetch niet door.
function haalMetCurl(url, doel, { timeoutMs = 20000 } = {}) {
  return new Promise((klaar, fout) => {
    execFile('curl', [
      '-sSL', '--compressed', '--max-time', String(Math.ceil(timeoutMs / 1000)),
      '-A', UA, '-H', 'accept: image/avif,image/webp,image/*,*/*;q=0.8',
      '-o', doel, url
    ], { maxBuffer: 4 * 1024 * 1024 }, (e) => (e ? fout(e) : klaar(true)));
  });
}

async function haalMetFetch(url, doel) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`http ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('te groot');
  fs.writeFileSync(doel, buf);
  return true;
}

// Haalt één foto op. Geeft true als er nu een bruikbaar bestand staat.
async function bewaar(id, beeldBasis, { timeoutMs = 20000 } = {}) {
  if (!beeldBasis) return false;
  const url = `${beeldBasis}_thumb.jpg`;
  zorgVoorMap();
  const doel = pad(id);
  const tijdelijk = `${doel}.deel`;
  try {
    try {
      await haalMetCurl(url, tijdelijk, { timeoutMs });
    } catch (e) {
      if (e && (e.code === 'ENOENT' || /curl/.test(String(e.message)))) {
        await haalMetFetch(url, tijdelijk);
      } else {
        throw e;
      }
    }
    const grootte = fs.statSync(tijdelijk).size;
    if (grootte < MIN_BYTES || grootte > MAX_BYTES) throw new Error(`onbruikbaar bestand (${grootte} bytes)`);
    fs.renameSync(tijdelijk, doel);
    return true;
  } catch {
    try { fs.unlinkSync(tijdelijk); } catch { /* niets */ }
    return false;
  }
}

// Beperkt aantal foto's per ronde ophalen, nieuwste woningen eerst.
async function haalBij(ctx, { max = 250, aantalTegelijk = 6 } = {}) {
  const db = ctx.db;
  const rijen = db.prepare(
    `SELECT id, img FROM woningen
      WHERE foto_lokaal = 0 AND foto_ok = 1 AND img IS NOT NULL AND weg = 0
      ORDER BY eerst_gezien DESC LIMIT ?`
  ).all(Math.max(0, max));
  if (!rijen.length) return { gedaan: 0, gelukt: 0, mislukt: 0 };

  let gelukt = 0, mislukt = 0, i = 0;
  const werker = async () => {
    while (true) {
      const mijn = i++;
      if (mijn >= rijen.length) return;
      const rij = rijen[mijn];
      const ok = await bewaar(rij.id, rij.img);
      db.prepare('UPDATE woningen SET foto_lokaal = ? WHERE id = ?').run(ok ? 1 : 0, rij.id);
      if (ok) gelukt++;
      else { mislukt++; db.prepare('UPDATE woningen SET foto_ok = 0 WHERE id = ?').run(rij.id); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(aantalTegelijk, rijen.length) }, werker));
  return { gedaan: rijen.length, gelukt, mislukt };
}

// Hoeveel schijfruimte de fotomap gebruikt, en hoeveel woningen er een foto hebben.
function stand(ctx) {
  let bestanden = 0, bytes = 0;
  try {
    for (const naam of fs.readdirSync(MAP)) {
      if (!naam.endsWith('.jpg')) continue;
      bestanden++;
      try { bytes += fs.statSync(path.join(MAP, naam)).size; } catch { /* niets */ }
    }
  } catch { /* map bestaat nog niet */ }
  let metLokaleFoto = 0, inAanbod = 0;
  try {
    metLokaleFoto = ctx.db.prepare('SELECT COUNT(*) AS n FROM woningen WHERE foto_lokaal = 1').get().n;
    inAanbod = ctx.db.prepare('SELECT COUNT(*) AS n FROM woningen WHERE foto_ok = 1 AND weg = 0').get().n;
  } catch { /* niets */ }
  return {
    map: MAP,
    bestanden,
    megabytes: Math.round((bytes / 1048576) * 10) / 10,
    met_lokale_foto: metLokaleFoto,
    in_aanbod_met_foto: inAanbod
  };
}

// Foto's van woningen die allang uit het aanbod zijn weggooien.
function ruimOp(ctx, { dagen = 90, droog = false } = {}) {
  const grens = new Date(Date.now() - dagen * 86400000).toISOString();
  const rijen = ctx.db.prepare(
    'SELECT id FROM woningen WHERE weg = 1 AND laatst_gezien < ? AND foto_lokaal = 1'
  ).all(grens);
  if (!droog) {
    for (const r of rijen) {
      verwijder(r.id);
      ctx.db.prepare('UPDATE woningen SET foto_lokaal = 0 WHERE id = ?').run(r.id);
    }
  }
  return { verwijderd: rijen.length };
}

module.exports = { MAP, pad, heeft, lees, bewaar, haalBij, stand, ruimOp, verwijder, zorgVoorMap };
