# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- AirPlay receivers running Shairport Sync, read over the MQTT broker of the
  user: playback, title, artist, album, cover, AirPlay volume and mute, for the
  Music widget of Gladys. Up to 10 receivers, one topic each. Checked with a
  Shairport Sync 5.9 server, never tested with a real phone nor speaker.
- Scene triggers: the music starts, the music is over, another track.
- Remote control (play, pause, stop, previous, next), off by default.
- A receiver whose playback is not known says so on its badge: Shairport Sync
  does not announce that it is turned off.
- "Test the connection" button.

[Unreleased]: https://github.com/LM1LC3N7/gladys-shairport-sync/commits/main
