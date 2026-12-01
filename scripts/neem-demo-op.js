'use strict';
// Neemt een demo-opname op van een draaiende WoningRadar en schrijft JPEG-frames + een
// concat-lijst voor ffmpeg. Dezelfde weg als een bezoeker: echte pointergebeurtenissen
// met een cursor in beeld.
//
//   BASE=http://127.0.0.1:8137 node scripts/neem-demo-op.mjs /tmp/wr-frames
//   ffmpeg -y -f concat -safe 0 -i /tmp/wr-frames.txt -vf "scale=1440:900:flags=lanczos,fps=12" \
//     -c:v libx264 -preset slow -crf 22 -pix_fmt yuv420p -movflags +faststart docs/img/demo.mp4
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BASE = (process.env.BASE || 'http://127.0.0.1:8137').replace(/\/$/, '');
const OUT = path.resolve(process.argv[2] || '/tmp/wr-frames');
const WACHTWOORD = process.env.DEMO_WACHTWOORD || 'demonstratiewachtwoord';
const W = 1440, H = 900, FRAME_MS = 95;

function zoekChroom() {
  const basis = path.join(process.env.HOME, '.hermes', 'tools');
  const kans = fs.readdirSync(basis).filter((n) => n.startsWith('chromium-')).sort();
  for (const n of kans.reverse()) {
    const p = path.join(basis, n, 'chrome-linux64', 'chrome');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('geen Chromium gevonden onder ~/.hermes/tools');
}
const CHROOM = process.env.CHROOM || zoekChroom();
const LIB = [
  path.join(process.env.HOME, '.local', 'lib'),
  path.join(process.env.HOME, '.local', 'chromelibs', 'usr', 'lib', 'x86_64-linux-gnu'),
  path.join(process.env.HOME, '.local', 'chromedeps', 'root', 'usr', 'lib', 'x86_64-linux-gnu')
].join(':');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const PROFIEL = path.join(OUT, '..', 'wr-profiel-' + Date.now());

const chrome = spawn(CHROOM, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  '--disable-dev-shm-usage', '--remote-debugging-port=0', '--remote-allow-origins=*',
  '--user-data-dir=' + PROFIEL, `--window-size=${W},${H}`,
  '--force-device-scale-factor=1', 'about:blank'
], { env: { ...process.env, LD_LIBRARY_PATH: LIB }, stdio: ['ignore', 'ignore', 'pipe'] });

const wacht = (ms) => new Promise((r) => setTimeout(r, ms));

async function poortZoeken() {
  const bestand = path.join(PROFIEL, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (fs.existsSync(bestand)) {
      const regel = fs.readFileSync(bestand, 'utf8').split('\n')[0].trim();
      if (regel) return Number(regel);
    }
    await wacht(100);
  }
  throw new Error('Chromium kwam niet op');
}

(async () => {
  const poort = await poortZoeken();
  let doel;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${poort}/json/list`);
      doel = (await r.json()).find((t) => t.type === 'page');
      if (doel) break;
    } catch (_) { /* nog niet */ }
    await wacht(100);
  }
  if (!doel) throw new Error('geen tab gevonden');

  const ws = new WebSocket(doel.webSocketDebuggerUrl);
  let id = 0;
  const wachtOp = new Map();
  const frames = [];
  let laatste = Date.now(), stoppen = false, loopKlaar = false;

  const stuur = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    wachtOp.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => {
      if (wachtOp.has(n)) { wachtOp.delete(n); reject(new Error(`CDP ${method} antwoordde niet`)); }
    }, 10000);
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    const w = msg.id && wachtOp.get(msg.id);
    if (!w) return;
    wachtOp.delete(msg.id);
    msg.error ? w.reject(new Error(msg.error.message)) : w.resolve(msg.result);
  });
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  await stuur('Page.enable');
  await stuur('Runtime.enable');

  const js = async (expr) => {
    const r = await stuur('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };

  // Beheerder instellen buiten de browser om, en het koekje in de browser zetten.
  const basis = BASE;
  const post = async (pad, lichaam, koekje) => {
    const koppen = { 'content-type': 'application/json' };
    if (koekje) koppen.cookie = koekje;
    const r = await fetch(basis + pad, { method: 'POST', headers: koppen, body: JSON.stringify(lichaam) });
    return { code: r.status, koekje: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  let login = await post('/api/beheer/wachtwoord', { nieuw: WACHTWOORD });
  if (login.code !== 200) login = await post('/api/beheer/inloggen', { wachtwoord: WACHTWOORD });
  if (login.code === 200 && login.koekje) {
    const [naam, waarde] = login.koekje.split('=');
    await stuur('Network.setCookie', { name: naam, value: waarde, domain: '127.0.0.1', path: '/' });
  }

  await stuur('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await stuur('Page.navigate', { url: BASE + '/' });
  await wacht(2500);

  // Cursor in beeld, zodat de opname volgbaar is.
  await js(`(() => {
    if (document.getElementById('__cursor')) return true;
    const c = document.createElement('div');
    c.id = '__cursor';
    c.style.cssText = 'position:fixed;left:0;top:0;width:20px;height:20px;border-radius:50%;' +
      'background:rgba(46,163,242,.85);border:2px solid #fff;box-shadow:0 2px 8px rgba(15,23,42,.45);' +
      'z-index:99999;pointer-events:none;transition:left .22s ease,top .22s ease;transform:translate(-50%,-50%)';
    document.body.appendChild(c);
    return true;
  })()`);

  const loop = (async () => {
    while (!stoppen) {
      try {
        const r = await stuur('Page.captureScreenshot', { format: 'jpeg', quality: 80, fromSurface: true });
        const nu = Date.now();
        const bestand = path.join(OUT, `f${String(frames.length).padStart(5, '0')}.jpg`);
        fs.writeFileSync(bestand, Buffer.from(r.data, 'base64'));
        frames.push({ bestand, van: laatste, tot: nu });
        laatste = nu;
      } catch (_) { /* één frame missen is niet erg */ }
      await wacht(FRAME_MS);
    }
    loopKlaar = true;
  })();

  const tik = async (sel, beschrijving) => {
    const uit = await js(`(() => {
      const e = document.querySelector(${JSON.stringify(sel)});
      if (!e) return 'niet-gevonden';
      e.scrollIntoView({ block: 'center' });
      const b = e.getBoundingClientRect();
      const x = Math.round(b.left + b.width / 2), y = Math.round(b.top + b.height / 2);
      const c = document.getElementById('__cursor');
      if (c) { c.style.left = x + 'px'; c.style.top = y + 'px'; }
      return JSON.stringify({ x, y, raak: (document.elementFromPoint(x, y) || {}).tagName || '' });
    })()`);
    if (uit === 'niet-gevonden') {
      console.log(`   overgeslagen (niet gevonden): ${beschrijving}`);
      return false;
    }
    await wacht(340);                       // cursor zichtbaar naar de knop
    await js(`(() => {
      const e = document.querySelector(${JSON.stringify(sel)});
      const b = e.getBoundingClientRect();
      const x = b.left + b.width / 2, y = b.top + b.height / 2;
      const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse' };
      e.dispatchEvent(new PointerEvent('pointerdown', o));
      e.dispatchEvent(new PointerEvent('pointerup', o));
      if (e.click) e.click();
      return true;
    })()`);
    return true;
  };

  const scrol = async (y) => {
    await js(`(() => { window.scrollTo({ top: ${y}, behavior: 'smooth' }); return true; })()`);
    await wacht(1500);
  };

  console.log('   stappen doorlopen…');
  await wacht(1600);
  await scrol(620);
  await scrol(0);
  await wacht(900);

  if (await tik('#knop-meer-filters', 'filters openen')) {
    await wacht(1400);
    await js(`(() => { const s = document.querySelector('[data-filter="rijtijd_max"]'); if (s) { s.value = '60'; s.dispatchEvent(new Event('input', {bubbles:true})); } return true; })()`);
    await wacht(900);
    await tik('#knop-toepassen', 'filters toepassen');
    await wacht(2600);
  }

  if (await tik('.woning .voet a:nth-of-type(2)', 'details openen')) {
    await wacht(2600);
    await tik('#modal-sluit', 'detail sluiten');
    await wacht(1200);
  }

  await tik('nav.tabs button[data-tab="kaart"]', 'kaart');
  await wacht(7000);
  await js(`(() => { const k = document.getElementById('kaart'); if (k) k.scrollIntoView({ block: 'center' }); return true; })()`);
  await wacht(1600);

  await tik('nav.tabs button[data-tab="favorieten"]', 'favorieten');
  await wacht(2400);

  await tik('nav.tabs button[data-tab="beheer"]', 'beheer');
  await wacht(3400);
  await scrol(760);
  await scrol(0);

  await tik('nav.tabs button[data-tab="woningen"]', 'terug naar woningen');
  await wacht(2400);

  stoppen = true;
  while (!loopKlaar) await wacht(50);
  try { ws.close(); } catch (_) { /* niets */ }
  chrome.kill('SIGKILL');
  fs.rmSync(PROFIEL, { recursive: true, force: true });

  if (!frames.length) throw new Error('geen frames opgenomen');
  frames[frames.length - 1].tot = Date.now();
  const regels = frames.map((f) => {
    const d = Math.max(0.02, (f.tot - f.van) / 1000);
    return `file '${f.bestand.replace(/'/g, "'\\''")}'\nduration ${d.toFixed(3)}`;
  });
  const lijst = path.resolve(OUT, '..', 'wr-frames.txt');
  fs.writeFileSync(lijst, regels.join('\n') + `\nfile '${frames[frames.length - 1].bestand}'\n`);
  const duur = frames.reduce((s, f) => s + (f.tot - f.van), 0) / 1000;
  console.log(`klaar: ${frames.length} frames, ${duur.toFixed(1)}s -> ${lijst}`);
  process.exit(0);
})().catch((e) => {
  console.error('fout:', e.message);
  try { chrome.kill('SIGKILL'); } catch (_) { /* niets */ }
  process.exit(1);
});
