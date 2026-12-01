# WoningRadar — gebruikershandleiding

WoningRadar houdt het woningaanbod bij binnen de rijtijd die jij instelt vanaf het Mediapark in
Hilversum. De app haalt zelf het aanbod op, filtert het, en kan je melden wanneer er iets nieuws
bijkomt dat binnen jouw zoekopdracht past. Deze handleiding gaat over het gebruik van de app zelf;
installeren en bijwerken staat in de README.

## De tabbladen

Onderaan de kop staan vier tabbladen: **Woningen**, **Kaart**, **Favorieten** en **Beheer**.

### Woningen

Dit is het overzicht. Bovenaan staat je zoekopdracht, daaronder de resultaten.

- **Zoeken** — typ een straat, plaats of makelaar en druk op Enter.
- **Max. rijtijd** — schuif van 5 tot 90 minuten. Alles wat met de auto langer duurt dan deze
  grens valt weg. Dit is de rijtijd naar het adres toe, gerekend zonder spits.
- **Sorteren** — op vraagprijs (laag of hoog), prijs per m², woonoppervlak, rijtijd, nieuw in het
  aanbod, of bouwjaar.
- **Meer filters** — klapt het volledige filterpaneel open:
  - prijs vanaf en tot, woonoppervlak vanaf en tot, perceel vanaf, minimaal aantal kamers,
    bouwjaar vanaf;
  - richting: zuid (de Limburg-kant), noord, of beide kanten;
  - alleen in bepaalde plaatsen of juist niet, en hetzelfde voor postcodegebieden;
  - energielabel en soort woning (appartement, woonhuis, enzovoort);
  - alleen woningen met een werkende foto, ook parken en niet-woonbaar aanbod tonen, ook verkochte
    woningen tonen.
- **Filters toepassen** rekent opnieuw; **Alles wissen** zet alles terug naar de standaard
  (€ 50.000 tot € 300.000, 45 minuten, zuidkant, zonder parken en niet-woonbaar aanbod).

Elke woning staat als kaart met foto, prijs, woonoppervlak, prijs per m², rijtijd, kamers,
bouwjaar en energielabel. Linksonder op de kaart staan twee knoppen: **Bekijk op de website** opent
de pagina van de woning bij de makelaar, **Details** opent het venster met alles wat de app weet.

Het sterretje rechtsboven op de kaart zet de woning in je favorieten.

### Kaart

Alle woningen die binnen je filters passen, als stippen op de kaart. Groen is een gewone woning,
oranje is een vakantiepark. De blauwe punt is het Mediapark. De stippellijn is 45 minuten rijden in
alle richtingen; het vlak eromheen laat zien welk deel je met de filters hebt overgehouden. Klik op
een stip voor de prijs en een link naar de details.

### Favorieten

Alles wat je met het sterretje hebt bewaard, met de notitie die je erbij schreef. Onder **Details en
notitie** kun je die notitie bijwerken — handig als je drie huizen hebt bekeken en niet meer weet
welke welke was.

### Beheer

Hier stel je in hoe de radar werkt. Dit tabblad hoort bij de beheerder: kijken en zoeken kan
iedereen, maar alles wat de app verandert zit achter een wachtwoord. De eerste keer kies je zelf een
wachtwoord van minimaal acht tekens; daarna log je daarmee in.

Wat je hier instelt:

- **Wat de radar ophaalt** — hoe ruim het zoekgebied is dat wordt opgehaald (30 tot 90 minuten),
  welke kant op, hoe vaak er wordt ververst (1 tot 72 uur), hoeveel verzoeken tegelijk mogen lopen,
  en hoeveel woningen per ronde extra worden gecontroleerd op vakantieparken (max. parkcontroles)
  en op verdwenen foto's (max. fotocontroles).
- **Meldingen** — een Slack-webhook en/of e-mailinstellingen. Meldingen gaan alleen over
  zoekopdrachten die je met "mij melden bij nieuwe woningen" hebt bewaard.
- **Back-up** — elke dag automatisch een bestand met je favorieten, notities en bewaarde
  zoekopdrachten. De woningen zelf zitten er niet in; die komen zo weer van de bron terug.
- **Nu verversen** — meteen een ronde starten in plaats van te wachten. Daaronder zie je de laatste
  rondes met hoeveel postcodegebieden er zijn langsgelopen en hoeveel nieuwe woningen dat opleverde.

## Zoekopdrachten bewaren

Een combinatie van filters die je vaker wilt gebruiken, bewaar je onderaan het tabblad Woningen:
typ een naam, laat "mij melden bij nieuwe woningen" aanstaan als je een bericht wilt, en klik op
**Bewaren**. De bewaarde zoekopdrachten verschijnen als knoppen boven de resultaten. Eén klik en alle
filters staan weer zoals toen. Met het kruisje erachter verwijder je er een.

## Hoe de app aan zijn gegevens komt

- Het aanbod komt uit de database van **Huispedia**, die het volledige makelaarsaanbod bevat —
  ook woningen die niet op Funda staan.
- De **rijtijden** zijn echte routeberekeningen (OpenStreetMap, met de auto, zonder spits).
- De app slaat **geen advertenties** op, alleen de gegevens van de woning zelf, zodat je kunt
  filteren en kunt zien wat nieuw is.

## Wat de app zelf al weglaat

Onder de drie ton staat in toeristische gebieden veel aanbod van vakantieparken: chalets en
recreatiewoningen die als gewoon huis te koop staan maar waar je meestal niet permanent mag wonen.
Daarnaast bieden makelaars parkeerplaatsen, garageboxen, bedrijfsruimte en losse kavels aan, en die
komen in dezelfde prijsklasse binnen. De app herkent dat aan de advertentietekst, aan de makelaar,
aan het huisnummer (eenheidscodes als `22-AGP03`) en aan straatnamen die met "Park" beginnen, en
laat het weg. Wil je het toch zien, zet dan **ook parken en niet-woonbaar aanbod tonen** aan in het
filterpaneel.

Ook foto's verdwijnen: van ongeveer een vijfde van de woningen heeft de bron het beeld inmiddels van
de server gehaald. De app controleert bij elke woning of de foto er nog is. Met **alleen woningen
met een werkende foto** zie je alleen kaarten met een echt beeld.

Verder zit er standaard een ondergrens van € 50.000 in het prijsfilter: daaronder zit in dit gebied
geen enkel huis. De grens is aan te passen onder **Meer filters**.

Woningen die uit de verkoop verdwijnen, blijven nog even in de database staan met de aantekening dat
ze waarschijnlijk verkocht zijn. Standaard zie je ze niet; met **ook verkochte woningen tonen** haal
je ze terug.

## De uitkomst delen

Met **Download als spreadsheet (CSV)** krijg je alles wat nu in beeld staat als bestand dat je in
Excel of Google Sheets kunt openen — met de bronlink erbij, zodat je ze allemaal kunt terugvinden.
