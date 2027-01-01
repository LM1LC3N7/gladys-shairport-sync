# TODO — Shairport Sync v1

Handoff document: what is done, what was decided, what comes next.

## Status

- [x] **Milestone 1 — core** (2027-01-01): now playing, covers, volume, three
      scene triggers, optional remote control, freshness, refused credentials,
      MQTT 5 with 3.1.1 fallback, packet guard, button, docs en/fr.
- [ ] **Milestone 2 — real phones**: what an iPhone, a Mac and iTunes really
      send: pause in AirPlay 2, covers over 300 KB, which apps take the
      commands, `play_flush` with real sound (not produced by the simulated
      source, which sent no audio).
- [ ] **Milestone 3 — more**: genre, volume up / down as a scene action, covers
      made smaller (needs an image library), position and duration (only in
      `publish_raw`).
- [ ] **Milestone 4 — first release**: Release workflow, topic, GHCR public.

## Checked with a real server (2027-01-01)

`mikebrady/shairport-sync:latest` (5.9, dummy output) and Mosquitto 2, on a Docker
network without access to the outside (nothing announced on a real network, no
sound). A small RTSP client played the source (AirPlay 1: ANNOUNCE, SETUP,
RECORD, volume, DMAP texts, a PNG, TEARDOWN). Seen and used in the tests: the
topics, the order (`active_start`, `play_start`, volume, album, artist, title,
cover; `play_end`, then `active_end` after its delay), `--` for an empty payload
(also for "no cover"), the volume strings, the answer 16 of Mosquitto when the
receiver is off. Not seen: `play_flush`, `play_resume`, AirPlay 2, a source
obeying a command (the source was not one that can).

## Decisions

- Version 0.1.0 set by hand (package.json, lock, manifest, docker_image).
  `gladys_version` >= 5.3.0: music players.
- Keywords, if the store takes them one day: airplay, shairport, music, mqtt,
  raspberry pi.
- No logo: the project has none (nothing in its repository), and the one of
  AirPlay is not ours to use. Neutral cover. AirPlay is not in the name either.
- Licence of Shairport Sync read again (MIT, BSD, ISC types): no code copied,
  messages only. No contact nor indemnity clause in it.
- The event topics (`active_start`, `play_end`...) rather than `active` and
  `playing`: the latter are missing from older versions and say nothing more.
- Paused = `play_flush` without `play_resume` within 5 s, or `play_end`; idle =
  `active_end`. In AirPlay 2, a pause may only show after `active_state_timeout`
  (10 s by default): the "pause" message of Shairport Sync is not on MQTT.
- The track is kept over `active_end` (an AirPlay 2 pause does not send the
  title again at the end of it), dropped at `play_end`.
- Retained messages (`publish_retain`): never used, not even to correct a stale
  "playing": nothing tells when they were published. Same limit as
  gladys-ovms: a bridge between brokers relays them as live ones.
- No "offline" exists in Shairport Sync. Chosen: the badge `local` with an orange
  dot while the playback is unknown, `unreachable` only when the broker is.
  Never "idle" by deduction. The status is "connected" only once the playback of
  a receiver is known.
- A start missed while the broker was lost is told at the next sound if the
  receiver was idle before; after a restart of the integration nothing is known,
  so no event before the next `active_start`.
- Scene events: tried again for a minute, then dropped (a late "music starts"
  would be false). If the answer of Gladys is lost, the event may run twice.
- Remote control: an option, off by default, as it lets any scene act on the
  phone. QoS 1 only to learn from an MQTT 5 broker that nobody listens (16);
  taken out of the client after 3.5 s or a loss, so never sent again. Play, pause
  and stop are also the writable `playback_state` (Music widget). No volume: only
  relative steps exist, and mute is a blind toggle.
- The volume is the slider of the phone: 0 to -30 dB is 100 to 0 %, -144 is
  muted and keeps the level.
- Covers: kept in memory (4 per receiver), served on demand, never in /data nor
  sent elsewhere. Over 300 KB, Gladys would refuse them: none is shown. Packets
  over 2 MB are refused by the connection; a broker that sends one anyway makes
  the integration give up the covers until the next start.
- Ids: a digest of the topic, not salted (it is in the name of the device).
- Never subscribed: `client_*`, `dacp_id`, `active_remote_id`, `server_ip`.
