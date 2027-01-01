# gladys-shairport-sync

[Gladys Assistant](https://gladysassistant.com) external integration for
**[Shairport Sync](https://github.com/mikebrady/shairport-sync)**, the free
AirPlay receiver, over the **MQTT broker of the user**: what each receiver plays
(playback, title, artist, album, cover, AirPlay volume), three scene triggers and
an optional remote control. **Checked with a real Shairport Sync 5.9 server and a
simulated source, never tested with a real phone nor speaker. Unofficial.**

User documentation: [docs/en.md](docs/en.md) · [docs/fr.md](docs/fr.md).

## How it works

```
Gladys ⇄ SDK ⇄ src/handlers.js ⇄ src/app.js (ShairportApp)
                                  ├─ src/mqtt.js       mqtt.js client over a guarded socket (packets bounded)
                                  ├─ src/messages.js   topics read, strict parsers (volume, texts, cover)
                                  ├─ src/player.js     one receiver: messages -> what it plays, events
                                  ├─ src/device.js     the Gladys music player, the remote commands
                                  ├─ src/publisher.js  the view of now, 1 batch/s per receiver, 250 states/min
                                  ├─ src/events.js     scene events, tried again for a minute
                                  └─ src/store.js      /data: salt, mark, pause (no secret)
```

- **Reads**: `<topic>/<name>`, one subscription per name, without `#`. What
  describes the phone (address, name, model, identifiers) is not subscribed to.
- **Writes**: only with the option, one word on `<topic>/remote`, not retained,
  QoS 1 for the sole answer of the broker, not sent a second time.
- **Devices**: `ext:<selector>:receiver:<12 hex>`, a digest of the topic;
  features `<device>:<key>`, the keys of `publishNowPlaying` (frozen).
- **Freshness**: a retained message is ignored (its age is unknown). Shairport
  Sync has no "offline" message: before the first live message, after the broker
  was lost, or after 3 h of silence while playing or paused, the playback is
  unknown, shown by the badge, and nothing is sent. Unknown is never turned into
  "stopped". The status is "connected" once the topics are subscribed to.
- **Events**: any message may be lost (QoS 0). In doubt, no scene event leaves.

## Development

```bash
npm install
npm test                                        # node --test, no network but localhost
npm run lint && npm run format:check
npm run audit                                   # npm audit --omit=dev
npm run cover                                   # cover.png, plain Node
memcap node scripts/mutants.mjs                 # mutation check of the guards
npx github:GladysAssistant/integration-store .  # store admission checks
```

The broker of the tests is a fake mqtt.js client (`test/helpers/fakeMqtt.js`)
or a small local one (`test/helpers/broker.js`), Gladys is the SDK's fake, the
clock is virtual (`test/helpers/clock.js`) except in `test/realclock.test.js`
and `test/transport.test.js`.

## Releasing

**Actions → Release → Run workflow** (patch / minor / major): bumps the
version in `package.json` and the manifest, rolls `CHANGELOG.md`, tags,
builds the multi-arch image to GHCR and publishes the GitHub Release.

## License

Apache-2.0 (`LICENSE`). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
(also shipped in the Docker image).

Shairport Sync is the work of Mike Brady and its contributors. AirPlay is a trademark of Apple Inc. This integration is unofficial and is not affiliated with, endorsed or sponsored by the Shairport Sync project or Apple.
