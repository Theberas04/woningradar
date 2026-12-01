'use strict';
// Meldingen: nieuwe woningen die binnen een bewaarde zoekopdracht passen, naar Slack en/of e-mail.
// Geen npm-afhankelijkheden: SMTP met de hand over TLS.

const net = require('node:net');
const tls = require('node:tls');
const filters = require('./filters');
const { MEDIAPARK } = require('./ritten');
const { zetInstelling } = require('./db');

function euro(n) {
  return n === null || n === undefined ? '?' : '€ ' + Number(n).toLocaleString('nl-NL');
}

function regel(w) {
  const stukken = [
    `${w.straat || ''} ${w.huisnr || ''}`.trim(),
    `${w.postcode || ''} ${w.plaats || ''}`.trim(),
    euro(w.prijs),
    w.m2 ? `${w.m2} m²` : null,
    w.rijtijd ? `${Math.round(w.rijtijd / 60)} min` : null
  ].filter(Boolean);
  return `${stukken.join(' · ')}\n${w.url}`;
}

async function stuurSlack(webhook, tekst) {
  const r = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: tekst }),
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw new Error(`Slack antwoordde ${r.status}`);
  return true;
}

// ---- minimale SMTP-client ---------------------------------------------------

function leesAntwoord(sok, verwacht) {
  return new Promise((klaar, fout) => {
    let buf = '';
    const bij = (d) => {
      buf += d.toString('utf8');
      const regels = buf.split('\r\n').filter(Boolean);
      const laatste = regels[regels.length - 1] || '';
      if (/^\d{3} /.test(laatste)) {
        sok.off('data', bij);
        const code = Number(laatste.slice(0, 3));
        if (verwacht && !verwacht.includes(code)) fout(new Error(`SMTP ${code}: ${laatste}`));
        else klaar(code);
      }
    };
    sok.on('data', bij);
    sok.once('error', fout);
    sok.setTimeout(20000, () => fout(new Error('SMTP timeout')));
  });
}

async function stuurMail(cfg, onderwerp, tekst) {
  const { host, poort, gebruiker, wachtwoord, naar } = cfg;
  if (!host || !naar) throw new Error('e-mail is niet ingesteld');
  const van = cfg.van || gebruiker || naar;
  const verbind = () => new Promise((klaar, fout) => {
    const sok = poort === 465
      ? tls.connect({ host, port: poort, servername: host }, () => klaar(sok))
      : net.connect({ host, port: poort }, () => klaar(sok));
    sok.once('error', fout);
    sok.setTimeout(20000, () => fout(new Error('SMTP timeout')));
  });

  let sok = await verbind();
  await leesAntwoord(sok, [220]);
  const stuur = async (regel, verwacht) => {
    sok.write(regel + '\r\n');
    return leesAntwoord(sok, verwacht);
  };
  await stuur('EHLO woningradar.local', [250]);
  if (poort !== 465) {
    await stuur('STARTTLS', [220]);
    sok = tls.connect({ socket: sok, servername: host });
    await new Promise((k, f) => { sok.once('secureConnect', k); sok.once('error', f); });
    await stuur('EHLO woningradar.local', [250]);
  }
  if (gebruiker) {
    await stuur('AUTH LOGIN', [334]);
    await stuur(Buffer.from(gebruiker).toString('base64'), [334]);
    await stuur(Buffer.from(wachtwoord || '').toString('base64'), [235]);
  }
  await stuur(`MAIL FROM:<${van}>`, [250]);
  await stuur(`RCPT TO:<${naar}>`, [250, 251]);
  await stuur('DATA', [354]);
  const tekst64 = `Subject: ${onderwerp}\r\nFrom: WoningRadar <${van}>\r\nTo: <${naar}>\r\n` +
    'MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n' +
    `Content-Transfer-Encoding: 8bit\r\n\r\n${tekst}\r\n.\r\n`;
  sok.write(tekst64);
  await leesAntwoord(sok, [250]);
  sok.write('QUIT\r\n');
  sok.end();
  return true;
}

// ---- melden -----------------------------------------------------------------

// Kijkt welke bewaarde zoekopdrachten (met meldingen aan) nieuwe woningen hebben sinds `sinds`.
async function meld(ctx, sinds) {
  const db = ctx.db;
  const presets = db.prepare('SELECT * FROM filters WHERE notificeren = 1').all();
  if (!presets.length) return 0;
  const webhook = ctx.inst('slack_webhook');
  const mailCfg = {
    host: ctx.inst('smtp_host'), poort: Number(ctx.inst('smtp_poort')) || 587,
    gebruiker: ctx.inst('smtp_gebruiker'), wachtwoord: ctx.inst('smtp_wachtwoord'),
    naar: ctx.inst('mail_naar')
  };
  let gemeld = 0;

  for (const preset of presets) {
    let f;
    try {
      f = filters.normaliseer(JSON.parse(preset.json));
    } catch { continue; }
    f.alleen_nieuw_dagen = 0;
    f.limiet = 25;
    const { sql, params } = filters.bouwWhere(f, MEDIAPARK.lat);
    const waar = sql ? `${sql} AND eerst_gezien >= ?` : 'WHERE eerst_gezien >= ?';
    const treffers = db.prepare(
      `SELECT * FROM woningen ${waar} ORDER BY ${filters.SORTEER[f.sortering]} LIMIT 25`
    ).all(...params, sinds);
    if (!treffers.length) continue;

    const kop = `WoningRadar · ${treffers.length} nieuwe woning${treffers.length === 1 ? '' : 'en'} ` +
      `bij "${preset.naam}"`;
    const lichaam = `${kop}\n\n${treffers.map(regel).join('\n\n')}\n\n` +
      `(zoekgebied: binnen ${f.rijtijd_max} min rijden van ${MEDIAPARK.naam})`;
    try {
      if (webhook) await stuurSlack(webhook, lichaam);
      if (mailCfg.host) await stuurMail(mailCfg, kop, lichaam);
      gemeld++;
      db.prepare('UPDATE filters SET laatst_melding = ? WHERE id = ?')
        .run(new Date().toISOString(), preset.id);
    } catch (e) {
      zetInstelling(db, 'laatste_melding_fout', String(e && e.message ? e.message : e));
    }
  }
  return gemeld;
}

module.exports = { meld, stuurSlack, stuurMail, euro };
