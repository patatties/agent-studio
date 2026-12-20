# Werken aan Agent Studio

Deze notities zijn voor een agent (of mens) die dit project overneemt. Wat het product doet en hoe je het installeert,
staat in de [README](README.md). Hier staat hoe er gewerkt wordt en wat je niet uit de code haalt.

De opstelling van de eigenaar (adres van het dashboard, welke computers, Hermes) staat niet in git. Die staat lokaal in
`CLAUDE.local.md` naast dit bestand, als die er is. Deze repository is openbaar: zet daar geen adressen, tokens of paden van iemand.

## Werkafspraken

- **Alles in het Nederlands**: teksten in het dashboard, README, commentaar in de code, commits en pull requests.
  Schrijf voor een gebruiker, niet voor een programmeur: "wacht op jou", niet "awaiting input".
- **Eén pull request per wijziging**, met een titel die zegt wat de gebruiker ziet, zoals
  "Koffiehoek: tafelvoetbal en dartbord voor paartjes". Kijk naar de laatste commits op main voor de toon.
- **Een PR-beschrijving** heeft kopjes als *Wat verandert er*, *Getest* en, als het spannend is, *Risico bij mergen*.
  Zet erbij wat je niet kon testen.
- **Elke merge naar main is meteen een release.** `.github/workflows/release.yml` maakt de volgende minor-versie
  (v1.34.0 → v1.35.0) en `image.yml` bouwt de Docker-image. Dashboards met de `updater` uit `compose.yaml` hebben
  hem binnen 5 minuten. Merge dus niets wat half af is.
- **Tests**: `npm test` (Node 18 of nieuwer, ook bij elke PR). CI controleert ook dat het script in `index.html` parseert.
  Voeg bij logica in `server.js`, `hook.js`, `quota.js` of `statusline.js` een test toe in `test/`.
- **UI-wijzigingen**: bekijk ze echt. Start `node server.js` en `node demo.js --fast` en maak een schermafbeelding.
  De galerij met poppetjes staat op `/#sprites`.
- **Werk de README bij** als je iets verandert wat de gebruiker merkt, en ook de uitleg achter **?** in `index.html`.

## Hoe het in elkaar zit

- **De plugin is bewust dun.** `hook.js` stuurt alleen ruwe gegevens door, en alle logica zit in `server.js`.
  Zo komen nieuwe functies binnen via de image, zonder dat iemand Claude Code opnieuw hoeft te starten.
  Verander de plugin alleen als het niet anders kan, want gebruikers moeten hem zelf bijwerken (`/reload-plugins` of een nieuwe sessie).
- `hook.js` faalt altijd stil en wacht nooit lang (timeout 5 s). Een fout in de hook mag een Claude-sessie nooit hinderen.
- `server.js` is één bestand zonder framework, met `index.html` als hele frontend (canvas, pixel-art). Er is één
  dependency (`@anthropic-ai/sdk`), voor de samenvattingen in projecttaal. Houd het zo licht.
- Gegevens staan in `AGENT_STUDIO_DATA` (in Docker het volume `studio-data`): projecten, stats en eigen projectnamen.
- `project-names.json` koppelt mapnamen aan de projectnamen uit de Claude-app.
- `hermes.js` vertaalt de webhooks van Hermes Agent naar dezelfde events als de Claude Code-hooks (`/hermes`).
- `openrouter.js` vult het OpenRouter-bord, als er een sleutel is.

## Het plan-quotum (Claude-bord)

Hier is het vaakst iets misgegaan. Kortom:

- Claude Code geeft `rate_limits` (5 uur en week) alleen aan de **statusregel**, alleen in de **terminal**, alleen voor
  Pro/Max/Ultra, en pas na het eerste antwoord in een sessie. Hooks krijgen het niet.
- In de **desktopapp en VS Code draait geen statusregel**. Daarom start `hook.js` hooguit eens per 2 minuten `quota.js` op de achtergrond.
  Dat script leest de login van Claude Code en vraagt `api.anthropic.com/api/oauth/usage` op, hetzelfde als `/usage`.
  Die API is niet officieel gedocumenteerd. De token gaat alleen naar Anthropic, het dashboard krijgt alleen percentages en resettijden.
- `quota.js` vernieuwt een verlopen login niet. Vernieuwt Claude Code hem niet, dan blijft het laatste cijfer op het bord staan.
- Het **ChatGPT-quotum** (Codex) heeft geen API: `chatgpt-quota.js` leest de laatste `rate_limits`-regel uit het nieuwste
  sessiebestand van Codex (`~/.codex/sessions/…`), `hook.js` start het hooguit eens per 2 minuten, en de server bewaart het
  in `chatgpt.json` en toont het in `#gpt` onder OpenRouter. Alleen percentages en resettijden gaan naar de server.
- Het 5-uursvenster kan leeg terugkomen. Het bord toont dan alleen de week.
- De statusregel (`statusline.js`) wordt door de plugin bij een sessiestart vanzelf aangezet (met een backup van `settings.json`).
  Een bestaande statusregel draait mee via `next` in de config.
- Blijft het bord op "onbekend" of "Even geduld", kijk dan eerst of de computer de **nieuwste plugin** heeft.

## Valkuilen

- Draai je zelf een testserver (`node server.js`), kies dan een andere poort dan 4711 en stuur er geen nepdata naar
  een server waarvan je niet zeker weet dat hij van jou is. Stop hem als je klaar bent.
- `node install.js` zet de hooks zonder plugin. Gebruik dat nooit tegelijk met de plugin, want dan komt elk event dubbel binnen.
- Ideeën die al geprobeerd en weer weggehaald zijn: een takenbord in het kantoor (#12, weg in #22), berichten en goedkeuren
  vanuit het kantoor (#13 en #37, weg in #39: het kantoor kijkt alleen mee), losse kamers per project (weg in #45: één open kantoor).
  Lees de PR's voordat je zoiets terugbrengt.
