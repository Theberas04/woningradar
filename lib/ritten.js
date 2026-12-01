'use strict';
// Rijtijden vanaf het Mediapark in Hilversum.
//  - de meegeleverde postcodetabel geeft per pc4 een rijtijd (snel, altijd beschikbaar);
//  - nieuwe woningen worden nauwkeurig nagerekend met de OSRM-table-service (per adres).

const fs = require('node:fs');

const MEDIAPARK = { lat: 52.2388011, lon: 5.1702872, naam: 'Mediapark Hilversum' };
const OSRM = 'https://router.project-osrm.org';

function laadTabel(pad) {
  const ruw = JSON.parse(fs.readFileSync(pad, 'utf8'));
  const uit = {};
  for (const [, v] of Object.entries(ruw)) {
    const pc4 = v.pc4;
    if (!pc4) continue;
    if (!uit[pc4] || v.min < uit[pc4].min) uit[pc4] = v;
  }
  return uit;
}

function secondenVoorPostcode(tabel, postcode) {
  const pc4 = String(postcode || '').slice(0, 4);
  const rij = tabel[pc4];
  return rij ? rij.min * 60 : null;
}

// Rekent de rijtijd per adres na via OSRM. `panden` is een lijst met {lat, lon}.
// Geeft een lijst seconden terug (null als het niet lukte). Max 90 bestemmingen per verzoek.
async function rijtijdenVoorAdressen(panden, { maxVerzoeken = 6, timeoutMs = 20000 } = {}) {
  const uit = new Array(panden.length).fill(null);
  let verzoeken = 0;
  for (let start = 0; start < panden.length && verzoeken < maxVerzoeken; start += 90) {
    const deel = panden.slice(start, start + 90);
    const punten = [`${MEDIAPARK.lon},${MEDIAPARK.lat}`,
      ...deel.map((p) => `${p.lon},${p.lat}`)];
    const url = `${OSRM}/table/v1/driving/${punten.join(';')}?sources=0&annotations=duration`;
    verzoeken++;
    for (let poging = 0; poging < 3; poging++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) throw new Error(`http ${r.status}`);
        const d = await r.json();
        if (d.code !== 'Ok') throw new Error(d.code);
        const duur = d.durations && d.durations[0];
        // duur[0] is de bron zelf -> overslaan
        if (!duur || duur.length !== punten.length) throw new Error('onverwachte lengte');
        for (let i = 0; i < deel.length; i++) {
          const s = duur[i + 1];
          uit[start + i] = Number.isFinite(s) ? Math.round(s) : null;
        }
        break;
      } catch {
        await new Promise((s) => setTimeout(s, 1500 * (poging + 1)));
      }
    }
  }
  return uit;
}

module.exports = { MEDIAPARK, OSRM, laadTabel, secondenVoorPostcode, rijtijdenVoorAdressen };
