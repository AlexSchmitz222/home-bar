# Home Bar – Hinweise für Claude Code

(Hieß bis v1 „Home Hub“ / `home-hub@…`; umbenannt vor der ersten Veröffentlichung.)

GNOME-Shell-Extension (GNOME 49/50, ES-Module, GJS), die Home Assistant und
Music Assistant ins Panel bringt. Schwesterprojekte mit gleichem Stil:
`alexschmitz222/emoji-everywhere` und `alexschmitz222/media-deck` (früher gnome-mpris-label).

## Ziel und Leitlinie

Die vorhandenen HA-Extensions waren schwer einzurichten oder umständlich zu bedienen.
Deshalb gilt für jede Änderung:

- **Nichts abtippen:** Entitäten, Räume und Player werden aus Listen gewählt, nie als ID eingegeben.
- **Einrichtung in unter einer Minute:** URL + Token, „Verbindung testen“ zeigt sofort, ob es klappt.
- **Fehler verständlich anzeigen:** im Menü-Status und in der Statuszeile der Einstellungen, in der gewählten Sprache.
- **Wenige Klicks:** Häufiges (Licht, Play/Pause, Lautstärke) direkt im ersten Menü, nicht in Untermenüs.

## Konventionen

- **Mehrsprachig:** Sichtbare Texte stehen auf **Englisch** im Code, markiert mit `_()`, `N_()`
  oder `ngettext()` aus `lib/core/i18n.js`, Platzhalter über `format('%s', …)`; die deutsche
  Übersetzung liegt in `po/de.po`. Neue Texte: `python3 tools/i18n.py extract && python3 tools/i18n.py update`,
  dann `po/de.po` ergänzen – `./build.sh test` scheitert bei fehlenden Übersetzungen.
  Sprache wählbar (`language`: '' = System, sonst eigener `.mo`-Katalog über `lib/platform/language.js`).
  Konstanten mit Text als `N_()` und erst beim Anzeigen `_()`, sonst greift die Sprachwahl nicht.
- Kommentare auf **Deutsch**, Code-Bezeichner auf Englisch. Log-Ausgaben (`console.*`) bleiben unübersetzt.
- Jede Datei beginnt mit `// SPDX-License-Identifier: GPL-2.0-or-later`.
- `lib/prefsUi.js` darf **keine** `resource:///`-Importe haben, damit `tests/prefs_smoke.js` läuft.
- `lib/core/` ist desktop-neutral: **keine** `gi://`- oder `resource://`-Importe. Entscheidungen,
  Regeln, Texte und Protokoll gehören dorthin und werden in `tests/core.test.mjs` mit node getestet.
  Plattformzugriffe laufen über dünne Adapter in `lib/platform/` (Soup/GLib, libsecret).
- Muster aus emoji-everywhere wiederverwenden: `choose()` (durchsuchbarer Dialog),
  `dynamicRows()` (Gruppe neu aufbauen bei Settings-Änderung), `iconButton()`.
- Alle Timeouts/Signale in `disable()` bzw. `destroy()` aufräumen (EGO-Review-Regeln).
- Keine synchronen Netzwerk- oder Keyring-Aufrufe im Shell-Prozess.
- Menü-Schalter immer über `ui/switchItem.js` (`switchItem()`/`syncSwitch()`) und mit
  `turn_on`/`turn_off`: `setToggleState()` löst in GNOME 50 selbst `toggled` aus (Flacker-Schleife).
- `HAConnection` (`lib/core/haConnection.js`) erbt vom eigenen `Emitter` (`on()`/`off()`/`offAll()`),
  nicht von `Signals.EventEmitter` – so nutzen Shell **und** Einstellungen dieselbe Verbindung.
  Socket und Timer werden eingesteckt (`lib/platform/glib.js` → `createConnection()`).

## Architektur

- Eine WebSocket-Verbindung zu Home Assistant (`lib/core/haConnection.js` + Adapter `lib/platform/glib.js`).
  Auch „Verbindung testen“ in den Einstellungen geht darüber (nicht über REST), damit der Test
  denselben Weg prüft wie die Extension.
- Nach `ready` lädt `lib/core/home.js` einen Gesamtstand (States, Entity-/Device-/Area-Registry,
  MA-Config-Eintrag). Registry-Befehle brauchen einen Admin-Token; fehlen Rechte, gibt es Warnungen
  statt eines Abbruchs.
- Räume (`lib/core/areas.js`): Bereich der Entität, sonst der ihres Geräts; nur sichtbare
  Entitäten (nicht deaktiviert/versteckt, keine Konfig/Diagnose). `hidden-areas` blendet aus.
- Music Assistant **über die HA-Integration**: `music_assistant.search` (mit
  `return_response`), `music_assistant.play_media`, `media_player.*`.
  MA-Player = Entity-Registry-Einträge mit `platform == "music_assistant"`.
- Die direkte MA-API (Port 8095) erst einbauen, wenn etwas über HA nicht geht
  (z. B. Warteschlange bearbeiten).
- Token im Schlüsselbund (`lib/platform/secret.js`); Änderung signalisiert `token-serial` in GSettings.
- Soup begrenzt WebSocket-Nachrichten auf 128 KiB – `max_incoming_payload_size` muss hochgesetzt
  bleiben, sonst scheitert `get_states` bei echten Installationen.

## Testen

```bash
./build.sh test                 # node --test tests/  +  Smoke-Test der Einstellungen
tools/devshell.sh               # verschachtelte Shell, abgeschottet (eigener Bus, dconf, Schlüsselbund)
HOME_BAR_DEBUG=open tools/devshell.sh   # Menü nach dem Laden aufklappen (quick: Schnelleinstellungen) …
source ~/.cache/home-bar-devshell/env && gjs -m tools/screenshot.js /tmp/menu.png   # … und ansehen
tools/devshell.sh --reset       # Testzustand (inkl. Test-Schlüsselbund mit Token) löschen
```

`tools/devshell.sh` braucht `mutter-dev-bin` (liefert `/usr/libexec/mutter-devkit`). Es setzt
`XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_RUNTIME_DIR` **vor** `dbus-run-session` um – sonst schreiben
per D-Bus gestartete Dienste (dconf-service, gnome-keyring) in die echte Sitzung. Das Log steht in
`~/.cache/home-bar-devshell/shell.log`; `HOME_BAR_DEBUG` schreibt dort nur Zusammenfassungen.

## Installieren / Release

```bash
./build.sh install    # testen, packen, gnome-extensions install --force (ersetzt Dev-Symlink)
./build.sh release    # releases/<uuid>-v<version>.shell-extension.zip – vorher "version" hochzählen
```

## Roadmap (in dieser Reihenfolge)

1. ~~**Erstinstallation durchspielen**~~ – erledigt (v1, getestet gegen HA 2026.11.1).
2. ~~**Räume**~~ – erledigt: Abschnitt „Räume“ im Menü (Ein-Klick-Licht pro Raum, Lichter und
   MA-Player im Untermenü), Ein-/Ausblenden in den Einstellungen.
3. ~~**Quick Settings**~~ – erledigt (v2): `ui/quickToggle.js`, Raum in den Einstellungen
   wählbar (`quick-room`). Klick = Licht an/aus, Menü = einzelne Lichter, Lautstärke, Szenen
   (Szenen = `scene.*` mit Bereich, siehe `listRooms`).
4. ~~**Gruppieren**~~ – erledigt (v4): „Zusammen abspielen mit“ unter jedem Player.
   Familie = Hersteller des Geräts (Device-Registry), Kandidaten brauchen das
   GROUPING-Feature; Regeln in `musicAssistant.js` (`groupCandidates`, `groupAction`).
5. ~~**Zielplayer für die Suche**~~ – erledigt (v7): Untermenü „Abspielen auf“ unter dem
   Suchfeld, Auswahl in `search-target` (leer = automatisch); Regeln `targetPlayer`/`targetChoices`.
6. ~~**Cover-Art**~~ – erledigt (v8): `core/cover.js` (Token nur an den HA-Host),
   `platform/covers.js` legt Bilder unter `~/.cache/home-bar/covers/` ab (Menü-Symbol + `mpris:artUrl`).
7. ~~**MPRIS-Export**~~ – erledigt (v8): `core/mpris.js` (`MprisSync`), `platform/mpris.js`
   (eine Busverbindung pro Player), `lib/media.js`; nur spielende/pausierte Player, Schalter
   `mpris-export`. Entscheidung (2026-12-01): Home Bar meldet die MA-Player **selbst** als MPRIS
   auf dem Session-Bus an, direkt aus dem Shell-Prozess (`Gio.DBus.session.own_name` +
   exportierte Objekte, in `disable()` wieder freigeben) – **kein** separater Python-Dienst.
   So sehen media-deck, GNOMEs Medienanzeige, Sperrbildschirm und Medientasten die Player,
   ohne dass die Extensions voneinander wissen. Keine direkte JS-Kopplung zwischen den Extensions.
   - Busname `org.mpris.MediaPlayer2.homebar.<player>`, Pfad `/org/mpris/MediaPlayer2`,
     Schnittstellen `org.mpris.MediaPlayer2` + `.Player` (inkl. `Volume`, `Raise` = Home-Bar-Menü öffnen).
   - Zusatz-Schnittstelle `io.github.alexschmitz222.MediaDeck1` am selben Pfad:
     `DeviceName` (s, z. B. „Wohnzimmer“) und `Remote` (b, true = spielt nicht an diesem PC).
     media-deck liest sie optional; Vertrag steht in media-deck `HACKING.md` („Other sources“).
   - Protokoll-/Zustandslogik (MA-State → MPRIS-Eigenschaften) in `lib/core/`, D-Bus-Export als
     Adapter in `lib/platform/`.
8. Bei vielen Entitäten `subscribe_entities` mit gefilterter Liste statt `subscribe_events`.
