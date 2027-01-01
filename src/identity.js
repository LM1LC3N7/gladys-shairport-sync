// -----------------------------------------------------------------------------
// Ids and marks.
//
// The id of a receiver is a digest of its topic, the only thing that tells two
// receivers apart on a broker. Not salted: the topic is typed by the user and
// shown in the name of the device, there is nothing to hide, and the same topic
// gives the same device even after /data was lost.
// The mark of refused credentials is salted and truncated, never reversible.
// -----------------------------------------------------------------------------

import { createHash, createHmac } from 'node:crypto';

/** The platform id of the receiver publishing under `topic` (frozen rule). */
export const receiverId = (topic) =>
  createHash('sha256').update(`receiver\n${topic}`).digest('hex').slice(0, 12);

const digest = (salt, label, text) =>
  createHmac('sha256', Buffer.from(salt, 'hex')).update(`${label}\n${text}`).digest();

/**
 * The mark of refused credentials: two bytes of independent digests. Too
 * short to find the password again (a dictionary leaves one word in 65536),
 * enough to recognize the same ones after a restart.
 */
export const refusedMark = (salt, credentials) => [
  digest(salt, 'refused-1', credentials)[0],
  digest(salt, 'refused-2', credentials)[0],
];

export const sameMark = (a, b) => Boolean(a && b) && a[0] === b[0] && a[1] === b[1];
