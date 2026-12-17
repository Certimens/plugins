# Extension navigateur

Extension **Manifest V3** (`browser/`) qui mesure la rédaction **directement dans Google Docs,
Word Online et Overleaf**, sans agent de bureau : Chrome, Edge, Opera, Brave, Vivaldi, Arc, Firefox,
Firefox pour Android, Safari macOS et iOS. Un seul jeu de sources, un seul manifest ; le build
en tire le paquet de chaque navigateur (voir [developpement.md](developpement.md)).

Les chemins ci-dessous sont relatifs à `browser/src/`, le dossier qui part dans les paquets.

## Fonctionnement

- `content.js` écoute l'éditeur : dans Google Docs, l'iframe de saisie
  (`.docs-texteventtarget-iframe`) et les clics dans le corps du document ; dans Word Online, il
  tourne dans l'iframe d'édition (`wordeditorframe.aspx` sur `*.officeapps.live.com`) et écoute
  la zone `#WACViewPanel` ; dans Overleaf, la zone CodeMirror `.cm-editor` de
  `overleaf.com/project/…`. Ce qui diffère d'un éditeur à l'autre est décrit dans `EDITORS` —
  **un éditeur s'ajoute là, et nulle part ailleurs**. Les règles de comptage, elles, sont
  communes aux cinq agents ([mesures.md](mesures.md)).
  Le script tourne dans un monde isolé mais pose ses écouteurs sur **le même `document` et la
  même `window` que la page** : celle-ci peut donc émettre ces évènements elle-même, et un
  évènement construit porte `isTrusted` à faux. Toute inscription passe par un unique
  enregistreur qui refuse ce qui ne vient pas de l'agent utilisateur — un écouteur ajouté demain
  ne peut pas devenir l'exception. Les quatre écouteurs de cycle de vie (visibilité, focus,
  perte de focus, départ de page) ne testaient pas ce drapeau : une page mesurée pouvait faire
  monter le nombre de sorties (`counts.exits`) à un nombre de son choix, sous le jeton de l'étudiant.
- `background.js` crée au premier envoi le **document Certimens** du document ouvert
  (`POST /api/documents`, nommé d'après son titre), puis envoie les mesures. Hors-ligne,
  elles restent dans une file
  (`chrome.storage.local`) renvoyée chaque minute. Le badge affiche `ON`, le nombre de mesures en
  attente, `OFF` (non configuré, ou accès refusé par le moteur) ou `II` (mesure suspendue, voir
  [mesures.md](mesures.md)).
- `i18n.js`, `ui.js`, `ui.css`, `rules.js` et `report.js` sont partagés avec le complément Word, que le
  build sert depuis une copie ([langues.md](langues.md)).
- **Quatre portées, six fichiers partagés**, parce que le service worker, les deux pages et le
  volet Word ne chargent pas le même code :

  | Fichier | Chargé par | Ce qu'il porte |
  | --- | --- | --- |
  | `constants.js` | le worker **et** les pages | l'adresse du moteur par défaut, les hôtes de l'export Google Docs, la règle disant quelle adresse de moteur est acceptable, l'encodage d'un dépôt |
  | `i18n.js` | le worker, les pages, le volet Word | le dictionnaire ([langues.md](langues.md)) |
  | `ui.js` | les pages **et** le volet Word | l'en-tête, les messages, le sélecteur de devoirs |
  | `rules.js` | le worker **et** le volet Word | les règles pures appliquées aux réponses du moteur : `retryAfterMs` et ses bornes, `stillWaiting`, l'échéance du jeton (`tokenExpiry`, `tokenDaysLeft`), l'adresse d'appairage tenue à l'origine du moteur (`verificationUri`), la forme d'un frame gardé (`STORED_FRAME`) |
  | `report.js` | le worker **et** le volet Word | le bloc et le lien de *Signaler un problème* |
  | `pages.js` | les deux pages seules | ce qui atteint `chrome.*` : la langue de la page, la demande d'accès au moteur, l'appairage et la déconnexion |

  La règle qui tient l'ensemble : **rien de ce que charge le volet Word ne touche à `chrome.*`**,
  et rien n'est déclaré deux fois. Une valeur écrite dans le worker *et* dans une page divergeait
  sans que rien ne le dise — la popup demandant une permission que le worker n'utilise pas — et
  une fonction d'`ui.js` qui appelait `chrome.permissions` était du code mort livré dans le
  volet Word.

## Ce que l'extension envoie

Une fenêtre part dans le corps de mesure, qui est unique ([moteur.md](moteur.md#le-corps-de-mesure) en
donne la forme, [mesures.md](mesures.md#le-déroulé) ce que le capteur y écrit). L'extension envoie
tous les genres de suite sauf `move`, les sept clés obligatoires de `counts` — et la huitième,
`rewrites`, **sur un site ajouté seulement** (voir *La matière réécrite*, plus bas) —, `flight`
dès deux écarts, `dwell` toujours, et `text` partout où le texte se lit — donc pas sur Overleaf. Ce qui lui est
propre tient à ce qu'elle est faite de deux morceaux qui ne vivent pas pareil : le script de
contenu dure autant que la page, le *service worker* est arrêté à tout moment.

**La session, le numéro et les cumuls vivent dans la page**, dans `content.js`, et non dans le
*service worker*. C'est le *service worker* qu'une fenêtre scellée peut ne jamais atteindre — il
dort, l'extension vient d'être rechargée, le message se perd — et un numéro distribué par le
côté qui n'a pas vu la fenêtre ne pourrait pas dire qu'il en manque une. La fenêtre est donc
numérotée au scellement, **avant** tout envoi et avant toute attente ; celle qui se perd ensuite
laisse un numéro qui saute et des cumuls que les suivantes portent quand même. Rien n'en est
stocké : l'identifiant meurt avec la page, une suspension levée ou un nouvel appairage en ouvre
un autre, et la seule copie qui lui survit est celle qu'une fenêtre en file emporte.

**Sceller et envoyer sont deux temps.** Le scellement est synchrone. L'envoi attend la taille
du document, qui sur Google Docs est un export réseau : les fenêtres scellées attendent derrière
lui et partent **dans l'ordre de leurs numéros**, une à la fois — la lecture qu'une fenêtre
porte se compare à celle de la fenêtre d'avant. Quand la page se ferme pendant qu'un export est
en vol, tout ce qui est scellé part aussitôt avec la dernière taille connue, plutôt que de
rester derrière une réponse qui ne viendra plus.

**Le déroulé** est rempli par `countKeystroke`, avec le genre que `onKeyDown` vient de donner à
la touche pour ses propres comptes, et par les gestionnaires de clic, de collage, de copie et de
correcteur. Les silences y sont écrits par `trackSilence`, qui ne les classe pas : tout silence
d'au moins `GAP_MIN_MS` entre deux frappes comptées, à sa durée réelle — sauf celui d'au plus
`SHORT_GAP_MAX_MS` (3 000 ms) qu'achève une touche prise par une composition. Un silence ne traverse jamais
une session : la première frappe après une suspension levée ou un nouvel appairage n'en termine
aucun. Toutes les durées — fenêtre, suites, silences, écarts entre frappes, appuis, temps de
frappe — sont lues sur `performance.now()` ; l'horloge murale ne donne que `at`. Rien de ce que le moteur déduit du déroulé (frappes, collages, pauses) ne part à côté ;
le capteur ne garde le nombre de frappes, de collages et de caractères injectés que pour les
cumuls `sum` et pour sceller à `FLUSH_KEYSTROKES`. Une fenêtre ne part jamais sans son déroulé
entier : elle est scellée avant d'atteindre `TIMELINE_MAX_RUNS`, et sur une page qui n'a pas
(encore) de document où l'envoyer, une fenêtre qui y arriverait est abandonnée entière.

**Le rythme** demande de voir une touche relâchée : l'extension écoute `keyup`, là où elle
écoutait déjà `keydown`, pour cela seulement. Elle n'y lit aucune touche : un enfoncement
`type` est retenu sous sa position physique (`code`) le temps d'être apparié à son relâchement,
dix au plus, et la table est vidée quand le document est quitté. L'appui se compte au
relâchement, dans la fenêtre ouverte à ce moment-là : une fenêtre scellée entre l'enfoncement
et le relâchement laisse l'appui à la suivante.

**Le bloc `text`** se remplit dans la page, à chaque lecture du document et jamais plus
souvent — `{len}` seul pour la première lecture d'une session ou une taille reprise du cache,
avec la portée (`since`, `at`, `cut`, `add`, `kept`) à chaque lecture neuve qui en suit une autre :

| Éditeur | D'où vient le texte comparé | Au plus tôt toutes les |
| --- | --- | --- |
| Google Docs | l'export texte que le *service worker* fait pour le volume | 30 s |
| Word Online | l'`innerText` du panneau d'édition, déjà lu pour le volume | 5 s |
| Site ajouté | la zone d'édition la plus longue de la page, idem | 5 s |
| Overleaf | rien : pas de bloc `text` | — |

Sur Google Docs, le *service worker* rend donc à la page le **texte** de l'export avec sa
taille — mais **seulement à la page du document lui-même**, reconnue à son adresse : un capteur
posé sur une autre page de Google Docs ne reçoit que la taille, et un site ajouté n'obtient
aucun export. La page garde
cette lecture en mémoire jusqu'à la suivante, ou jusqu'à ce que la mesure s'arrête ; rien n'en
est écrit ni envoyé, hormis les longueurs. `kept` est calculé jusqu'à 1 000 mots de part et
d'autre de la portée (environ 3 ms sur un poste de développement), et omis au-delà.

**À l'envoi**, `background.js` vérifie d'abord ce que le message de la page apporte — un
identifiant de session qui n'en a pas la forme, un numéro qui n'est pas un entier, un déroulé
vide, un mot `why` hors vocabulaire : ce n'est pas une fenêtre du corps, et elle est
**abandonnée** avant d'entrer en file, il n'y a pas d'autre corps où la mettre. Puis il
reconstruit la fenêtre clé par clé, dans l'ordre du corps — la file revient de
`chrome.storage.local` dans l'ordre que le stockage veut — et n'y recopie que les clés du
vocabulaire. Une fenêtre en direct part seule ; une file qui a attendu une coupure part par lots
de 64, et seulement des fenêtres marquées `offline`. Ce marquage dit que le moteur n'a **pas
répondu** à la tentative précédente : s'il a répondu une erreur, ce qui s'empile derrière n'est
pas marqué et repart fenêtre par fenêtre. Une entrée de la file qui n'a pas la forme du corps —
laissée par une version antérieure de l'extension — est abandonnée là où elle se trouve. Et
aucun refus ne fait changer de corps : un `400`, un `409` ou un `413` abandonne la fenêtre, c'est
tout — quand c'est le moteur qui l'a écrit : un `400` ou un `409` dont le corps n'est pas son
JSON (la page d'un proxy) la laisse en file, alors qu'un `413` l'abandonne quel que soit son
corps. Un lot refusé repart fenêtre par fenêtre, pour n'abandonner que celle qui est refusée. Le
`413` bloquait la file jusqu'ici : il était lu comme une panne, et la même fenêtre repartait
chaque minute, trop grosse à chaque fois.

### Un document clôturé

L'auteur d'un document personnel le **clôture** pour en lire le rapport : le moteur n'en prend
alors plus rien, pour de bon (`409 document_closed`, voir
[moteur.md](moteur.md#un-document-clôturé)). Au premier refus, `markClosed` retire de la file
**toutes** les fenêtres de ce document, sans les renvoyer une à une, et note la clôture (`closed`,
document de l'éditeur → document Certimens) ; `enqueue` n'en accepte plus. Un dépôt refusé pour la
même raison, ou une lecture qui rend `closed_at`, font pareil. Le *worker* le dit à la page
concernée (`CERTIMENS_DOC_CLOSED`, à l'onglet qui a parlé et pour le document qu'il a nommé) : le
capteur scelle sa session et `measuring()` répond non. La popup remplace « Les mesures y sont
envoyées » par une ligne permanente (`doc.closed`) et retire le dépôt et le devoir. Si le document
Certimens est supprimé, la marque part avec lui.

La page oublie la marque à la déconnexion et au changement de compte. Elle l'oublie aussi quand le
*worker* lui dit que le document n'est plus clôturé (`closed: false`) : il le lui dit chaque fois
qu'elle annonce son document — ce qu'elle refait, clôturée, quand l'étudiant revient sur l'onglet —
et quand la popup relit le document (`CERTIMENS_DOC_INFO`, avec l'onglet).

### Un autre compte dans le même onglet

`accountEpoch` est un nombre que `clearAccountState` relève chaque fois qu'un compte se termine
ici. Le capteur le compare à celui sous lequel il a commencé (`followAccount`) et, s'il a changé,
jette sa session, ses cumuls et ce qu'il retenait des copies. Une page ouverte entend en général la
déconnexion d'abord ; une page que le navigateur avait figée (bouton Précédent) n'entend rien, et
reprenait la session du compte précédent.

Seul un `401` **écrit par le moteur** met l'extension en « reconnexion nécessaire » : celui d'un
proxy laisse la file attendre, comme une panne.

### Un document que le moteur refuse

Un refus de **créer** un document ne jette aucune fenêtre, et ne retient plus les autres. Un titre
que le moteur refuse (`400`) est d'abord remplacé par un nom neutre daté, `Document (…)`. S'il refuse
encore — un `4xx` écrit par lui, hors `401`, `408` et `429` — `drain` met le document **de côté**
(`setAside`) : ses fenêtres passent en queue de file, dans leur ordre et au plus
`ASIDE_MAX_WINDOWS` (500, les plus anciennes partent), et la file continue. Il est redemandé au
bout de dix minutes, tout de suite par *Envoyer maintenant*, et repart dès que l'étudiant crée le
document depuis la popup. Popup et page d'options disent combien de documents sont refusés et
pourquoi. Une panne du moteur ou la page d'un proxy ne disent rien du document : la file attend.

**Ce qu'une page choisit est borné avant d'être gardé** : le titre à 255 caractères,
l'identifiant à 2 048, les titres retenus à `TITLES_MAX` (500 — les documents ouverts sans y avoir
écrit partent les premiers). Et une écriture que le navigateur refuse (espace plein) se dit dans
les deux fenêtres, jusqu'à la suivante qui passe.

## Ce que l'extension dit d'elle-même

Le contrat — vocabulaire, plafonds, cadence, remise à zéro — est dans
[moteur.md](moteur.md#ce-que-lagent-dit-de-lui-même) ; ce qui suit est ce que l'extension en
fait, et qui ne s'y lit pas. Tout vit dans `background.js`, section `SELF-TELEMETRY`.

- **Où c'est compté.** Les compteurs sont dans `chrome.storage.local` (`telemetry`, et
  `telemetryAt` pour la dernière tentative). Ils ne sont pas de l'état de compte : la
  déconnexion les garde. Les appels au moteur passent tous par `engineFetch` (pas de réponse →
  `network.failure`, et `network.timeout` en plus quand c'est le délai — un `fetch` de
  navigateur ne dit rien d'autre : DNS, TLS et connexion refusée lèvent tous le même
  `TypeError`, et `network.dns`, `network.tls`, `network.refused` ne sont que déclarés) puis
  `readResponse` (5xx, 4xx, 401, et `error.rate_limited` pour un `429`). Une réponse dont le corps
  n'est pas le JSON attendu — la page HTML d'un portail captif ou d'un proxy — compte
  `error.not_json` **au lieu** de ce que son statut aurait compté — sauf un `429`, qui reste
  `error.rate_limited` quel que soit son corps (la couche devant le moteur répond souvent le sien
  en HTML) ; un `2xx` en HTML est lu comme
  une absence de réponse (statut 0), donc ce qui s'empile derrière est marqué `offline`. L'export Google Docs n'est pas un
  appel au moteur et n'est pas compté. Les réponses que l'extension lit comme ordinaires ne le
  sont pas non plus : l'attente d'un appairage (`device_authorization_pending`,
  `device_slow_down`, un `429` sur l'interrogation) — c'est le protocole qui attend, pas un refus
  —, et un `403`/`404` sur un document qu'on consulte (`docInfo`), qui veut dire « supprimé » ou
  « pas à ce compte ». Un refus que l'extension construit elle-même sans appeler le moteur
  (adresse refusée, pas de jeton) ne se compte nulle part. `queue.dropped` se compte à la mise en file, quand `MAX_QUEUE` pousse dehors les
  plus anciennes.
- **Une fenêtre abandonnée sur un refus compte un `window.rejected.*`**, dans `drain`, au moment
  où le curseur la passe : une par fenêtre, d'après le `code` du refus et une table fermée
  (`WINDOW_REFUSALS`), `seq_conflict` pour un `409`, `too_large` pour un `413`, `invalid` pour
  tout code que la table ne nomme pas. Un lot refusé ne compte rien de plus : il repart fenêtre
  par fenêtre, et seule celle qui est refusée est comptée.
- **Les relevés** — `queue.backlog_*`, `queue.stale_*`, `clock.*` — se lisent dans
  `flushTelemetry`, quand l'envoi est dû et avant de demander s'il y a quelque chose à dire
  (`readings`) : une file bloquée suffit à faire partir les compteurs. Ils se lisent appairé ou
  non : sans appairage, la file est vide par construction, et l'horloge ne vient que d'une
  réponse du moteur — celle d'un appairage commencé. Un relevé **remplace**
  celui qu'un envoi échoué a laissé dans les compteurs (`TELEMETRY_SAMPLED`, remis à 1), il ne
  s'y ajoute pas. L'âge de la file est
  celui de la fenêtre en tête (`queuedSince`, son `at`). L'horloge se lit dans l'en-tête `Date`
  des réponses du moteur, que ce *worker* peut lire — ses permissions d'hôte lèvent le CORS sur
  l'adresse du moteur ; une réponse qui ne l'exposerait pas ne donne simplement aucun relevé.
  `engineFetch` en garde le décalage (heure du poste − heure du moteur, à la seconde) dans
  `chrome.storage.session` sous `engineClock` — en mémoire, jamais sur le disque, mais à l'abri
  de l'arrêt du *worker* entre deux alarmes —, et l'envoi suivant le reprend et l'efface : une
  réponse n'est relevée qu'une fois. Sous Firefox sans l'accord de l'étudiant, l'envoi n'est
  jamais dû et rien n'est relevé.
- **`sensor.unavailable`** : cinq secondes après le chargement, sur une page qui nomme un
  document de Google Docs, de Word Online ou d'Overleaf, le capteur qui ne trouve pas la zone
  d'édition de son éditeur l'écrit dans la console **et le dit au *worker***
  (`CERTIMENS_SENSOR_UNAVAILABLE`, accepté d'un capteur seulement), une fois par page. Jamais sur
  un site ajouté : la plupart des pages d'un Moodle n'ont rien où écrire.
- **`installed` et `updated` viennent du navigateur**, par `runtime.onInstalled` (raison
  `install`, ou `update` avec une `previousVersion` différente) plutôt que d'une version gardée
  dans le stockage : c'est la seule source qui lit juste les installations déjà en place le jour
  où ceci est livré — elles n'ont aucune version enregistrée, et passeraient toutes pour
  nouvelles. Un rechargement de la même version (extension dépaquetée) n'est ni l'un ni l'autre.
- **`started` est le démarrage de l'extension, pas le réveil du *service worker***, qu'une
  alarme ou un message réveille plusieurs fois par minute. Un drapeau dans
  `chrome.storage.session` le tient : ce stockage dure le temps du navigateur et s'efface quand
  l'extension est désactivée, rechargée ou mise à jour — exactement les démarrages qu'il y a, y
  compris une extension réactivée, qu'aucun évènement n'annonce.
- **`error.runtime` ne compte que notre code**, et la frontière diffère selon le contexte :

  | Contexte | Ce qui est compté |
  | --- | --- |
  | *Service worker* (page de fond sous Firefox) | ses `error` et `unhandledrejection` : ce contexte n'exécute que l'extension |
  | Popup, page d'options | idem, par `pages.js`, qui le dit au worker par un message (`CERTIMENS_RUNTIME_ERROR`, avec le type et la pile de l'exception), une fois par page |
  | Script de contenu | **jamais `window.onerror`** : la fenêtre est celle de la page, et ses erreurs sont les siennes. L'exception est attrapée à l'entrée de nos gestionnaires — `listen()`, par où passent frappes, collages, copies et départs —, signalée une fois par type d'évènement et par page, puis relancée telle quelle |

  Les minuteurs et l'observateur du script de contenu ne sont pas enveloppés : ils ne font que
  planifier ce que ces gestionnaires font. Une exception qui y naîtrait n'est pas comptée.
- **Où l'erreur a eu lieu, c'est le *worker* qui le garde.** Les pages et le script de contenu
  lui passent le type et la pile de l'exception par message, en mémoire, dans l'extension ;
  `countRuntimeError` (`background.js`) n'en garde que ce que `faultOf` (`constants.js`, chargé
  par le *worker* et les pages) en extrait — nos frames, en nom de fichier nu, sous
  `telemetryFaults` — et c'est cela seul qui part. Le script de contenu ne charge pas
  `constants.js` : il est injecté par trois chemins (manifest, `registerContentScripts`,
  `executeScript`), et un deuxième fichier à chacun aurait été trois occasions de l'oublier.
  `faultOf` lit les deux dialectes de pile : celui de V8 (Chrome, Edge, Opera), dont il ne lit
  que les lignes `at` — les lignes d'avant sont le message, qui peut en compter plusieurs —, et
  `fonction@url` de Firefox et Safari.
- **Les compteurs partent sur l'alarme d'une minute**, bornés à `TELEMETRY_FLUSH_MS` par
  `telemetryAt`, réservé avant l'envoi.
- **Ils partent au receveur Faro du moteur** (`POST /faro/agents`, même adresse que l'API), par un
  `fetch` direct et non par `engineFetch` : `Authorization: Bearer <jeton>` — le jeton de l'API,
  relu juste avant la requête, que le moteur vérifie puis retire avant d'écrire le rapport —, mais
  pas de `X-Certimens-Agent`, et `credentials: 'omit'`, pour qu'aucun cookie de l'espace Certimens
  ne l'accompagne. **Sans jeton** — jamais appairé, ou déconnecté entre-temps —, le même corps
  part à la porte anonyme (`TELEMETRY_ANONYMOUS_PATH`, `POST /faro/agents/anonymous`) de
  l'adresse configurée (celle par défaut, sauf si l'étudiant l'a changée), sans `Authorization` :
  c'est ce qui fait entendre une installation qui ne s'appaire jamais, ou qui échoue avant. Rien
  d'identifiant n'y est ajouté — ni identifiant d'installation, ni compte. Une adresse
  qu'`engineBase` refuse ne reçoit rien, et les compteurs attendent. L'accord
  `technicalAndInteraction` de Firefox reste exigé dans les deux cas. Sans permission d'hôte pour
  une adresse d'établissement pas encore appairée, la requête échoue et les compteurs attendent :
  l'adresse par défaut, elle, est dans `host_permissions`. Un 401 de ce receveur les garde, comme un 429 ou un
  5xx, mais n'est **pas** un `error.auth` et ne touche ni au jeton ni à l'état affiché : c'est le
  prochain appel à l'API qui dira si le jeton est refusé. Le corps est
  construit par `telemetryBody` ; le stockage, lui, ne change pas de forme : `telemetryFaults`
  garde ses frames en `fonction@fichier.js:ligne:colonne`, et `faroFrame` ne les découpe en
  objets Faro qu'à l'envoi, en les revérifiant avec les motifs de `faultOf` (`FAULT_FILE`,
  `FAULT_FUNCTION`) — le receveur écrit ce qu'il reçoit sans en contrôler la forme. Aucune
  permission d'hôte de plus : le *worker* appelle déjà l'API à cette origine, tenue par
  `host_permissions` pour l'adresse de Certimens (`monespace.certimens.fr`, la seule) et accordée par `optional_host_permissions` pour
  un moteur personnalisé, avant tout appairage.
- **Le contexte d'hôte** (`hostContext`) : `host` et `host_version` viennent de
  `browserIdentity`, la même lecture que le lien *Signaler un problème* — `getBrowserInfo()` sous
  Firefox, les marques de `navigator.userAgentData` sous Chromium (l'entrée de brouillage
  « Not A;Brand » sautée, `Chromium` gardé seulement faute d'une marque plus précise), et
  `Version/x` de l'agent utilisateur sous Safari, faute d'autre chose. Seuls le nom (`Firefox`,
  `Google Chrome`, `Microsoft Edge`, `Opera`, `Safari`…) et la version majeure en sortent, jamais
  la chaîne d'agent utilisateur. `os` est `runtime.getPlatformInfo().os` ramené aux familles du
  contrat (`win` → `windows`, `mac` → `macos`, `cros` → `chromeos`, `linux`, `android`, `ios`) ;
  toute autre valeur est omise.
- **Sous Firefox, seulement avec l'accord de l'étudiant.** Firefox range ces compteurs dans
  `technicalAndInteraction`, la seule catégorie de `data_collection_permissions` qui ne peut être
  qu'**optionnelle** : le manifest la déclare dans `optional`, l'étudiant l'accepte à
  l'installation ou plus tard dans les permissions du module (`about:addons`), et sans elle rien
  ne part — les compteurs continuent de compter sur le poste. Le *worker* le lit dans le
  manifest, que seul le paquet Firefox garde (`browser_specific_settings`) : Chrome, Edge, Opera
  et Safari n'ont pas cette catégorie et envoient. Conséquence en développement : une extension
  dépaquetée dans Chrome lit le manifest source, qui la déclare, et n'envoie donc rien.

## Pourquoi un document ne se reprend pas ici

Le complément Word et l'extension LibreOffice écrivent dans le fichier le document Certimens
qu'il alimente, et le reprennent à l'ouverture ailleurs ([moteur.md](moteur.md)). Cette extension
ne le peut pas, et ce n'est pas un manque à combler : ici, un document **est une adresse** — un
identifiant Google Docs, un `WOPISrc`, un projet Overleaf — et il n'y a pas de fichier où écrire
quoi que ce soit. Un `.docx` estampillé par Word perd de toute façon ses propriétés
personnalisées en devenant un document Google, et le script de contenu n'aurait aucun moyen de
les lire.

Ce qui se recoupe malgré tout, c'est la **déclaration d'agent** : une copie commencée dans Word
et finie dans un navigateur le dit au moteur, qui la présente comme telle.

## La popup

Un clic sur l'icône ouvre la popup : l'étudiant y appaire l'agent (un code court confirmé dans son
espace Certimens, voir [moteur.md](moteur.md#adresse-et-authentification)) puis, sur un document,
crée son **document Certimens** (`POST /api/documents`, nom modifiable, pré-rempli avec le titre du
document) et l'ouvre dans le moteur. Elle propose aussi de le rendre sur un devoir auquel l'étudiant
est rattaché (`GET /api/assignments`, puis `PUT /api/documents/:id` avec `assignment_id`) ; ce choix
n'apparaît que pour les comptes au rôle `student` (vérifié par `GET /api/auth/me`).

Elle envoie aussi le **.docx** au document Certimens (`PUT /api/documents/:id`, base64, 18 Mo
au plus) : dans Google Docs en un clic (export `format=docx` avec la session de l'étudiant) ;
dans Word Online, l'iframe d'édition n'a pas accès au fichier, l'étudiant choisit donc une copie
téléchargée (*Fichier › Enregistrer sous › Télécharger une copie*). Un nouvel envoi remplace le
document précédent.

Un devoir dont l'**échéance est passée** reste listé mais n'est plus choisissable. Quand c'est
celle du devoir de la copie (`assignment_deadline`), la popup retire le choix du devoir, le
bouton de rendu et l'envoi du .docx, et dit pourquoi : le moteur les refuserait tous les trois,
la mesure continue, et tout rouvre si l'enseignant repousse l'échéance ([moteur.md](moteur.md)).

Un devoir **fermé à l'étudiant** (`mine_can_hand_in` à `false` : sa classe est archivée, ou il
n'y est plus) reste listé de même, dit « fermé, rendu impossible ». Un **examen chronométré**
(`exam_minutes`) reste choisissable, et sa ligne dit où il s'écrit, d'après la liste de
l'enseignant (`exam.agents`) : ici quand elle nomme `browser` (`assignment.examHere`), dans
l'éditeur Certimens sinon ; l'énoncé le redit en une phrase (`examNotice`, `ui.js` —
[moteur.md](moteur.md#où-une-épreuve-sécrit--la-liste-de-lenseignant)).
Un `403` `exam_time_over` est reformulé (`error.examTimeOver`) comme `deadline_passed` ; une
copie verrouillée, une épreuve en pause ou pas lancée ont chacune leur phrase et ne sont pas
comptées ([moteur.md](moteur.md#une-épreuve-qui-retient-la-copie--verrouillée-en-pause-pas-lancée)). Un
devoir sans échéance est listé en dernier, sous son seul titre — ou la phrase de l'examen, sans
date ([moteur.md](moteur.md#les-deux-autres-portes--le-devoir-fermé-lexamen-écoulé)).

Un document **renommé dans l'éditeur** (titre relevé toutes les 3 s) est renommé côté moteur
(`PUT /api/documents/:id` avec `name`), y compris s'il a été renommé hors-ligne : le
renommage part au prochain envoi. Un nom choisi dans la popup est conservé tant que le titre du
document ne change pas.

Quand l'étudiant est connecté et ouvre un document encore inconnu de l'extension, la popup
s'ouvre d'elle-même (une fois par document et par session de navigateur, Chrome 127+) ; si le
navigateur le refuse (Firefox), l'icône de l'onglet affiche `NEW`. Sans création explicite, le
document Certimens est créé au premier envoi de mesures.

La page d'options s'ouvre à l'installation. Elle ne demande **aucun mot de passe** : le bouton
**Se connecter** obtient un code court auprès du moteur, l'étudiant le saisit dans son espace
Certimens, et l'extension reçoit un jeton d'API — le flux est décrit dans
[moteur.md](moteur.md#adresse-et-authentification). L'adresse du moteur reste repliée dans les
**paramètres avancés** (par défaut `https://monespace.certimens.fr`), et ce qu'elle a le droit
d'être est une règle à part : `https:` partout, `http:` seulement vers un hôte qui ne sort pas
du bâtiment ([moteur.md](moteur.md#ce-que-cette-adresse-a-le-droit-dêtre)). La page la refuse au
moment de la validation, avant même de demander la permission d'hôte au navigateur ; le worker
la refuse à chaque appel, ce qui couvre l'alarme qui termine un appairage et une file qui part
vers une adresse enregistrée avant que la règle existe.

L'attente se passe dans le **service worker**, pas dans la popup : celle-ci se ferme dès que
l'étudiant change d'onglet pour confirmer le code, et une attente qui mourrait avec elle
n'aboutirait jamais. Rouvrir la popup reprend l'appairage là où il en est, et la page d'options
— qui, elle, est un onglet qui reste ouvert — le reprend quand elle **redevient visible** ;
sinon, la même alarme d'une minute que la file d'attente le termine.

**Le dernier geste de l'étudiant l'emporte sur une réponse en route.** Annuler, se déconnecter ou
demander un autre code met fin à l'appairage : chaque étape revérifie sous le verrou de la file,
jusqu'à l'ouverture de la session, que le code est toujours celui en cours (`pairingStands`), et
un jeton remis entre-temps est révoqué. Un appairage qui aboutit révoque le jeton qu'il remplace ; s'il
n'a pas pu l'être, la première fenêtre ouverte sur l'appairage le dit.

La **déconnexion** est offerte aux deux endroits : en icône dans la popup, en bouton texte sur la
page d'options, qui dit quel compte est connecté. Elle reste offerte quand le moteur refuse le
jeton (révoqué depuis l'espace Certimens, par exemple) : la popup n'affiche alors plus le compte,
mais garde cette icône — c'est le seul moyen de solder la session, un nouvel appairage écrivant
un second jeton par-dessus un premier que personne n'a révoqué. La suspension, elle, disparaît
dans cet état : son bandeau n'est pas à l'écran, et sa couleur resterait seule à porter l'état.

Les deux fenêtres disent si le jeton a été révoqué, ce que seul le `204` du moteur établit
([moteur.md](moteur.md#endpoints-utilisés)). Tout ce qui appartient au compte est effacé dans la
même étape (`ACCOUNT_KEYS`, `ACCOUNT_SESSION_KEYS`) ; un test compare ces listes à
`types/storage.d.ts`, si bien qu'une clé ajoutée doit être rangée d'un côté ou de l'autre. Un autre
compte qui s'appaire sans déconnexion passe par le même effacement, après un dernier envoi de la
file sous l'ancien jeton : `signedIn` retombe avant de remonter, ce qui termine les sessions des
pages ouvertes, et une fenêtre commencée avant l'appairage (`accountSince`) est refusée.

### Ce que la popup dit de ce que le moteur sait

Quatre choses que le moteur savait déjà et que la popup ne montrait pas
([moteur.md](moteur.md#ce-que-lagent-dit-à-létudiant-de-ce-que-le-moteur-sait)). Aucune ne
coûte un appel de plus, et **aucune ne fait sortir la configuration du worker** : la popup et la
page d'options reçoivent, dans la réponse de `CERTIMENS_STATUS`, des champs nommés un par un —
comme `publicPairing` — et jamais le jeton, son identifiant ni sa date.

| Champ de `CERTIMENS_STATUS` | Ce qu'il porte | Ce que la popup en fait |
| --- | --- | --- |
| `tokenExpiresInDays` | le nombre de jours **calendaires** avant l'expiration du jeton, de 0 à `TOKEN_EXPIRY_WARN_DAYS` (14) ; `null` au-delà, pour un jeton sans échéance, ou une fois la date passée (c'est alors le `401` qui parle) | une ligne permanente sous le compte : « expire dans N jours », ou « aujourd'hui ou demain » |
| `exempt` | le compte est dispensé de mesure (`measurement_exempt` du dernier `/api/auth/me`) | une ligne permanente ; l'état d'envoi ne dit jamais « à jour » |
| `queued`, `queuedSince` | le nombre de fenêtres en attente, et l'instant de début (`window.at`) de la plus ancienne — la tête de la file après le curseur | « N mesures en attente depuis 14:02 » (l'heure le jour même, la date et l'heure sinon) et le bouton **Envoyer maintenant** |
| `retryAt` | l'instant avant lequel le moteur a demandé de ne pas rappeler ; `null` s'il n'y en a pas, s'il est passé, ou s'il dépasse la borne | « Certimens demande d'attendre : nouvel essai à 14:17. » |

- **L'expiration du jeton.** `adoptToken` garde `tokenExpiresAt` à côté de `tokenId` : l'
  `expires_at` du jeton **dont c'est l'identifiant** dans `GET /api/auth/tokens`, en chaîne ISO,
  ou `''` pour un jeton sans échéance ou une date illisible. Une installation appairée avant
  n'a pas la clé — absente, pas vide : `learnTokenExpiry` relit alors la liste **une fois**,
  quand une fenêtre demande l'état. La fenêtre ne l'attend pas (une popup ne se dessine pas au
  rythme du moteur) : la ligne apparaît à l'ouverture suivante. Un moteur injoignable laisse la
  question ouverte pour le prochain réveil du worker, pas pour le prochain rafraîchissement —
  la page d'options demande l'état toutes les cinq secondes ; un `4xx` qui est une réponse (un
  moteur trop ancien pour la route) vaut « pas de date ». L'écriture se fait sous le verrou de
  la file, configuration relue, et seulement si le jeton est toujours celui de la question.
- **La dispense de mesure.** Chaque lecture de `/api/auth/me` que le worker fait déjà — fin
  d'appairage, liste des devoirs, *Tester la connexion*, rafraîchissement des sites proposés,
  vérification derrière un `404` — passe par `noteExempt`, même verrou, même garde sur le
  jeton. Tant que `exempt` est vrai, **`enqueue` refuse la fenêtre**, au même endroit que celle
  d'un agent déconnecté ; les capteurs ne sont pas prévenus et continuent de compter, puisque la
  dispense se lève côté moteur et que la prochaine lecture de `/me` suffit à repartir. Aucun
  appel n'est ajouté pour la surveiller : une dispense levée n'est connue qu'à la lecture
  suivante (au plus tard celle, quotidienne, des sites proposés).
- **Envoyer maintenant** envoie `CERTIMENS_SEND_NOW` : le worker lance **le même** `drain` que
  son alarme — même verrou, mêmes refus lus de la même façon — à ceci près qu'il n'attend pas un
  `Retry-After` en cours, et répond l'état d'après. Un content script ne peut pas le demander.
- **`Retry-After`.** `retryAfterMs` lit des secondes entières ou une date HTTP, borne le
  résultat à [1 s, `RETRY_AFTER_MAX_MS`] (15 min) et rend `null` pour tout le reste. Un `429`
  ou un `503` qui en porte un lisible inscrit `retryAt` dans l'état d'envoi **stocké**
  (`{ state: 'offline', reached: true, retryAt }`) : le worker peut être arrêté à tout moment,
  et c'est l'alarme qui réveille le suivant qui le relit. L'alarme, une fenêtre qui vient d'être
  scellée, un titre qui change ne tentent rien avant cet instant ; un envoi réussi ou un nouvel
  appairage l'effacent. Un instant plus lointain que la borne n'a pas pu être écrit par ce code
  sur cette horloge — elle a été reculée — et n'est pas attendu. Le **sondage d'un appairage**
  suit la même règle : un `429` qui dit combien attendre range `retryAt` avec l'appairage, et ni
  l'alarme ni une popup qui s'ouvre ne reposent la question avant.
- **Ce que le moteur a reçu.** Dans le bloc du document associé, deux lignes lues dans la
  réponse de `GET /api/documents/:id` que la popup demandait déjà : « Dernière mesure reçue par
  Certimens : … » — la plus tardive des `end` valides de `recent_metrics`, ligne absente si la
  liste est absente, vide ou illisible — et « Ce document est archivé » quand `archived_at` est
  une date.

**Se déconnecter avec des mesures en attente demande confirmation** (`confirmLogout`, dans
`ui.js`) : le nombre est lu au moment du clic, la question le donne, et « Annuler » ne change
rien. Elle est dessinée dans la page — une popup de navigateur ne tient pas partout un dialogue
natif, et le volet Word n'en a pas — avec deux vrais boutons ; le focus va sur celui qui ne perd rien, Échap y
répond, et il revient ensuite sur le bouton de déconnexion. Une fois confirmée, la déconnexion
**tente d'abord un dernier envoi** de la file, sous le jeton qui l'a mesurée, puis révoque et
efface comme avant ; la fenêtre encore ouverte dans une page est scellée par le capteur *après*,
et la file la refuse.

Ces lignes sont des messages d'état (`role="status"`), réécrits seulement quand leur texte
change : une région vivante réécrite à l'identique est relue par certains lecteurs d'écran. La
page d'options reprend les mêmes phrases dans son panneau *Synchronisation*, avec le même
bouton **Envoyer maintenant**.

Ce que la popup ne dit pas : le **badge** de l'icône reste `ON` pour un compte dispensé.

### L'énoncé du devoir

Sous la ligne « Rendu sur : … », un panneau repliable **« Voir l'énoncé »** (`<details
id="statement">`), présent seulement quand le document répond à un devoir (`assignment_id`). Le
déplier demande l'énoncé au service worker (`CERTIMENS_STATEMENT`), à chaque fois : la popup ne
garde rien, et un énoncé change. Un capteur ne peut pas poser cette question — elle n'est pas
dans `FROM_A_SENSOR`.

Le worker fait les lectures et rend une forme vérifiée (`statementOf`, `rules.js`) : la
description y est déjà du **texte** ([moteur.md](moteur.md#lénoncé-dun-devoir)), posée par `textContent` dans un bloc défilable qui
garde ses retours à la ligne et prend le clavier. Aucun `innerHTML`. Ce que la popup dit —
épreuve pas commencée, énoncé indisponible, lecture refusée, échec — est écrit dans une ligne
`role="status"`.

Une pièce jointe est un bouton à son nom et sa taille. Le worker la lit sous le jeton
(`CERTIMENS_STATEMENT_ATTACHMENT`, 20 Mio au plus) et la rend en base64 ; la popup en fait un
`Blob` de type `application/octet-stream` et clique un lien `download` : c'est le navigateur qui
télécharge, sous le nom que l'énoncé affiche, et rien n'est rendu dans une page de l'extension.
Aucune permission de plus n'est demandée. **Non vérifié sur un vrai navigateur** : sous Firefox
et Safari, une popup se ferme volontiers quand le téléchargement s'ouvre ([TESTING.md](../browser/TESTING.md)).

## Signaler un problème

La popup porte, sous sa zone de message, un lien discret **« Signaler un problème »** — à côté
de *Paramètres et état de synchronisation* —, et la page d'options le même en bas de page. Il
ouvre, dans un onglet, le formulaire d'aide de l'espace Certimens en mode « problème », prérempli
d'un bloc qui décrit l'agent. Le contrat — l'adresse, le fragment, les onze clés et leur ordre,
ce qui n'y est jamais — est dans [moteur.md](moteur.md#signaler-un-problème) ; ce qui suit est
ce que l'extension en fait.

- **La page demande, le worker construit et ouvre.** La popup et les options envoient
  `CERTIMENS_REPORT` (`openReport()`, `pages.js`), sans rien d'autre ; le worker lit sa
  configuration, son état, sa file et ses compteurs, construit le lien et l'ouvre par
  `chrome.tabs.create` — qui ne demande pas la permission `tabs`. Une page à qui l'on rendrait la
  configuration pour qu'elle construise le lien elle-même recevrait le jeton avec.
- **Jamais depuis un script de contenu.** `CERTIMENS_REPORT` n'est pas dans `FROM_A_SENSOR` : le
  worker l'ignore s'il vient d'une page où tourne le capteur, comme tout ce qui n'est pas à elle.
- **Un capteur ne parle que du document de sa page.** Les messages d'un capteur qui nomment un
  document (`CERTIMENS_METRICS`, `CERTIMENS_DOC_OPENED`, `CERTIMENS_DOC_TITLE`) sont tenus à
  l'adresse d'où ils viennent (`ownDocument()`, sur `sender.url`) : un identifiant Google Docs
  depuis `docs.google.com` seulement, `word:` et `overleaf:` depuis les hôtes de ces éditeurs,
  et de partout ailleurs `site:` suivi de l'hôte même de la page. Un capteur tourne dans une
  page — et une page que l'étudiant a ajoutée peut être n'importe laquelle : sans cela, un rendu
  compromis sur un site ajouté aurait pu écrire des fenêtres, ou un titre, dans le document
  ouvert dans l'onglet voisin.
- **Le bloc est fait dans `report.js`**, chargé par le worker (`importScripts`, et
  `background.scripts` sous Firefox) et par le volet Word, par lien symbolique : `REPORT_KEYS`,
  `REPORT_FRAGMENT`, le plafond de 1 500 caractères coupé sur une fin de ligne, `unknown` pour
  une valeur absente, les sauts de ligne d'une valeur remplacés par une espace (une valeur ne
  peut pas fabriquer une ligne), et le repli sur l'adresse par défaut quand `engineUrlAllowed`
  refuse celle de la configuration. Chaque agent lui passe ses propres valeurs, nommées une à une
  (`reportValues()`), comme `publicPairing` : un champ ajouté plus tard à l'état n'y entre pas
  par défaut.
- **`host`** est le navigateur et sa version majeure, tel qu'il se nomme : `getBrowserInfo()`
  sous Firefox ; ailleurs les marques des *client hints* (`navigator.userAgentData.brands`), sans
  l'entrée factice (« Not A;Brand ») et en préférant toute marque à « Chromium » ; à défaut, le
  `User-Agent` lu prudemment (`Edg/`, `OPR/`, `Firefox/`, `Chrome/`, `Version/… Safari/`). Ce qui
  ne correspond à rien reste `unknown` : jamais une supposition. **`os`** vient de
  `runtime.getPlatformInfo()` (`linux x86-64`, `win x86-64`, `mac arm`).
- **`status`** est le mot d'état du worker (`synced`, `offline`, `auth_error`, `unconfigured`,
  `idle`), suivi de `(reached)` ou `(unreachable)` hors ligne — jamais le message d'état, qui
  peut porter une phrase du moteur ou une adresse. **`counters`** sont les compteurs de
  télémétrie pas encore partis, dans l'ordre du vocabulaire (`telemetryEvents`).

Le lien n'envoie rien : le formulaire montre le bloc en clair, et l'étudiant peut le retirer.
Il marche **sans être connecté** — un appairage qui échoue est précisément le moment où l'on en a
besoin —, vers l'adresse par défaut tant qu'aucune autre n'est configurée.

## Word Online

- Le document est identifié par le paramètre `WOPISrc` de l'iframe d'édition (stable d'une
  ouverture à l'autre), son nom par le titre affiché dans Word.
- le texte (`text`) est lu dans la page (texte de `#WACViewPanel_EditingElement`), sans export.
- `counts.exits` ne compte que le masquage de la page (autre onglet, navigateur réduit) : un clic
  dans l'en-tête Microsoft 365 fait perdre le focus à l'iframe sans quitter le document. Passer à
  une autre fenêtre ferme quand même la fenêtre de mesure.
- Les sélecteurs de Word Online ne sont pas documentés par Microsoft : à revérifier si la mesure
  s'arrête après une mise à jour de Word. Cinq secondes après le chargement, le capteur
  vérifie que la zone d'édition de l'éditeur existe dans la page et, si elle est absente,
  **l'écrit dans la console** et le compte (`sensor.unavailable`) : une refonte qui la renomme
  fait sinon tout jeter en silence.

> Sur Word pour le web, ne pas utiliser l'extension en même temps que le complément Word : la
> rédaction serait comptée deux fois (le volet le rappelle).

## Overleaf

- Le document est le **projet**, identifié par son id dans l'URL (`overleaf.com/project/<id>`),
  son nom par le titre du projet. Un projet contient plusieurs `.tex`, mais c'est un mémoire que
  l'étudiant écrit, pas un fichier — et l'éditeur passe de l'un à l'autre sans recharger la page.
- La zone d'édition est `.cm-editor` (CodeMirror 6) : un `contenteditable`, pas une iframe.
- **Pas de bloc `text`**, et c'est délibéré : CodeMirror ne rend que les lignes visibles, donc
  compter les caractères présents dans la page donnerait une fraction du document, qui bougerait
  avec l'ascenseur. Le moteur distingue l'absence d'une mesure de la valeur zéro
  ([mesures.md](mesures.md)) ; une mesure fausse, lui, le tromperait.
- Pas d'export non plus : les sources ne sont pas joignables depuis la page, l'étudiant dépose
  donc une copie téléchargée, comme dans Word Online.
- Seul `overleaf.com` est couvert. Une instance auto-hébergée par un établissement a son propre
  domaine, qu'aucun manifest ne peut deviner.

## Les sites que l'étudiant ajoute lui-même

Trois éditeurs sont dans le manifest. Le quatrième n'y sera jamais : **chaque établissement a
son propre Moodle**, son propre Canvas, son propre wiki, et aucune liste ne les nommera tous.
Demander `https://*/*` à l'installation pour les couvrir reviendrait à demander le web entier à
tous les étudiants pour en servir quelques-uns — et c'est exactement ce que les boutiques
regardent de près.

Le site se déclare donc **après**, par l'étudiant, et de trois façons — la même mécanique
derrière, trois moments différents :

**Depuis la page, en un clic.** C'est le chemin normal : l'étudiant est sur son Moodle, il ouvre
la fenêtre de l'extension, qui ne reconnaît aucun éditeur et propose *Mesurer cette page*. Un
clic, le navigateur demande l'autorisation pour **cette origine seule**, et la mesure démarre —
le script est injecté dans l'onglet ouvert (`chrome.scripting.executeScript`), sans recharger la
page que l'étudiant est en train d'écrire. Rien n'est déclaré à l'avance, et rien n'est demandé
pour un site qu'il n'a pas nommé.

L'adresse de l'onglet vient d'**`activeTab`**, qui ne la donne qu'une fois la fenêtre de
l'extension ouverte : l'ouvrir *est* le geste. C'est aussi pour ce geste que la demande se fait
là et non dans le service worker — `chrome.permissions.request` l'exige.

**Depuis la page d'options.** La même adresse peut s'ajouter à la main, et c'est surtout là que
la **liste** des sites ajoutés se relit et se retire. *Retirer* désenregistre le script **et**
rend l'autorisation au navigateur — et **arrête la mesure dans les onglets déjà ouverts** : le
script qui y tourne voit l'adresse quitter la liste, scelle sa fenêtre et ne compte plus rien.
L'enregistrement ne décide que de l'injection ; sans cela, un onglet ouvert continuait d'être
mesuré jusqu'à son rechargement.

**Une page n'est un document que si l'on peut y écrire.** Le script tourne sur toutes les pages
de l'adresse ajoutée, et la plupart n'en sont pas — une page de cours, un carnet de notes, un
index de forum. Une page n'est annoncée au *service worker* qu'une fois qu'elle porte une zone
d'édition (revérifié toutes les trois secondes, pour un éditeur riche chargé après le reste).
Chaque page ouvrait auparavant la fenêtre de création, et laissait son adresse et son titre dans
le stockage de l'extension. Un éditeur riche logé dans une **iframe** (le TinyMCE d'un Moodle ou
d'un Canvas) reçoit aussi les écouteurs de souris : un clic ne traverse pas un cadre, et sans
eux il n'y avait là ni saut, ni reformulation après un clic, ni sélection tracée.

**Parmi ce que l'établissement propose.** L'établissement dit au moteur où ses étudiants
rédigent, et l'extension lit cette liste (`writing_sites` de `GET /api/auth/me`, voir
[moteur.md](moteur.md)) pour la
présenter dans la page d'options, au-dessus de l'ajout manuel. Elle ne la remplace pas : un
étudiant qui rédige ailleurs ajoute toujours son adresse lui-même.

Cette troisième source **propose** et n'accorde rien, et c'est une contrainte avant d'être une
intention : `chrome.permissions.request` n'obéit qu'à un geste de l'utilisateur, qu'aucun serveur
n'aura jamais. Le moteur ne peut donc pas accorder un accès, seulement en suggérer un. D'où la
forme de la carte : **un bouton par adresse**, jamais un « tout autoriser » — ce que le
navigateur affiche ensuite nomme l'origine dont il s'agit, et c'est le seul moment où l'étudiant
est vraiment interrogé. Une proposition refusée reste simplement sur la page.

L'extension n'en retient que ce qu'elle peut réellement demander : `https` et une origine exacte.
Une entrée à joker, en `http` ou d'un autre schéma est écartée sans un mot — la liste vient d'un
serveur, et l'étudiant ne lirait pas ça dans la fenêtre d'autorisation de son navigateur. Un
moteur qui ne connaît pas la route ne propose rien, en silence, et une lecture qui échoue garde
ce que l'établissement proposait la veille (`browser/tests/background.test.mjs`).

Dans les deux cas, le service worker enregistre le script de contenu pour cette origine
(`chrome.scripting.registerContentScripts`, `persistAcrossSessions`).

> **Pourquoi pas « mesurer partout » ?** Demander `https://*/*` une fois et poser le capteur sur
> toutes les pages serait plus simple, et ce serait le mauvais marché : une fenêtre de mesure
> s'ouvrirait dans une webmail, un forum privé, la messagerie d'une banque — et chacune créerait
> son document côté moteur. « Seulement des compteurs » est une promesse sur ce qui **sort** du
> poste, pas une licence pour regarder tout ce qui s'y passe. Le coût est un clic par site ; il
> est payé une fois.

La fenêtre de l'extension ne propose rien là où il n'y a rien à proposer : une page interne du
navigateur, un éditeur déjà connu, un site déjà ajouté, ou un navigateur trop ancien pour
l'enregistrement dynamique — prendre l'autorisation pour ne rien mesurer ensuite serait pire que
de ne rien proposer (`browser/tests/popup.test.mjs`).

`syncSiteScripts()` réconcilie à chaque démarrage, à chaque installation et à chaque changement
de la clé `sites` : un enregistrement survit au redémarrage mais pas à une mise à jour de
l'extension, et retirer un site depuis la page d'options écrit cette clé avant de révoquer la
permission, donc n'y laisse pas de script derrière lui.

Une autorisation révoquée **depuis les réglages du navigateur** retire le site de la liste
(`permissions.onRemoved`, `dropRevokedSites`) : le script est désenregistré et la mesure s'arrête
dans les onglets ouverts. L'accorder de nouveau dans les réglages ne le remet pas : l'étudiant le
rajoute.

Côté capteur, c'est l'entrée `EDITORS.site`, et rien d'autre :

- le **document est la page**, identifiée par `hostname + pathname + search` — c'est dans la
  requête qu'un Moodle nomme le devoir. Cet identifiant ne quitte pas le poste (seul le titre
  part) ; en revanche, une adresse qui change d'une session à l'autre donne un second document.
- la **zone de saisie** est celle qu'une page utilise pour prendre du texte (`textarea`,
  `contenteditable`, et les corps de ProseMirror, Quill, CodeMirror) : une frappe ailleurs — une
  recherche, un menu — n'est pas de la rédaction ;
- les éditeurs riches de Moodle et de Canvas (TinyMCE, CKEditor) mettent leur corps dans une
  **iframe de même origine**, à laquelle le capteur s'attache. Elles sont nommées, et non prises
  toutes : `iframe` tout court attacherait ce capteur à chaque publicité d'une page quelconque ;
- le texte (`text`) est lu dans la zone la plus longue de la page — rien n'y est virtualisé,
  contrairement à Overleaf. Une page sans zone de saisie n'envoie **pas** un volume nul.

### Rendre la copie depuis une page

Sur un Moodle, le devoir « texte en ligne » **n'est pas un fichier** : il n'y a rien à choisir
sur le disque. La copie est dans la page, et c'est elle que l'étudiant envoie — *Envoyer le
texte de cette page*, au même endroit que l'export .docx des autres éditeurs.

C'est l'entrée d'`EDITORS` qui dit comment une copie se rend, et la popup n'en sait rien de plus :

| Éditeur | `deposit` | Ce que l'étudiant voit |
| --- | --- | --- |
| Google Docs | `export` | *Envoyer le .docx* — l'extension l'exporte elle-même |
| Word Online | `pick` | *Choisir le .docx téléchargé* — l'iframe n'a pas accès au fichier |
| Overleaf | `pick` | idem — les sources ne sont pas joignables depuis la page |
| Site ajouté | `text` | *Envoyer le texte de cette page* |

Un éditeur qui ne déclare rien retombe sur `pick` : le repli ne doit **jamais** être l'envoi du
texte de la page, qui ferait sortir du contenu d'un éditeur qui n'a rien demandé.

L'envoi est explicite, comme les deux autres : le texte est demandé à la page **au moment du
clic**, jamais avant, et il ne transite par aucune fenêtre de mesure.

### Reconnaître la plateforme

Une page ajoutée peut être un Moodle ou un Canvas, et le capteur les reconnaît — à la route que
Moodle écrit dans la classe du corps de page (`path-mod-…`) ou à sa balise `generator`, à la
coquille `ic-app` de Canvas. Ça ne sert qu'à **affiner**, deux fois :

- le **nom du document** devient le titre du devoir, au lieu de « Devoir : Dissertation | Mon
  établissement » ;
- la **zone de rédaction** devient le champ du devoir (`#id_onlinetext_editoreditable`) plutôt
  que la plus longue de la page — un long message de forum plus bas battrait la copie ;
- **seul ce champ compte**, quand il est dans la page : une touche tapée dans un autre champ —
  la description que Moodle demande pour une image insérée, une réponse de forum sous le
  devoir — n'est pas une frappe de la copie (`inEditingArea`). Sur une page que personne ne
  reconnaît, la règle est plus étroite : un champ dans un dialogue ne compte pas quand la page a
  un champ hors dialogue (ou l'iframe d'un éditeur riche).

La popup dit laquelle a été reconnue, juste au-dessus du bouton : « c'est bien cette page-là »
est ce que l'étudiant doit lire **avant** d'appuyer sur un bouton qui envoie ce qu'il a écrit.

Une empreinte se périme : rien n'est conditionné à elle. Une page que personne ne reconnaît garde
le comportement générique, et le capteur y marche exactement pareil.

Ce mode est, par construction, le moins sûr des quatre : une page inconnue peut porter son
éditeur autrement. Il vaut mieux qu'un étudiant qui rédige dans son Moodle ne soit pas mesuré du
tout, mais c'est un filet, pas un éditeur pris en charge.

## Aller à la fin de son texte

La règle est dans [mesures.md](mesures.md) (*Règles de comptage*) : un déplacement qui laisse le
curseur **à la fin du texte** ne compte ni saut (`counts.jumps`) ni trajet, et ce qui est tapé
ensuite n'est pas une reformulation ; la touche reste dans la suite `nav`, le clic dans la suite
`click`, et une sélection tracée depuis la fin vers le haut (Maj+flèche, glisser) reste comptée.
L'extension la tient **là où elle sait lire le curseur**, et c'est l'entrée de l'éditeur qui le
dit (`caret` dans `EDITORS`), jamais une supposition tirée du DOM :

| Éditeur | `caret` | Pourquoi |
| --- | --- | --- |
| Google Docs | `null` | le texte et le curseur sont dessinés sur un canevas |
| Word Online | `null` | le panneau d'édition ne porte que les pages proches de l'écran : ce qui suit le curseur dans le DOM n'est pas ce qui le suit dans le document |
| Overleaf | `null` | CodeMirror ne rend pas les lignes hors de l'écran, et l'espace vide qu'il met à leur place se lirait « rien ne suit » |
| Site ajouté | `'dom'` | un vrai champ : un `<textarea>`, ou un `contenteditable` dans la page ou dans l'iframe de l'éditeur riche |

Là où il vaut `null`, un déplacement se compte sur l'instant, exactement comme avant.

**Comment se lit la fin.** Dans un `<textarea>`/`<input>`, le curseur est réduit à un point
(`selectionStart === selectionEnd`) et seul du blanc le suit. Dans un `contenteditable`, la
`Selection` est réduite à un point et, à partir de la fin de sa plage, les nœuds qui suivent dans
la zone éditable ne portent que du blanc (espaces, retours, espace insécable, caractères de
largeur nulle) — une image compte comme du contenu. La recherche **avance nœud par nœud depuis le
curseur et s'arrête** au premier caractère non blanc, ou au bout de 64 nœuds et 1 024 caractères :
au-delà, la réponse est « pas à la fin », donc un saut compté comme avant. Jamais un `innerText`
de la zone : il forcerait une mise en page à chaque flèche (skill `performance-capteurs`). Ce qui
est lu est une position et le fait que ce qui suit soit blanc ; rien du texte n'est gardé, et la
réponse ne dépend pas de ce qui a été tapé.

**Quand.** Un `keydown` et un `mousedown` arrivent **avant** que le curseur bouge. Le déplacement
est donc retenu (`pendingMove` : sa nature et le document du geste, rien d'autre) et tranché une
fois posé : au relâchement de la touche ou du bouton, ou au prochain évènement qui compte quoi
que ce soit, et **toujours avant qu'une fenêtre soit scellée** — un saut est compté dans la
fenêtre qui porte sa suite, jamais compté là puis repris dans la suivante. Un seul cas tranche
avant que le curseur ait bougé : la 200ᵉ frappe d'une fenêtre est une flèche, qui la scelle dans
son propre `keydown` ; le déplacement y est alors compté, comme avant. Ce qu'un déplacement
laisse en suspens ne survit pas à la fin d'une session (`closeSession`).

## La matière réécrite

`counts.rewrites` — les caractères retirés puis remplacés par un texte différent, tapé — est
défini une fois, dans [mesures.md](mesures.md#la-matière-réécrite). Le compter demande de lire
**ce qui est retiré**, et un capteur de touches ne lit pas le texte : c'est donc, comme la fin
du texte, une affaire de ce que l'éditeur laisse lire, et la même entrée d'`EDITORS` en décide
(`caret`).

| Éditeur | `counts.rewrites` | Pourquoi |
| --- | --- | --- |
| Google Docs | **absente** | le texte est dessiné sur un canevas : rien à lire sous le curseur |
| Word Online | **absente** | la page ne porte que les pages proches de l'écran, et la sélection du DOM n'est pas celle du document |
| Overleaf | **absente** | CodeMirror ne rend que les lignes visibles ; ce qu'une sélection couvre hors de l'écran n'est pas dans la page |
| Site ajouté | envoyée | un vrai champ : un `<textarea>`, un `<input>`, ou un `contenteditable` dans la page ou dans l'iframe de l'éditeur riche |

Absente, pas à zéro : le moteur ne tire aucune mesure d'une clé absente, alors qu'un zéro dirait
« rien n'a été réécrit » de quelqu'un dont on n'a rien pu lire.

**Ce qui est lu, et quand.** Tout se lit dans le `keydown`, **avant** que la touche agisse — le
texte qu'elle va retirer est encore là :

- pour un Retour arrière ou un Suppr, **le caractère voisin du curseur**, et lui seul : dans un
  `<textarea>`, celui qui précède (ou suit) `selectionStart` ; dans un `contenteditable`, celui
  du nœud de texte où se trouve la `Selection`. Au bord d'un nœud, les nœuds voisins sont
  parcourus (16 au plus, `REWRITE_SCAN_NODES`) jusqu'à un caractère ou une frontière de ligne —
  un `<br>`, un paragraphe : deux lignes qui se rejoignent ne retirent aucun caractère, et les
  sauts de ligne ne se comptent pas. Les éléments qui coupent une ligne sont **nommés**
  (`LINE_ELEMENTS`), jamais demandés au style calculé, qui coûterait une mise en page ;
- pour une touche qui écrit ou qui efface **par-dessus une sélection**, le texte de la
  sélection : la tranche du champ, ou le texte de la plage (`Range`), jamais le rendu de la
  sélection, qui forcerait une mise en page. Une sélection de plus de `REWRITE_MAX_CHARS`
  caractères n'est pas retenue ;
- une touche répétée (Retour arrière **maintenu**) est suivie caractère par caractère, sans
  compter de frappe, comme pour la rafale de suppression ;
- ce qu'une **composition** écrit (IME, touche morte sous macOS) n'est pas dans ses touches :
  il est lu à sa fin (`compositionend`), seul écouteur que cette mesure ajoute, et seulement
  sur un site ajouté.

Rien d'autre n'est lu : jamais le champ entier pour cette mesure, jamais un `innerText`. Un
`<textarea>` rend sa valeur d'un bloc — c'est la seule façon d'en lire un caractère — mais
seulement aux touches qui effacent ou qui remplacent une sélection, pas à chaque frappe.

**Ce qui ne se lit pas retire la clé de la fenêtre.** Un mot effacé au raccourci
(`Ctrl`/`Cmd`/`Option`+Retour arrière) : jusqu'où il va est l'affaire du navigateur. Un
effacement hors d'un champ de texte lisible — une page qui dessine elle-même son éditeur.
L'effacement en attente est alors abandonné, et la fenêtre part **sans** `rewrites` ; la
suivante la porte de nouveau.

**Ce qui est gardé.** L'effacement en attente et son remplacement (`rewrite`), 2 000 caractères
chacun au plus, le temps de les comparer ; et le dernier retrait compté (`lastRewritten`), pour
la règle de l'aller-retour. En mémoire, dans le script de contenu de la page ; relâchés à la fin
de la session (`closeSession`) ; jamais dans un message au *service worker*, qui ne reçoit que
le nombre, ni dans le journal du mode debug, qui n'en dit que le nombre.

**Ce qui reste hors de vue**, et que la mesure ne prétend pas voir : une correction faite par
le menu du navigateur ou par une correction automatique ne passe par aucune touche — le
remplacement en attente ne la connaît pas ; et un éditeur riche qui réécrit lui-même son DOM
à la frappe peut placer le curseur ailleurs que là où le texte se lit. C'est ce que
`browser/TESTING.md` demande de vérifier à la main sur un vrai Moodle.

## Le jeton hors de portée des content scripts

`chrome.storage.local` porte le jeton (`config.token`), l'appairage en cours (`deviceCode`, et le
jeton entre le sondage et son adoption) et la file. Par défaut, **tout content script le lit** —
y compris celui d'un site que l'étudiant a ajouté, qui peut être n'importe quelle page, en
`http:` compris. Un content script tourne dans le processus de rendu de la page : ce qu'il peut
lire, un processus de rendu compromis le lit aussi.

Le service worker ferme donc cette zone aux content scripts **à chacun de ses démarrages**
(`chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` : rien ne garantit
que le niveau lui survive). Le capteur n'a besoin que de cinq clés — `debug`, `paused`,
`signedIn`, `sites`, `accountEpoch` — et les reçoit autrement :

- **au démarrage**, sa lecture du stockage est refusée ; il demande alors les trois premières au
  worker (`CERTIMENS_SENSOR_STATE`, l'une des deux requêtes qu'un capteur peut faire), qui répond
  trois booléens et un nombre nommés un à un, jamais un objet du stockage ;
- **à chaque changement**, le worker — réveillé par `storage.onChanged` — envoie ces cinq clés,
  et elles seules, à tous les onglets (`chrome.tabs.sendMessage`, toutes les frames). Dans
  Chromium, un content script ne reçoit plus `storage.onChanged` pour une zone qui lui est
  fermée : c'est ce message qui fait arriver tout de suite une suspension ou une déconnexion dans
  un onglet ouvert, y compris un onglet dont le capteur tournait déjà avant que le worker
  redémarre ;
- **au retour d'une page gelée** (bouton Précédent, `pageshow` avec `persisted`), le capteur repart
  fermé et relit son état : gelé, il n'a rien entendu d'une suspension ou d'une déconnexion.

**Là où le navigateur ne le permet pas, rien ne change** : le worker détecte l'absence de
`setAccessLevel` (ou son refus), n'envoie rien aux onglets, et le capteur lit la zone et écoute
ses changements comme avant. Un changement reçu des deux côtés serait appliqué deux fois, sans
effet : chaque branche ne fait qu'aller vers l'état qu'elle nomme.

| Navigateur | `storage.local.setAccessLevel` | Source |
| --- | --- | --- |
| Chrome, Edge, Opera | oui — vérifié dans un vrai Chromium par `make test-host` (lecture refusée depuis le monde isolé du capteur) | page `chrome.storage` de developer.chrome.com ; la donnée de compatibilité de MDN le date de Chrome 140 pour toutes les zones (96 pour `session` seule) |
| Firefox (140 et plus, Android 142 et plus) | **non** : le jeton reste lisible des content scripts | MDN browser-compat-data, `version_added: false`, bogue 1724754 |
| Safari | `session` seule de 17.1 à 27.2, toutes les zones à partir de 27.2 (selon MDN) — **non vérifié** dans un vrai Safari | MDN browser-compat-data |

Aucune version minimale n'a été relevée pour autant : sous Firefox et un Safari plus ancien,
l'extension se comporte exactement comme avant ce changement.

## « Certimens a été mis à jour »

La boutique installe une version nouvelle **sans rien dire** : l'étudiant retrouve un bouton
déplacé et n'a nulle part où aller voir. La popup et la page d'options disent donc une fois, en
une ligne, quelle version tourne, avec un lien vers les notes de release
(`RELEASE_NOTES_URL`, la même adresse dans les cinq agents, vérifiée par `make check`).

La règle est unique et implémentée cinq fois — `showUpdateIfNew()` dans
[`pages.js`](../browser/src/pages.js), `updatedVersion()` dans le complément Word, `noteVersion()`
dans le panneau VS Code, `updated_version()` côté LibreOffice, `noteStart()` dans le plugin
JetBrains, qui la dit par une notification de l'IDE :

1. l'agent garde la version **que l'étudiant a vue** (`seenVersion` ; `telemetryVersion` dans le plugin
   JetBrains, où la même clé sert aux compteurs d'installation et de mise à jour) ;
2. elle diffère de celle qui tourne → la ligne s'affiche, et la version vue est mise à jour ;
3. **elle est absente → c'est une première installation, pas une mise à jour** : la version est
   enregistrée en silence.

Le troisième point est le seul piège, et il se voit le jour de la livraison : lu comme une mise
à jour, il annoncerait à tous les étudiants déjà installés qu'ils viennent de passer à la
version qu'ils utilisent depuis un mois, et accueillerait chaque nouvelle installation par une
note sur une version qu'elle n'a jamais quittée. Les quatre suites le tiennent
(`browser/tests/update.test.mjs`, `word/tests/agent.test.mjs`, `vscode/tests/panel.test.mjs`,
`libreoffice/tests/test_engine.py`) ; le test Kotlin du plugin JetBrains existe (`EngineTest.kt`)
mais n'a jamais été compilé. Ce plugin lit en outre une version absente comme une mise à jour
quand des réglages ou une session existent déjà
([extension-jetbrains.md](extension-jetbrains.md#notification-de-mise-à-jour)).

La ligne est **consommée en étant affichée** : la première des deux fenêtres ouvertes la dit, la
seconde se tait. Une version qui recule est annoncée comme une autre — une boutique qui
retirerait une version laisse l'étudiant sur autre chose que ce qu'on lui avait annoncé.

Trois des quatre agents publiés n'ont que cette ligne : leur hôte a déjà installé la mise à jour quand
elle s'affiche. Le quatrième, LibreOffice, est le seul à avoir besoin qu'on lui dise qu'une mise
à jour **existe** ([extension-libreoffice.md](extension-libreoffice.md#mettre-à-jour-une-extension-déjà-installée)).

## Mode debug

La page d'options a une case **Mode debug**. Activée, elle :

- journalise dans la console du document chaque suppression et la case dans laquelle elle tombe
  (correction immédiate, reformulation différée, révision massive), chaque remplacement compté
  en matière réécrite — par son nombre de caractères, jamais par son texte —, les collages — avec la part
  reprise du texte que l'étudiant a lui-même copié, qui en fait une révision plutôt qu'une
  injection ([mesures.md](mesures.md)) —, les sorties du document et chaque fenêtre envoyée ;
- garde les 30 dernières fenêtres de mesure dans la page d'options (heure, raison de l'envoi,
  compteurs non nuls), à comparer avec ce qu'affiche le moteur. Ce journal appartient au compte :
  une déconnexion l'efface, et rien n'y entre sans session.

Des compteurs uniquement : ni texte ni touches n'y apparaissent, la promesse de l'extension
reste la même.

## Installer en développement

- **Chrome / Edge** : `chrome://extensions` → mode développeur → *Charger l'extension non
  empaquetée* → le dossier `browser/`.
- **Firefox** : `about:debugging` → *Charger un module temporaire* → `browser/src/manifest.json`.
- **Opera, Brave, Vivaldi, Arc** : comme Chrome (`opera://extensions`, `brave://extensions`…).
- **Safari** (macOS, Xcode) : `make build && make -C browser safari`, ouvrir le projet
  `browser/dist/safari-xcode/Certimens/Certimens.xcodeproj`, lancer le schéma *Certimens (macOS)*, puis
  dans Safari : *Réglages › Développement › Autoriser les extensions non signées* et activer
  l'extension dans *Réglages › Extensions*. Le schéma *Certimens (iOS)* la lance sur iPhone et
  iPad.

Pour un moteur local, ouvrir les **paramètres avancés** du formulaire et saisir
`http://localhost:8080` comme adresse du moteur : l'extension demande alors l'accès à cet hôte
(`optional_host_permissions`).

### Sur mobile : déclaré, jamais mesuré sur un appareil

Le manifest déclare Firefox pour Android (`gecko_android`) et le projet Xcode construit une app
iOS : les paquets s'installent donc sur mobile, et les fiches de boutique le disent. **Ce qui n'a
jamais été vérifié sur un appareil, c'est la mesure elle-même** — un navigateur mobile sur
`docs.google.com` est redirigé vers une version de l'éditeur qui n'a ni les mêmes sélecteurs ni
l'iframe de saisie, quand il ne renvoie pas vers l'application native, où aucune extension ne
tourne. Tant que l'essai n'est pas fait, la promesse de boutique tient à un paquet qui s'installe,
pas à un capteur qui compte. C'est le premier essai à faire sur un vrai téléphone.
