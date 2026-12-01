'use strict';
// Zelfgetekende zoekgebieden: een veelhoek op de kaart, en of een woning erbinnen valt.
// Punt-in-veelhoek met de stralenmethode; geen afhankelijkheden.

const MAX_PUNTEN = 500;

// Normaliseert [[lat, lon], ...] uit de UI of uit de database.
function schoonPunten(ruw) {
  let lijst = ruw;
  if (typeof lijst === 'string') {
    try { lijst = JSON.parse(lijst); } catch { return []; }
  }
  if (!Array.isArray(lijst)) return [];
  const uit = [];
  for (const p of lijst.slice(0, MAX_PUNTEN)) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const lat = Number(p[0]);
    const lon = Number(p[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    uit.push([Number(lat.toFixed(6)), Number(lon.toFixed(6))]);
  }
  return uit;
}

function grenzen(punten) {
  if (!punten.length) return null;
  let noord = -90, zuid = 90, oost = -180, west = 180;
  for (const [lat, lon] of punten) {
    if (lat > noord) noord = lat;
    if (lat < zuid) zuid = lat;
    if (lon > oost) oost = lon;
    if (lon < west) west = lon;
  }
  return { noord, zuid, oost, west };
}

// Stralenmethode: oneven aantal kruisingen betekent erbinnen.
function inVeelhoek(lat, lon, punten) {
  if (!punten || punten.length < 3) return true;   // geen gebied: alles mag mee
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  let binnen = false;
  for (let i = 0, j = punten.length - 1; i < punten.length; j = i++) {
    const [latI, lonI] = punten[i];
    const [latJ, lonJ] = punten[j];
    const snijdt = (lonI > lon) !== (lonJ > lon);
    if (snijdt) {
      const x = ((latJ - latI) * (lon - lonI)) / (lonJ - lonI) + latI;
      if (lat < x) binnen = !binnen;
    }
  }
  return binnen;
}

function oppervlakteKm2(punten) {
  if (!punten || punten.length < 3) return 0;
  // Vlakke benadering rond het midden van de veelhoek.
  const g = grenzen(punten);
  const midLat = (g.noord + g.zuid) / 2;
  const mPerGraadLat = 111.32;
  const mPerGraadLon = 111.32 * Math.cos((midLat * Math.PI) / 180);
  let som = 0;
  for (let i = 0, j = punten.length - 1; i < punten.length; j = i++) {
    // mPerGraad is in kilometers, dus de uitkomst van de schoenveterformule is al km².
    const x1 = punten[j][1] * mPerGraadLon, y1 = punten[j][0] * mPerGraadLat;
    const x2 = punten[i][1] * mPerGraadLon, y2 = punten[i][0] * mPerGraadLat;
    som += x1 * y2 - x2 * y1;
  }
  return Math.abs(som / 2);
}

module.exports = { schoonPunten, grenzen, inVeelhoek, oppervlakteKm2, MAX_PUNTEN };
