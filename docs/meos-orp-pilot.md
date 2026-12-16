# ORP-burgerregister in MEOS

De pilot werkt alleen op [het afgeschermde MEOS](https://meos.orpoverheid.nl). De bestaande Discord-rollen, actieve koppeling met het personeelsportaal en MEOS-rechten blijven vereist. De openbare LSPD-demo en de algemene demo starten met lege registers. De demo laadt ook geen eerder opgeslagen voorbeeldpersonen. Gebruikers buiten de pilot behouden de databron uit `MEOS_DATA_SOURCE`.

## Inschakelen op de MEOS-server

1. Vraag een aparte sleutel met alleen het recht `citizen.basic`. Zet de sleutel uitsluitend in de lokale `.env` van de MEOS-service.
2. Voeg de twee regels hieronder toe. Vervang de voorbeelden, zonder aanhalingstekens of het woord Bearer. Voor meerdere gebruikers scheid je de persoonlijke Discord-ID’s met komma’s. Laat `MEOS_DATA_SOURCE` en de overige instellingen staan.

```dotenv
MEOS_ORP_DISCORD_IDS=JE_DISCORD_GEBRUIKERS_ID
ORP_API_KEY=JE_NIEUWE_MEOS_SLEUTEL
```

3. Voer in `/opt/orp/meos` de opdracht `node scripts/meos-check-orp.js` uit. Deze stuurt een fictieve zoekterm en toont geen burgergegevens. Controleer bij een fout de sleutel, de scope en de verbinding met het portaal.
4. Herstart `orp-meos.service` na een geslaagde controle. Meld je opnieuw aan met het gekoppelde account. Het dashboard toont de ORP-pilot. Test zoeken en het openen van een eigen testpersonage. Controleer bij een tweede account buiten de lijst dat de oorspronkelijke bron zichtbaar blijft.
5. Uitschakelen kan door `MEOS_ORP_DISCORD_IDS` leeg te maken, de sleutel te verwijderen en de service te herstarten. Bestaande pilotregistraties blijven apart bewaard.

## Wat de koppeling doet

- MEOS gebruikt aan de serverkant uitsluitend de leesroute `GET /api/v1/citizens` uit de [ORP API-documentatie](https://portal.oranjestadrp.nl/api-documentatie). Geen databaseverbinding met FiveM en geen schrijfacties in de stad.
- Zoeken kan vanaf drie naamtekens of met een volledig BSN of vingerafdruknummer. Met acht losse cijfers in 'Alles' zoekt MEOS in beide velden. Kies het veld om één aanvraag te doen. Bij tien resultaten kun je de naam verfijnen. Geboortedatum is een profielveld.
- Na 280 ms zonder invoer start de aanvraag. Gelijke aanvragen worden samengevoegd. Het proces hergebruikt treffers tot 30 seconden en lege resultaten 3 seconden. Maximaal 50 aanvragen per minuut per proces. Bij een storing blijven de testdossiers bewaard.
- Het BSN is de dossiersleutel. Zonder bruikbaar BSN is een resultaat alleen leesbaar in de zoeklijst. De server controleert het gekozen BSN bij het ophalen van een profiel en bij gekoppelde registraties.
- De pilot bewaart standaard PV’s, notities, strafbladen en boetes lokaal in het bestand met achtervoegsel `.orp-pilot.json` naast `MEOS_CASE_DATA_PATH`, ook als de reguliere MEOS-omgeving PostgreSQL gebruikt. Standaard is dit `meos-case-data.json.orp-pilot.json`. De service moet kunnen schrijven in die map. Beperk toegang en neem dit bestand mee in de beveiligde backups. Een boete in de pilot schrijft geen geld af in FiveM.
- Het burgerregister levert geen voertuigen, huisvesting, rijbewijzen of signaleringen. Voor voertuigen is een aparte bron met een betrouwbare koppeling tussen kenteken en personage nodig. Het Discord-account van de ingelogde agent is geen sleutel voor de voertuigen van een burger.

## Werkoverzicht en bevoegdheden

- Zoekopdrachten en geopende profielen blijven per sessie in het geheugen, maximaal tien per lijst. Een typefout kan een tweede zoekopdracht met de eerste drie letters geven. MEOS markeert mogelijke overeenkomsten en koppelt nooit automatisch op naam. De open profielpagina controleert de identiteit elke minuut zolang de pagina zichtbaar is.
- Via **Presentatiemodus** open je een leeg formulier met vijf onderdelen. Het verstuurt geen invoer. Sluit het venster om de invoer te wissen. Het gewone dashboard kan echte persoonsgegevens tonen. Open het presentatievenster voordat je je scherm deelt.
- Elke schrijfgerechtigde pilotgebruiker kan een signalering met een reden en eventueel een eindtijd plaatsen. De vijf categorieën zijn lokaal. Het overzicht arrestatiebevelen telt uitsluitend actieve bevelen.
- De bestaande beheerrollen (kader, korpsleiding en OVJ) kunnen mededelingen beheren, signaleringen intrekken, verwijderde registraties terugzetten en historie inzien. Het pilotlog bevat maximaal 5000 gebeurtenissen. De laatste 100 staan op de auditpagina. Alleen gebruikers met het afzonderlijke databronrecht zien de technische diagnose en kunnen de verbinding testen.
- Concepten worden na 1,4 seconde rust opgeslagen. Wacht op de bevestiging voordat je het tabblad sluit. Extra betrokkenen zijn tekstvelden. Een medeverbalisant krijgt geen extra inzagerecht. Een definitief PV bevat de gekoppelde opsteller, een tijdstip en een SHA-256-controlecode voor roleplay. De code is geen gekwalificeerde elektronische handtekening. Correcties gaan via een aanvullend PV. Kies Print / PDF en daarna de PDF-optie in de browser.
- Bij een strafblad kun je een toegankelijk definitief PV van dezelfde persoon kiezen. De strafregel is een voorstel op basis van actieve eerdere registraties per artikel. Controleer het voorstel. Voor de A5-schets telt een kalendermaand vanaf het servermoment van oplegging (UTC), begrensd tot de laatste dag van de volgende maand. Een nieuwe celstraf binnen de termijn verlengt de lopende termijn. Het archief wordt bij lezen berekend, er wordt niets gewist.
- Na 30 minuten inactiviteit vervalt de sessie. MEOS blokkeert meer dan 35 zoekopdrachten per minuut per sessie en meldt dit in de pilotgeschiedenis. Identieke toevoegingen binnen 30 seconden worden geweigerd. Elke schrijfactie blijft onder de bestaande CSRF- en rechtencontrole.

## Back-up en optionele PostgreSQL-opslag

Bij eerste gebruik controleert MEOS de dagkopie en daarna elk uur. De eerste kopie van een UTC-dag blijft staan in `<pilotbestand>.backups/JJJJ-MM-DD/pilot.json`. Kies eventueel een afgeschermde schrijfbare map met `MEOS_ORP_BACKUP_DIR`. Bij een storing meldt de service dit in het log. Controleer de datum onder Databron. Kopieën en verwijderde registraties worden in deze pilot niet automatisch gewist. Regel bewaartermijn, beperkte toegang en een externe back-up voor langdurig gebruik.

Laat `MEOS_ORP_DATABASE_URL` voor de normale proef leeg. Voor een afzonderlijke PostgreSQL-proef maak je eerst een afgeschermde lege database met een eigen gebruiker die een tabel mag maken. Stop MEOS en maak een kopie van het pilotbestand. Stel alleen `MEOS_ORP_DATABASE_URL` in op de verbindingsreeks van die database en start de service. Bij het eerste pilotverzoek maakt MEOS de tabel `meos_orp_workspace` aan en importeert eenmalig de JSON-inhoud als één JSONB-document. De toepassing gebruikt transacties met een rijvergrendeling. Controleer bestaande dossiers en de opslagsoort onder Databron. Bij een verbindingsprobleem stopt de bewerking. Het oude JSON-bestand krijgt na de overstap geen updates. Exporteer vóór terugschakelen de laatste inhoud. Gebruik voor herstel eerst een aparte testomgeving met een kopie van de gewenste dagversie.
