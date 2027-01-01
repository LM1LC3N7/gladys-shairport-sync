# Shairport Sync pour Gladys

Cette intégration affiche dans Gladys ce que jouent vos récepteurs AirPlay sous
[Shairport Sync](https://github.com/mikebrady/shairport-sync) (un Raspberry Pi
derrière un ampli hi-fi, par exemple) : lecture, titre, artiste, album, pochette
et volume. Elle peut lancer des scènes avec la musique, et la piloter si vous
l'autorisez.

**Il vous faut un broker MQTT** (Mosquitto par exemple) : Shairport Sync y publie,
Gladys y lit. L'intégration ne contacte rien d'autre.

**Jamais testé avec un vrai téléphone ni une vraie enceinte** : vérifié avec un
vrai serveur Shairport Sync 5.9, une source AirPlay simulée et sans son. Non
officiel.

Ici, Gladys **suit** un récepteur. Pour envoyer du son de Gladys vers une enceinte
AirPlay, voyez d'autres intégrations (Gladys-Airplay, OwnTone).

## Avant de commencer

1. Shairport Sync doit avoir MQTT : `shairport-sync -V` affiche `mqtt` dans sa
   réponse. L'image Docker officielle l'a ; le paquet de votre système, pas
   forcément.
2. Dans ses réglages (`/etc/shairport-sync.conf`), puis redémarrez-le :

   ```
   metadata =
   {
     enabled = "yes";
     include_cover_art = "yes";
   };

   mqtt =
   {
     enabled = "yes";
     hostname = "192.168.1.20";  // votre broker
     port = 1883;
     // username = "..."; password = "...";
     topic = "shairport";        // un sujet différent par récepteur
     publish_parsed = "yes";
     publish_cover = "yes";
     // enable_remote = "yes";   // seulement pour la télécommande
   };
   ```

Vérification rapide, pendant que vous lancez de la musique :
`mosquitto_sub -h <broker> -t 'shairport/title' -t 'shairport/active_start' -v`.

## Réglages dans Gladys

| Réglage                   | Que saisir                                                                 |
| ------------------------- | -------------------------------------------------------------------------- |
| Adresse du broker MQTT    | Son adresse IP, ou `mqtts://adresse:8883` en TLS                           |
| Utilisateur, mot de passe | Ceux du broker, s'il en demande                                            |
| Sujets des récepteurs     | Le `topic` de chaque Shairport Sync, séparés par des virgules (10 au plus) |
| Télécommande              | Désactivée par défaut, voir plus bas                                       |

Ouvrez ensuite **Découverte** : il y a un appareil par sujet, même avant toute
musique. Ajoutez-le, puis choisissez-le dans un widget **Musique** du tableau de
bord.

Changer le sujet d'un récepteur en fait un autre appareil.

## Ce que vous voyez

- **Lecture** : en lecture, en pause, ou arrêté une fois la session terminée.
  Shairport Sync annonce la fin d'une session un peu après le dernier son (10 s
  par défaut, `active_state_timeout` dans ses réglages).
- **Titre, artiste, album** : tels que le téléphone les donne. Certaines
  applications n'en donnent pas.
- **Pochette** : PNG ou JPEG jusqu'à 300 Ko, la limite de Gladys ; une plus grande
  n'est pas affichée.
- **Volume AirPlay** et **Muet** : la position du curseur du téléphone, pas le
  niveau réel de l'ampli.

Gladys ne garde pas d'historique de la musique. Le nom, l'adresse et le modèle du
téléphone sont publiés par Shairport Sync, mais cette intégration ne les lit pas.

## Quand est-ce à jour ?

Shairport Sync ne parle que quand il se passe quelque chose, et **ne dit rien quand
on l'éteint ou le débranche**. Donc :

- un **point orange** sur le badge de l'appareil : la lecture n'est pas connue,
  l'affichage peut être ancien. C'est le cas après un démarrage de Gladys ou une
  perte du broker, jusqu'à ce que la musique démarre, se mette en pause ou
  s'arrête ; et quand un récepteur annoncé en lecture ou en pause est resté muet
  plus de 3 heures. L'intégration, elle, est affichée comme connectée : elle joint
  bien le broker ;
- un badge **injoignable** : la connexion au broker est perdue (ou le sujet a été
  retiré des réglages) ;
- un récepteur débranché en plein morceau, ou en pleine pause, reste affiché en
  lecture, ou en pause, pendant ces 3 heures. Gladys ne fait pas croire que la
  musique a été arrêtée. Une pause qui dure vraiment plus longtemps prend aussi le
  point orange, jusqu'au prochain message ;
- enregistrer d'autres sujets dans les réglages, ou un nouveau mot de passe,
  reconnecte l'intégration : le point orange revient sur chaque récepteur jusqu'à
  son prochain message.

Un message peut aussi se perdre en route, quand le récepteur est coupé du broker un
moment : une pause ou un titre peut alors manquer jusqu'au suivant. Si c'est la reprise
du son qui se perd, le récepteur reste affiché « en pause » ou « arrêté » alors que les
titres défilent, jusqu'à la prochaine reprise, au prochain saut ou à la fin.

Si vous activez `publish_retain` dans Shairport Sync, les messages gardés par le
broker sont ignorés : rien ne dit leur âge. Ne lisez pas à travers un pont entre
deux brokers : il fait passer d'anciens messages pour récents.

## Scènes

Trois déclencheurs, pour un récepteur ou pour tous :

- **AirPlay : la musique démarre** : allumer l'ampli, par exemple ;
- **AirPlay : la musique est terminée** : l'éteindre. Il arrive après le délai
  `active_state_timeout` ; allongez-le si de courtes pauses le déclenchent ;
- **AirPlay : autre morceau**, avec `title`, `artist` et `album`. Le même titre
  rejoué ne compte pas. Un morceau choisi pendant une pause est annoncé quand il est
  joué.

**Dans le doute, aucune scène ne part.** Peuvent donc être manqués :

- un démarrage ou une fin pendant que Gladys, le broker ou la liaison du récepteur
  est coupé. Si la dernière chose connue du récepteur était la fin de sa musique, le
  démarrage manqué est annoncé au prochain son signalé : la fin du chargement, ou le
  prochain saut ou la prochaine reprise. Après un redémarrage de Gladys, rien n'est
  connu : la scène attend le prochain vrai démarrage. Une fin peut donc arriver sans
  son démarrage ;
- un autre morceau, tant que la lecture est inconnue (point orange), et le premier
  entendu après un redémarrage de Gladys en pleine musique ;
- un événement que Gladys n'a pas pu prendre en une minute.

Avec une source AirPlay 2, une pause plus longue que `active_state_timeout`
termine la session : « la musique est terminée », puis « la musique démarre » à la
reprise. Une pause plus courte peut ne pas se voir du tout. Ne mettez pas ce délai à
0 : Shairport Sync annonce alors un démarrage, une fin et encore un démarrage à chaque
connexion d'un téléphone.

## Télécommande

Désactivée par défaut. Elle permet à Gladys d'envoyer lire, pause, arrêter,
précédent et suivant au téléphone, **à travers** Shairport Sync :

1. `enable_remote = "yes"` dans les réglages de Shairport Sync, puis redémarrez-le ;
2. activez **Télécommande** dans les réglages de cette intégration ;
3. dans **Découverte**, mettez l'appareil à jour pour obtenir les boutons.

Cela dépend du téléphone et de l'application : certains ignorent ces commandes.
Gladys n'affiche pas ce que vous avez demandé mais ce que le récepteur dit ensuite :
rien ne change donc si la commande est ignorée. Si personne n'écoute (récepteur
éteint, `enable_remote` absent), le badge le dit, avec un broker qui parle MQTT 5
(c'est le cas de Mosquitto). « Personne » est la réponse du broker : un outil abonné à
tout (MQTT Explorer, `mosquitto_sub -t '#'`) compte pour quelqu'un, et cache un
récepteur éteint. Une commande n'est pas renvoyée quand le broker ne
répond pas.

Il n'y a pas de commande de volume : Shairport Sync n'accepte en MQTT que « un peu
plus fort » et « un peu moins fort ».

## Problèmes

| Message                                | Que faire                                                                                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| La lecture n'est pas connue            | Normal tant que la musique ne démarre pas, ne se met pas en pause ou ne s'arrête pas. Ensuite : même sujet des deux côtés ? `publish_parsed = "yes"` ? |
| Le broker a refusé la connexion        | Mauvais utilisateur ou mot de passe. Rien n'est retenté tant que vous ne les corrigez pas ou n'appuyez pas sur « Tester la connexion »                 |
| Le broker refuse la lecture des sujets | Autorisez cet utilisateur à lire `<sujet>/#` (et à écrire `<sujet>/remote` pour la télécommande)                                                       |
| Les pochettes ne sont plus lues        | L'une dépassait 2 Mo et votre broker ne parle pas MQTT 5. Redémarrez l'intégration pour réessayer                                                      |
| Un titre mais pas de pochette          | `publish_cover` et `include_cover_art` ; ou une pochette de plus de 300 Ko (dit dans les journaux de l'intégration)                                    |

Le bouton **Tester la connexion** écoute pendant 10 secondes : lancez de la musique
pendant ce temps.

Le mot de passe du broker est gardé par Gladys dans sa base, jamais réaffiché, et
envoyé seulement à votre broker.

## Marques

Shairport Sync est l'œuvre de Mike Brady et de ses contributeurs. AirPlay est une
marque d'Apple Inc. Cette intégration est non officielle : elle n'est ni affiliée
au projet Shairport Sync ou à Apple, ni approuvée ou parrainée par eux.
