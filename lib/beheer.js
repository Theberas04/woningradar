'use strict';
// Beheerdersaccount: wachtwoordafdruk (scrypt) en sessies. Geen npm-afhankelijkheden.

const crypto = require('node:crypto');

const N = 16384, r = 8, p = 1, SLEUTEL = 32, ZOUT = 16;
const COOKIE = 'wr_beheer';
const SESSIE_DAGEN = 90;

function sterkGenoeg(wachtwoord) {
  return typeof wachtwoord === 'string' && wachtwoord.length >= 8;
}

function hashWachtwoord(wachtwoord) {
  const zout = crypto.randomBytes(ZOUT);
  const afdruk = crypto.scryptSync(wachtwoord, zout, SLEUTEL, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${zout.toString('hex')}$${afdruk.toString('hex')}`;
}

function controleer(wachtwoord, opgeslagen) {
  if (typeof opgeslagen !== 'string' || typeof wachtwoord !== 'string') return false;
  const delen = opgeslagen.split('$');
  if (delen.length !== 6 || delen[0] !== 'scrypt') return false;
  const [, n, rr, pp, zoutHex, afdrukHex] = delen;
  try {
    const zout = Buffer.from(zoutHex, 'hex');
    const verwacht = Buffer.from(afdrukHex, 'hex');
    const afdruk = crypto.scryptSync(wachtwoord, zout, verwacht.length,
      { N: Number(n), r: Number(rr), p: Number(pp) });
    return afdruk.length === verwacht.length && crypto.timingSafeEqual(afdruk, verwacht);
  } catch {
    return false;
  }
}

function nieuwToken() {
  return crypto.randomBytes(32).toString('hex');
}

// ---- sessies ----------------------------------------------------------------

function maakSessie(db, token) {
  const tot = Date.now() + SESSIE_DAGEN * 86400000;
  db.prepare('INSERT INTO sessies (token, tot, wanneer) VALUES (?, ?, ?)')
    .run(token, tot, new Date().toISOString());
  return tot;
}

function geldigeSessie(db, token) {
  if (!token) return false;
  const rij = db.prepare('SELECT tot FROM sessies WHERE token = ?').get(token);
  if (!rij) return false;
  if (rij.tot < Date.now()) {
    db.prepare('DELETE FROM sessies WHERE token = ?').run(token);
    return false;
  }
  return true;
}

function wisSessies(db) {
  db.prepare('DELETE FROM sessies').run();
}

function ruimSessiesOp(db) {
  db.prepare('DELETE FROM sessies WHERE tot < ?').run(Date.now());
}

function koekjeVan(req) {
  const kop = req.headers.cookie;
  if (!kop) return null;
  for (const deel of kop.split(';')) {
    const i = deel.indexOf('=');
    if (i < 0) continue;
    if (deel.slice(0, i).trim() === COOKIE) return deel.slice(i + 1).trim();
  }
  return null;
}

function koekjeHeader(token, maxAgeSeconden) {
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconden}`;
}

// ---- poortwachter -----------------------------------------------------------
// Lezen (GET/HEAD) is altijd open; alles wat de machine of de gegevens verandert
// loopt langs deze functie. Patroonregels, zodat een nieuwe subroute meteen gedekt is.
function beheerNodig(pad, methode) {
  if (methode === 'GET' || methode === 'HEAD' || methode === 'OPTIONS') return false;
  if (pad === '/api/beheer' || pad.startsWith('/api/beheer/')) return false;
  // Favorieten en notities zijn eigen spul van de gebruiker: altijd open.
  if (pad === '/api/favoriet' || pad === '/api/favoriet/notitie') return false;
  if (pad === '/api/ververs' || pad === '/api/instellingen' || pad === '/api/backup') return true;
  if (/^\/api\/(filters|woning)(\/|$)/.test(pad)) return true;
  return false;
}

module.exports = {
  COOKIE, SESSIE_DAGEN,
  sterkGenoeg, hashWachtwoord, controleer, nieuwToken,
  maakSessie, geldigeSessie, wisSessies, ruimSessiesOp,
  koekjeVan, koekjeHeader, beheerNodig
};
