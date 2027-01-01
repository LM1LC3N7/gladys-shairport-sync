# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** for Shairport Sync (an AirPlay
receiver): a Node.js service (Node 22+, ESM, no build step) that runs in its own
sandboxed Docker container, reads the MQTT messages of each receiver on the
broker of the user (`mqtt`), and talks to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js).
It started from the official JavaScript template.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner (memcap on this VM)
node --test test/unit.test.js             # one file
node --test --test-name-pattern "volume"   # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          SDK wiring only (src/handlers.js, handlers before connect())
src/handlers.js                   the SDK handlers -> ShairportApp (also used by the tests)
src/app.js                        broker connection, Discovery, status, badges, commands, test button
src/player.js                     one receiver: live messages -> view and events (no network)
src/messages.js                   the subtopics, strict parsers of their payloads (pure)
src/device.js                     the music player published, writes -> remote commands (pure)
src/publisher.js                  the view of now: 1 batch/s per receiver, 250 states/min
src/events.js                     scene events, tried again for a minute, in order
src/mqtt.js                       mqtt.js over a guarded socket (PacketGuard), MQTT 5 maximumPacketSize
src/identity.js, src/store.js     ids, mark of refused credentials, /data/shairport-state.json
src/config.js, src/constants.js   configuration (DEFAULT_CONFIG mirrors the manifest), keys, timings
src/i18n.js                       feature names, statuses, badges (en/fr)
scripts/mutants.mjs + .json       mutation check of the guards (not in the image, not in CI)
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test, SDK fake Gladys, fake broker, virtual clock
```

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`, `platformId` being the unique id the
  platform gives the device (serial, cloud id, MAC), never a label. Gladys keys
  devices, their history, scenes and dashboards on them: changing one creates a
  new device and orphans the old one. The same goes for every key users store:
  manifest `config_schema`, `actions`, widget and scene keys, feature keys.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except on the README's hand-pushed tag path, which bumps all three
  together before tagging. `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Unknown is not stopped.** Shairport Sync never says that it is off. Only a
  live message makes a state or an event; a retained one is ignored; without the
  broker nothing is sent, above all not "idle".
- **In doubt, no event.** Any message may be lost: a scene event leaves only when
  the messages prove it (`src/player.js`), never twice for the same thing.
- **Commands.** Only the words of `commandOf`, only on `<topic>/remote`, only
  with the option, never retained, never sent twice. What is shown comes from
  the receiver.
- **Privacy.** Subscribe name by name, never to `#` nor to `client_*`. Neither a
  topic nor a title in a log.
- **/data.** An unreadable /data is never written over nor taken for empty.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network.
