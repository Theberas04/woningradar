'use strict';
// Meldingen: wat de app zelf opmerkt (prijsdalingen, nieuwe woningen) opslaan en doorsturen.
// De bellijst in de app komt uit de tabel `meldingen`; doorsturen gaat via Slack, mail en web-push.

const notify = require('./notify');

const SOORTEN = ['prijsdaling', 'nieuw', 'systeem'];

function euro(n) {
  return n === null || n === undefined ? '?' : '€ ' + Number(n).toLocaleString('nl-NL');
}

function voegToe(db, { soort, woningId = null, tekst, bedrag = null }) {
  if (!SOORTEN.includes(soort)) throw new Error(`onbekende meldingsoort: ${soort}`);
  const r = db.prepare(
    'INSERT INTO meldingen (soort, woning_id, tekst, bedrag, wanneer, gelezen) VALUES (?,?,?,?,?,0)'
  ).run(soort, woningId, String(tekst || '').slice(0, 500), bedrag, new Date().toISOString());
  db.prepare('DELETE FROM meldingen WHERE id NOT IN (SELECT id FROM meldingen ORDER BY id DESC LIMIT 1000)').run();
  return Number(r.lastInsertRowid);
}

function lijst(db, { limiet = 50, alleenOngelezen = false } = {}) {
  const waar = alleenOngelezen ? 'WHERE m.gelezen = 0' : '';
  const rijen = db.prepare(
    `SELECT m.*, w.straat, w.huisnr, w.plaats, w.url AS woning_url, w.foto_lokaal
       FROM meldingen m LEFT JOIN woningen w ON w.id = m.woning_id
       ${waar} ORDER BY m.id DESC LIMIT ?`
  ).all(Math.max(1, Math.min(500, limiet)));
  const ongelezen = db.prepare('SELECT COUNT(*) AS n FROM meldingen WHERE gelezen = 0').get().n;
  return { rijen, ongelezen };
}

function markeerGelezen(db, id) {
  if (id) db.prepare('UPDATE meldingen SET gelezen = 1 WHERE id = ?').run(Number(id));
  else db.prepare('UPDATE meldingen SET gelezen = 1').run();
  return { ok: true };
}

// Prijsdaling doorgeven aan de kanalen die aanstaan. Faalt nooit hard: een mislukte
// melding mag de ronde niet laten stranden.
async function stuurDoor(ctx, melding) {
  const db = ctx.db;
  const uit = { slack: false, mail: false, push: false, fouten: [] };
  const tekst = melding.tekst;

  const webhook = ctx.inst('slack_webhook');
  if (webhook) {
    try { await notify.stuurSlack(webhook, tekst); uit.slack = true; }
    catch (e) { uit.fouten.push(`Slack: ${e.message}`); }
  }

  if (ctx.inst('smtp_host') && ctx.inst('mail_naar')) {
    try {
      await notify.stuurMail({
        host: ctx.inst('smtp_host'),
        poort: Number(ctx.inst('smtp_poort')) || 587,
        gebruiker: ctx.inst('smtp_gebruiker'),
        wachtwoord: ctx.inst('smtp_wachtwoord'),
        naar: ctx.inst('mail_naar')
      }, 'WoningRadar · prijsdaling', tekst);
      uit.mail = true;
    } catch (e) { uit.fouten.push(`Mail: ${e.message}`); }
  }

  try {
    const push = require('./push');
    const r = await push.stuurAlles(ctx, {
      titel: 'Prijsdaling in je zoekgebied',
      lichaam: tekst.split('\n')[0].slice(0, 180),
      url: melding.woning_url || '/'
    });
    uit.push = r.verzonden > 0;
    if (r.fouten && r.fouten.length) uit.fouten.push(...r.fouten.slice(0, 3));
  } catch (e) {
    uit.fouten.push(`Push: ${e.message}`);
  }

  if (uit.fouten.length) db.prepare('UPDATE meldingen SET tekst = tekst WHERE id = ?').run(melding.id);
  if (uit.fouten.length) {
    require('./db').zetInstelling(db, 'laatste_melding_fout', uit.fouten.join(' | ').slice(0, 300));
  }
  return uit;
}

// Prijsverandering afhandelen tijdens een ronde.
async function prijsWijziging(ctx, { woning, oud, nieuw }) {
  const db = ctx.db;
  const adres = `${woning.straat || ''} ${woning.huisnr || ''}`.trim();
  const verschil = Number(oud) - Number(nieuw);
  const tekst = `${adres}, ${woning.plaats || ''}: ${euro(oud)} → ${euro(nieuw)} ` +
    `(${verschil > 0 ? '−' : '+'}${euro(Math.abs(verschil))})\n${woning.url || ''}`;
  const id = voegToe(db, { soort: 'prijsdaling', woningId: woning.id, tekst, bedrag: nieuw });

  const drempel = Number(ctx.inst('prijsdaling_drempel'));
  const grens = Number.isFinite(drempel) && drempel > 0 ? drempel : 0;
  const genoegGedaald = verschil >= grens;
  if (ctx.inst('melden_prijsdaling') === '1' && genoegGedaald) {
    await stuurDoor(ctx, { id, tekst, woning_url: woning.url });
  }
  return id;
}

module.exports = { voegToe, lijst, markeerGelezen, stuurDoor, prijsWijziging, euro };
