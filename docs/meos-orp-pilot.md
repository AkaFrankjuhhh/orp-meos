# ORP-burgerregister in MEOS

Alleen [MEOS](https://meos.orpoverheid.nl) gebruikt deze koppeling. Discord, een geldige MEOS-rol, een actief gekoppeld personeelsprofiel en leesrechten blijven verplicht. De openbare LSPD-demo heeft geen toegang.

| Instelling | Toegang |
| --- | --- |
| `MEOS_ORP_SEARCH_ALL=true` | Alle bevoegde MEOS-leden kunnen zoeken en het basisprofiel openen. |
| `MEOS_ORP_SEARCH_ALL=false` of ontbrekend | Alleen de pilotlijst gebruikt het burgerregister. Andere accounts behouden `MEOS_DATA_SOURCE`. |
| `MEOS_ORP_DISCORD_IDS` | Deze persoonlijke Discord-ID’s behouden ook de pilotwerkplek met dossiers binnen hun bestaande rechten. Een lege lijst geeft niemand pilotdossiers. |

Zoektoegang geeft geen toegang tot pilotregistraties, signaleringen, mededelingen of PV’s. Het gewone MEOS houdt zijn eigen notities en PV’s. De knoppen onder Snel zoeken en de lijst Recent geopend staan per inlogsessie in het geheugen. Tabbladen met dezelfde sessie delen die lijsten. Het algemene auditlog bewaart de actie en uitvoerder zonder de zoekterm of het BSN. Het aparte pilotlog registreert geopende pilotprofielen voor bevoegde beheerders.

## Inschakelen op de MEOS-server

1. Gebruik een serversleutel met het recht `citizen.basic`. Laat een bestaande `ORP_API_KEY` en pilotlijst staan.
2. Zet in `/opt/orp/meos/.env` de volgende regel om zoeken voor alle bevoegde leden toe te staan.

```dotenv
MEOS_ORP_SEARCH_ALL=true
```

3. Voer in `/opt/orp/meos` de opdracht `node scripts/meos-check-orp.js` uit. Deze stuurt een fictieve zoekterm en toont geen burgergegevens. Controleer bij een fout de sleutel en de verbinding met het portaal.
4. Herstart `orp-meos.service`. Test met een account buiten de pilotlijst dat zoeken en het basisprofiel werken en dat er geen pilotdossiers verschijnen. Test afzonderlijk met een pilotaccount.
5. Zet `MEOS_ORP_SEARCH_ALL=false` en herstart de service om terug te gaan naar de pilotlijst. Wis voor volledige uitschakeling ook `MEOS_ORP_DISCORD_IDS` en de MEOS-sleutel. Bestaande pilotregistraties blijven apart bewaard.

## Wat de koppeling doet

- MEOS gebruikt aan de serverkant uitsluitend de leesroute `GET /api/v1/citizens` uit de [ORP API-documentatie](https://portal.oranjestadrp.nl/api-documentatie). Geen databaseverbinding met FiveM en geen schrijfacties in de stad.
- Zoeken kan vanaf drie naamtekens of met een volledig BSN of vingerafdruknummer. Met acht losse cijfers in 'Alles' zoekt MEOS in beide velden. Kies het veld om één aanvraag te doen. Bij tien resultaten kun je de naam verfijnen. Geboortedatum is een profielveld.
- Na 280 ms zonder invoer start de aanvraag. Gelijke aanvragen worden samengevoegd. Het proces hergebruikt treffers tot 30 seconden en lege resultaten 3 seconden. Maximaal 50 aanvragen per minuut per proces. Bij een storing blijven de testdossiers bewaard.
- Het BSN is de dossiersleutel. Zonder bruikbaar BSN is een resultaat alleen leesbaar in de zoeklijst. De server controleert het gekozen BSN bij het ophalen van een profiel en bij gekoppelde registraties.
- De pilot bewaart standaard PV’s, notities, strafbladen en boetes lokaal in het bestand met achtervoegsel `.orp-pilot.json` naast `MEOS_CASE_DATA_PATH`, ook als de reguliere MEOS-omgeving PostgreSQL gebruikt. Standaard is dit `meos-case-data.json.orp-pilot.json`. De service moet kunnen schrijven in die map. Beperk toegang en neem dit bestand mee in de beveiligde backups. Een boete in de pilot schrijft geen geld af in FiveM.
- Het burgerregister levert geen voertuigen, huisvesting, rijbewijzen of signaleringen. Voor voertuigen is een aparte bron met een betrouwbare koppeling tussen kenteken en personage nodig. Het Discord-account van de ingelogde agent is geen sleutel voor de voertuigen van een burger.

## Werkoverzicht en bevoegdheden

- Zoekopdrachten en geopende profielen blijven per sessie in het geheugen, maximaal tien per lijst. Een typefout kan een tweede zoekopdracht met de eerste drie letters geven. MEOS markeert mogelijke overeenkomsten en koppelt nooit automatisch op naam. Een geopend pilotprofiel controleert de identiteit elke minuut zolang de pagina zichtbaar is.
- Via **Presentatiemodus** open je een leeg formulier met vijf onderdelen. Het verstuurt geen invoer. Sluit het venster om de invoer te wissen. Het gewone dashboard kan echte persoonsgegevens tonen. Open het presentatievenster voordat je je scherm deelt.
- Elke schrijfgerechtigde pilotgebruiker kan een signalering met een reden en eventueel een eindtijd plaatsen. De vijf categorieën zijn lokaal. Het overzicht arrestatiebevelen telt uitsluitend actieve bevelen.
- De bestaande beheerrollen (kader, korpsleiding en OVJ) kunnen mededelingen beheren, signaleringen intrekken, verwijderde registraties terugzetten en historie inzien. Het pilotlog bevat maximaal 5000 gebeurtenissen. De laatste 100 staan op de auditpagina. Alleen gebruikers met het afzonderlijke databronrecht zien de technische diagnose en kunnen de verbinding testen.
- Concepten worden na 1,4 seconde rust opgeslagen. Wacht op de bevestiging voordat je het tabblad sluit. Extra betrokkenen zijn tekstvelden. Een medeverbalisant krijgt geen extra inzagerecht. Een definitief PV bevat de gekoppelde opsteller, een tijdstip en een SHA-256-controlecode voor roleplay. De code is geen gekwalificeerde elektronische handtekening. Correcties gaan via een aanvullend PV. Kies Print / PDF en daarna de PDF-optie in de browser.
- Bij een strafblad kun je een toegankelijk definitief PV van dezelfde persoon kiezen. De strafregel is een voorstel op basis van actieve eerdere registraties per artikel. Controleer het voorstel. Voor de A5-schets telt een kalendermaand vanaf het servermoment van oplegging (UTC), begrensd tot de laatste dag van de volgende maand. Een nieuwe celstraf binnen de termijn verlengt de lopende termijn. Het archief wordt bij lezen berekend, er wordt niets gewist.
- Na 30 minuten inactiviteit vervalt de sessie. MEOS blokkeert meer dan 35 zoekopdrachten per minuut per sessie en meldt dit in de pilotgeschiedenis. Voor een gekoppeld account geldt daarnaast een gezamenlijke grens van 50 registerverzoeken per minuut voor zoekopdrachten en profielopvragingen over alle sessies binnen hetzelfde serverproces. Alleen gebruikers met toegang tot Databron mogen de beperkte sessiediagnostiek openen. Identieke toevoegingen binnen 30 seconden worden geweigerd. Elke schrijfactie blijft onder de bestaande CSRF- en rechtencontrole.

## Back-up en optionele PostgreSQL-opslag

Bij eerste gebruik controleert MEOS de dagkopie en daarna elk uur. De eerste kopie van een UTC-dag blijft staan in `<pilotbestand>.backups/JJJJ-MM-DD/pilot.json`. Kies eventueel een afgeschermde schrijfbare map met `MEOS_ORP_BACKUP_DIR`. Bij een storing meldt de service dit in het log. Controleer de datum onder Databron. Kopieën en verwijderde registraties worden in deze pilot niet automatisch gewist. Regel bewaartermijn, beperkte toegang en een externe back-up voor langdurig gebruik.

Laat `MEOS_ORP_DATABASE_URL` voor de normale proef leeg. Voor een afzonderlijke PostgreSQL-proef maak je eerst een afgeschermde lege database met een eigen gebruiker die een tabel mag maken. Stop MEOS en maak een kopie van het pilotbestand. Stel alleen `MEOS_ORP_DATABASE_URL` in op de verbindingsreeks van die database en start de service. Bij het eerste pilotverzoek maakt MEOS de tabel `meos_orp_workspace` aan en importeert eenmalig de JSON-inhoud als één JSONB-document. De toepassing gebruikt transacties met een rijvergrendeling. Controleer bestaande dossiers en de opslagsoort onder Databron. Bij een verbindingsprobleem stopt de bewerking. Het oude JSON-bestand krijgt na de overstap geen updates. Exporteer vóór terugschakelen de laatste inhoud. Gebruik voor herstel eerst een aparte testomgeving met een kopie van de gewenste dagversie.
