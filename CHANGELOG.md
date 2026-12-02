# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Releases up to 1.5.1 were published as integer versions v1–v11 (release ZIPs keep those
names); they are listed here with their SemVer equivalents. 1.5.2 is the first release
numbered with SemVer.

## [Unreleased]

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

[Unreleased]: https://github.com/AlexSchmitz222/home-bar/compare/v1.5.2...HEAD
[1.5.2]: https://github.com/AlexSchmitz222/home-bar/releases/tag/v1.5.2
