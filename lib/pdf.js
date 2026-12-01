'use strict';
// Klein PDF-schrijvertje: tekst, lijnen, kaders en JPEG-foto's. Geen pakketten.
// Oorsprong linksboven (zoals in de browser); naar PDF-coördinaten rekenen we intern om.

const A4 = { breedte: 595.28, hoogte: 841.89 };

// UTF-8 -> WinAnsi (Latin-1 met een paar extra tekens). Zo blijven accenten heel.
const EXTRA = { '\u2018': 0x91, '\u2019': 0x92, '\u201c': 0x93, '\u201d': 0x94, '\u2013': 0x96, '\u2014': 0x97, '\u2026': 0x85, '\u20ac': 0x80, '\u2022': 0x95 };
function naarWinansi(tekst) {
  const uit = [];
  for (const teken of String(tekst)) {
    const code = teken.codePointAt(0);
    if (EXTRA[teken] !== undefined) uit.push(EXTRA[teken]);
    else if (code < 256) uit.push(code);
    else uit.push(0x3f);              // onbekend teken: vraagteken
  }
  return Buffer.from(uit);
}

function pdfTekst(tekst) {
  const bytes = naarWinansi(tekst);
  let uit = '(';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) uit += '\\' + String.fromCharCode(b);
    else if (b === 0x0a) uit += '\\n';
    else if (b === 0x0d) uit += '\\r';
    else if (b < 32 || b > 126) uit += '\\' + b.toString(8).padStart(3, '0');
    else uit += String.fromCharCode(b);
  }
  return uit + ')';
}

// Breedte van een tekst in Helvetica (ruwe benadering, genoeg om netjes af te knippen).
const BREEDTES = {
  smal: 0.5, normaal: 0.556, breed: 0.62
};
function tekstBreedte(tekst, grootte, vet = false) {
  let som = 0;
  for (const teken of String(tekst)) {
    if ('iljIt.,;:!()\'|'.includes(teken)) som += 0.26;
    else if ('mwMW@'.includes(teken)) som += 0.85;
    else if (teken === ' ') som += 0.28;
    else som += vet ? BREEDTES.breed : BREEDTES.normaal;
  }
  return som * grootte;
}

// Afmetingen van een JPEG uit de SOF-marker.
function jpegMaat(buf) {
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { hoogte: buf.readUInt16BE(i + 5), breedte: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

class Pdf {
  constructor({ breedte = A4.breedte, hoogte = A4.hoogte, titel = 'Rapport', maker = 'WoningRadar' } = {}) {
    this.breedte = breedte;
    this.hoogte = hoogte;
    this.titel = titel;
    this.maker = maker;
    this.paginas = [];
    this.afbeeldingen = [];
    this.nieuwePagina();
  }

  nieuwePagina() {
    this.paginas.push([]);
    return this;
  }

  get inhoud() { return this.paginas[this.paginas.length - 1]; }

  // y is van bovenaf geteld.
  tekst(x, y, tekst, { grootte = 10, vet = false, kleur = [0.06, 0.09, 0.16], regelhoogte = null } = {}) {
    const regel = `BT /${vet ? 'F2' : 'F1'} ${grootte} Tf ${kleur[0]} ${kleur[1]} ${kleur[2]} rg ` +
      `1 0 0 1 ${x.toFixed(2)} ${(this.hoogte - y).toFixed(2)} Tm ${pdfTekst(tekst)} Tj ET`;
    this.inhoud.push(regel);
    return regelhoogte || grootte;
  }

  // Tekst met regeleinde en breedtebeperking (geeft het aantal gebruikte regels terug).
  alinea(x, y, tekst, { grootte = 10, vet = false, kleur = [0.06, 0.09, 0.16], maxBreedte = 500, regelhoogte = null } = {}) {
    const rh = regelhoogte || grootte * 1.4;
    const woorden = String(tekst).split(/\s+/).filter(Boolean);
    const regels = [];
    let huidig = '';
    for (const w of woorden) {
      const proef = huidig ? `${huidig} ${w}` : w;
      if (tekstBreedte(proef, grootte, vet) > maxBreedte && huidig) { regels.push(huidig); huidig = w; }
      else huidig = proef;
    }
    if (huidig) regels.push(huidig);
    regels.forEach((r, i) => this.tekst(x, y + i * rh, r, { grootte, vet, kleur }));
    return regels.length;
  }

  lijn(x1, y1, x2, y2, { kleur = [0.89, 0.92, 0.96], dikte = 0.7 } = {}) {
    this.inhoud.push(`${kleur[0]} ${kleur[1]} ${kleur[2]} RG ${dikte} w ` +
      `${x1.toFixed(2)} ${(this.hoogte - y1).toFixed(2)} m ${x2.toFixed(2)} ${(this.hoogte - y2).toFixed(2)} l S`);
    return this;
  }

  kader(x, y, breedte, hoogte, { vulling = null, rand = null, dikte = 0.7 } = {}) {
    const Y = this.hoogte - y - hoogte;
    if (vulling) {
      this.inhoud.push(`${vulling[0]} ${vulling[1]} ${vulling[2]} rg ` +
        `${x.toFixed(2)} ${Y.toFixed(2)} ${breedte.toFixed(2)} ${hoogte.toFixed(2)} re f`);
    }
    if (rand) {
      this.inhoud.push(`${rand[0]} ${rand[1]} ${rand[2]} RG ${dikte} w ` +
        `${x.toFixed(2)} ${Y.toFixed(2)} ${breedte.toFixed(2)} ${hoogte.toFixed(2)} re S`);
    }
    return this;
  }

  afbeelding(jpegBuffer, x, y, breedte, hoogte) {
    const maat = jpegMaat(jpegBuffer);
    if (!maat) return false;
    const naam = `Im${this.afbeeldingen.length + 1}`;
    this.afbeeldingen.push({ naam, buffer: jpegBuffer, ...maat });
    // Binnen het vak passen met behoud van verhouding, en het beeld centreren.
    const schaal = Math.min(breedte / maat.breedte, hoogte / maat.hoogte);
    const breed = maat.breedte * schaal;
    const hoog = maat.hoogte * schaal;
    const px = x + (breedte - breed) / 2;
    const py = y + (hoogte - hoog) / 2;
    this.inhoud.push(`q ${breed.toFixed(2)} 0 0 ${hoog.toFixed(2)} ${px.toFixed(2)} ` +
      `${(this.hoogte - py - hoog).toFixed(2)} cm /${naam} Do Q`);
    return true;
  }

  klaar() {
    const objecten = [];
    const nieuwObject = (inhoud) => { objecten.push(inhoud); return objecten.length; };

    // 1 catalog, 2 pages, dan per pagina een object, dan fonts, dan afbeeldingen.
    const catalogId = nieuwObject(null);
    const pagesId = nieuwObject(null);
    const font1 = nieuwObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const font2 = nieuwObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

    const afbeeldingIds = [];
    for (const a of this.afbeeldingen) {
      const kop = `<< /Type /XObject /Subtype /Image /Width ${a.breedte} /Height ${a.hoogte} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${a.buffer.length} >>`;
      afbeeldingIds.push(nieuwObject({ stream: a.buffer, kop, binair: true }));
    }

    const paginaIds = [];
    for (const regels of this.paginas) {
      const stroom = regels.join('\n');
      const inhoudId = nieuwObject({
        stream: Buffer.from(stroom, 'latin1'),
        kop: `<< /Length ${Buffer.byteLength(stroom, 'latin1')} >>`,
        binair: true
      });
      const xobject = this.afbeeldingen.length
        ? ` /XObject << ${this.afbeeldingen.map((a, i) => `/${a.naam} ${afbeeldingIds[i]} 0 R`).join(' ')} >>`
        : '';
      paginaIds.push(nieuwObject(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.breedte} ${this.hoogte}] ` +
        `/Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >>${xobject} >> ` +
        `/Contents ${inhoudId} 0 R >>`
      ));
    }

    objecten[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objecten[pagesId - 1] = `<< /Type /Pages /Kids [${paginaIds.map((i) => `${i} 0 R`).join(' ')}] ` +
      `/Count ${paginaIds.length} >>`;
    const infoId = nieuwObject(
      `<< /Title ${pdfTekst(this.titel)} /Producer ${pdfTekst(this.maker)} ` +
      `/Creator ${pdfTekst(this.maker)} /CreationDate (D:${nieuwDatum()}) >>`
    );

    // ---- wegschrijven ----
    const delen = [];
    const plekken = [];
    let plek = 0;
    const duw = (buf) => { delen.push(buf); plek += buf.length; };
    duw(Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1'));

    objecten.forEach((obj, i) => {
      plekken.push(plek);
      const nummer = i + 1;
      if (obj && typeof obj === 'object') {
        duw(Buffer.from(`${nummer} 0 obj\n${obj.kop}\nstream\n`, 'latin1'));
        duw(obj.stream);
        duw(Buffer.from('\nendstream\nendobj\n', 'latin1'));
      } else {
        duw(Buffer.from(`${nummer} 0 obj\n${obj}\nendobj\n`, 'latin1'));
      }
    });

    const xrefPlek = plek;
    let xref = `xref\n0 ${objecten.length + 1}\n0000000000 65535 f \n`;
    for (const p of plekken) xref += `${String(p).padStart(10, '0')} 00000 n \n`;
    xref += `trailer\n<< /Size ${objecten.length + 1} /Root ${catalogId} 0 R ` +
      `/Info ${infoId} 0 R >>\nstartxref\n${xrefPlek}\n%%EOF\n`;
    duw(Buffer.from(xref, 'latin1'));

    return Buffer.concat(delen);
  }
}

function nieuwDatum() {
  const d = new Date();
  const twee = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${twee(d.getUTCMonth() + 1)}${twee(d.getUTCDate())}` +
    `${twee(d.getUTCHours())}${twee(d.getUTCMinutes())}${twee(d.getUTCSeconds())}Z`;
}

module.exports = { Pdf, A4, pdfTekst, naarWinansi, tekstBreedte, jpegMaat };
