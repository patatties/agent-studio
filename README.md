# Agent Studio

Een live pixel-art kantoor waarin je per project ziet wat elke Claude Code-agent op dit moment denkt en doet.

![Het kantoor op een druk moment](docs/druk.png)

- Het scherm is één groot, open kantoor met één werkvloer. Elk project dat bezig is, is een groepje bureaus in een eigen werkhoek, met lage kantoormuren eromheen die met de groep meegroeien; tussen de groepjes lopen looppaden als in een gewoon kantoor.
  Het bordje op elk bureau zegt aan welk project die agent werkt. Rustige projecten staan er niet.
- Schakelt een lead een collega in, dan vliegt er een envelop heen; het resultaat vliegt terug.
- Is een lead klaar, dan kun je hem met het kruisje van kantoor halen. Dat doet niets met Claude zelf. Helpers verdwijnen vanzelf na het inleveren.
- Klik op een developer of tekstballon voor de hele gedachtenstroom.
- Het kantoor kijkt alleen mee: je kunt er niets naar je agents sturen. Opdrachten geven, toestemming en antwoorden doe je in Claude zelf.
- Klik op het bordje op een bureau om het project een eigen naam te geven; beweeg erover voor de cijfers van vandaag. Projecten met dezelfde naam worden één team.
- Weet je niet wat je ziet? Klik rechtsboven op **?** (of druk op `?`) voor de uitleg. Bij je eerste bezoek opent die vanzelf.
- Beweeg over een developer voor een kaartje met rol, project, team, hoe lang hij al bezig is en zijn tokens.
- Het lampje op elk bureau zegt hoe het gaat: geel werkt, blauw denkt na, rood (knipperend) wacht op jou, groen klaar.
  Wie klaar is krijgt koffie; wie al minuten niets meldt krijgt **Zzz**.
- **Tien gezichtjes**: in de zone, nadenken (blik schuin omhoog), lezen, wacht op jou, blij, trots, gefrustreerd, gestrest, slaperig en verdrietig. Het gezicht volgt wat de agent doet.
- **Tekenfilmfiguren**: elke developer is één van de tachtig bekende figuren uit tekenfilms en series (SpongeBob, Pikachu, Homer Simpson, Eric Cartman, Bender, Garfield, Donald Duck, Boes, de Powerpuff Girls…), in dezelfde pixelstijl als het kantoor.
  Naam en uiterlijk horen bij elkaar: elke agent heet naar zijn figuur. `/#sprites` toont alle tachtig van top tot teen.
- Bovenin staat hoeveel agents op je wachten: klik erop (of druk op `W`) en je springt naar de eerstvolgende.
  Met het belletje krijg je een melding van je browser, en het tabblad-icoon krijgt een rood bolletje.
- Is een lead klaar, dan volgt er confetti. Mijlpalen (eerste testronde, 100 wijzigingen, 1M tokens…) verschijnen als melding onderin.
- **Logboek** (`L`) toont wat er gebeurde, **Week** (`S`) de cijfers van de afgelopen 14 dagen per project, **Team** (`T`) wie werkt voor wie.
  Met `F` zet je één project groot in beeld.
- Iedereen staat bij naam en soort: een **agent** of een **subagent van …**, op zijn naambordje, in het kaartje, in het logboek, en op het takenbord.
  Het **Team**-overzicht toont de hele instance: per project elke agent met de subagents die onder hem werken (ook Hermes-helpers).
- De ramen volgen de echte klok, en de plant in de werkhoek groeit mee met het aantal wijzigingen van vandaag.
- Het scherm is één groot pixel-art-kantoor, letterlijk overgenomen uit het ontwerpvoorbeeld: een parketvloer, een licht gemetselde bovenmuur met twee grote ramen (uitzicht op de stad, volgt de echte klok),
  planten op de vensterbank en hangplanten, links de **koffiehoek** (koffiebar, waterkoeler, tafeltje, tafelvoetbal, dartbord) en de **vergaderkamer** (glazen wand, whiteboard, blauw kleed, tafel met zes stoelen),
  langs de bovenmuur de boekenkast, de printer en het kasthoekje, rechts de planten en de kast, en onderin de glazen entree met plantenbakken. De afbeelding is schoon gemaakt (zonder de bureaus, personen, tekstballonnen en naambordjes van het voorbeeld); die tekent het dashboard er zelf overheen.
  Elk groepje krijgt een werkhoek met blauwgrijze scheidingspanelen; de vaste plekken (koffiehoek, vergaderkamer, werkvloer, deur) staan in verhoudingen van de achtergrond, zodat alles altijd precies aansluit.
  Op elk bureau staan een monitor met code, een lampje (de status), een mok, een bureaustoel erachter en het **merkje** van wie hij is: `C` oranje (Claude), `H` blauw (Hermes), `G` groen (ChatGPT/Codex).
- Nieuwe agents komen onderin door de **deur** binnen, met hun eigen bureau, en zetten dat neer bij hun opdrachtgever,
  netjes om de bureaus van anderen heen. Verhuist een groepje of komt er iemand bij, dan neemt iedereen zijn bureau mee en schuiven de kantoormuren mee. Wie klaar is, loopt aan het eind de deur weer uit en neemt zijn bureau mee; heeft een lead 30 seconden niets te doen,
  dan wacht hij in de **koffiehoek** (met twee tegelijk gaan ze tafelvoetballen of darten) en na 15 minuten gaat hij naar huis. Met een nieuwe opdracht loopt hij terug naar zijn bureau. Groepjes groeien in stapjes en krimpen pas na een tijdje, zodat het beeld rustig blijft.
- Een fout bij Claude zelf (zoals een rate limit) zie je direct, met een rood uitroepteken op het bureau.
- Rechts staat het **serverhok**: drie racks naast elkaar, één per platform, met de quotumstand erop (groot percentage,
  ledbalk en knipperende lampjes): **Claude** (weekquotum), **ChatGPT** (Codex-quotum) en **OpenRouter** (verbruikt van je tegoed).
  Zodra je met de muis bij het serverhok komt, klappen de grote uitleesborden open: het **Claude**-bord (week- en 5-uursvenster en tot wanneer),
  het **OpenRouter**-bord (kosten van de laatste 30 dagen met een staafje per dag, vandaag, deze week, deze maand en het tegoed; zie [OpenRouter-statusbord](#openrouter-statusbord))
  en het **ChatGPT-bord** (hetzelfde venster voor je ChatGPT-abonnement, zoals Codex het bijhoudt).
- Het paneel van een agent toont ook hoe vol zijn geheugen (context) is, mislukte stappen en de bestanden van de laatste opdracht.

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
waar je de afgelopen 30 dagen met Claude Code aan werkte, zodat ze meteen als kamer in het kantoor staan.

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
- `index.html` tekent het kantoor. Elke developer is een van de tachtig tekenfilmfiguren (`SP` in `index.html`); `server.js` kiest bij een nieuwe agent een vrije naam uit dezelfde lijst (`NAMES`), zodat naam en uiterlijk bij elkaar horen. `/#sprites` toont de hele galerij.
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

Het **Claude**-bord rechtsboven toont vooral hoeveel quotum je nog over hebt, voor de week en het 5-uursvenster,
en wanneer het weer vol is. Daaronder klein de kosten van je sessies (op een abonnement een schatting van wat het via de API
zou kosten) en de tokens van vandaag.

De plugin haalt dat quotum zelf op, ook in de desktopapp: bij je acties in Claude, hooguit eens per 2 minuten, met de login
die Claude Code al op je computer heeft (hetzelfde als `/usage`). Die login gaat alleen naar api.anthropic.com; het dashboard
krijgt alleen de percentages en resettijden. Draait er een statusregel, dan komt het quotum daar ook vandaan.
Het quotum bestaat alleen voor Pro-, Max- en Ultra-abonnementen.
