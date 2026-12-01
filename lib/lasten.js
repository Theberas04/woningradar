'use strict';
// Maandlasten van een koopwoning: bruto annuïteit op basis van rente, looptijd en eigen inleg.
// Bewust zonder opslagen: het is een orde van grootte om woningen mee te vergelijken, geen advies.

const STANDAARD = { rente: 4.0, looptijd: 30, inleg: 0 };

function schoon({ rente, looptijd, inleg } = {}) {
  const r = Number(rente);
  const l = Number(looptijd);
  const i = Number(inleg);
  return {
    rente: Number.isFinite(r) ? Math.max(0.01, Math.min(20, r)) : STANDAARD.rente,
    looptijd: Number.isFinite(l) ? Math.max(1, Math.min(50, Math.round(l))) : STANDAARD.looptijd,
    inleg: Number.isFinite(i) ? Math.max(0, i) : STANDAARD.inleg
  };
}

// Maandbedrag bruto (rente + aflossing) bij een annuïteitenlening.
function maandbedrag(prijs, opties) {
  const { rente, looptijd, inleg } = schoon(opties);
  const lening = Math.max(0, Number(prijs || 0) - inleg);
  const n = looptijd * 12;
  const r = rente / 100 / 12;
  if (!lening) return 0;
  if (r <= 0) return lening / n;
  return (lening * r) / (1 - Math.pow(1 + r, -n));
}

// De vraagprijs die hoort bij een gewenst maandbedrag (omgekeerde annuïteit).
function prijsVoorMaandbedrag(bedrag, opties) {
  const { rente, looptijd, inleg } = schoon(opties);
  const n = looptijd * 12;
  const r = rente / 100 / 12;
  const m = Math.max(0, Number(bedrag || 0));
  if (!m) return 0;
  const lening = r <= 0 ? m * n : (m * (1 - Math.pow(1 + r, -n))) / r;
  return Math.round(lening + inleg);
}

// Alles wat de app per woning toont, in één keer.
function vanWoning(w, opties) {
  const o = schoon(opties);
  const bruto = maandbedrag(w && w.prijs, o);
  return {
    ...o,
    bruto: Math.round(bruto),
    lening: Math.max(0, Number((w && w.prijs) || 0) - o.inleg),
    per_jaar: Math.round(bruto * 12)
  };
}

function instellingenVan(ctx) {
  return schoon({
    rente: ctx.inst('hypotheek_rente'),
    looptijd: ctx.inst('hypotheek_looptijd'),
    inleg: ctx.inst('hypotheek_inleg')
  });
}

module.exports = { STANDAARD, schoon, maandbedrag, prijsVoorMaandbedrag, vanWoning, instellingenVan };
