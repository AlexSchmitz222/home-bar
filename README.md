# Home Bar 🏠

Home Assistant und Music Assistant direkt im GNOME-Panel: Licht schalten, Szenen
auslösen, Sensoren ablesen und alle Lautsprecher steuern, ohne Browser-Tab.

- **Räume:** Lichter und Lautsprecher nach Home-Assistant-Bereichen. Ein Klick schaltet
  das Licht eines ganzen Raums, Räume lassen sich in den Einstellungen ausblenden.
- **Schnelleinstellungen:** Für deinen Lieblingsraum ein Schalter im Systemmenü oben
  rechts. Ein Klick schaltet das Licht, der Pfeil öffnet einzelne Lichter, Lautstärke
  und Szenen des Raums.
- **Geräte:** Favoriten aus einer durchsuchbaren Liste wählen, nichts abtippen.
  Lichter und Schalter umschalten, Szenen auslösen, Sensoren anzeigen.
- **Musik:** Alle Music-Assistant-Player mit Titel, Play/Pause, Vor/Zurück, Lautstärke
  in einer kompakten Zeile.
- **Gruppieren:** Pro Player Schalter für andere Player derselben Familie (z. B. Sonos),
  um mehrere Räume synchron zu beschallen.
- **Cover:** Das Albumcover ersetzt im Menü das Lautsprecher-Symbol.
- **Medienanzeige:** Spielende Player erscheinen als MPRIS-Player in GNOMEs Medienanzeige,
  auf dem Sperrbildschirm und in [media-deck](https://github.com/alexschmitz222/media-deck);
  die Medientasten steuern sie mit (abschaltbar in den Einstellungen).
- **Suche:** Titel, Alben, Künstler, Playlists, Radio, Hörbücher und Podcasts.
  Ein Klick spielt auf dem Lautsprecher unter „Abspielen auf“ – fest gewählt (wird
  gemerkt) oder automatisch auf dem gerade laufenden.
- **Live:** Änderungen kommen sofort per WebSocket an, inklusive Auto-Reconnect.
- **Sicher:** Der Token liegt im GNOME-Schlüsselbund, nicht im Klartext.
- **Sprachen:** Deutsch und Englisch, wählbar in den Einstellungen (Standard: Systemsprache).

## Installation

Aus der Release-ZIP (ohne Repo-Checkout):

```bash
gnome-extensions install --force releases/home-bar@alexschmitz222.github.io-v10.shell-extension.zip
```

Oder aus dem Repo (testet, packt und installiert):

```bash
./install.sh          # = ./build.sh install
./uninstall.sh
```

Unter Wayland einmal ab- und anmelden, dann:

```bash
gnome-extensions enable home-bar@alexschmitz222.github.io
gnome-extensions prefs home-bar@alexschmitz222.github.io
```

In den Einstellungen URL und Token eintragen. Den Token erstellst du in
Home Assistant unter Profil → Sicherheit → *Langlebige Zugriffstoken*.
Für Räume und Music-Assistant-Player braucht der Token Admin-Rechte (Registry-Zugriff);
ohne sie funktionieren Favoriten und Status trotzdem.

## Aufbau

```
extension/                GNOME-Shell-Extension (GNOME 49/50)
  extension.js              Lebenszyklus: Token holen, verbinden, Menü anlegen
  prefs.js                  dünner Einstieg → lib/prefsUi.js
  lib/core/                 desktop-neutraler Kern (keine gi://-Importe, mit node getestet)
    haConnection.js           HA-WebSocket-Protokoll: Auth, Requests, Reconnect, URL-Prüfung
    home.js                   Gesamtstand laden (States, Registries, MA-Eintrag)
    areas.js                  Räume: Lichter/Player/Szenen Bereichen zuordnen, Ein-Klick-Logik
    entities.js               Beschriftungen, schaltbare Domains, Favoritenlisten
    musicAssistant.js         Music Assistant über die HA-Integration, Gruppieren
    errors.js, emitter.js     deutsche Fehlertexte, Ereignis-Verteiler
    keyring.js                Token-Abfrage: warten, solange der Schlüsselbund gesperrt ist
    cover.js                  Cover-Quelle (Token nur an den HA-Server), LRU-Zwischenspeicher
    mpris.js                  MA-Player → MPRIS-Eigenschaften, Befehle → HA-Dienste, Abgleich
  lib/platform/             dünne Adapter: glib.js (Soup-WebSocket, Timer), secret.js (libsecret),
                            covers.js (Bilder laden/ablegen), mpris.js (D-Bus-Export)
  lib/media.js              Verdrahtung Cover + MPRIS (ohne Shell-Oberfläche)
  lib/prefsUi.js            Einstellungsfenster (ohne resource:///-Importe, testbar)
  ui/indicator.js           Panel-Menü: Räume, Geräte, Player, Suche
  ui/quickToggle.js         Schalter für den Lieblingsraum in den Schnelleinstellungen
  ui/switchItem.js          Menü-Schalter, die nur auf Klicks reagieren (kein Flackern)
  schemas/                  GSettings-Schema
po/                         Übersetzungen (de.po) und Vorlage (.pot)
tests/                      core.test.mjs (node, mit deutscher Übersetzung), prefs_smoke.js (gjs)
tools/                      devshell.sh (abgeschottete Test-Shell), screenshot.js, i18n.py (Übersetzungen)
build.sh                    pack | install | release | test
releases/                   fertige Stände als ZIP
```

**Architektur:** Alles läuft über *eine* WebSocket-Verbindung zu Home Assistant – auch
„Verbindung testen“ in den Einstellungen. Die Logik steckt in `lib/core/` ohne
GNOME-Abhängigkeiten; nur Adapter und Oberfläche sind GNOME-spezifisch.
Music Assistant wird über die HA-Integration gesteuert (`music_assistant.search`,
`music_assistant.play_media`, `media_player.*`). Die MA-Player werden über die
Entity-Registry erkannt (`platform == music_assistant`).

## Entwickeln

```bash
./build.sh test                       # Kern (node) + Einstellungen (gjs)
tools/devshell.sh                     # verschachtelte, abgeschottete Shell (braucht mutter-dev-bin)
tail -f ~/.cache/home-bar-devshell/shell.log
./install.sh --dev                    # Symlink aufs Repo, nur zum Entwickeln
```

**Übersetzen:** Texte stehen auf Englisch im Code (`_('…')`). Nach Änderungen
`python3 tools/i18n.py extract && python3 tools/i18n.py update`, dann `po/de.po` ergänzen;
`./build.sh test` prüft, dass nichts fehlt. Eine neue Sprache ist eine weitere `po/<code>.po`
und erscheint dann automatisch in der Sprachauswahl.

Die Test-Shell hat eigenen Session-Bus, eigene Einstellungen und einen eigenen
Schlüsselbund unter `~/.cache/home-bar-devshell` (Token dort einmal eintragen;
`tools/devshell.sh --reset` löscht alles wieder).

## Bekannte Grenzen

- Bei Anmeldung per Fingerabdruck (oder Auto-Login) bleibt der Schlüsselbund gesperrt.
  Home Bar zeigt dann „Schlüsselbund gesperrt“ und verbindet sich von selbst, sobald er
  entsperrt ist – oder sofort über „Schlüsselbund entsperren …“ im Menü.

- Music Assistant legt für manche Geräte mehrere Player an; gleiche Namen bekommen im
  Menü den Entity-Namen angehängt.
- Sonos- und Cast-Player laufen nur innerhalb ihrer eigenen Familie synchron.
- Lehnt `music_assistant.search` einen Medientyp ab (ältere MA-Version), ihn in
  `lib/core/musicAssistant.js` aus `SEARCH_TYPES` entfernen.

## Lizenz

GPL-2.0-or-later, siehe [LICENSE](LICENSE).
