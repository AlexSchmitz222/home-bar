# Home Hub – Hinweise für Claude Code

GNOME-Shell-Extension (GNOME 49/50, ES-Module, GJS), die Home Assistant und
Music Assistant ins Panel bringt. Schwesterprojekte mit gleichem Stil:
`alexschmitz222/emoji-everywhere` und `alexschmitz222/gnome-mpris-label`.

## Ziel und Leitlinie

Die vorhandenen HA-Extensions waren schwer einzurichten oder umständlich zu bedienen.
Deshalb gilt für jede Änderung:

- **Nichts abtippen:** Entitäten, Räume und Player werden aus Listen gewählt, nie als ID eingegeben.
- **Einrichtung in unter einer Minute:** URL + Token, „Verbindung testen“ zeigt sofort, ob es klappt.
- **Fehler verständlich anzeigen:** im Menü-Status und in der Statuszeile der Einstellungen, auf Deutsch.
- **Wenige Klicks:** Häufiges (Licht, Play/Pause, Lautstärke) direkt im ersten Menü, nicht in Untermenüs.

## Konventionen

- UI-Texte und Kommentare auf **Deutsch**, Code-Bezeichner auf Englisch.
- Jede Datei beginnt mit `// SPDX-License-Identifier: GPL-2.0-or-later`.
- `lib/prefsUi.js` darf **keine** `resource:///`-Importe haben, damit `tests/prefs_smoke.js` läuft.
- Muster aus emoji-everywhere wiederverwenden: `choose()` (durchsuchbarer Dialog),
  `dynamicRows()` (Gruppe neu aufbauen bei Settings-Änderung), `iconButton()`.
- Alle Timeouts/Signale in `disable()` bzw. `destroy()` aufräumen (EGO-Review-Regeln).
- Keine synchronen Netzwerk- oder Keyring-Aufrufe im Shell-Prozess.
- Der `HAClient` erbt von `Signals.EventEmitter` – deshalb heißen seine Methoden
  `start()`/`stop()` statt `connect()`/`disconnect()`.

## Architektur

- Eine WebSocket-Verbindung zu Home Assistant (`lib/haClient.js`).
- Music Assistant **über die HA-Integration**: `music_assistant.search` (mit
  `return_response`), `music_assistant.play_media`, `media_player.*`.
  MA-Player = Entity-Registry-Einträge mit `platform == "music_assistant"`.
- Die direkte MA-API (Port 8095) erst einbauen, wenn etwas über HA nicht geht
  (z. B. Warteschlange bearbeiten).
- Token im Schlüsselbund (`lib/secret.js`); Änderung signalisiert `token-serial` in GSettings.

## Testen

```bash
GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/prefs_smoke.js
dbus-run-session gnome-shell --devkit          # Extension in verschachtelter Shell
journalctl -f -o cat /usr/bin/gnome-shell
```

## Roadmap (in dieser Reihenfolge)

1. **Erstinstallation durchspielen** und alle Fehler beheben, die beim echten Lauf
   gegen Home Assistant auftauchen (Gerüst ist ungetestet gegen eine echte Instanz).
2. **Räume:** `config/area_registry/list` + `area_id` aus der Entity-/Device-Registry laden,
   Menü nach Räumen gliedern (Licht + Musik pro Raum). In den Einstellungen Räume ein-/ausblenden.
3. **Quick Settings:** Für den Lieblingsraum ein `QuickMenuToggle` (wie in emoji-everywhere),
   Klick = Licht an/aus, Menü = Lautstärke + Szenen.
4. **Gruppieren:** Im Player-Untermenü Schalter für andere Player derselben Familie → `join`/`unjoin`.
5. **Zielplayer für die Suche** auswählbar machen, zuletzt gewählter wird gemerkt.
6. **Cover-Art** aus `entity_picture` laden (über die Server-URL, mit Token).
7. **MPRIS-Brücke** (separater Python-Dienst): MA-Player als MPRIS auf dem D-Bus,
   damit gnome-mpris-label sie ohne Änderung anzeigt. Dort ein Button „In Home Hub öffnen“.
8. Bei vielen Entitäten `subscribe_entities` mit gefilterter Liste statt `subscribe_events`.
