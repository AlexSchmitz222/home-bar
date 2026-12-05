<img src="docs/logo.svg" alt="" width="96" align="right">

# Home Bar 🏠

Home Assistant and Music Assistant in the GNOME top bar: switch lights, trigger scenes,
read sensors and control every speaker in the house – without a browser tab.

## Features

- **Rooms:** lights and speakers grouped by Home Assistant areas. One click switches the
  lights of a whole room; rooms can be hidden in the preferences.
- **Quick Settings:** a toggle for your favorite room in the system menu. A click switches
  the lights, the arrow opens single lights, volume and the room's scenes.
- **Devices:** pick favorites from a searchable list – nothing to type. Toggle lights and
  switches, trigger scenes, show sensors.
- **Music:** every Music Assistant player with title, play/pause, previous/next and volume
  in one compact row.
- **Grouping:** per player, switches for other players of the same family (e.g. Sonos) to
  play several rooms in sync.
- **Cover art:** the album cover replaces the speaker icon in the menu.
- **Media widget:** playing players appear as MPRIS players in GNOME's media widget, on the
  lock screen and in [media-deck](https://github.com/AlexSchmitz222/media-deck); the media
  keys control them too (can be turned off in the preferences).
- **Search:** tracks, albums, artists, playlists, radio, audiobooks and podcasts. One click
  plays on the speaker chosen under “Play on” – a fixed one (remembered) or automatically
  the one that is playing.
- **Notifications:** Home Bar can register this computer as a device in Home Assistant, like
  the companion app. Automations then send notifications to it with
  `notify.mobile_app_<name>` – with buttons, images and replacing by tag. They arrive over
  the existing connection, without the cloud.
- **Live:** changes arrive instantly over WebSocket, with automatic reconnect.
- **Secure:** the token is stored in the GNOME keyring, not in plain text.
- **Shortcuts and swipes:** with [Quick Actions](https://github.com/AlexSchmitz222/quick-actions), keyboard shortcuts and touchpad swipes can switch
  rooms and favorites, dim lights, start scenes and scripts or open the menu.
- **Languages:** English and German, selectable in the preferences (default: system language).

## Installation

Requires GNOME Shell 50, Home Assistant and (for music) the Music Assistant integration
in Home Assistant.

### From a release ZIP

```bash
gnome-extensions install --force releases/home-bar@alexschmitz222.github.io-v1.9.3.shell-extension.zip
```

### From source

```bash
tools/build.sh install     # tests, packs and installs for the current user
```

On Wayland, log out and back in once, then:

```bash
gnome-extensions enable home-bar@alexschmitz222.github.io
gnome-extensions prefs home-bar@alexschmitz222.github.io
```

## Usage

In the preferences, enter the URL of your Home Assistant server and a token, then click
“Test connection”. Create the token in Home Assistant under Profile → Security →
*Long-lived access tokens*. Rooms and Music Assistant players need a token with admin
rights (registry access); without them, favorites and status still work.

The gear in the header of the menu (and of the Quick Settings menu) opens the preferences.

After that, everything is chosen from lists: favorites and hidden rooms on the “Menu”
page, the Quick Settings room, and the player for search results directly in the menu.

### Notifications from Home Assistant

Switch on “Notifications from Home Assistant” in the preferences. Home Bar registers this
computer with the Mobile App integration (part of `default_config`) under the name shown
there (default: the host name) and shows the action to use, e.g.
`notify.mobile_app_framework13`, with a button for a test notification. In an automation:

```yaml
action: notify.mobile_app_framework13
data:
  title: Washing machine
  message: The laundry is done.
  data:
    tag: laundry                 # a later notification with the same tag replaces it
    image: /api/camera_proxy/camera.front_door   # optional, paths on your server
    url: /lovelace/home          # opened on click (also full http(s) URLs)
    importance: high             # high or low (default: normal)
    sticky: true                 # stays after a click
    actions:
      - action: DONE             # fires the event mobile_app_notification_action
        title: Emptied
      - action: URI              # opens a link instead
        title: Open dashboard
        uri: /lovelace/laundry
```

A button fires the event `mobile_app_notification_action` with `action`, `title`,
`message`, `tag` and `action_data` – the same as with the companion apps, so automations
can wait for it. Dismissing a notification fires `mobile_app_notification_cleared`.
`message: clear_notification` with a `tag` removes a notification again.

Notifications only arrive while you are logged in, the screen is unlocked (GNOME switches
extensions off on the lock screen) and Home Bar is connected; Home Assistant reports an
error for the action otherwise. Notifications already shown stay while the screen is
locked. Text replies and the apps' special
commands (`command_…`, `TTS`) are not supported. Switching notifications off keeps the
device in Home Assistant; delete it there (Settings → Devices & services → Mobile App) to
remove it.

## Data and privacy

- Home Bar only talks to your own Home Assistant server. There is no other network
  traffic, no telemetry and no external service.
- With notifications switched on, Home Bar registers this computer in Home Assistant with
  its name, manufacturer and model (from the firmware, e.g. “Framework”), the operating
  system and the Home Bar version. The device's webhook id is kept in the GNOME keyring.
  Notification images are cached in `~/.cache/home-bar/notification-images/` while the
  notification exists.
- The token is stored in the GNOME keyring. It is only sent to your Home Assistant
  server – cover images on other hosts are loaded without it.
- Cover images are cached in `~/.cache/home-bar/covers/` and deleted when the extension
  is disabled or the shell restarts.
- With the MPRIS export turned on, the title, artist and cover of playing players are
  visible to other programs on your session bus (media widget, media keys, media-deck).

## Known limitations

- With fingerprint login (or auto-login) the keyring stays locked. Home Bar then shows
  “Keyring locked” and connects by itself once it is unlocked – or at once via
  “Unlock keyring …” in the menu.
- Music Assistant creates several players for some devices; equal names get the entity
  name appended in the menu.
- Sonos and Cast players only play in sync within their own family.
- If `music_assistant.search` rejects a media type (older Music Assistant versions),
  remove it from `SEARCH_TYPES` in `extension/core/musicAssistant.js`.

## Translating

Texts are written in English in the code (`_('…')`). After changing texts:

```bash
python3 tools/i18n.py extract && python3 tools/i18n.py update
```

Then complete `po/de.po`; `tools/build.sh test` fails if a translation is missing. A new
language is another `po/<code>.po` file and then shows up in the language choice by itself.

## Development

```
extension/              exactly what goes into the ZIP
  extension.js            lifecycle: get the token, connect, build the menu
  prefs.js                thin entry point → gnome/prefsUi.js
  core/                   desktop-neutral core (no gi:// imports, tested with node)
    haConnection.js         HA WebSocket protocol: auth, requests, reconnect, URL check
    home.js                 load the complete state (states, registries, MA entry)
    areas.js                rooms: assign lights/players/scenes to areas, one-click logic
    entities.js             labels, switchable domains, favorites
    musicAssistant.js       Music Assistant through the HA integration, grouping
    actions.js              the Actions1 list for other extensions (rooms, scenes, switches)
    errors.js, emitter.js   understandable error texts, event emitter
    keyring.js              token lookup: wait while the keyring is locked
    cover.js                cover source (token only to the HA server), LRU cache
    mpris.js                MA players → MPRIS properties, commands → HA services
    notifications.js        Mobile App registration, push messages, events back to HA
    i18n.js                 translations and language override
  gnome/                  GNOME adapters and UI
    glib.js, secret.js      Soup WebSocket and timers, libsecret
    covers.js, mpris.js     load/store images, D-Bus export
    media.js                wiring for covers + MPRIS
    actions.js              Actions1 D-Bus service for other extensions (Quick Actions)
    icons.js                bundled MDI icons (resolves GNOME icon names)
    settingsButton.js       header row with the gear button
    prefsCommon.js          shared preferences frame (header, language group)
    notifications.js        push channel, GNOME notifications, webhook (device.js: device details)
    language.js             system language or own .mo catalog
    indicator.js            panel menu: rooms, devices, players, search
    quickToggle.js          Quick Settings toggle for the favorite room
    switchItem.js           menu switches that only react to clicks (no flicker)
    prefsUi.js              preferences window (no resource:/// imports, testable)
  schemas/                GSettings schema
po/                     translations (de.po) and template (.pot)
tests/                  *.test.mjs (node), gnome/prefs_smoke.js + prefs_rows.js (gjs)
tools/                  build.sh, i18n.py, check_conventions.py, devshell.sh (isolated test shell), screenshot.js,
                        fake-ha.js (stand-in Home Assistant for trying notifications)
releases/               release ZIPs
```

Everything runs over *one* WebSocket connection to Home Assistant – including “Test
connection” in the preferences. Only the Mobile App API for notifications uses HTTP: the
registration (once) and the device's webhook (buttons, dismissing, name changes). Music
Assistant is controlled through the HA integration
(`music_assistant.search`, `music_assistant.play_media`, `media_player.*`); its players
are found in the entity registry (`platform == music_assistant`).

```bash
npm install                           # ESLint, once
tools/build.sh                        # compile schemas and translations in the repo
tools/build.sh test                   # node tests, lint, translation check, gjs tests
tools/devshell.sh                     # nested, isolated shell (needs mutter-dev-bin)
tail -f ~/.cache/home-bar-devshell/shell.log
tools/build.sh release                # release ZIP for version-name in metadata.json
```

The test shell has its own session bus, settings and keyring under
`~/.cache/home-bar-devshell` (enter the token there once; `tools/devshell.sh --reset`
deletes everything again).

To try notifications without a real server, run `gjs -m tools/fake-ha.js` and enter
`http://127.0.0.1:18123` with the token `fake-token` in the test shell's preferences; the
script's header shows how to push notifications with `curl`.

## License

GPL-2.0-or-later, see [LICENSE](LICENSE).

The logo (`docs/logo.svg`) uses the icon "home-automation" from [Material Design Icons](https://pictogrammers.com/library/mdi/) by Pictogrammers, Apache-2.0. The other icons in `extension/icons/` (gear, playback, volume, …) are Material Design Icons as well; each SVG names its source.
