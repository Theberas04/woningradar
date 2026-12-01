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
bouwjaar en energielabel. Daaronder staan de **bruto maandlasten** en hoeveel de prijs per m²
afwijkt van het gemiddelde van die plaats — groen is voordelig, rood is aan de dure kant.

Linksonder op de kaart staan **Bekijk op de website** (de pagina bij de makelaar) en **Details**
(alles wat de app van de woning weet). Rechtsonder zit een vakje **vergelijk**: vink dat aan bij
twee tot vier woningen en er verschijnt onderaan een balk waarmee je ze naast elkaar zet. De app
licht dan per regel de gunstigste waarde uit.

Het sterretje rechtsboven op de kaart zet de woning in je favorieten. Bij een woning die in prijs
is gedaald staat dat als groen label op de foto.

### Meldingen

Rechtsboven in de kop zit een bel. Daar staan alle prijsdalingen en nieuwe woningen die de app
heeft opgemerkt, met de datum erbij. Zodra er iets nieuws is, kleurt de bel groen.

Onder **Beheer → Melden bij prijsdaling** zet je in of je een bericht wilt zodra een woning
zakt, en vanaf welk bedrag. Dat bericht gaat naar Slack, naar je mail en — als je dat aanzet —
rechtstreeks naar je telefoon.

### Wat er in de buurt is

In het detailvenster zit een knop **Buurtgegevens ophalen**. De app zoekt dan bij OpenStreetMap
op wat er binnen twee kilometer is: supermarkten, scholen, kinderopvang, huisarts, apotheek,
treinstation, bushaltes, speeltuinen, horeca, parken, water en de dichtstbijzijnde snelwegoprit,
met de afstand. Dat wordt per postcodegebied bewaard, dus de tweede keer is het direct klaar.

### Bod en traject

In hetzelfde venster houd je per woning bij wat er speelt: een bod dat je hebt uitgebracht, een
tegenbod dat je kreeg, een reactie van de makelaar, of een bezichtiging. Je kunt er een bedrag en
een datum bij zetten. Alles komt in een tijdlijn te staan, met daarboven hoe vaak de vraagprijs
sinds het begin is aangepast.

### Kaart

Alle woningen die binnen je filters passen, als stippen op de kaart. Groen is een gewone woning,
oranje is aanbod dat geen woning is (park, garage, kavel). De blauwe punt is het Mediapark. De
stippellijn is 45 minuten rijden in alle richtingen; het vlak eromheen laat zien welk deel je met
de filters hebt overgehouden. Klik op een stip voor de prijs en een link naar de details.

**Warmtebeeld** kleurt de kaart naar waar het meeste aanbod staat: lichter blauw is weinig, diep
blauw is veel. Handig om te zien welke plaatsen het meeste keus bieden voor je geld.

**Zelf een gebied tekenen** laat je met een paar klikken een veelhoek op de kaart zetten. Daarna
vraagt de app om een naam, en zoekt hij alleen nog binnen dat gebied — ook als dat buiten de
rijtijdcirkel valt. Je vindt je gebieden terug in het filterpaneel onder **Zelfgetekend gebied**.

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
- **Melden bij prijsdaling** — of je een bericht wilt als een woning zakt, en vanaf welk bedrag.
- **Maandlasten** — de rente, looptijd en eigen inleg waarmee de app bij elke woning het bruto
  maandbedrag uitrekent. Filteren op een maximaal maandbedrag doe je bij de filters.
- **Foto's en bronnen** — hoeveel foto's de app per ronde zelf bewaart, of lege postcodegebieden
  overgeslagen mogen worden, of Marktplaats als tweede bron meedoet, en knoppen om foto's op te
  halen of oude beelden op te ruimen.
- **Gebruikers** — accounts met een eigen rol (zie onderaan).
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
de server gehaald. De app controleert bij elke woning of de foto er nog is, en haalt de beelden die
er nog wél zijn één keer zelf op zodat ze niet meer kunnen verdwijnen. Met **alleen woningen met een
werkende foto** zie je alleen kaarten met een echt beeld.

Verder zit er standaard een ondergrens van € 50.000 in het prijsfilter: daaronder zit in dit gebied
geen enkel huis. De grens is aan te passen onder **Meer filters**.

Woningen die uit de verkoop verdwijnen, blijven nog even in de database staan met de aantekening dat
ze waarschijnlijk verkocht zijn. Standaard zie je ze niet; met **ook verkochte woningen tonen** haal
je ze terug.

## De uitkomst delen

Met **Download als spreadsheet (CSV)** krijg je alles wat nu in beeld staat als bestand dat je in
Excel of Google Sheets kunt openen — met de bronlink erbij, zodat je ze allemaal kunt terugvinden.

Met **PDF-rapport van deze selectie** maakt de app een net rapport: per woning een foto, het
adres, de prijs, het aantal m², de prijs per m², de rijtijd en de maandlasten, met achteraan alle
links naar de bron. Heb je net woningen aangevinkt om te vergelijken, dan gaat het rapport over die
woningen; anders over je huidige selectie.

## Met meer mensen zoeken

Standaard werkt de app met één beheerderswachtwoord. Onder **Beheer → Gebruikers** kun je
accounts toevoegen: een **beheerder** mag alles, een **kijker** mag zoeken, de kaart gebruiken en
favorieten en biedingen bijhouden, maar niet aan de instellingen komen. Zodra er één account is,
logt iedereen met een eigen naam en wachtwoord in.
