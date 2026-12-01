'use strict';
// Herkent aanbod dat als gewone woning te koop staat maar dat niet is: vakantieparken,
// parkeerplaatsen, bedrijfsruimte en losse grond. Onder de drie ton zit daar in toeristische
// gebieden veel van; het hoort niet in een woonlijst.

const WOORDEN = [
  'recreatiewoning', 'recreatieverblijf', 'recreatiepark', 'vakantiepark', 'vakantiehuis',
  'vakantiewoning', 'bungalowpark', 'chaletpark', 'chalet', 'stacaravan', 'sta-caravan',
  'jaarplaats', 'seizoensplaats', 'standplaats', 'verblijfsrecreatie', 'permanente bewoning',
  'recreatiebungalow', 'trefpunt', 'parkdeel', 'vakantieverhuur', 'verhuurcomplex'
];

// Niet-woonbaar aanbod. Alleen woordgroepen die een gewone woningbescrijving nooit gebruikt:
// losse 'parkeerplaats' of 'garage' staat juist wél in de tekst van een appartement met
// parkeergelegenheid, en leverde tientallen onterechte afkeuringen op.
const GEEN_WONING = [
  'parkeerplaats te koop', 'parkeergelegenheid te koop', 'garagebox te koop', 'losse garage',
  'opslaghal', 'opslagruimte te koop', 'bedrijfsruimte', 'bedrijfshal', 'bedrijfspand',
  'kantoorruimte', 'winkelruimte', 'praktijkruimte', 'bouwgrond', 'bouwkavel', 'losse kavel',
  'slooprijp', 'ligplaats', 'aanlegplaats', 'woonboot', 'woonark'
];

const MAKELAARS = ['vakantiepark', 'recradroom', 'recreatie', 'sunparks', 'landal', 'roompot',
  'center parcs', 'vakantiehuisje', 'bungalowpark'];

// De bron zet er zelf een soort bij. Staat daar iets anders dan een woonhuis of appartement,
// dan is het geen woning om in te wonen (woonboot, ligplaats, garage, kavel, bedrijfsruimte).
const SOORTEN = ['appartement', 'woonhuis', 'tussenwoning', 'hoekwoning', 'twee-onder-een-kap',
  'vrijstaand', 'villa', 'maisonnette', 'benedenwoning', 'bovenwoning', 'galerijflat',
  'portiekwoning', 'herenhuis', 'woonboerderij', 'landhuis', 'bungalow', 'geschakeld',
  'patiowoning', 'atriumwoning', 'drive-in', 'waterwoning', 'studio', 'eengezinswoning',
  'meergezinswoning', 'flatwoning', 'dubbel woonhuis', 'grachtenpand', 'stadswoning',
  'woonwagen', 'semi-bungalow', 'geschakelde woning'];

function isWoonSoort(soort) {
  const s = String(soort || '').trim().toLowerCase();
  if (!s) return true;                       // niets ingevuld: niet op afkeuren
  return SOORTEN.some((w) => s.includes(w));
}

// Huisnummers met eenheidscode: 16-10 en 12-82 horen bij gewone appartementencomplexen (zwak),
// 22-AGP03 en 22-AZT21 zijn parkeenheden (sterk). Losse letters als 80-F zijn gewoon een etage.
const EENHEID = /-\D*\d{2,}$/;
const EENHEID_PARK = /-[a-z]{3,}\d*$/i;

// Straten die met "Park " beginnen ("Park Boswijk", "Park Velserbeek") zijn parkadressen.
// "Parkweg", "Parklaan" en "Parkstraat" vallen hier bewust buiten.
const STRAAT_PARK = /^park\s+\S/i;

function tel(tekst, woord) {
  let n = 0, i = 0;
  while ((i = tekst.indexOf(woord, i)) !== -1) { n++; i += woord.length; }
  return n;
}

// Geeft {park: bool, geenWoning: bool, reden: string} terug. `tekst` is de platte tekst van de
// detailpagina (mag leeg zijn: dan beoordelen we alleen op de gegevens die we al hebben).
function beoordeel(pand, tekst = '') {
  const redenen = [];
  const t = String(tekst || '').toLowerCase();

  let treffers = 0;
  for (const w of WOORDEN) {
    const n = tel(t, w);
    if (n > 0) {
      treffers += n;
      redenen.push(`${w} (${n}x)`);
    }
  }

  let geenWoning = false;
  for (const w of GEEN_WONING) {
    if (tel(t, w) > 0) {
      geenWoning = true;
      redenen.push(`geen woning: ${w}`);
      break;
    }
  }

  const makelaar = String(pand.makelaar || '').toLowerCase();
  const makelaarRaak = MAKELAARS.find((m) => makelaar.includes(m));
  if (makelaarRaak) redenen.push(`makelaar "${pand.makelaar}"`);

  const geenSoort = !isWoonSoort(pand.object_type);
  if (geenSoort) redenen.push(`soort is geen woning (${pand.object_type})`);

  const straat = String(pand.straat || '');
  const parkstraat = STRAAT_PARK.test(straat);
  if (parkstraat) redenen.push(`parkadres (${straat})`);

  const huisnr = String(pand.huisnr || '');
  const eenheid = EENHEID.test(huisnr);
  const eenheidPark = EENHEID_PARK.test(huisnr);
  if (eenheid || eenheidPark) redenen.push(`eenheidscode in huisnummer (${huisnr})`);

  // Beslissing: niet-woonbaar, een parkmakelaar of een parkeenheid-huisnummer is genoeg;
  // anders moeten er echt parkwoorden staan, of één parkwoord samen met een eenheidscode.
  const park = geenWoning || geenSoort || Boolean(makelaarRaak) || eenheidPark || parkstraat
    || treffers >= 2 || (treffers >= 1 && eenheid);
  return { park, geenWoning, reden: redenen.join('; ') };
}

module.exports = { beoordeel, isWoonSoort, WOORDEN, GEEN_WONING, SOORTEN, MAKELAARS, EENHEID, EENHEID_PARK, STRAAT_PARK };
