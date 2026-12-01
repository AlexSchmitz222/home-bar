# Home Hub 🏠

Home Assistant und Music Assistant direkt im GNOME-Panel: Licht schalten, Szenen
auslösen, Sensoren ablesen und alle Lautsprecher steuern, ohne Browser-Tab.

- **Geräte:** Favoriten aus einer durchsuchbaren Liste wählen, nichts abtippen.
  Lichter und Schalter umschalten, Szenen auslösen, Sensoren anzeigen.
- **Musik:** Alle Music-Assistant-Player mit Titel, Play/Pause, Vor/Zurück, Lautstärke.
- **Suche:** Titel, Alben, Künstler, Playlists, Radio, Hörbücher und Podcasts.
  Ein Klick spielt auf dem gerade laufenden Lautsprecher.
- **Live:** Änderungen kommen sofort per WebSocket an, inklusive Auto-Reconnect.
- **Sicher:** Der Token liegt im GNOME-Schlüsselbund, nicht im Klartext.

## Installation

```bash
./install.sh     # verlinkt die Extension, Änderungen im Repo greifen sofort
./uninstall.sh
```

Unter Wayland einmal ab- und anmelden, dann:

```bash
gnome-extensions enable home-hub@alexschmitz222.github.io
gnome-extensions prefs home-hub@alexschmitz222.github.io
```

In den Einstellungen URL und Token eintragen. Den Token erstellst du in
Home Assistant unter Profil → Sicherheit → *Langlebige Zugriffstoken*.

## Aufbau

```
extension/                GNOME-Shell-Extension (GNOME 49/50)
  extension.js              Lebenszyklus: Token holen, verbinden, Indicator anlegen
  prefs.js                  dünner Einstieg → lib/prefsUi.js
  lib/haClient.js           HA-WebSocket: Auth, Requests per ID, state_changed, Reconnect
  lib/musicAssistant.js     Music Assistant über die HA-Integration
  lib/secret.js             Token im Schlüsselbund (libsecret)
  lib/prefsUi.js            Einstellungsfenster (ohne resource:///-Importe, testbar)
  ui/indicator.js           Panel-Menü: Geräte, Player, Suche
  schemas/                  GSettings-Schema
tests/
  prefs_smoke.js
```

**Architektur:** Alles läuft über *eine* WebSocket-Verbindung zu Home Assistant.
Music Assistant wird über die HA-Integration gesteuert (`music_assistant.search`,
`music_assistant.play_media`, `media_player.*`). Die MA-Player werden über die
Entity-Registry erkannt (`platform == music_assistant`).

## Entwickeln

```bash
# Verschachtelte Shell (GNOME 49+)
dbus-run-session gnome-shell --devkit

# Logs
journalctl -f -o cat /usr/bin/gnome-shell     # Extension
journalctl -f -o cat /usr/bin/gjs             # Einstellungen

# Test
GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR=extension/schemas gjs -m tests/prefs_smoke.js
```

## Bekannte Grenzen

- Sonos- und Cast-Player laufen nur innerhalb ihrer eigenen Familie synchron.
- Lehnt `music_assistant.search` einen Medientyp ab (ältere MA-Version), ihn in
  `lib/musicAssistant.js` aus `SEARCH_TYPES` entfernen.

## Lizenz

GPL-2.0-or-later, siehe [LICENSE](LICENSE).
