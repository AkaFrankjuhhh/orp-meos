# ORP-burgerregister in MEOS

De pilot werkt alleen op [het afgeschermde MEOS](https://meos.orpoverheid.nl). De bestaande Discord-rollen, actieve koppeling met het personeelsportaal en MEOS-rechten blijven vereist. De openbare LSPD-demo gebruikt uitsluitend fictieve gegevens. Gebruikers buiten de pilot behouden de databron uit `MEOS_DATA_SOURCE`.

## Inschakelen op de MEOS-server

1. Vraag een aparte sleutel met alleen het recht `citizen.basic`. Zet de sleutel uitsluitend in de lokale `.env` van de MEOS-service.
2. Voeg de twee regels hieronder toe. Vervang de voorbeelden, zonder aanhalingstekens of het woord Bearer. Voor meerdere gebruikers scheid je de persoonlijke Discord-ID’s met komma’s. Laat `MEOS_DATA_SOURCE` en de overige instellingen staan.

```dotenv
MEOS_ORP_DISCORD_IDS=JE_DISCORD_GEBRUIKERS_ID
ORP_API_KEY=JE_NIEUWE_MEOS_SLEUTEL
```

3. Voer in `/opt/orp/meos` de opdracht `node scripts/meos-check-orp.js` uit. Deze stuurt een fictieve zoekterm en toont geen burgergegevens. Controleer bij een fout de sleutel, de scope en de verbinding met het portaal.
4. Herstart `orp-meos.service` na een geslaagde controle. Meld je opnieuw aan met het gekoppelde account. Het dashboard meldt dat personen op aanvraag worden opgehaald. Test zoeken en het openen van een eigen testpersonage. Controleer bij een tweede account buiten de lijst dat de oorspronkelijke bron zichtbaar blijft.
5. Uitschakelen kan door `MEOS_ORP_DISCORD_IDS` leeg te maken, de sleutel te verwijderen en de service te herstarten. Bestaande pilotregistraties blijven apart bewaard.

## Wat de koppeling doet

- MEOS gebruikt aan de serverkant uitsluitend de leesroute `GET /api/v1/citizens` uit de [ORP API-documentatie](https://portal.oranjestadrp.nl/api-documentatie). Geen databaseverbinding met FiveM en geen schrijfacties in de stad.
- Zoeken kan vanaf drie naamtekens of met een volledig BSN of vingerafdruknummer. Met acht losse cijfers in 'Alles' zoekt MEOS in beide velden. Kies het veld om één aanvraag te doen. Bij tien resultaten kun je de naam verfijnen. Geboortedatum is een profielveld.
- Na 280 ms zonder invoer start de aanvraag. Gelijke aanvragen worden samengevoegd. Het proces hergebruikt treffers tot 30 seconden en lege resultaten 3 seconden. Maximaal 50 aanvragen per minuut per proces. Bij een storing blijven de testdossiers bewaard.
- Het BSN is de dossiersleutel. Zonder bruikbaar BSN is een resultaat alleen leesbaar in de zoeklijst. De server controleert het gekozen BSN bij het ophalen van een profiel en bij gekoppelde registraties.
- De pilot bewaart PV’s, notities, strafbladen en boetes lokaal in het bestand met achtervoegsel `.orp-pilot.json` naast `MEOS_CASE_DATA_PATH`, ook als de reguliere MEOS-omgeving PostgreSQL gebruikt. Standaard is dit `meos-case-data.json.orp-pilot.json`. De service moet kunnen schrijven in die map. Beperk toegang en neem dit bestand mee in de beveiligde backups. Een boete in de pilot schrijft geen geld af in FiveM.
- Het burgerregister levert geen voertuigen, huisvesting, rijbewijzen of signaleringen. Voor voertuigen is een aparte bron met een betrouwbare koppeling tussen kenteken en personage nodig. Het Discord-account van de ingelogde agent is geen sleutel voor de voertuigen van een burger.
