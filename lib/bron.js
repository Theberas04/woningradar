'use strict';
// Oogster voor Huispedia: per postcode (pc4) het volledige koopaanbod.
// De pagina's zijn server-side gerenderd en bevatten één `data-page`-attribuut met JSON.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const BASIS = 'https://www.huispedia.nl';
const BEELD = 'https://d36jewe1e30sna.cloudfront.net/properties';

function ontsnap(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

const { execFile } = require('node:child_process');

// Cloudflare laat de TLS-vingerafdruk van Node's fetch niet door (HTTP 403 "Just a moment..."),
// maar curl wel. Daarom halen we Huispedia-pagina's met curl op, met fetch als terugval.
function metCurl(url, { timeoutMs = 25000 } = {}) {
  return new Promise((klaar, fout) => {
    execFile('curl', [
      '-sSL', '--compressed', '--max-time', String(Math.ceil(timeoutMs / 1000)),
      '-A', UA, '-H', 'accept-language: nl-NL,nl;q=0.9',
      '-H', 'accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      url
    ], { maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }, (e, stdout) => {
      if (e) return fout(e);
      if (!stdout) return fout(new Error('lege respons van curl'));
      klaar(stdout);
    });
  });
}

async function haalMetFetch(url, { timeoutMs = 25000 } = {}) {
  const r = await fetch(url, {
    redirect: 'follow',
    headers: {
      'user-agent': UA,
      'accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'accept-language': 'nl-NL,nl;q=0.9'
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) throw new Error(`http ${r.status}`);
  return await r.text();
}

async function haal(url, opties = {}) {
  let laatste;
  for (let poging = 0; poging < 4; poging++) {
    try {
      const html = await metCurl(url, opties);
      if (html.includes('Just a moment') && html.length < 20000) throw new Error('bot-muur');
      return html;
    } catch (e) {
      laatste = e;
      // curl ontbreekt? dan met fetch proberen
      if (e && (e.code === 'ENOENT' || /curl/.test(String(e.message)))) {
        try {
          return await haalMetFetch(url, opties);
        } catch (e2) {
          laatste = e2;
        }
      }
      await new Promise((s) => setTimeout(s, 1200 * (poging + 1)));
    }
  }
  throw laatste;
}

function parseerPagina(html) {
  const m = /data-page="([^"]+)"/.exec(html);
  if (!m) return null;
  let json;
  try {
    json = JSON.parse(ontsnap(m[1]));
  } catch {
    return null;
  }
  const sd = json && json.props && json.props.searchData;
  if (!sd || !Array.isArray(sd.mapProperties)) return null;
  return sd;
}

function normaliseer(p) {
  const pc = String(p.postcode || '').toUpperCase().replace(/\s/g, '');
  const pc4 = pc.slice(0, 4);
  const letters = pc.slice(4).toLowerCase();
  const hnumchar = String(p.hnumchar || p.hnum || '').trim();
  const imgBasis = p.img_src ? `${BEELD}/${pc4}/${letters}/${encodeURIComponent(hnumchar)}/${String(p.img_src).replace(/\.jpg$/i, '')}` : null;
  return {
    id: Number(p.id),
    url: `${BASIS}/${p.city_slug}/${pc.toLowerCase()}/${p.street_slug}/${encodeURIComponent(hnumchar)}`,
    straat: p.street || null,
    huisnr: hnumchar || null,
    postcode: pc || null,
    pc4: pc4 || null,
    plaats: p.city_name || null,
    lat: Number(p.lat) || null,
    lon: Number(p.lon) || null,
    prijs: Number.isFinite(Number(p.price_sale)) ? Number(p.price_sale) : null,
    prijs_label: p.price_label || null,
    market_label: p.market_label || null,
    ml_prijs: Number.isFinite(Number(p.ml_sale_price_m)) ? Number(p.ml_sale_price_m) : null,
    m2: Number(p.woonoppervlakte) || null,
    perceel: Number(p.perceeloppervlakte) || null,
    kamers: Number(p.aantal_kamers) || null,
    bouwjaar: Number(p.bouwjaar) || null,
    energie: p.energie_label || null,
    object_type: p.object_type || null,
    status: p.status || null,
    plaats_slug: p.city_slug || null,
    gemeente: p.municipality_name || null,
    makelaar: p.office_name || null,
    office_id: Number(p.office_id) || null,
    img: imgBasis,
    fotos: Number(p.counts_images) || null,
    updated_at: Number(p.updated_at) || null
  };
}

// Eén postcode ophalen. Geeft {ok, panden, reden} terug; gooit nooit.
async function haalPc4(pc4, opties = {}) {
  const url = `${BASIS}/koopwoningen/${pc4}/`;
  try {
    const html = await haal(url, opties);
    if (!html || html.length < 20000) {
      return { ok: false, reden: 'pagina te klein (bot-muur?)', panden: [] };
    }
    const sd = parseerPagina(html);
    if (!sd) return { ok: false, reden: 'geen data-page (bot-muur?)', panden: [] };
    const panden = schonen(sd.mapProperties);
    return { ok: true, panden, totaal: Number(sd.total_results) || panden.length };
  } catch (e) {
    return { ok: false, reden: String(e && e.message ? e.message : e), panden: [] };
  }
}

// Terugvalroute: de stedenpagina dekt alle postcodes van die plaats. Als de postcodepagina
// wordt geblokkeerd, halen we de plaats op en houden we alleen deze postcode over.
async function haalPlaats(plaatsSlug, pc4 = null, opties = {}) {
  if (!plaatsSlug) return { ok: false, reden: 'geen plaatsnaam bekend', panden: [] };
  const url = `${BASIS}/koopwoningen/${encodeURIComponent(plaatsSlug)}/`;
  try {
    const html = await haal(url, opties);
    if (!html || html.length < 20000) return { ok: false, reden: 'stedenpagina te klein', panden: [] };
    const sd = parseerPagina(html);
    if (!sd) return { ok: false, reden: 'stedenpagina zonder data-page', panden: [] };
    let panden = schonen(sd.mapProperties);
    const voor = panden.length;
    if (pc4) panden = panden.filter((p) => String(p.pc4) === String(pc4));
    return { ok: true, panden, totaal: voor, via: 'plaats' };
  } catch (e) {
    return { ok: false, reden: String(e && e.message ? e.message : e), panden: [] };
  }
}

function schonen(rijen) {
  return (rijen || [])
    .map(normaliseer)
    .filter((p) => Number.isFinite(p.id) && p.prijs !== null && p.prijs > 0);
}

// Detailpagina ophalen als platte tekst (voor de vakantiepark-controle).
async function haalDetailTekst(url, opties = {}) {
  const html = await haal(url, opties);
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

// Eenvoudige wachtrij met beperkt aantal gelijktijdige verzoeken.
async function inPloegen(taken, aantal, perTaak) {
  const uit = new Array(taken.length);
  let i = 0;
  const werker = async () => {
    while (true) {
      const mijn = i++;
      if (mijn >= taken.length) return;
      uit[mijn] = await perTaak(taken[mijn], mijn);
    }
  };
  await Promise.all(Array.from({ length: Math.min(aantal, taken.length) }, werker));
  return uit;
}

module.exports = { haalPc4, haalPlaats, haalDetailTekst, inPloegen, normaliseer, parseerPagina, BEELD, BASIS };
