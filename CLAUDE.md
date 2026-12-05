# Home Bar – notes for Claude Code

(Called “Home Hub” / `home-hub@…` until v1; renamed before the first publication.)

GNOME Shell extension (GNOME 50, ES modules, GJS) that brings Home Assistant and Music
Assistant into the top bar. Sister projects in the same style:
`AlexSchmitz222/emoji-everywhere` and `AlexSchmitz222/media-deck` (formerly gnome-mpris-label).
The general rules (layout, build script, releases, language) are in the user's global
CLAUDE.md; this file only adds what is specific to Home Bar.

## Goal and guideline

The existing HA extensions were hard to set up or awkward to use. So every change follows:

- **Nothing to type:** entities, rooms and players are picked from lists, never entered as IDs.
- **Setup in under a minute:** URL + token, “Test connection” shows at once whether it works.
- **Understandable errors:** in the menu status and in the preferences' status line, in the
  chosen language.
- **Few clicks:** frequent things (lights, play/pause, volume) directly in the first menu,
  not in submenus.

## Conventions

- **Multilingual:** visible texts are **English** in the code, marked with `_()`, `N_()` or
  `ngettext()` from `extension/core/i18n.js`, placeholders via `format('%s', …)`; the German
  translation is `po/de.po`. New texts: `python3 tools/i18n.py extract && python3 tools/i18n.py update`,
  then complete `po/de.po` – `tools/build.sh test` fails on missing translations.
  Language selectable (`language`: '' = system, otherwise own `.mo` catalog via
  `extension/gnome/language.js`). Constants with text use `N_()` and `_()` only when shown,
  otherwise the language choice does not apply.
- Comments, log output (`console.*`) and script output are English; log output is not translated.
- Every file starts with an `SPDX-License-Identifier: GPL-2.0-or-later` line.
- `extension/gnome/prefsUi.js` must **not** have `resource:///` imports, so
  `tests/gnome/prefs_smoke.js` can run.
- `extension/core/` is desktop-neutral: **no** `gi://` or `resource://` imports. Decisions,
  rules, texts and protocol belong there and are tested with node in `tests/core.test.mjs`.
  Platform access goes through thin adapters in `extension/gnome/` (Soup/GLib, libsecret, D-Bus).
- Reuse patterns from emoji-everywhere: `choose()` (searchable dialog), `dynamicRows()`
  (rebuild a group on settings changes), `iconButton()`.
- Clean up all timeouts/signals in `disable()` or `destroy()` (EGO review rules).
- No synchronous network or keyring calls in the shell process.
- Menu switches always via `gnome/switchItem.js` (`switchItem()`/`syncSwitch()`) and with
  `turn_on`/`turn_off`: `setToggleState()` emits `toggled` itself in GNOME 50 (flicker loop).
- `HAConnection` (`core/haConnection.js`) extends the own `Emitter` (`on()`/`off()`/`offAll()`),
  not `Signals.EventEmitter` – so the shell **and** the preferences use the same connection.
  Socket and timers are plugged in (`gnome/glib.js` → `createConnection()`).

## Architecture

- One WebSocket connection to Home Assistant (`core/haConnection.js` + adapter `gnome/glib.js`).
  “Test connection” in the preferences uses it too (not REST), so the test checks the same
  path as the extension.
- After `ready`, `core/home.js` loads a snapshot (states, entity/device/area registry, MA
  config entry). Registry commands need an admin token; without the rights there are warnings
  instead of a failure.
- Rooms (`core/areas.js`): area of the entity, otherwise that of its device; only visible
  entities (not disabled/hidden, no config/diagnostic). `hidden-areas` hides rooms.
- Music Assistant **through the HA integration**: `music_assistant.search` (with
  `return_response`), `music_assistant.play_media`, `media_player.*`.
  MA players = entity registry entries with `platform == "music_assistant"`.
- Only add the direct MA API (port 8095) when something cannot be done through HA
  (e.g. editing the queue).
- Token in the keyring (`gnome/secret.js`); a change is signalled by `token-serial` in GSettings.
- Soup limits WebSocket messages to 128 KiB – `max_incoming_payload_size` must stay raised,
  otherwise `get_states` fails on real installations.
- MPRIS export: Home Bar exports the MA players **itself** on the session bus, from the shell
  process (one bus connection per player, released in `disable()`) – **no** separate service
  and no direct JS coupling to other extensions. Bus name `org.mpris.MediaPlayer2.homebar.<player>`,
  path `/org/mpris/MediaPlayer2`, interfaces `org.mpris.MediaPlayer2` + `.Player` (incl.
  `Volume`, `Raise` = open the Home Bar menu), plus `io.github.alexschmitz222.MediaDeck1`
  with `DeviceName` (s) and `Remote` (b). The contract is in media-deck's `HACKING.md`
  (“Other sources”). Rules in `core/mpris.js`, D-Bus export in `gnome/mpris.js`.

- Actions for other extensions (Quick Actions shortcuts and swipes): `core/actions.js` decides
  which actions exist and which HA service each calls (ids stay stable: `open-menu`,
  `room:<area>`, `room-brightness:<area>`, `toggle:<entity>`, `brightness:<entity>`,
  `run:<entity>`); `gnome/actions.js` exports `io.github.alexschmitz222.Actions1` as provider
  `HomeBar` on `/io/github/alexschmitz222/Actions/HomeBar` (contract: quick-actions'
  `HACKING.md` "Actions1"; the same generic file is used in all extensions). The service lives
  for the whole `enable()`, independent of `_restart()`; it emits `ActionsChanged` after
  loading and when favorites or hidden rooms change. No direct JS coupling to Quick Actions.

- Notifications from Home Assistant (since 1.9.0): Home Bar registers as a **Mobile App**
  device (`POST /api/mobile_app/registrations`, app id `io.github.alexschmitz222.HomeBar`,
  `app_data.push_websocket_channel: true`, no encryption) and opens
  `mobile_app/push_notification_channel` with `support_confirm` after every `ready` (a
  subscription via `HAConnection.subscribe()`). Every message must be confirmed
  (`mobile_app/push_notification_confirm`) within 10 s, otherwise HA drops the channel.
  Buttons/dismissing go back as `fire_event` over the device webhook (HTTP, no token);
  name/version changes as `update_registration`. The webhook id is a secret (keyring,
  `gnome/secret.js`); the device id is generated once (`notifications-device-id`). Channel
  error `not_found`/`unauthorized` or webhook 410/404 → register again (same device id:
  HA updates its entry). The extension writes `notifications-status` ('' / 'ok' / error
  text) for the preferences. Rules: `core/notifications.js`; adapter
  `gnome/notifications.js`; protocol checked against HA's `mobile_app` sources
  (websocket_api.py, push_notification.py, http_api.py, notify.py, webhook.py).
  Try it with `tools/fake-ha.js` in the devshell.

## Testing

```bash
tools/build.sh test             # node tests, lint, translation check, gjs tests
tools/devshell.sh               # nested shell, isolated (own bus, dconf, keyring)
HOME_BAR_DEBUG=open tools/devshell.sh   # open the menu after loading (quick: Quick Settings) …
source ~/.cache/home-bar-devshell/env && gjs -m tools/screenshot.js /tmp/menu.png   # … and look at it
tools/devshell.sh --reset       # delete the test state (incl. test keyring with token)
```

`tools/devshell.sh` needs `mutter-dev-bin` (provides `/usr/libexec/mutter-devkit`). It sets
`XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_RUNTIME_DIR` **before** `dbus-run-session` – otherwise
services started over D-Bus (dconf-service, gnome-keyring) write into the real session. The
log is in `~/.cache/home-bar-devshell/shell.log`; `HOME_BAR_DEBUG` only writes summaries there.

When run from VS Code (snap), gjs needs a clean environment, e.g.
`env -i HOME=$HOME PATH=<node dir>:/usr/bin:/bin XDG_RUNTIME_DIR=… WAYLAND_DISPLAY=… tools/build.sh test`.

## Install / release

```bash
tools/build.sh install    # test, pack, gnome-extensions install --force (replaces a dev symlink)
tools/build.sh release    # releases/<uuid>-v<version>.shell-extension.zip – raise version-name first
```

Release: raise `version-name` in `extension/metadata.json`, add a section to `CHANGELOG.md`,
run `tools/build.sh release`, commit as `Release <version>`, tag `v<version>`.

## Roadmap

1. ~~First install against a real HA~~ – done (v1, tested against HA 2026.11.1).
2. ~~Rooms~~ – done.
3. ~~Quick Settings~~ – done (v2): `gnome/quickToggle.js`, room chosen in the preferences
   (`quick-room`).
4. ~~Grouping~~ – done (v4): “Play together with” under each player. Family = manufacturer
   of the device; candidates need the GROUPING feature; rules in `core/musicAssistant.js`.
5. ~~Target player for the search~~ – done (v7): `search-target` (empty = automatic).
6. ~~Cover art~~ – done (v8): `core/cover.js` (token only to the HA host), `gnome/covers.js`.
7. ~~MPRIS export~~ – done (v8): `core/mpris.js`, `gnome/mpris.js`, `gnome/media.js`.
8. ~~Actions for Quick Actions~~ – done (1.6.0): `core/actions.js`, `gnome/actions.js`.
9. ~~Header with name and gear, logo~~ – done (1.7.0): `gnome/settingsButton.js` is the same
   file in all of the author's extensions (not synced; change all at once), rules in the
   global CLAUDE.md; logo `docs/logo.svg` from Material Design Icons (Apache-2.0).
10. ~~Pictogrammers icons, uniform preferences~~ – done (1.8.0): bundled MDI icons via
    `gnome/icons.js`, preferences frame `gnome/prefsCommon.js` (shared files, global CLAUDE.md).
11. ~~Notifications from Home Assistant~~ – done (1.9.0): Mobile App device with local push.
12. With many entities, `subscribe_entities` with a filtered list instead of `subscribe_events`.
