// -----------------------------------------------------------------------------
// Runtime texts (English and French): feature names, the status of the
// integration, the badges and the answers of the button. None of them ever
// carries the password of the broker, a topic nor what is being played.
// -----------------------------------------------------------------------------

import { LIMITS, TIMINGS, HOUR } from './constants.js';

const both = (en, fr) => ({ en, fr });

/** "45 s", "5 min", "2 h". */
export function age(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 90) {
    return `${seconds} s`;
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

/** The name of a device, followed by its topic. */
export const DEVICE_NAME = 'Shairport Sync';

/** Feature names, by language (the keys of src/device.js). */
export const FEATURE_NAMES = {
  en: {
    playback_state: 'Playback',
    title: 'Title',
    artist: 'Artist',
    album: 'Album',
    artwork: 'Cover',
    volume: 'AirPlay volume',
    mute: 'Muted',
    play: 'Play',
    pause: 'Pause',
    previous: 'Previous',
    next: 'Next',
  },
  fr: {
    playback_state: 'Lecture',
    title: 'Titre',
    artist: 'Artiste',
    album: 'Album',
    artwork: 'Pochette',
    volume: 'Volume AirPlay',
    mute: 'Muet',
    play: 'Lire',
    pause: 'Pause',
    previous: 'Précédent',
    next: 'Suivant',
  },
};

const PROBLEMS = {
  empty: both(
    'Type the address of the MQTT broker Shairport Sync publishes to.',
    "Saisissez l'adresse du broker MQTT où publie Shairport Sync.",
  ),
  invalid: both(
    'The broker address is not valid: an IP address or a name, or mqtt://address:port, mqtts://address:port.',
    "L'adresse du broker n'est pas valide : une adresse IP ou un nom, ou mqtt://adresse:port, mqtts://adresse:port.",
  ),
  credentials: both(
    'Type the user name and the password in their own fields, not in the broker address.',
    "Saisissez l'utilisateur et le mot de passe dans leurs champs, pas dans l'adresse du broker.",
  ),
  no_topic: both(
    'Type the topic of Shairport Sync: the "topic" of its mqtt settings.',
    'Saisissez le sujet de Shairport Sync : le « topic » de ses réglages mqtt.',
  ),
  too_many_topics: both(
    `Too many topics: ${LIMITS.receivers} receivers at most.`,
    `Trop de sujets : ${LIMITS.receivers} récepteurs au plus.`,
  ),
  topic: both(
    `A topic is not valid: exactly the "topic" of Shairport Sync, without + nor #, not starting with $, no / at the end, ${LIMITS.topic} characters at most.`,
    `Un sujet n'est pas valide : exactement le « topic » de Shairport Sync, sans + ni #, sans $ au début ni / à la fin, ${LIMITS.topic} caractères au plus.`,
  ),
  control: both(
    'The user name or the password holds a line break or a control character.',
    "L'utilisateur ou le mot de passe contient un retour à la ligne ou un caractère de contrôle.",
  ),
  password_without_user: both(
    'A password without a user name: type the user name of the broker too.',
    "Un mot de passe sans utilisateur : saisissez aussi l'utilisateur du broker.",
  ),
};

/** Status texts (multi-language objects for setConnectionStatus). */
export const T = {
  problem: (key) => PROBLEMS[key] ?? PROBLEMS.invalid,
  configUnread: (wait) =>
    both(
      `The configuration could not be read from Gladys: next try in ${wait}.`,
      `La configuration n'a pas pu être lue dans Gladys : nouvel essai dans ${wait}.`,
    ),
  connecting: both('Connecting to the MQTT broker...', 'Connexion au broker MQTT...'),
  unreachable: (reason, wait = '10 s') =>
    both(
      `MQTT broker unreachable (${reason}): tried again every ${wait}.`,
      `Broker MQTT injoignable (${reason}) : nouvel essai toutes les ${wait}.`,
    ),
  dataUnreadable: (wait) =>
    both(
      `The state of the integration in /data could not be read or saved: tried again every ${wait}.`,
      `L'état de l'intégration dans /data n'a pas pu être lu ou enregistré : nouvel essai toutes les ${wait}.`,
    ),
  lost: both(
    'Connection to the MQTT broker lost: reconnecting.',
    'Connexion au broker MQTT perdue : reconnexion.',
  ),
  refused: (reason) =>
    both(
      `The MQTT broker refused the connection (${reason}): stopped, no new try. Correct the user name and the password, or press "Test the connection".`,
      `Le broker MQTT a refusé la connexion (${reason}) : arrêté, aucun nouvel essai. Corrigez l'utilisateur et le mot de passe, ou appuyez sur « Tester la connexion ».`,
    ),
  stopped: both(
    'Stopped: the MQTT broker refused these credentials. Correct the user name and the password, or press "Test the connection".',
    "Arrêté : le broker MQTT a refusé ces identifiants. Corrigez l'utilisateur et le mot de passe, ou appuyez sur « Tester la connexion ».",
  ),
  unanswered: (wait) =>
    both(
      `The MQTT broker closed the connection twice without answering: next try in ${wait}, or press "Test the connection".`,
      `Le broker MQTT a fermé la connexion deux fois sans répondre : nouvel essai dans ${wait}, ou appuyez sur « Tester la connexion ».`,
    ),
  denied: both(
    'Connected to the broker, but it refuses the reading of the topics: check the rights (ACL) of this user.',
    'Connecté au broker, mais il refuse la lecture des sujets : vérifiez les droits (ACL) de cet utilisateur.',
  ),
  /** Connected, but nothing proves that a receiver is there: it only speaks while it plays. */
  waiting: (total, notes) =>
    withNotes(
      `Connected to the broker. The playback of the ${total} receiver(s) is not known now (orange dot on the device): Shairport Sync only speaks when music starts, pauses or stops. If nothing comes then, check the topic and "publish_parsed" (see the guide).`,
      `Connecté au broker. La lecture de ${total} récepteur(s) n'est pas connue pour l'instant (point orange sur l'appareil) : Shairport Sync ne parle que quand la musique démarre, se met en pause ou s'arrête. Si rien ne vient alors, vérifiez le sujet et « publish_parsed » (voir le guide).`,
      notes,
    ),
  connected: (known, total, notes) =>
    withNotes(
      `Connected: playback known for ${known} receiver(s) out of ${total}.${known < total ? ' The others have an orange dot: they only speak when music starts, pauses or stops.' : ''}`,
      `Connecté : lecture connue pour ${known} récepteur(s) sur ${total}.${known < total ? " Les autres ont un point orange : ils ne parlent que quand la musique démarre, se met en pause ou s'arrête." : ''}`,
      notes,
    ),
};

function withNotes(en, fr, { coversOff = false } = {}) {
  if (coversOff) {
    en += ' The covers are no longer read: one was too large for this broker (MQTT 3.1.1).';
    fr += ' Les pochettes ne sont plus lues : une était trop grande pour ce broker (MQTT 3.1.1).';
  }
  return both(en, fr);
}

/** Why a badge has an orange dot (200 characters at most). */
export const BADGE = {
  unknown: both(
    'Playback unknown since the last connection: Shairport Sync speaks when music starts, pauses or stops. What is shown may be old.',
    "Lecture inconnue depuis la dernière connexion : Shairport Sync parle quand la musique démarre, se met en pause ou s'arrête. L'affichage peut être ancien.",
  ),
  silent: both(
    `Said to be playing or paused, but silent for more than ${TIMINGS.silentSession / HOUR} h: the receiver may be off. What is shown may be old.`,
    `Annoncé en lecture ou en pause, mais muet depuis plus de ${TIMINGS.silentSession / HOUR} h : le récepteur est peut-être éteint. L'affichage peut être ancien.`,
  ),
  noRemote: both(
    'The last command reached nobody: receiver off, or "enable_remote" not set in Shairport Sync.',
    "La dernière commande n'a atteint personne : récepteur éteint, ou « enable_remote » absent de Shairport Sync.",
  ),
};

/** Answers of the "Test the connection" button. */
export const TEST = {
  tooSoon: both(
    'Wait a few seconds between two tests.',
    'Attendez quelques secondes entre deux tests.',
  ),
  failed: (reason) =>
    both(`MQTT broker unreachable: ${reason}.`, `Broker MQTT injoignable : ${reason}.`),
  refused: (reason) =>
    both(
      `The broker refused the connection: ${reason}. Check the user name and the password.`,
      `Le broker a refusé la connexion : ${reason}. Vérifiez l'utilisateur et le mot de passe.`,
    ),
  heard: (live, total) =>
    both(
      `Connected to the broker. ${live} receiver(s) out of ${total} spoke during the test.`,
      `Connecté au broker. ${live} récepteur(s) sur ${total} ont parlé pendant le test.`,
    ),
  /** Retained messages only: published one day on this topic, nobody knows when. */
  retained: (count, total) =>
    both(
      `Connected to the broker. ${count} receiver(s) out of ${total} left messages there, at an unknown date, and none spoke during the test. Start some music and test again.`,
      `Connecté au broker. ${count} récepteur(s) sur ${total} y ont laissé des messages, à une date inconnue, et aucun n'a parlé pendant le test. Lancez de la musique et testez à nouveau.`,
    ),
  none: both(
    'Connected to the broker. Nothing from Shairport Sync in 10 s, which is normal when nothing starts or stops: start some music during the test. If there is still nothing, check the topic and "publish_parsed" (see the guide).',
    "Connecté au broker. Rien de Shairport Sync en 10 s, ce qui est normal quand rien ne démarre ni ne s'arrête : lancez de la musique pendant le test. S'il n'y a toujours rien, vérifiez le sujet et « publish_parsed » (voir le guide).",
  ),
  denied: T.denied,
};

/** Errors of a command (Gladys shows or logs them). */
export const COMMAND = {
  off: 'Remote control is turned off in the configuration: nothing was sent',
  unknown: 'This command does not exist: nothing was sent',
  notFollowed: 'This receiver is not in the configuration any more: nothing was sent',
  offline: 'The MQTT broker is not connected: nothing was sent',
  nobody:
    'No Shairport Sync listens to commands on this topic (receiver off, or enable_remote not set): nothing was done',
  refused: 'The MQTT broker refused the command: nothing was done',
};
