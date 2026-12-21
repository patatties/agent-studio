# Agent Studio

Agent Studio laat live zien waar je agents in Claude Code, Codex en Hermes aan werken.

![De werkvloer van Agent Studio](kantoor.png)

## Kantoor en Overzicht

Elke agent heeft een eigen avatar. Je herkent dezelfde figuur op de werkvloer en op de kaart in Overzicht. Open `/#sprites` om alle 79 avatars met hun verschillende gezichtsuitdrukkingen te bekijken.

Bij het openen haalt het dashboard direct de actuele stand op. Als de liveverbinding stilvalt, vraagt het dashboard de stand regelmatig opnieuw op zolang het tabblad zichtbaar is.

**Kantoor** opent standaard. Elke verdieping heeft acht bureaus. Zodra er te weinig bureaus zijn, verhuist het grootste team naar de vergaderzaal. Daar zijn vier laptops en twee plekken bij het whiteboard. Grotere teams gebruiken ook de bureaus. Is er dan nog ruimte tekort, dan wissel je onderaan van verdieping. Klik op een agent om zijn opdracht en laatste stappen te bekijken. Beweeg over een projectnaam voor de cijfers van vandaag of klik om het project te hernoemen. Projecten met dezelfde naam vormen één team.

- Het lampje is geel tijdens het werk, blauw tijdens het nadenken, rood als iemand op je wacht en groen als het werk klaar is. Bij een fout blijft het lampje rood. Met `W` ga je naar de volgende agent die wacht.
- Een envelop gaat van de opdrachtgever naar een helper en weer terug. Na 30 seconden rust is er plaats voor zes agents in de kantine linksboven: twee zitplaatsen aan het ronde tafeltje en vier staanplaatsen bij de bar. Na 15 minuten gaan ze naar huis. Met een nieuwe opdracht komen ze terug.
- Met het kruisje haal je een afgeronde agent van de vloer. Dat verandert niets aan de sessie zelf. Geef opdrachten, antwoorden en toestemming in de app van de agent.
- Klik op het serverhok voor de resterende quota, resettijden en kosten. De meters op de rekken tonen het gebruikte weekquotum van Claude en ChatGPT en het verbruikte tegoed van OpenRouter. Een streepje betekent dat de stand onbekend is.

**Overzicht** toont alle agents, ook wie al naar huis is. Filter op **Bezig**, **Wacht op jou** of **Klaar**. De klok op een kaart toont de tijd sinds de laatste stap. Naast de kaarten vind je het verbruik en de zes recentste gebeurtenissen. Op je telefoon staan de kaarten ook onder de werkvloer. Met **Inzoomen** kun je door het kantoor schuiven.

**Team** (`T`) toont wie voor wie werkt. **Logboek** (`L`) toont de gebeurtenissen en **Week** (`S`) de cijfers per project over de afgelopen 14 dagen. Met `F` bekijk je één project. Rechtsboven regel je geluid en meldingen en vind je de uitleg onder **?**.

Het bestaat uit twee delen: een **plugin** die in Claude Code meldt wat er gebeurt, en een **dashboard** dat het laat zien.

## 1. Plugin installeren

In Claude Code in je terminal (niet in de chat op claude.ai):

    /plugin marketplace add patatties/agent-studio
    /plugin install agent-studio@agent-studio

Of vanuit je shell: `claude plugin marketplace add patatties/agent-studio` en daarna `claude plugin install agent-studio@agent-studio`.
In de desktop-app (tabblad Code) kan het ook via **+** → **Add plugins**, nadat je de marketplace hebt toegevoegd.
De plugin draait `node`, dus Node.js 18 of nieuwer moet op die computer staan.

De hooks gelden daarna voor al je projecten. Zonder draaiend dashboard merken je sessies er niets van.

Sessies die al openstonden doen mee zodra je daarin `/reload-plugins` typt; ze verschijnen bij hun volgende actie.
Bij de start van elke sessie meldt de plugin ook alle projecten
waar je de afgelopen 30 dagen met Claude Code aan werkte, zodat ze meteen bekend zijn in het dashboard.

Elke gebruiker installeert de plugin in zijn eigen Claude Code, met zijn eigen account; het dashboard ziet alleen wat de hooks melden.

## 2. Dashboard starten

Met Docker hoef je niets te bouwen: download alleen [`compose.yaml`](compose.yaml) (of clone deze repository) en start:

    docker compose up -d

Open daarna http://localhost:4711. Docker haalt de kant-en-klare image `ghcr.io/patatties/agent-studio:latest` op
(voor Intel/AMD en ARM, dus ook een Raspberry Pi of Synology). Je projecten blijven bewaard in het volume `studio-data`.

Liever de image van Docker Hub? Zet in een `.env`-bestand naast `compose.yaml`:

    AGENT_STUDIO_IMAGE=<docker-hub-gebruiker>/agent-studio:latest

Zelf bouwen uit de broncode kan ook: `docker compose up -d --build`. Of zonder Docker (Node.js 18 of nieuwer): `node server.js`.

Voorbeeld bekijken zonder echte sessies: `node demo.js` (iedereen naar huis: `node demo.js --end`).

## Bijwerken

Dat gaat vanzelf:

- **Dashboard:** de dienst `updater` in `compose.yaml` kijkt elke 5 minuten of er een nieuwe image is, en herstart het dashboard alleen als dat zo is.
  Een ander interval kies je met `AGENT_STUDIO_UPDATE_EVERY=3600` (seconden) in `.env`. Met de hand kan ook: `docker compose pull && docker compose up -d`.
- **Plugin:** zet automatisch bijwerken eenmalig aan. Dat kan via `/plugin`, tabblad Marketplaces, of door in `~/.claude/settings.json`
  bij `extraKnownMarketplaces` → `agent-studio` de regel `"autoUpdate": true` toe te voegen. Claude Code haalt dan bij het starten de nieuwste versie op.
  Met de hand: `claude plugin marketplace update agent-studio` en `claude plugin update agent-studio@agent-studio`.
  Sessies die al draaien houden de oude plugin tot je daar `/reload-plugins` typt of een nieuwe sessie start.

Je projecten blijven bij het bijwerken bewaard. Een vaste versie gebruiken in plaats van `latest`:
zet `AGENT_STUDIO_IMAGE=ghcr.io/patatties/agent-studio:1.2` in `.env` (versies verschijnen zodra er een tag `v1.2.0` is gemaakt).

## Quotumring (Pro, Max en Ultra)

Rechtsboven staat een ring met je plan-quotum: het weekverbruik, het 5-uursvenster, wanneer ze resetten en de token-burn van het laatste uur.
Claude Code geeft dat quotum alleen aan de statusregel door, niet aan hooks. Typ daarom één keer `/agent-studio:quota` in Claude Code:
Claude zet dan de Agent Studio-statusregel aan in `~/.claude/settings.json`. Had je al een statusregel, dan draait die gewoon mee.
Daarna verschijnt onderin Claude Code `Agent Studio · week 74% · 5u 23%` en vult de ring zich na het eerstvolgende antwoord.

## ChatGPT-quotum (Codex)

Onder het Claude-bord staat **ChatGPT-quotum**: het weekvenster en het 5-uursvenster van je ChatGPT-abonnement,
zoals Codex ze kent, met dezelfde balken en resettijden. Er is niets voor in te stellen: Codex schrijft na elke beurt
de limieten in zijn sessiebestand (`~/.codex/sessions/…`), en `chatgpt-quota.js` (dat `hook.js` hooguit eens per
2 minuten op de achtergrond start) leest daar de laatste uit en stuurt alleen de percentages en resettijden naar `/quota`.
Staat de server op dezelfde computer als Codex, dan leest hij `~/.codex` zelf elke minuut.

- Nog geen cijfers? Het bord zegt *Even geduld* tot Codex op deze computer een beurt heeft gedraaid, of tot de plugin
  (`hook.js`) bijgewerkt is (`claude plugin marketplace update agent-studio` en `claude plugin update agent-studio@agent-studio`).
- Handmatig een keer sturen: `node chatgpt-quota.js` (met `AGENT_STUDIO_URL` en `AGENT_STUDIO_TOKEN` in de omgeving).

## Hermes Agent erbij (bijvoorbeeld met DeepSeek)

Draait er ook een [Hermes Agent](https://github.com/NousResearch/hermes-agent) (CLI of gateway), dan kan die in hetzelfde kantoor.
Hermes meldt zich met zijn eigen *outbound webhooks*: geen plugin of script nodig. Zet dit in `~/.hermes/config.yaml`
(heb je al een blok `hooks:`, voeg dan alleen `outbound:` toe):

```yaml
hooks:
  outbound:
    - name: agent-studio
      url: http://127.0.0.1:4711/hermes
      events: [on_session_start, pre_llm_call, post_api_request, pre_tool_call, post_tool_call,
               on_human_input_request, on_human_input_resolved, subagent_start, subagent_stop,
               post_llm_call, on_session_end, agent_loop_stopped, on_session_finalize]
      timeout: 5
      # Alleen als het dashboard een toegangscode heeft: zet AGENT_STUDIO_TOKEN=dezelfde-code in ~/.hermes/.env
      # secret_env: AGENT_STUDIO_TOKEN
```

Start daarna een nieuwe Hermes-sessie (of herstart de gateway). `hermes hooks list` laat zien of het doel er staat.

- Een Hermes-agent krijgt een bureau zoals elke Claude-agent, met **Hermes** voor zijn rol. Op het kaartje staat het model
  (bijvoorbeeld `deepseek-chat`). Helpers die hij met `delegate_task` inzet, schuiven aan als collega's.
- Opdrachten, wijzigingen, testrondes, tokens, mislukte stappen en fouten bij het model tellen gewoon mee in de cijfers van dat project.
- Wacht Hermes op toestemming of een antwoord, dan zwaait hij en knippert zijn lampje rood; antwoorden doe je in Hermes zelf.
- Draait het dashboard ergens anders, vervang dan `127.0.0.1` door dat adres. Hermes waarschuwt bij `http://`; binnen je eigen netwerk kan dat geen kwaad.

## Dashboard op een thuisserver

Zo kunnen meerdere computers naar hetzelfde kantoor melden.

1. Zet op de server een toegangscode in een `.env`-bestand naast `compose.yaml`: `AGENT_STUDIO_TOKEN=kies-iets-langs`
2. Zet in hetzelfde `.env`-bestand ook `AGENT_STUDIO_BIND=0.0.0.0` en start met `docker compose up -d`.
3. Stel op elke computer de plugin in via `/plugin`, tabblad Installed, `agent-studio`, **Configure options**:
   het adres (bijvoorbeeld `http://thuisserver:4711`) en dezelfde toegangscode.
   Of zet ze in `~/.claude/settings.json`, die gaan voor op de plugin-instellingen:
   `"env": { "AGENT_STUDIO_URL": "http://thuisserver:4711", "AGENT_STUDIO_TOKEN": "kies-iets-langs" }`
4. Open het dashboard eenmalig als `http://thuisserver:4711/?token=kies-iets-langs`; daarna onthoudt de browser de code.

De verbinding is niet versleuteld. Gebruik dit alleen binnen je eigen netwerk, of zet er een reverse proxy met HTTPS voor.

## Zonder plugin

`node install.js` zet dezelfde hooks rechtstreeks in `~/.claude/settings.json` (met backup); `node install.js --uninstall` haalt ze weg.
Gebruik dit niet tegelijk met de plugin, anders komt elk event dubbel binnen.

## Hoe het werkt

De plugin is bewust dun: hij geeft alleen ruwe gegevens door. Alle logica zit in het dashboard, dus nieuwe functies
komen binnen via de image en de updater, zonder dat je Claude Code opnieuw hoeft te starten.

- `hook.js` krijgt elke gebeurtenis van Claude Code en stuurt die door, samen met het einde van het transcript, de namen in de betrokken mappen en (bij de start van een sessie) je recente projecten.
- `server.js` houdt per agent bij wat die denkt en doet en streamt dat naar de browser. Bekende projecten staan in `data/projects.json`
  (in Docker: het volume `studio-data`). Een rustig project vergeten: beweeg over het naambordje en klik op ×.
- `chatgpt-quota.js` leest het ChatGPT-quotum (Codex) uit de sessiebestanden van Codex; het dashboard bewaart het in `chatgpt.json` naast `quota.json`.
- `index.html` tekent het kantoor. Werkende en nadenkende agents zitten met hun rug naar je toe. Hun monitor toont groene coderegen, die stilstaat bij verminderde beweging. Wie op invoer wacht, kijkt je aan. Elke developer heeft een van de 79 avatars (`SP` in `index.html`); `server.js` kiest bij een nieuwe agent een vrije naam uit dezelfde lijst (`NAMES`), zodat naam en uiterlijk bij elkaar horen. `/#sprites` toont de hele galerij.
- `.github/workflows/image.yml` bouwt bij elke push naar `main` en elke tag `v*` een image voor amd64 en arm64 en zet die op
  `ghcr.io/patatties/agent-studio`, en ook op Docker Hub als de secrets hieronder bestaan. Pull requests worden alleen gebouwd, niet gepubliceerd.

`hermes.js` vertaalt de webhooks van Hermes Agent (op `/hermes`) naar dezelfde events als de Claude Code-hooks.

`/health` geeft de status van het dashboard als JSON (zonder toegangscode; Docker gebruikt het als healthcheck),
`/stats` de cijfers van de afgelopen 14 dagen. Tests draaien met `npm test` (Node 18 of nieuwer), ook bij elke pull request.

Instellingen via omgevingsvariabelen: `AGENT_STUDIO_PORT`, `AGENT_STUDIO_HOST`, `AGENT_STUDIO_TOKEN`, `AGENT_STUDIO_DATA`,
en voor de hook zonder plugin `AGENT_STUDIO_URL`.

## Images publiceren op Docker Hub (voor de beheerder)

De workflow publiceert altijd naar GitHub Container Registry. Docker Hub komt erbij zodra je twee secrets toevoegt:

1. Maak op Docker Hub een access token aan (Account settings → Personal access tokens, rechten *Read & Write*).
2. Ga in deze repository naar Settings → Secrets and variables → Actions en voeg toe:
   `DOCKERHUB_USERNAME` (je Docker Hub-gebruikersnaam) en `DOCKERHUB_TOKEN` (het token).
3. Start de workflow opnieuw via Actions → Docker-image → Run workflow, of push naar `main`.
   De image verschijnt als `<gebruikersnaam>/agent-studio` met de tags `latest`, `sha-…` en bij een versietag `1.2.3` en `1.2`.

Elke merge naar `main` wordt vanzelf een release (de volgende minor-versie, bijvoorbeeld `v1.3.0`), met images `1.3.0` en `1.3`.
Met de hand kan ook: `git tag v1.2.0 && git push --tags`.

## OpenRouter-statusbord

Rechtsboven staat altijd een **OpenRouter**-bord. Zonder sleutel zegt het "Niet ingesteld". Klik op **Sleutel invoeren** (of later op ⚙)
en plak je sleutel. Die wordt op de server bewaard in de datamap (`openrouter-keys.json`) en nooit meer aan de browser getoond.
Het bord ververst elke 5 minuten.

- **API-sleutel**: kosten vandaag, deze week en deze maand (UTC). Voor de 30 dagen bewaart het dashboard elke dag het totaal
  en rekent zelf terug; de eerste 30 dagen telt het vanaf de eerste meting.
- **Management-sleutel** (optioneel, maak je op openrouter.ai bij de sleutels): het tegoed van je account, en via
  OpenRouter's activiteitenoverzicht meteen de echte kosten en tokens van de laatste 30 dagen, per dag en met het duurste model.

Liever via de omgeving? Zet `OPENROUTER_API_KEY` en eventueel `OPENROUTER_MANAGEMENT_KEY` in het bestand `.env` naast
`compose.yaml`. Let op: een `compose.yaml` van vóór deze versie geeft die variabelen niet door aan de container. Haal dan de
nieuwe `compose.yaml` op, of gebruik de knop in het dashboard.

## Claude-bord

Het **Claude**-bord bij Verbruik toont vooral hoeveel quotum je nog over hebt, voor de week en het 5-uursvenster,
en wanneer het weer vol is. Daaronder klein de kosten van je sessies (op een abonnement een schatting van wat het via de API
zou kosten) en de tokens van vandaag.

De plugin haalt dat quotum zelf op, ook in de desktopapp: bij je acties in Claude, hooguit eens per 2 minuten, met de login
die Claude Code al op je computer heeft (hetzelfde als `/usage`). Die login gaat alleen naar api.anthropic.com; het dashboard
krijgt alleen de percentages en resettijden. Draait er een statusregel, dan komt het quotum daar ook vandaan.
Het quotum bestaat alleen voor Pro-, Max- en Ultra-abonnementen.
