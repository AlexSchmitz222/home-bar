# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Releases up to 1.5.1 were published as integer versions v1–v11 (release ZIPs keep those
names); they are listed here with their SemVer equivalents. 1.5.2 is the first release
numbered with SemVer.

## [Unreleased]

## [1.9.3] - 2026-12-05

### Fixed

- Actions for other extensions (Actions1) only accept what `ListActions` offers: a shortcut
  for an entity that was removed from the favorites, or for a hidden room, no longer works
  behind the user's back.

## [1.9.2] - 2026-12-05

### Fixed

- Connection errors ("Connection lost", "Connection closed") are English like all other
  texts; they were German in every language.
- A dead connection (host powered off, network gone silently) is now noticed after about
  40 s: the WebSocket keepalive treats a missing pong as a failure.
- Music search: a slow answer can no longer replace the results of a newer search, show up
  after the menu was closed or touch a destroyed menu.
- The status rows in the settings no longer read Home Assistant error texts as markup.
- README: the install example names the current release; the file overview is complete.

## [1.9.1] - 2026-12-05

### Fixed

- Notifications: a notification replaced by one with the same image (same tag) no longer
  loses its image, and dismissing one no longer deletes the image of another.
- Notifications: a `clear_notification` or a newer message for the same tag that arrives
  while an image is still loading is no longer overtaken by the older one.
- Notifications stay when the extension restarts – e.g. while the screen is locked, or after
  a settings change. Their buttons keep working once Home Bar is connected again.
- The preferences no longer say "Receiving" when Home Bar is disabled or not connected.
- If Home Assistant drops the push channel because a confirmation failed, Home Bar opens it
  again.
- Applying the unchanged host name as device name no longer pins it (an empty setting follows
  the host name).
- The shown `notify.mobile_app_…` action matches Home Assistant's for names with letters
  like ø, æ, ł or ß.
- Security hardening: SVG notification images are only loaded from the Home Assistant server.
- Shared preferences frame: the icons folder is added to GTK's icon theme only once per
  preferences process, the language choice disconnects from the settings when the window
  closes, and a stored language that is not bundled stays visible instead of being reset.
- Icons that are not bundled fall back to the theme's generic icons again.

## [1.9.0] - 2026-12-05

### Added

- Notifications from Home Assistant: switched on in the preferences, Home Bar registers this
  computer as a Mobile App device (like the companion apps) and receives notifications over
  its existing WebSocket connection ("local push", no cloud). Automations send them with
  `notify.mobile_app_<name>`. Supported: title and message, buttons (event
  `mobile_app_notification_action`, `URI` buttons open a link), replacing and removing by
  `tag` (`clear_notification`), an image, a link opened on click, importance and sticky
  notifications; dismissing fires `mobile_app_notification_cleared`. The preferences show
  the action to use, the state and send a test notification. If the device is deleted in
  Home Assistant, Home Bar registers again by itself.
- `tools/fake-ha.js`: a small stand-in Home Assistant for trying notifications in the test
  shell.

## [1.8.0] - 2026-12-05

### Changed

- All icons the extension shows itself – including those that came from GNOME's icon theme
  before (gear, play, volume, trash, …) – are Material Design Icons by Pictogrammers, bundled
  in `extension/icons/`, so they look the same on every desktop theme. App and file icons
  stay the theme's.
- The preferences are built like those of the author's other extensions: every page starts
  with the logo and the name and version of the extension; the first page is "General" and
  ends with the language setting.
- The first page "Connection" is called "General".

## [1.7.0] - 2026-12-04

### Added

- The panel menu starts with a header: "Home Bar" on the left, the settings button (gear) on
  the right – the same in all of the author's extensions. Before, the panel menu had no way
  to the preferences.
- Logo (`docs/logo.svg`) from Material Design Icons by Pictogrammers.

### Changed

- The Quick Settings menu is titled "Home Bar" (the room is in the subtitle) and has the gear
  at the right of its header instead of the "Home Bar Preferences" entry.
## [1.6.0] - 2026-12-04

### Added

- Actions for other extensions over D-Bus (`io.github.alexschmitz222.Actions1`, provider
  `HomeBar`), e.g. for keyboard shortcuts and swipes in Quick Actions: show the menu, lights
  of a room on or off, brightness of a room, favorite lights, switches and helpers on or off,
  brightness of favorite lights, scenes (of visible rooms and favorites) and favorite scripts.
  Brightness along a swipe is sent in whole percent steps at most every 150 ms.

## [1.5.3] - 2026-12-03

### Changed

- Build script, translation tool, ESLint config and preferences smoke test updated to the
  shared versions of the other extensions; `tools/build.sh test` also checks the project
  conventions (`tools/check_conventions.py`).
- The preferences window applies the chosen language and finds the bundled translations
  itself (`buildPreferences(window, settings, ext)`).

## [1.5.2] - 2026-12-02

### Changed

- Version numbers follow SemVer and are stored in `version-name` in `metadata.json`.
- Repository layout: pure logic in `extension/core/`, GNOME adapters and UI in
  `extension/gnome/`, build script in `tools/build.sh`, gjs tests in `tests/gnome/`.
- Code comments, log messages, scripts and the GSettings schema are in English.
- README in English.

### Added

- ESLint (`npm run lint`), run by `tools/build.sh test` together with the translation check.
- `CHANGELOG.md`.

### Removed

- `install.sh` and `uninstall.sh`; use `tools/build.sh install` or
  `gnome-extensions uninstall home-bar@alexschmitz222.github.io`.

## [1.5.1] - 2026-12-02

### Fixed

- Covers still shown by paused players are no longer evicted from the cache.
- Failed cover downloads are retried after a minute and after reconnecting.
- MPRIS players in the same room get distinguishable names.
- MPRIS clients get `Seeked` when the position jumps.
- Sorting of names follows the chosen language.
- Old covers are cleaned up asynchronously instead of blocking the shell.

## [1.5.0] - 2026-12-02

### Added

- English and German; the language can be chosen in the preferences, independent of the
  system language, and applies to the menu at once.

## [1.4.1] - 2026-12-02

### Fixed

- The “Play on” submenu can be opened.

## [1.4.0] - 2026-12-02

### Added

- Cover art in the menu.
- MPRIS export of playing Music Assistant players (media widget, lock screen, media keys,
  media-deck), switchable in the preferences.

## [1.3.0] - 2026-12-02

### Added

- Target player for search results, chosen under “Play on” and remembered.

## [1.2.2] - 2026-12-02

### Fixed

- An unlocked keyring is noticed within a second.

## [1.2.1] - 2026-12-02

### Fixed

- With a locked keyring (fingerprint login, auto-login), Home Bar waits for the unlock
  instead of reporting “No token”, and offers “Unlock keyring …” in the menu.

## [1.2.0] - 2026-12-02

### Added

- Grouping: play several players of the same family in sync.

### Changed

- More compact player controls.

## [1.1.1] - 2026-12-01

### Fixed

- Lights no longer flicker after being switched in the menu.

## [1.1.0] - 2026-12-01

### Added

- Quick Settings toggle for a favorite room with single lights, volume and scenes.

## [1.0.0] - 2026-12-01

### Added

- First release: connection to Home Assistant over WebSocket, token in the keyring,
  rooms, favorite devices, Music Assistant players and search.

[Unreleased]: https://github.com/AlexSchmitz222/home-bar/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/AlexSchmitz222/home-bar/compare/v1.5.3...v1.6.0
[1.5.3]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.5.3
[1.5.2]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.5.2
[1.5.1]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.5.1
[1.5.0]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.5.0
[1.4.1]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.4.1
[1.4.0]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.4.0
[1.3.0]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.3.0
[1.2.2]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.2.2
[1.2.1]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.2.1
[1.2.0]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.2.0
[1.1.1]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.1.1
[1.1.0]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.1.0
[1.0.0]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.0.0
