'use strict';
// Dagelijkse back-up van wat de gebruiker zelf heeft gemaakt: favorieten, notities en
// bewaarde zoekopdrachten. De woningvoorraad zelf zit er niet in (die komt van de bron terug)
// en geheimen worden eruit gefilterd.

const fs = require('node:fs');
const path = require('node:path');
const { zetInstelling, alleInstellingen } = require('./db');

const GEHEIM = /(wachtwoord|hash|webhook|token|secret|sleutel|key)/i;

function mapVan(ctx) {
  return ctx.inst('backup_map') || path.join(__dirname, '..', 'backup');
}

function lijst(ctx) {
  const map = mapVan(ctx);
  try {
    return fs.readdirSync(map).filter((n) => n.endsWith('.json')).sort().reverse().slice(0, 20)
      .map((n) => ({ naam: n, grootte: fs.statSync(path.join(map, n)).size }));
  } catch {
    return [];
  }
}

function inhoud(ctx) {
  const db = ctx.db;
  const instellingen = {};
  for (const [sleutel, waarde] of Object.entries(alleInstellingen(db))) {
    if (GEHEIM.test(sleutel)) continue;
    instellingen[sleutel] = waarde;
  }
  return {
    soort: 'woningradar-backup',
    versie: 1,
    gemaakt: new Date().toISOString(),
    favorieten: db.prepare(
      'SELECT w.id, w.url, w.straat, w.huisnr, w.postcode, w.plaats, w.prijs, f.notitie, f.wanneer ' +
      'FROM favorieten f JOIN woningen w ON w.id = f.woning_id'
    ).all(),
    filters: db.prepare('SELECT naam, json, notificeren, wanneer FROM filters').all(),
    instellingen
  };
}

function maakBackup(ctx, map = null) {
  const doel = map || mapVan(ctx);
  fs.mkdirSync(doel, { recursive: true });
  const naam = `woningradar-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const bestand = path.join(doel, naam);
  const data = inhoud(ctx);
  fs.writeFileSync(bestand, JSON.stringify(data, null, 2));
  bewaarLaatste(ctx, doel, bestand);
  return { ok: true, bestand, grootte: fs.statSync(bestand).size, favorieten: data.favorieten.length, filters: data.filters.length };
}

function bewaarLaatste(ctx, doel, bestand) {
  const dagen = Number(ctx.inst('backup_bewaren')) || 10;
  try {
    const oud = fs.readdirSync(doel).filter((n) => n.startsWith('woningradar-') && n.endsWith('.json')).sort().reverse();
    for (const n of oud.slice(Math.max(1, dagen))) fs.unlinkSync(path.join(doel, n));
  } catch { /* opruimen mag mislukken */ }
  zetInstelling(ctx.db, 'backup_laatste', new Date().toISOString());
  zetInstelling(ctx.db, 'backup_laatste_bestand', bestand);
}

// Hangt aan de klok van de app: één back-up per dag, niet vaker.
function dagelijkseBackup(ctx) {
  const laatste = ctx.inst('backup_laatste');
  if (laatste && Date.now() - new Date(laatste).getTime() < 20 * 3600000) return null;
  return maakBackup(ctx);
}

module.exports = { maakBackup, dagelijkseBackup, mapVan, lijst, inhoud };
