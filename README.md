# Agent Studio

Een live pixel-art kantoor waarin je per project ziet wat elke Claude Code-agent op dit moment denkt en doet.

![Het kantoor op een druk moment](docs/druk.png)

- Elk project is een kamer. Rustige projecten zijn kleine, donkere kamertjes met een leeg bureau.
- Komt er een agent bij, dan verschijnt er een bureau met een developer en groeit de kamer mee.
  Zijn meerdere projecten druk, dan duwen de kamers elkaars muren weg.
- Schakelt een lead een collega in, dan vliegt er een envelop heen; het resultaat vliegt terug.
- Is een lead klaar, klik dan op Goedkeuren en hij verdwijnt. Helpers verdwijnen vanzelf na het inleveren.
- Klik op een developer of tekstballon voor de hele gedachtenstroom.

Het bestaat uit twee delen: een **plugin** die in Claude Code meldt wat er gebeurt, en een **dashboard** dat het laat zien.

## 1. Plugin installeren

In Claude Code (vervang `<owner>/<repo>` door deze repository):

    /plugin install agent-studio --marketplace <owner>/<repo>

De hooks gelden daarna voor al je projecten. Zonder draaiend dashboard merken je sessies er niets van.

Bijwerken: `claude plugin marketplace update agent-studio` en daarna `claude plugin update agent-studio@agent-studio`.
Automatisch bijwerken zet je aan via `/plugin`, tabblad Marketplaces.

## 2. Dashboard starten

Met Docker:

    docker compose up -d --build

Of zonder Docker (Node.js 18 of nieuwer):

    node server.js

Open daarna http://localhost:4711. Bijwerken met Docker: `git pull && docker compose up -d --build`.

Voorbeeld bekijken zonder echte sessies: `node demo.js` (iedereen naar huis: `node demo.js --end`).

## Dashboard op een thuisserver

Zo kunnen meerdere computers naar hetzelfde kantoor melden.

1. Zet op de server een toegangscode in een `.env`-bestand naast `compose.yaml`: `AGENT_STUDIO_TOKEN=kies-iets-langs`
2. Verander in `compose.yaml` de poort naar `"4711:4711"` en start met `docker compose up -d --build`.
3. Stel op elke computer de plugin in met `/plugin configure agent-studio@agent-studio`:
   het adres (bijvoorbeeld `http://thuisserver:4711`) en dezelfde toegangscode.
4. Open het dashboard eenmalig als `http://thuisserver:4711/?token=kies-iets-langs`; daarna onthoudt de browser de code.

De verbinding is niet versleuteld. Gebruik dit alleen binnen je eigen netwerk, of zet er een reverse proxy met HTTPS voor.

## Zonder plugin

`node install.js` zet dezelfde hooks rechtstreeks in `~/.claude/settings.json` (met backup); `node install.js --uninstall` haalt ze weg.
Gebruik dit niet tegelijk met de plugin, anders komt elk event dubbel binnen.

## Hoe het werkt

- `hook.js` krijgt elke gebeurtenis van Claude Code, leest de laatste tekst van de agent uit het transcript en stuurt beide naar het dashboard.
- `server.js` houdt per agent bij wat die denkt en doet en streamt dat naar de browser. Bekende projecten staan in `data/projects.json`
  (in Docker: het volume `studio-data`). Een rustig project vergeten: beweeg over het naambordje en klik op ×.
- `index.html` tekent het kantoor. De developers worden per agent gegenereerd; `/#sprites` toont een galerij.
- `.github/workflows/image.yml` bouwt bij elke push naar `main` een image naar `ghcr.io/<owner>/<repo>`.

Instellingen via omgevingsvariabelen: `AGENT_STUDIO_PORT`, `AGENT_STUDIO_HOST`, `AGENT_STUDIO_TOKEN`, `AGENT_STUDIO_DATA`,
en voor de hook zonder plugin `AGENT_STUDIO_URL`.
