# Shairport Sync for Gladys

This integration shows in Gladys what your AirPlay receivers running
[Shairport Sync](https://github.com/mikebrady/shairport-sync) play (a Raspberry Pi
behind a hi-fi amplifier, for example): playback, title, artist, album, cover and
volume. It can start scenes with the music, and control it if you allow it.

**You need an MQTT broker** (Mosquitto for example): Shairport Sync publishes on
it, and Gladys reads it there. The integration contacts nothing else.

**Never tested with a real phone nor a real speaker**: it was checked with a real
Shairport Sync 5.9 server, a simulated AirPlay source and no sound. Unofficial.

Gladys **follows** a receiver here. To send sound from Gladys to an AirPlay
speaker, look at other integrations (Gladys-Airplay, OwnTone).

## Before you start

1. Shairport Sync must have MQTT: `shairport-sync -V` shows `mqtt` in its
   answer. The official Docker image has it; the package of your system may not.
2. In its settings (`/etc/shairport-sync.conf`), then restart it:

   ```
   metadata =
   {
     enabled = "yes";
     include_cover_art = "yes";
   };

   mqtt =
   {
     enabled = "yes";
     hostname = "192.168.1.20";  // your broker
     port = 1883;
     // username = "..."; password = "...";
     topic = "shairport";        // a different one for each receiver
     publish_parsed = "yes";
     publish_cover = "yes";
     // enable_remote = "yes";   // only for the remote control
   };
   ```

Quick check, while you start some music:
`mosquitto_sub -h <broker> -t 'shairport/title' -t 'shairport/active_start' -v`.

## Settings in Gladys

| Setting                 | What to type                                                         |
| ----------------------- | -------------------------------------------------------------------- |
| MQTT broker address     | Its IP address, or `mqtts://address:8883` in TLS                     |
| User name, password     | Those of the broker, if it asks for them                             |
| Topics of the receivers | The `topic` of each Shairport Sync, separated by commas (10 at most) |
| Remote control          | Off by default, see below                                            |

Then open **Discovery**: there is one device per topic, even before any music.
Add it, and choose it in a **Music** widget on the dashboard.

Changing the topic of a receiver makes it another device.

## What you see

- **Playback**: playing, paused, or stopped once the session is over. Shairport
  Sync says that a session is over a little after the last sound (10 s by
  default, `active_state_timeout` in its settings).
- **Title, artist, album**: as the phone gives them. Some apps give none.
- **Cover**: PNG or JPEG up to 300 KB, the limit of Gladys; a larger one is not
  shown.
- **AirPlay volume** and **Muted**: the position of the slider on the phone, not
  the real level of the amplifier.

Gladys keeps no history of music. The name, the address and the model of the phone
are published by Shairport Sync, but this integration does not read them.

## When is it up to date?

Shairport Sync speaks only when something happens, and **says nothing when it is
turned off or unplugged**. So:

- an **orange dot** on the badge of the device: the playback is not known, what is
  shown may be old. It is the case after a start of Gladys or a loss of the
  broker, until the music starts, pauses or stops; and when a receiver said to be
  playing or paused was silent for more than 3 hours. The integration itself is
  shown as connected: it reaches the broker;
- an **unreachable** badge: the connection to the broker is lost (or the topic was
  taken out of the settings);
- a receiver unplugged in the middle of a song, or of a pause, stays shown as
  playing, or paused, during those 3 hours. Gladys does not pretend that the music
  was stopped. A pause that really lasts longer gets the orange dot too, until the
  next message;
- saving other topics in the settings, or a new password, connects again: the
  orange dot comes back on every receiver until its next message.

A message may also be lost on the way, when the receiver is away from the broker for
a moment: a pause or a title may then be missed until the next one. If the return of
the sound is what was lost, the receiver stays shown as paused or stopped while the
titles go by, until the next resume, the next skip or the end.

If you set `publish_retain` in Shairport Sync, the messages kept by the broker are
ignored: nothing tells how old they are. Do not read through a bridge between two
brokers: it passes old messages off as new ones.

## Scenes

Three triggers, for one receiver or for any:

- **AirPlay: the music starts**: turn on the amplifier, for example;
- **AirPlay: the music is over**: turn it off. It comes after the delay of
  `active_state_timeout`; make it longer if short pauses trigger it;
- **AirPlay: another track**, with `title`, `artist` and `album`. The same title
  played again does not count. A track chosen during a pause is told when it plays.

**In doubt, no scene starts.** So these may be missed:

- a start or an end that happens while Gladys, the broker or the connection of the
  receiver is down. If the last thing known of the receiver was the end of its
  music, the missed start is told at the next sound announced: the end of the
  loading, or the next skip or resume. After a restart of Gladys, nothing is known:
  the scene waits for the next true start. An end may so come without its start;
- another track, as long as the playback is unknown (orange dot), and the first one
  heard after a restart of Gladys in the middle of the music;
- an event that Gladys could not take within a minute.

With an AirPlay 2 source, a pause longer than `active_state_timeout` ends the
session: "the music is over", then "the music starts" when it resumes. A shorter
one may not be seen at all. Do not set this delay to 0: Shairport Sync then announces
a start, an end and a start again each time a phone connects.

## Remote control

Off by default. It lets Gladys send play, pause, stop, previous and next to the
phone **through** Shairport Sync:

1. `enable_remote = "yes"` in the settings of Shairport Sync, then restart it;
2. turn on **Remote control** in the settings of this integration;
3. in **Discovery**, update the device to get the buttons.

It depends on the phone and on the app: some ignore these commands. Gladys does
not show what you asked but what the receiver then says, so nothing changes when
the command is ignored. If nobody listens (receiver off, `enable_remote`
missing), the badge says so, with a broker that speaks MQTT 5 (Mosquitto does).
"Nobody" is the word of the broker: a tool subscribed to everything (MQTT Explorer,
`mosquitto_sub -t '#'`) counts as somebody, and hides a receiver that is off.
A command is not sent again when the broker does not answer.

There is no volume command: Shairport Sync only takes "a little louder" and "a
little quieter" over MQTT.

## Problems

| Message                                      | What to do                                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| The playback is not known now                | Normal until the music starts, pauses or stops. Then: same topic on both sides? `publish_parsed = "yes"`? |
| The broker refused the connection            | Wrong user name or password. Nothing is tried again until you correct them or press "Test the connection" |
| The broker refuses the reading of the topics | Allow this user to read `<topic>/#` (and to write `<topic>/remote` for the remote control)                |
| The covers are no longer read                | One was over 2 MB and your broker does not speak MQTT 5. Restart the integration to try again             |
| A title but no cover                         | `publish_cover` and `include_cover_art`; or a cover over 300 KB (said in the logs of the integration)     |

The button **Test the connection** listens for 10 seconds: start some music
meanwhile.

The password of the broker is kept by Gladys in its database, never shown again,
and sent only to your broker.

## Trademarks

Shairport Sync is the work of Mike Brady and its contributors. AirPlay is a trademark of Apple Inc. This integration is unofficial and is not affiliated with, endorsed or sponsored by the Shairport Sync project or Apple.
