'use strict';
// Buurtgegevens per postcodegebied uit OpenStreetMap (Overpass). Wordt per pc4 bewaard,
// dus elke buurt wordt één keer opgezocht en daarna uit de eigen database gelezen.

const UA = 'WoningRadar/1.0 (zelfgehoste woningradar)';
// Overpass is een gratis publieke dienst die regelmatig vol zit ("all query workers are busy").
// Daarom meerdere servers, met oplopende wachttijd ertussen, en per pc4 maar één keer ophalen.
const ENDPOINTS = (process.env.OVERPASS || [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
].join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const STRAAL = 2000;                  // meter
const STRAAL_GEBIED = 1500;           // voor vlakken (park, water): kleiner, scheelt veel data
const BEWAAR_DAGEN = 120;

// Wat we opzoeken en hoe we het in de app noemen.
// `punt` = losse plek (knooppunt); `vlak` = gebied dat als lijnstuk in de kaart staat.
const SOORTEN = [
  { sleutel: 'supermarkt', label: 'supermarkt', filter: '["shop"="supermarket"]', punt: true },
  { sleutel: 'school', label: 'basisschool', filter: '["amenity"="school"]', punt: true },
  { sleutel: 'kinderopvang', label: 'kinderopvang', filter: '["amenity"="kindergarten"]', punt: true },
  { sleutel: 'huisarts', label: 'huisarts', filter: '["amenity"="doctors"]', punt: true },
  { sleutel: 'apotheek', label: 'apotheek', filter: '["amenity"="pharmacy"]', punt: true },
  { sleutel: 'station', label: 'treinstation', filter: '["railway"="station"]', punt: true },
  { sleutel: 'bushalte', label: 'bushalte', filter: '["highway"="bus_stop"]', punt: true },
  { sleutel: 'speeltuin', label: 'speeltuin', filter: '["leisure"="playground"]', punt: true },
  { sleutel: 'eetgelegenheid', label: 'eetgelegenheid', filter: '["amenity"="restaurant"]', punt: true },
  { sleutel: 'snelweg', label: 'snelwegoprit', filter: '["highway"="motorway_junction"]', punt: true },
  { sleutel: 'park', label: 'park of groen', filter: '["leisure"="park"]', punt: false },
  { sleutel: 'water', label: 'water', filter: '["natural"="water"]', punt: false }
];

function afstandMeter(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

function bouwQuery(lat, lon) {
  const delen = [];
  for (const s of SOORTEN) {
    if (s.punt) {
      delen.push(`node(around:${STRAAL},${lat},${lon})${s.filter};`);
    } else {
      delen.push(`node(around:${STRAAL_GEBIED},${lat},${lon})${s.filter};`);
      delen.push(`way(around:${STRAAL_GEBIED},${lat},${lon})${s.filter};`);
    }
  }
  return `[out:json][timeout:60];(${delen.join('')});out center tags 400;`;
}

const wacht = (ms) => new Promise((k) => setTimeout(k, ms));

// Probeert elke server met oplopende wachttijd. Overbelaste servers antwoorden met 502 en
// de tekst "all query workers are busy"; dan is het zinloos om direct opnieuw te proberen.
async function haalOverpass(lat, lon, { timeoutMs = 70000, pogingen = 2 } = {}) {
  const lichaam = 'data=' + encodeURIComponent(bouwQuery(lat, lon));
  const fouten = [];
  for (let ronde = 0; ronde < pogingen; ronde++) {
    for (const endpoint of ENDPOINTS) {
      try {
        const r = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA },
          body: lichaam,
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!r.ok) {
          fouten.push(`${endpoint.split('/')[2]}: http ${r.status}`);
          continue;
        }
        const tekst = await r.text();
        if (!tekst.trim().startsWith('{')) {
          fouten.push(`${endpoint.split('/')[2]}: geen json`);
          continue;
        }
        return JSON.parse(tekst);
      } catch (e) {
        fouten.push(`${endpoint.split('/')[2]}: ${e.message}`);
      }
    }
    if (ronde + 1 < pogingen) await wacht(4000 * (ronde + 1));
  }
  throw new Error(`buurtgegevens niet opgehaald (${fouten.slice(0, 3).join('; ')})`);
}

// Welke soort hoort bij deze OSM-tags?
function soortVan(tags = {}) {
  for (const s of SOORTEN) {
    if (s.sleutel === 'supermarkt' && tags.shop === 'supermarket') return s.sleutel;
    if (s.sleutel === 'school' && tags.amenity === 'school') return s.sleutel;
    if (s.sleutel === 'kinderopvang' && tags.amenity === 'kindergarten') return s.sleutel;
    if (s.sleutel === 'huisarts' && tags.amenity === 'doctors') return s.sleutel;
    if (s.sleutel === 'apotheek' && tags.amenity === 'pharmacy') return s.sleutel;
    if (s.sleutel === 'station' && tags.railway === 'station') return s.sleutel;
    if (s.sleutel === 'bushalte' && tags.highway === 'bus_stop') return s.sleutel;
    if (s.sleutel === 'park' && tags.leisure === 'park') return s.sleutel;
    if (s.sleutel === 'speeltuin' && tags.leisure === 'playground') return s.sleutel;
    if (s.sleutel === 'sport' && tags.leisure === 'pitch') return s.sleutel;
    if (s.sleutel === 'water' && tags.natural === 'water') return s.sleutel;
    if (s.sleutel === 'eetgelegenheid' && tags.amenity === 'restaurant') return s.sleutel;
    if (s.sleutel === 'snelweg' && tags.highway === 'motorway_junction') return s.sleutel;
  }
  return null;
}

// Zet de Overpass-uitkomst om in iets wat de app kan tonen.
function verwerk(json, lat, lon) {
  const perSoort = {};
  for (const element of (json && json.elements) || []) {
    const soort = soortVan(element.tags || {});
    if (!soort) continue;
    const eLat = element.lat !== undefined ? element.lat : element.center && element.center.lat;
    const eLon = element.lon !== undefined ? element.lon : element.center && element.center.lon;
    if (eLat === undefined || eLon === undefined) continue;
    const afstand = afstandMeter(lat, lon, eLat, eLon);
    if (!perSoort[soort]) perSoort[soort] = { aantal: 0, dichtstbij: null, naam: null };
    const bak = perSoort[soort];
    bak.aantal++;
    if (bak.dichtstbij === null || afstand < bak.dichtstbij) {
      bak.dichtstbij = afstand;
      bak.naam = (element.tags || {}).name || null;
    }
  }
  const uit = [];
  for (const s of SOORTEN) {
    const bak = perSoort[s.sleutel];
    uit.push({
      sleutel: s.sleutel,
      label: s.label,
      aantal: bak ? bak.aantal : 0,
      dichtstbij_m: bak ? bak.dichtstbij : null,
      naam: bak ? bak.naam : null
    });
  }
  return { straal_m: STRAAL, onderdelen: uit };
}

// ---- cache ------------------------------------------------------------------

function uitCache(ctx, pc4) {
  const rij = ctx.db.prepare('SELECT json, wanneer FROM buurt_cache WHERE pc4 = ?').get(String(pc4));
  if (!rij) return null;
  const oud = Date.now() - new Date(rij.wanneer).getTime();
  if (oud > BEWAAR_DAGEN * 86400000) return null;
  try { return JSON.parse(rij.json); } catch { return null; }
}

function inCache(ctx, pc4, gegevens) {
  ctx.db.prepare(
    'INSERT INTO buurt_cache (pc4, json, wanneer) VALUES (?,?,?) ' +
    'ON CONFLICT(pc4) DO UPDATE SET json = excluded.json, wanneer = excluded.wanneer'
  ).run(String(pc4), JSON.stringify(gegevens), new Date().toISOString());
}

// Haalt de buurt op (uit de cache als het recent genoeg is).
async function voorWoning(ctx, woning, { forceer = false, timeoutMs = 70000 } = {}) {
  if (!woning || !Number.isFinite(woning.lat) || !Number.isFinite(woning.lon)) return null;
  const pc4 = woning.pc4 || String(woning.postcode || '').slice(0, 4);
  if (!forceer) {
    const uit = uitCache(ctx, pc4);
    if (uit) return { ...uit, uit_cache: true };
  }
  const json = await haalOverpass(woning.lat, woning.lon, { timeoutMs });
  const gegevens = verwerk(json, woning.lat, woning.lon);
  if (pc4) inCache(ctx, pc4, gegevens);
  return { ...gegevens, uit_cache: false };
}

module.exports = { SOORTEN, STRAAL, afstandMeter, bouwQuery, soortVan, verwerk, voorWoning, uitCache, inCache };
