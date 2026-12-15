---
description: Zet de Agent Studio-statusregel aan, zodat de quotumring in het dashboard je plan-gebruik laat zien
---
Zet voor de gebruiker de Agent Studio-statusregel aan. Claude Code geeft het plan-quotum (5 uur en week) alleen aan een statusregel door, niet aan hooks; deze statusregel stuurt het naar het Agent Studio-dashboard.

Werk zo:

1. Het script staat in de vaste datamap van de plugin: `${CLAUDE_PLUGIN_DATA}/statusline.js`. Controleer dat het bestand bestaat. Bestaat het niet, zeg dan dat de gebruiker eerst één nieuwe sessie moet starten (de plugin zet het daar bij de start neer) en stop.
2. Lees het gebruikersbestand `~/.claude/settings.json` (of `$CLAUDE_CONFIG_DIR/settings.json`). Maak het aan met `{}` als het niet bestaat.
3. Staat er al een `statusLine` die niet naar dit script wijst, vraag dan eerst of die mag blijven meedraaien. Zo ja: zet het oude `command` als `"next"` in `${CLAUDE_PLUGIN_DATA}/config.json` (lees dat JSON-bestand, voeg `next` toe, laat `server` en `token` staan).
4. Zet in settings.json:
   `"statusLine": { "type": "command", "command": "node \"${CLAUDE_PLUGIN_DATA}/statusline.js\"" }`
   met het echte, volledige pad ingevuld (op Windows met slashes `/`). Verander verder niets in het bestand.
5. Laat de gebruiker weten dat de statusregel na het volgende antwoord van Claude verschijnt, en dat het quotum alleen bestaat voor Pro-, Max- en Ultra-abonnementen.

Toon nooit de inhoud van `token` uit config.json.
