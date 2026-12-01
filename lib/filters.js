'use strict';
// Filters: één definitie, gebruikt door de lijst, de kaart, de CSV-export en de meldingen.

const SORTEER = {
  prijs: 'prijs ASC, rijtijd ASC',
  prijs_per_m2: 'CASE WHEN m2 > 0 THEN CAST(prijs AS REAL)/m2 ELSE 999999 END ASC',
  m2: 'm2 DESC, prijs ASC',
  m2_klein: 'm2 ASC, prijs ASC',
  rijtijd: 'rijtijd ASC, prijs ASC',
  nieuwste: 'eerst_gezien DESC, prijs ASC',
  bouwjaar: 'bouwjaar DESC, prijs ASC',
  prijs_hoog: 'prijs DESC'
};

const STANDAARD = {
  // Onder de vijf ton zit in dit gebied veel aanbod dat geen woning is: parkeerplaatsen van
  // € 22.500, bedrijfsruimte, losse kavels. Vandaar een ondergrens; aan te passen in de app.
  prijs_min: 50000,
  prijs_max: 300000,
  m2_min: null,
  m2_max: null,
  perceel_min: null,
  kamers_min: null,
  bouwjaar_min: null,
  energie: [],
  type: [],
  rijtijd_max: 45,
  plaatsen_wel: [],
  plaatsen_niet: [],
  pc4_wel: [],
  pc4_niet: [],
  richting: 'zuid',          // zuid = de Limburg-kant; noord = richting Groningen; alles = beide
  toon_park: false,
  toon_weg: false,
  alleen_met_foto: false,
  alleen_met_prijsdaling: false,
  gebied_id: null,           // zelfgetekend zoekgebied (veelhoek)
  maandlasten_max: null,     // in euro's per maand; rekent om naar een vraagprijs
  bron: 'alles',             // alles | huispedia | marktplaats
  alleen_nieuw_dagen: 0,
  q: '',
  sortering: 'prijs',
  limiet: 60,
  offset: 0
};

function getal(v, min, max) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (min !== undefined && n < min) return min;
  if (max !== undefined && n > max) return max;
  return n;
}

// Ontbrekend of onzin -> de standaardwaarde; buiten bereik -> tegen de grens aan.
function neem(ruw, naam, { min, max, standaard = null } = {}) {
  const v = ruw[naam];
  if (v === undefined || v === null || v === '') return standaard;
  const n = Number(v);
  if (!Number.isFinite(n)) return standaard;
  if (min !== undefined && n < min) return min;
  if (max !== undefined && n > max) return max;
  return n;
}

function lijstje(v, max = 200) {
  if (v === null || v === undefined || v === '') return [];
  const rij = Array.isArray(v) ? v : String(v).split(',');
  return rij.map((s) => String(s).trim()).filter(Boolean).slice(0, max);
}

function jaNee(v) {
  return v === true || v === 'true' || v === 1 || v === '1' || v === 'aan';
}

// Maakt van willekeurige invoer (UI, opgeslagen preset, API) één geldig filter.
function normaliseer(ruw) {
  const r = ruw && typeof ruw === 'object' ? ruw : {};
  const uit = { ...STANDAARD };
  uit.prijs_min = neem(r, 'prijs_min', { min: 0, standaard: STANDAARD.prijs_min });
  uit.prijs_max = neem(r, 'prijs_max', { min: 0, standaard: STANDAARD.prijs_max });
  uit.m2_min = neem(r, 'm2_min', { min: 0 });
  uit.m2_max = neem(r, 'm2_max', { min: 0 });
  uit.perceel_min = neem(r, 'perceel_min', { min: 0 });
  uit.kamers_min = neem(r, 'kamers_min', { min: 0, max: 30 });
  uit.bouwjaar_min = neem(r, 'bouwjaar_min', { min: 1200, max: 2100 });
  uit.rijtijd_max = neem(r, 'rijtijd_max', { min: 0, max: 120, standaard: STANDAARD.rijtijd_max });
  uit.alleen_nieuw_dagen = neem(r, 'alleen_nieuw_dagen', { min: 0, max: 365, standaard: 0 });
  const limiet = Number(r.limiet);
  uit.limiet = Number.isFinite(limiet) && limiet >= 1 ? Math.min(limiet, 500) : STANDAARD.limiet;
  uit.offset = Math.max(0, Number(r.offset) || 0);
  uit.energie = lijstje(r.energie, 20).map((s) => s.toUpperCase());
  uit.type = lijstje(r.type, 20).map((s) => s.toLowerCase());
  uit.plaatsen_wel = lijstje(r.plaatsen_wel);
  uit.plaatsen_niet = lijstje(r.plaatsen_niet);
  uit.pc4_wel = lijstje(r.pc4_wel).map((s) => s.replace(/\D/g, '').slice(0, 4)).filter((s) => s.length === 4);
  uit.pc4_niet = lijstje(r.pc4_niet).map((s) => s.replace(/\D/g, '').slice(0, 4)).filter((s) => s.length === 4);
  uit.richting = ['zuid', 'noord', 'alles'].includes(r.richting) ? r.richting : 'zuid';
  uit.toon_park = jaNee(r.toon_park);
  uit.toon_weg = jaNee(r.toon_weg);
  uit.alleen_met_foto = jaNee(r.alleen_met_foto);
  uit.alleen_met_prijsdaling = jaNee(r.alleen_met_prijsdaling);
  const gebied = neem(r, 'gebied_id', { min: 1 });
  uit.gebied_id = gebied === null ? null : Math.round(gebied);
  uit.maandlasten_max = neem(r, 'maandlasten_max', { min: 0 });
  uit.bron = ['alles', 'huispedia', 'marktplaats'].includes(r.bron) ? r.bron : 'alles';
  uit.q = typeof r.q === 'string' ? r.q.trim().slice(0, 80) : '';
  uit.sortering = SORTEER[r.sortering] ? r.sortering : 'prijs';
  return uit;
}

// Bouwt de WHERE voor de woningentabel. `mediaparkLat` begrenst de richting.
function bouwWhere(f, mediaparkLat) {
  const w = [];
  const p = [];
  const q = (sql, ...params) => { w.push(sql); p.push(...params); };

  if (f.prijs_min !== null) q('prijs >= ?', f.prijs_min);
  if (f.prijs_max !== null) q('prijs <= ?', f.prijs_max);
  if (f.m2_min !== null) q('m2 >= ?', f.m2_min);
  if (f.m2_max !== null) q('m2 <= ?', f.m2_max);
  if (f.perceel_min !== null) q('perceel >= ?', f.perceel_min);
  if (f.kamers_min !== null) q('kamers >= ?', f.kamers_min);
  if (f.bouwjaar_min !== null) q('bouwjaar >= ?', f.bouwjaar_min);
  if (f.rijtijd_max !== null && f.rijtijd_max > 0) q('rijtijd <= ?', f.rijtijd_max * 60);

  if (f.energie.length) q(`energie IN (${f.energie.map(() => '?').join(',')})`, ...f.energie);
  if (f.type.length) q(`lower(object_type) IN (${f.type.map(() => '?').join(',')})`, ...f.type);
  if (f.plaatsen_wel.length) {
    q(`(${f.plaatsen_wel.map(() => 'lower(plaats) LIKE ?').join(' OR ')})`,
      ...f.plaatsen_wel.map((s) => `%${s.toLowerCase()}%`));
  }
  for (const s of f.plaatsen_niet) q('lower(plaats) NOT LIKE ?', `%${s.toLowerCase()}%`);
  if (f.pc4_wel.length) q(`pc4 IN (${f.pc4_wel.map(() => '?').join(',')})`, ...f.pc4_wel);
  if (f.pc4_niet.length) q(`pc4 NOT IN (${f.pc4_niet.map(() => '?').join(',')})`, ...f.pc4_niet);

  if (f.richting === 'zuid') q('lat <= ?', mediaparkLat);
  if (f.richting === 'noord') q('lat >= ?', mediaparkLat);

  if (!f.toon_park) q('park = 0');
  if (!f.toon_weg) q('weg = 0');
  if (f.alleen_met_foto) q('foto_ok = 1');
  if (f.bron !== 'alles') q('bron = ?', f.bron);
  if (f.alleen_met_prijsdaling) q('prijs_eerder IS NOT NULL AND prijs < prijs_eerder');
  if (f.alleen_nieuw_dagen > 0) {
    q('eerst_gezien >= ?', new Date(Date.now() - f.alleen_nieuw_dagen * 86400000).toISOString());
  }
  if (f.q) {
    q('(lower(straat) LIKE ? OR lower(plaats) LIKE ? OR lower(postcode) LIKE ? OR lower(makelaar) LIKE ?)',
      ...Array(4).fill(`%${f.q.toLowerCase()}%`));
  }
  return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', params: p };
}

// Zelfgetekend zoekgebied: dat kan SQL niet, dus filteren we de opgehaalde rijen na.
function pasGebiedToe(rijen, gebied, inVeelhoek) {
  if (!gebied || !gebied.punten || gebied.punten.length < 3) return rijen;
  return rijen.filter((w) => inVeelhoek(w.lat, w.lon, gebied.punten));
}

module.exports = { STANDAARD, SORTEER, normaliseer, bouwWhere, pasGebiedToe, getal, lijstje, jaNee };
