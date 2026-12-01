'use strict';
// Tweede bron: Marktplaats ("huizen te koop", rubriek 2142).
//
// Huispedia is de hoofdbron — vollediger en met nette adresvelden. Marktplaats dient als
// aanvulling en als achtervang wanneer Huispedia geblokkeerd raakt. De advertenties daar zijn
// kaler (oppervlakte vaak onbekend, titel is de beschrijving), dus we nemen alleen over wat
// een echt adres met postcode heeft én een prijs.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const BASIS = 'https://www.marktplaats.nl';
const ZOEK = `${BASIS}/lrp/api/search?l1CategoryId=1032&l2CategoryIds%5B%5D=2142&limit=100&viewOptions=list-view&offset=`;

const POSTCODE = /\b(\d{4})\s?([A-Z]{2})\b/;

function attributen(lijst = []) {
  const uit = {};
  for (const a of lijst) if (a && a.key) uit[a.key] = a.value;
  return uit;
}

function getal(waarde) {
  const m = /(\d+)/.exec(String(waarde || ''));
  return m ? Number(m[1]) : null;
}

// Titel als "Appartement te Koop : Larenseweg 36-D 1221 CN Hilversum" of
// "Vrijstaand Huis te koop in Bunschoten Spakenburg".
const RUIS = /^(te|koop|gekocht|vrijstaand|appartement|huis|woning|hoekwoning|tussenwoning|nieuwbouw|stadsvilla|bungalow|chalet|tiny|in|bij|voor|van|met|en|mooie|mooi|fijne|fijn|ruime|ruim|slechts|nog|vandaag|uw|de|het|een|zeer|prachtige|prachtig|unieke|zeldzame|tot|op|bied|bieden)$/i;
const VOORVOEGSEL = /^(van|de|den|der|het|ten|ter|aan|op|bij|in|'t)$/i;

function leesAdres(titel, stad) {
  let t = String(titel || '').replace(/\s+/g, ' ').trim();
  const leeg = { straat: null, huisnr: null, postcode: null, plaats: stad || null };
  if (!t) return leeg;

  // Alles vóór de laatste dubbele punt is meestal het soort aanbod ("Appartement te Koop :").
  const delen = t.split(':');
  if (delen.length > 1 && delen.slice(0, -1).join(':').length < 60) t = delen[delen.length - 1].trim();

  let postcode = null;
  let plaats = stad || null;
  const pc = POSTCODE.exec(t.toUpperCase());
  if (pc) {
    postcode = `${pc[1]}${pc[2]}`;
    const na = t.slice(pc.index + pc[0].length).trim().replace(/^[,\s-]+/, '');
    // Alleen een nette plaatsnaam overnemen; titels bevatten soms rommel achter de postcode.
    const nettePlaats = (na.match(/^[A-Za-zÀ-ÿ'’\- ]+/) || [''])[0].trim();
    if (nettePlaats && nettePlaats.length <= 40) plaats = nettePlaats;
    t = t.slice(0, pc.index).trim();
  }

  let stukken = t.split(/\s+/).filter(Boolean);
  while (stukken.length && RUIS.test(stukken[0])) stukken.shift();
  if (plaats && stukken.length > 1 && stukken[stukken.length - 1].toLowerCase() === String(plaats).toLowerCase()) {
    stukken.pop();
  }
  // Alleen iets met een huisnummer is een adres; anders laten we het leeg.
  if (stukken.length >= 2 && /^\d{1,4}([\s-]?[A-Za-z0-9]{1,5})?$/.test(stukken[stukken.length - 1])) {
    const huisnr = stukken.pop();
    let straat = stukken.pop() || null;
    while (stukken.length && VOORVOEGSEL.test(stukken[stukken.length - 1])) {
      straat = `${stukken.pop()} ${straat}`;
    }
    if (straat && straat.length >= 2) return { straat, huisnr, postcode, plaats };
  }
  return { straat: null, huisnr: null, postcode, plaats };
}

function normaliseer(listing) {
  const id = `mp-${String(listing.itemId || '').replace(/[^0-9]/g, '')}`;
  if (!listing.itemId) return null;
  const prijsInfo = listing.priceInfo || {};
  const prijs = Number.isFinite(prijsInfo.priceCents) && prijsInfo.priceCents > 0
    ? Math.round(prijsInfo.priceCents / 100) : null;
  if (!prijs) return null;
  if (prijsInfo.priceType && !['FIXED', 'MIN_BID', 'FAST_BID'].includes(prijsInfo.priceType)) return null;

  const at = attributen(listing.attributes);
  const plek = listing.location || {};
  const adres = leesAdres(listing.title, plek.cityName);
  if (!adres.postcode && !(plek.latitude && plek.longitude)) return null;

  const pc = adres.postcode || null;
  return {
    id,
    bron: 'marktplaats',
    url: `${BASIS}${listing.vipUrl || ''}`,
    straat: adres.straat,
    huisnr: adres.huisnr,
    postcode: pc,
    pc4: pc ? pc.slice(0, 4) : null,
    plaats: adres.plaats || null,
    lat: Number(plek.latitude) || null,
    lon: Number(plek.longitude) || null,
    prijs,
    prijs_label: prijsInfo.priceType === 'FIXED' ? null : 'vanaf',
    market_label: null,
    ml_prijs: null,
    m2: getal(at.livingArea),
    perceel: getal(at.plotArea),
    kamers: getal(at.numberOfRooms),
    bouwjaar: getal(at.constructionYear),
    energie: at.energyLabel || null,
    object_type: null,
    status: 'TE KOOP',
    makelaar: at.salesBroker || null,
    office_id: null,
    img: null,
    fotos: Array.isArray(listing.imageUrls) ? listing.imageUrls.length : null,
    updated_at: null,
    titel: listing.title || null,
    eerste_beeld: Array.isArray(listing.imageUrls) && listing.imageUrls[0]
      ? (listing.imageUrls[0].startsWith('//') ? `https:${listing.imageUrls[0]}` : listing.imageUrls[0])
      : null
  };
}

async function haalPagina(offset = 0, { timeoutMs = 30000 } = {}) {
  const r = await fetch(ZOEK + offset, {
    headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'nl-NL,nl;q=0.9' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) throw new Error(`Marktplaats antwoordde ${r.status}`);
  const json = await r.json();
  return { listings: json.listings || [], totaal: json.totalResultCount || 0 };
}

// Haalt meerdere pagina's op en houdt alleen advertenties over die we kunnen plaatsen.
async function haalAlles({ maxPaginas = 6, maxAfstandKm = 120, lat = 52.2388011, lon = 5.1702872, stil = true } = {}) {
  const gezien = [];
  const overgeslagen = { zonder_adres: 0, zonder_prijs: 0, te_ver: 0 };
  let totaal = 0;

  for (let pagina = 0; pagina < maxPaginas; pagina++) {
    let antwoord;
    try {
      antwoord = await haalPagina(pagina * 100);
    } catch (e) {
      if (!stil) console.error('[marktplaats]', e.message);
      break;
    }
    totaal = antwoord.totaal;
    if (!antwoord.listings.length) break;

    for (const listing of antwoord.listings) {
      const prijsInfo = listing.priceInfo || {};
      if (!prijsInfo.priceCents) { overgeslagen.zonder_prijs++; continue; }
      const w = normaliseer(listing);
      if (!w) { overgeslagen.zonder_adres++; continue; }
      // Alleen advertenties met een plaatsbaar adres: zonder straat én huisnummer zou de
      // woning tussen de echte adressen een verkeerd beeld geven.
      if (!w.straat || !w.huisnr) { overgeslagen.zonder_adres++; continue; }
      if (w.lat && w.lon) {
        const km = afstand(w.lat, w.lon, lat, lon);
        if (km > maxAfstandKm) { overgeslagen.te_ver++; continue; }
      }
      gezien.push(w);
    }
    if ((pagina + 1) * 100 >= totaal) break;
  }

  return { woningen: gezien, totaal_op_de_site: totaal, overgeslagen };
}

function afstand(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

module.exports = { haalPagina, haalAlles, normaliseer, leesAdres, afstand, ZOEK };
