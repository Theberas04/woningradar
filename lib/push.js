'use strict';
// Web-push zonder pakketten: VAPID (RFC 8292) + aes128gcm-versleuteling (RFC 8188/8291).
// De sleutels worden de eerste keer gemaakt en in de instellingen bewaard.

const crypto = require('node:crypto');
const { zetInstelling, instelling } = require('./db');

const TTL = 2419200;                 // twee weken
const RS = 4096;                     // recordgrootte
const ONDERWERP = 'mailto:beheer@woningradar.local';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const vanB64u = (s) => Buffer.from(String(s || ''), 'base64url');

// ---- sleutels ----------------------------------------------------------------

function zorgVoorSleutels(ctx) {
  const db = ctx.db;
  let priv = instelling(db, 'vapid_prive');
  let pub = instelling(db, 'vapid_publiek');
  if (!priv || !pub) {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    priv = b64u(ecdh.getPrivateKey());
    pub = b64u(ecdh.getPublicKey());
    zetInstelling(db, 'vapid_prive', priv);
    zetInstelling(db, 'vapid_publiek', pub);
  }
  return { prive: priv, publiek: pub };
}

function priveSleutel(ctx) {
  const { prive, publiek } = zorgVoorSleutels(ctx);
  const pub = vanB64u(publiek);
  return crypto.createPrivateKey({
    key: {
      kty: 'EC', crv: 'P-256', d: prive,
      x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65))
    },
    format: 'jwk'
  });
}

// ---- HKDF (RFC 5869), met de hand: alleen wat we nodig hebben ---------------

function hkdfExtract(zout, ikm) {
  return crypto.createHmac('sha256', zout).update(ikm).digest();
}

function hkdfExpand(prk, info, lengte) {
  const t = crypto.createHmac('sha256', prk)
    .update(Buffer.concat([info, Buffer.from([1])]))
    .digest();
  return t.subarray(0, lengte);
}

// ---- versleutelen (RFC 8291) -------------------------------------------------

function versleutel(bericht, p256dh, auth, { asSleutels } = {}) {
  const uaPublic = vanB64u(p256dh);
  const authSecret = vanB64u(auth);
  if (uaPublic.length !== 65) throw new Error('p256dh moet 65 bytes zijn');

  const ecdh = asSleutels || crypto.createECDH('prime256v1');
  if (!asSleutels) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const gedeeld = ecdh.computeSecret(uaPublic);

  const zout = crypto.randomBytes(16);
  const prkSleutel = hkdfExtract(authSecret, gedeeld);
  const sleutelInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdfExpand(prkSleutel, sleutelInfo, 32);

  const prk = hkdfExtract(zout, ikm);
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0'), 12);

  const klaar = Buffer.concat([Buffer.from(bericht, 'utf8'), Buffer.from([2])]);
  const versleutelaar = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const geheim = Buffer.concat([versleutelaar.update(klaar), versleutelaar.final()]);
  const tag = versleutelaar.getAuthTag();

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(RS, 0);
  const kop = Buffer.concat([zout, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([kop, geheim, tag]);
}

// Alleen voor de test: hetzelfde bericht weer openmaken met de ontvangersleutel.
function ontsleutel(pakket, uaSleutels, auth) {
  const zout = pakket.subarray(0, 16);
  const rs = pakket.readUInt32BE(16);
  const idlen = pakket[20];
  const asPublic = pakket.subarray(21, 21 + idlen);
  const geheim = pakket.subarray(21 + idlen, pakket.length - 16);
  const tag = pakket.subarray(pakket.length - 16);
  if (rs !== RS) throw new Error('onverwachte recordgrootte');

  const gedeeld = uaSleutels.computeSecret(asPublic);
  const uaPublic = uaSleutels.getPublicKey();
  const authSecret = vanB64u(auth);

  const prkSleutel = hkdfExtract(authSecret, gedeeld);
  const ikm = hkdfExpand(prkSleutel, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const prk = hkdfExtract(zout, ikm);
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0'), 12);

  const ontsleutelaar = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  ontsleutelaar.setAuthTag(tag);
  const klaar = Buffer.concat([ontsleutelaar.update(geheim), ontsleutelaar.final()]);
  return klaar.subarray(0, klaar.length - 1).toString('utf8');
}

// ---- VAPID-token -------------------------------------------------------------

function maakToken(ctx, doel) {
  let aud;
  try { aud = new URL(doel).origin; } catch { aud = doel; }
  const kop = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const lichaam = b64u(JSON.stringify({
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: ONDERWERP
  }));
  const teken = `${kop}.${lichaam}`;
  const handtekening = crypto.sign('sha256', Buffer.from(teken), {
    key: priveSleutel(ctx),
    dsaEncoding: 'ieee-p1363'
  });
  return `${teken}.${b64u(handtekening)}`;
}

// ---- abonnementen ------------------------------------------------------------

function abonneer(ctx, abonnement, gebruikersId = null) {
  const eindpunt = String((abonnement && abonnement.endpoint) || '').slice(0, 1000);
  const sleutels = (abonnement && abonnement.keys) || {};
  if (!eindpunt || !sleutels.p256dh || !sleutels.auth) {
    throw new Error('onvolledig pushabonnement');
  }
  ctx.db.prepare(
    `INSERT INTO push_abonnementen (eindpunt, p256dh, auth, gebruikers_id, wanneer)
     VALUES (?,?,?,?,?)
     ON CONFLICT(eindpunt) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
       gebruikers_id = excluded.gebruikers_id`
  ).run(eindpunt, String(sleutels.p256dh).slice(0, 200), String(sleutels.auth).slice(0, 100),
    gebruikersId, new Date().toISOString());
  return { ok: true };
}

function verwijder(ctx, eindpunt) {
  ctx.db.prepare('DELETE FROM push_abonnementen WHERE eindpunt = ?').run(String(eindpunt || ''));
  return { ok: true };
}

function aantal(ctx) {
  return ctx.db.prepare('SELECT COUNT(*) AS n FROM push_abonnementen').get().n;
}

async function stuur(ctx, abonnement, bericht) {
  const lichaam = versleutel(JSON.stringify(bericht), abonnement.p256dh, abonnement.auth);
  const token = maakToken(ctx, abonnement.eindpunt);
  const r = await fetch(abonnement.eindpunt, {
    method: 'POST',
    headers: {
      ttl: String(TTL),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      authorization: `vapid t=${token}, k=${instelling(ctx.db, 'vapid_publiek')}`
    },
    body: lichaam,
    signal: AbortSignal.timeout(15000)
  });
  if (r.status === 404 || r.status === 410) {
    verwijder(ctx, abonnement.eindpunt);
    return { ok: false, opgeruimd: true, status: r.status };
  }
  if (!r.ok) {
    const tekst = await r.text().catch(() => '');
    throw new Error(`pushdienst antwoordde ${r.status} ${tekst.slice(0, 120)}`);
  }
  return { ok: true, status: r.status };
}

async function stuurAlles(ctx, bericht) {
  const abonnementen = ctx.db.prepare('SELECT * FROM push_abonnementen').all();
  let verzonden = 0;
  const fouten = [];
  for (const a of abonnementen) {
    try {
      const r = await stuur(ctx, a, bericht);
      if (r.ok) verzonden++;
    } catch (e) {
      if (fouten.length < 5) fouten.push(e.message);
    }
  }
  return { geprobeerd: abonnementen.length, verzonden, fouten };
}

module.exports = {
  zorgVoorSleutels, maakToken, versleutel, ontsleutel,
  abonneer, verwijder, aantal, stuur, stuurAlles, TTL
};
