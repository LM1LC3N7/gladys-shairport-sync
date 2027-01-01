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
- A topic kept in the settings keeps its player (end of the last session, last
  track), and the events waiting for Gladys are kept too; another broker forgets.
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
  Never "idle" by deduction. The status is "connected" once the topics are
  subscribed to, and its text says what is not known.
- Silence: 3 h, playing or paused. Titles come every few minutes while playing, and
  `active_end` follows a pause or the end of a stream within its delay.
- A missed start is told at the next `play_resume` if the last thing known was
  `active_end`, whoever lost the broker (Gladys or the receiver). Not on
  `play_start` nor `play_flush`: read in rtsp.c and player.c (MIT), AirPlay 2 opens
  the stream before the sound, and may flush after the end. After a restart of the
  integration nothing is known, so no event before the next `active_start`.
- `track_changed` waits for the sound (never while paused, flushed or unknown). A
  `play_start` without the `play_end` of the stream before is a receiver restarted:
  its track is forgotten.
- An artist or an album of another track without its title: the title is unknown.
- Limits left: a lost `play_flush` shows a pause as playing; a lost `play_resume`
  shows a pause until the next resume, end or session (titles do not correct it); with `active_state_timeout = 0`, a start,
  an end and a start leave at each connection, as the receiver says them.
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

## Next patch

Next patch (shairport-sync-r2): playback shown unknown when titles go by after a lost play_resume (N2); a title more than 2 s after its artist leaves without artist nor album (N3); a partial refusal of the broker is told as a full one (N4), and has no test (N5)
