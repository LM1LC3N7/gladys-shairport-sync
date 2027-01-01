# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`).

## Shairport Sync (not included)

<https://github.com/mikebrady/shairport-sync> is free software under licences of
the MIT, BSD and ISC types (its `LICENSES` file; Shairport Sync itself:
Copyright (c) 2014-2026 Mike Brady, and the authors of Shairport). No part of it
is included here: the integration reads, as any MQTT client does, the messages it
publishes on the broker of the user. Their names and meanings come from its
documentation (`MQTT.md`) and were checked in its source code and with a real
server.

Shairport Sync has no official logo, and the AirPlay one is not used: `cover.png`
is an original drawing (`scripts/cover.mjs`).

## Runtime dependencies (npm)

Installed by `npm ci` into the image, not modified, each under its own
licence file in `node_modules`:

- `@gladysassistant/integration-sdk` (Apache-2.0), the Gladys SDK;
- `mqtt` (mqtt.js, MIT, <https://github.com/mqttjs/MQTT.js>), the MQTT client,
  and its dependencies (MIT, ISC, BSD and Apache-2.0 licences, listed by
  `npm ls --omit=dev --all`).

## Gladys-testkit (tests only)

`test/helpers/clock.js` is a copy of `src/clock.mjs` of gladys-testkit
(Apache-2.0, the same author as this integration), and
`test/fixtures/device.crt` / `test/fixtures/device.key` (a self-signed test
certificate and its key, for the TLS test of `test/transport.test.js`) are
copies of its `certs/device.crt` / `certs/device.key`. None of them is part of
the image.

## Trademarks

Shairport Sync is the work of Mike Brady and its contributors. AirPlay is a trademark of Apple Inc. This integration is unofficial and is not affiliated with, endorsed or sponsored by the Shairport Sync project or Apple.
