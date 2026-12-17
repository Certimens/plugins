# Plugin JetBrains

Un plugin pour la **plateforme IntelliJ** dans `jetbrains/`, paquet
`jetbrains/dist/certimens-jetbrains.zip` : un seul plugin pour IntelliJ IDEA, PyCharm, WebStorm,
PhpStorm, GoLand, CLion, Rider, RubyMine, RustRover, DataGrip et Android Studio, parce qu'il ne
dépend que du module `com.intellij.modules.platform` et d'aucun langage. Version minimale :
**2025.3** (`since-build` 253), sans borne haute.

Comme l'extension VS Code, dont il reprend le capteur règle pour règle, il mesure **un projet
entier, fichier par fichier** : chaque fichier écrit devient un document Certimens distinct.

> **La couche IDE n'a pas encore tourné.** Le cœur compile et ses tests passent ; `src/ide`
> compile contre IntelliJ IDEA 2025.3 et le paquet se construit, mais le plugin n'a jamais été
> chargé dans un IDE. Voir [*Ce qui n'a pas encore tourné*](#ce-qui-na-pas-encore-tourné) avant
> de s'y fier ou de le publier.

## Les fichiers

`src/` est coupé en deux, et la coupe est la règle de l'agent : **le cœur n'importe rien de la
plateforme**. C'est Gradle qui le prouve — `:core` est compilé sans l'IDE sur son chemin de
classes — et c'est ce qui rend les règles vérifiables par JUnit seul.

`src/core/kotlin/fr/certimens/jetbrains/core/` — Kotlin et la bibliothèque du JDK, rien d'autre :

- `Sensor.kt` : les fenêtres de mesure, une instance par fichier mesuré. Le port de
  `vscode/src/sensor.js`, mêmes noms de constantes, même table `WIRE_FLUSH_REASONS`, mêmes
  règles ; `make check` le compare aux quatre autres capteurs.
- `Engine.kt` : le client du moteur — appairage, création des documents, file hors-ligne, envoi
  par paquets, refus, télémétrie de l'agent, lien de signalement. Synchrone : c'est l'hôte qui
  choisit le fil.
- `Http.kt` : le client HTTP du JDK, sans redirection, sous une échéance qui couvre tout l'appel.
- `Storage.kt` : l'état (`state.json`) et la file (`queue.jsonl`, en ajout seul, avec son
  curseur `queue.sent`).
- `Json.kt` : un écrivain et un lecteur JSON minimaux. L'ordre des clés du corps de mesure est
  un contrat ([moteur.md](moteur.md#le-corps-de-mesure)) et l'agent n'a aucune dépendance
  d'exécution : l'écrivain garde l'ordre d'insertion et écrit un nombre entier sans décimale.
- `Messages.kt` : les deux dictionnaires ([langues.md](langues.md)).
- `Statement.kt` : l'énoncé du devoir auquel un fichier répond — la description convertie en
  texte et la page affichée ([plus bas](#lire-lénoncé-du-devoir)).
- `Files.kt` : les motifs d'exclusion, les fichiers exclus par l'étudiant, et la règle « le curseur est à la fin du texte ».

`src/ide/kotlin/fr/certimens/jetbrains/ide/` — la couche mince, qui ne porte aucune règle de
mesure :

- `CertimensService.kt` : l'hôte, un service d'application. Il traduit les évènements de l'IDE
  en appels du capteur, tient un capteur par fichier, et confie le réseau à un fil d'arrière-plan.
- `Platform.kt` : ce que l'IDE prête au cœur — le coffre de mots de passe — et l'enveloppe des
  gestionnaires de collage.
- `ToolWindow.kt` : la fenêtre d'outils Certimens, en Swing.
- `Actions.kt` : le démarrage et les cinq commandes du menu *Outils › Certimens*.

`src/ide/resources/META-INF/plugin.xml` déclare le tout. L'interface ne reprend rien de
`browser/src/` : une fenêtre d'outils est faite des composants de l'IDE, qui suivent son thème
et son accessibilité. Seuls `LICENSE` et `NOTICE` sont des liens vers la racine.

## Ce que voit l'IDE

La plateforme ne livre pas les frappes à un plugin qui ne veut pas s'interposer dans la saisie :
elle signale **ce qui change** dans un document (`DocumentListener`, par le *multicaster* de
l'`EditorFactory`) et **où va le curseur** (`CaretListener`, `SelectionListener`). Aucune touche
n'est lue, ni son code ni son caractère : la seule chose regardée d'un évènement clavier est sa
**classe** — « l'évènement en cours est un évènement clavier » —, pour dire d'où vient un
déplacement.

Une modification porte le texte inséré **et le texte retiré**. C'est la différence avec VS Code,
qui ne donne que la longueur de ce qui part : ici le capteur ne suit aucun texte en mémoire, et
`counts.rewrites` est dans toutes les fenêtres. Les deux fragments sont mesurés, comparés en
mémoire dans l'appel, puis relâchés ; ils ne sont ni journalisés, ni écrits, ni envoyés.

### Un geste, un évènement

L'IDE rapporte une frappe à trois curseurs comme trois modifications, et une parenthèse fermée
avec celle qu'on tape comme deux. L'hôte **regroupe** les modifications d'un même geste — toutes
celles que l'IDE applique avant de rendre la main — et les remet au capteur en une fois
(`deliver`, par `invokeLater`), datées de l'instant où elles ont eu lieu et non de celui de la
remise. Le déplacement du curseur qui accompagne le geste est remis après elles : c'est ce qui
permet au capteur d'y reconnaître l'écho d'une frappe (`SELECTION_ECHO_MS`) plutôt qu'une
navigation.

### Ce qui a apporté un bloc

Un bloc de plus d'`INJECTION_MIN_CHARS` caractères peut être un collage, une complétion
acceptée, un modèle de code, la proposition d'un assistant. L'IDE, lui, sait ce qu'il est en
train de faire, et l'hôte le lui demande au moment de la modification (`pastedNow`) :

| Ce que l'IDE exécute | Ce que le capteur écrit |
| --- | --- |
| une annulation ou un rétablissement (`UndoManager`) | `other`, suivi d'`undo` pour l'annulation |
| un collage : un des trois gestionnaires de collage de l'éditeur est en cours (`EditorPaste`, `EditorPasteSimple`, `EditorPasteFromX11`, enveloppés par `PasteHandler`), ou l'action en cours a `Paste` dans son identifiant (*Coller depuis l'historique*…) | `paste` |
| un glisser-déposer | `paste` |
| **une autre commande** de l'IDE (`CommandProcessor.currentCommand`) : complétion, modèle de code, intention, génération, refactorisation, complétion en ligne d'un assistant | `suggest` |
| rien de tout cela | `paste` — ne pas savoir n'est pas une suggestion |

`PasteHandler` enveloppe le gestionnaire d'origine et n'en change rien : il compte qu'un collage
est en cours, appelle l'original, décompte. **Le presse-papiers n'est jamais lu**, ni là ni
ailleurs.

La lecture n'est sûre que dans un sens, comme chez VS Code. Un plugin tiers qui colle par sa
propre commande, sous un identifiant qui ne dit pas `Paste`, passe en `suggest` ; un assistant
qui écrirait hors de toute commande passerait en `paste`. Le glisser-déposer est reconnu à deux
indices qui ne sont pas des API publiques — le nom de la classe de l'évènement AWT en cours et
le groupe de commandes `DndCommand` de l'éditeur : s'ils changent, un dépôt devient un
`suggest`, et c'est un point de [`jetbrains/TESTING.md`](../jetbrains/TESTING.md).

Un bloc que le fichier contenait déjà ailleurs est une suite `self`, comme chez VS Code : le
document est lu une fois à l'arrivée du bloc, cherché, relâché.

### Ce qui n'est pas de l'étudiant

Une modification ne compte rien — et fait oublier l'effacement qui attendait de savoir s'il
était une réécriture (`Sensor.foreign`) — quand l'IDE dit lui-même qu'elle n'est pas une
écriture dans le fichier affiché :

- le texte est **remplacé en entier** (`isWholeTextReplaced` : rechargement depuis le disque,
  changement de branche) ;
- le document est en **modification en masse** (`isInBulkUpdate`) ;
- l'IDE **n'est pas l'application au premier plan** ;
- le fichier **n'est pas celui affiché** dans l'éditeur sélectionné d'un projet ouvert : un
  renommage qui atteint dix fichiers n'est pas dix fichiers écrits.

Les modifications de fils d'arrière-plan sont ignorées de la même façon. Un reformatage de tout
le fichier qui passerait par des modifications ordinaires, lui, est une commande : ses blocs
partent en `suggest`.

### Les déplacements

| D'où vient le déplacement | Suite |
| --- | --- |
| l'évènement en cours est un évènement souris | `click` — une sélection à la souris n'en fait qu'un, au relâchement |
| un évènement clavier, pendant une action de l'éditeur (`Editor…` : flèches, Début, Fin, avec ou sans sélection) | `move`, mesuré à la **distance** comme chez VS Code |
| autre chose — *Aller à la déclaration*, une recherche, *Tout sélectionner* | rien n'est écrit |

Seul le curseur principal est suivi, et seulement dans un éditeur principal (`MAIN_EDITOR`) :
ni la console, ni une comparaison, ni un champ de recherche.

## Ce que porte une fenêtre

Le corps est celui de [moteur.md](moteur.md#le-corps-de-mesure), et ce que ce capteur y met est
ce que met celui de VS Code :

| Bloc | |
| --- | --- |
| `runs` | `type`, `erase`, `other`, `gap`, `move`, `click`, `paste`, `self`, `suggest`, `undo`. Jamais `nav`, `copy`, `fix` |
| `counts` | les huit clés, `rewrites` dans **toutes** les fenêtres |
| `flight` | oui, sur les modifications de la taille d'une frappe |
| `dwell` | non : aucune touche n'est vue, donc aucun relâchement |
| `text` | oui (`len`, portée de la modification, `kept` par mots sous `TEXT_KEPT_MAX_WORDS`) |
| `unseen` | rien |

Une fenêtre se ferme après `IDLE_FLUSH_MS` sans frappe, à `FLUSH_KEYSTROKES` frappes, et sur ce
que l'hôte voit :

| Ce qui arrive | Déclencheur | `why` |
| --- | --- | --- |
| l'IDE enregistre le fichier | `save` | `save` |
| *Envoyer maintenant* | `manual` | `save` |
| l'IDE n'est plus au premier plan | `blur` | `away` |
| le dernier éditeur du fichier est fermé, ou le fichier est exclu | `close` | `end` |
| la mesure est suspendue | `pause` | `end` |
| déconnexion | `logout` | `end` |
| l'IDE se ferme, ou le plugin est déchargé | `deactivate` | `end` |

**L'IDE enregistre de lui-même** — à la perte du focus, à l'inactivité, avant une exécution. Un
`save` n'y est donc pas un geste de l'étudiant comme dans un traitement de texte, et à la perte
du focus l'ordre entre l'enregistrement et le départ décide si la fenêtre part en `save` ou en
`away` : c'est à observer dans un IDE réel (`TESTING.md`).

À la fermeture de l'IDE, les fenêtres en cours sont scellées et **écrites dans la file, pas
envoyées** : le processus peut finir avant la réponse du moteur, et le démarrage suivant les
envoie — marquées `offline`, comme tout ce qui a attendu. **Un appel en cours à ce moment-là est
abandonné** (`HttpTransport.close`, depuis `dispose`) : c'est le même fil qui attend le moteur et
qui écrit la file, et une réponse attendue jusqu'à son délai laisserait les fenêtres scellées
derrière elle hors du disque quand le processus s'arrête. La fenêtre de cet appel est déjà dans
la file ; elle repart au démarrage suivant, et le moteur reconnaît un renvoi.

`active` ne dépasse jamais `ms` : des déplacements reportés d'une fenêtre qui n'a pas été
scellée apportent leur temps effectif, pas la durée dans laquelle ils ont eu lieu, et la somme
est ramenée à la durée de la fenêtre au scellement.

## Quels fichiers sont mesurés

Un fichier du disque local, non binaire, situé dans une **racine de contenu** d'un projet
ouvert, et que les motifs d'exclusion ne couvrent pas.

- **Identité** : `jetbrains:<8 chiffres hexadécimaux>:<chemin relatif>`. Les huit chiffres sont
  le début du SHA-1 de l'adresse de la racine — hachée parce qu'elle contient le nom du compte
  du poste ; rien d'autre n'en sort.
- **Nom** du document côté moteur : `<nom de la racine>/<chemin relatif>`.
- **Créé à la première frappe réelle**, pas à l'ouverture : un fichier seulement lu n'ouvre
  aucun document.

Les motifs livrés (`DEFAULT_EXCLUDE` dans `Files.kt`) sont ceux de VS Code, plus `.idea` et
`.gradle` : dépendances, sorties de compilation, environnements virtuels, fichiers minifiés,
verrous. Ils s'appliquent toujours. *Exclure ce fichier* retient le chemin du fichier affiché
**sous sa racine de contenu**, dans l'état du plugin (`state.json`) et jamais dans le dossier du
projet : un projet reçu d'un autre ne peut pas arriver avec des exclusions, et deux projets
ouverts qui contiennent le même fichier voient la même. La même commande le retire. Une
exclusion survit à une déconnexion. Un fichier couvert par un motif plus large n'est pas modifiable par cette
commande, et la notification nomme le motif. Il n'y a pas encore d'écran pour éditer la liste.

Ce qui n'est pas fait, et que VS Code fait : suivre un **renommage** (le fichier renommé ouvre
un second document), mesurer un **notebook**, mesurer un fichier distant.

## Se connecter

Par appairage, comme tous les agents ([moteur.md](moteur.md)) : la fenêtre d'outils affiche un
code court, ouvre la page de confirmation, et interroge le moteur depuis le fil d'arrière-plan
jusqu'à recevoir le jeton. **Aucun mot de passe n'est demandé dans l'IDE.**

**La page ouverte est une page du moteur, ou sa page `/device`.** L'adresse que le moteur donne
(`verification_uri_complete`, à défaut `verification_uri`) n'est gardée que si son origine —
schéma, hôte et port — est celle de l'adresse où l'appairage a été demandé, sans nom
d'utilisateur devant l'hôte ; toute autre est remplacée par `<moteur>/device`. Le code reste
valable : seul le raccourci est perdu. Un appairage ne doit pas être ce qui envoie un navigateur
sur un autre site.

Le jeton est gardé dans le **coffre de mots de passe de l'IDE** (`PasswordSafe`) — le trousseau
du système ou le fichier KeePass de l'IDE, selon le réglage de l'étudiant —, jamais dans un
fichier de réglages ni dans un journal. Si l'étudiant a réglé son IDE sur « ne pas enregistrer
les mots de passe », la session ne survit pas au redémarrage. Chaque jeton y a **son entrée**, au
nom tiré au hasard et noté dans `state.json` : le trousseau est commun à tous les IDE du poste,
et une entrée au nom fixe ferait envoyer par l'un, avec son compte, sous le jeton d'un autre.

Un appairage annulé pendant que le moteur répond ne connecte personne : le jeton qu'il aurait
livré est révoqué. Si le moteur ne répond pas au moment de dire à qui est le jeton, celui-ci est
gardé et la question reposée jusqu'à l'expiration du code. Si le coffre refuse d'enregistrer le jeton
(trousseau verrouillé, accès refusé), il est révoqué, la session en cours reste comme elle était et
la fenêtre d'outils le dit (`error.tokenNotKept`).

**Changer de compte efface ce que le précédent a laissé** : la file, la correspondance fichier →
document et la **suspension**, qui est le choix d'une personne. Se reconnecter au même compte, à
la même adresse, garde tout. Le compte se reconnaît à l'**identifiant** que donne le moteur
(`user_id` avec le jeton, `id` dans `GET /api/auth/me`) ; l'e-mail ne sert que si l'un des deux
identifiants manque. Un compte qu'on ne peut pas reconnaître est un autre compte. Les capteurs
ouverts pour le précédent sont arrêtés (`Engine.accountEpoch`, `followAccount`), et `enqueue` refuse
une fenêtre mesurée sous un autre compte que celui qui est connecté.

Seul un `401` écrit par le moteur demande une reconnexion : celui d'un proxy laisse la file
attendre.

**« Déconnecté » ne dit « jeton révoqué » que si c'est vrai.** Le plugin présente son jeton à
`POST /api/auth/logout`, et seul un `204` vaut révocation. Toute autre réponse, une absence de
réponse ou un jeton disparu du coffre donnent l'autre phrase : la révocation n'est pas confirmée,
à faire depuis l'espace Certimens. Un moteur plus ancien refuse cette route à un agent (`403`,
`agent_scope_forbidden`) : le plugin révoque alors le jeton par son identifiant, puis demande au
moteur s'il l'accepte encore, et n'annonce le succès que sur un `401` écrit par lui.

L'adresse du moteur suit la règle commune (`LOCAL_ENGINE_HOST`) : `https`, ou `http` vers un
hôte local seulement. Le client ne suit **aucune redirection** — la requête porte le jeton —,
borne une réponse à 1 Mio, et le délai d'un appel couvre la réponse entière : un serveur qui
s'arrête au milieu ne retient pas la file. Il passe par le proxy configuré dans l'IDE ; les certificats ajoutés
à l'IDE seul (et non au système ou à la JVM) ne sont pas pris en compte.

## Où l'état est gardé

Dans `<dossier de configuration de l'IDE>/certimens/`, donc **par IDE et par poste**, commun à
tous les projets :

| Fichier | Contenu |
| --- | --- |
| `state.json` | l'adresse du moteur, ce que `GET /api/auth/me` dit du compte, la suspension, les exclusions, la correspondance fichier → document, le nom de l'entrée du coffre, les compteurs de télémétrie. Aucun jeton |
| `queue.jsonl` | la file hors-ligne, une fenêtre par ligne, en ajout seul, au plus `MAX_QUEUE` |
| `queue.sent` | combien de lignes de la file sont déjà parties |

Le dossier est en `0700` et les fichiers en `0600`, posés avant d'y écrire, sur un système de
fichiers POSIX ; sous Windows, ce sont les droits du profil de l'utilisateur.

`state.json` et la file compactée sont écrits dans un fichier temporaire puis **mis à leur place
en une opération** (`ATOMIC_MOVE`, avec repli sur un remplacement simple là où le système de
fichiers n'en a pas) : un arrêt au milieu laisse l'ancien fichier ou le nouveau, jamais aucun.

**Ce qui est relu de `state.json` n'est pas cru sur parole.** Un identifiant de document ou de
jeton entre dans le chemin d'un appel : il est revérifié à la lecture (lettres, chiffres, `_`
et `-`, 64 au plus), et celui qui n'en est pas un vaut « aucun » — le document est recréé, la
révocation par identifiant n'est pas tentée. Le type d'une erreur gardée pour la télémétrie est
revérifié de même avant de partir.

**Une file qu'on n'a pas pu lire est laissée telle quelle.** Si `queue.jsonl` ne se lit pas au
démarrage, les fenêtres de la séance sont gardées en mémoire et envoyées tant que l'IDE reste
ouvert ; rien n'est écrit dans les fichiers — ni ligne, ni curseur, ni file vidée — tant
qu'ils n'ont pas été lus, et la lecture est retentée à chaque passage. Quand elle réussit, ce
que les fichiers tenaient passe devant ce que la séance a gardé. Une déconnexion vide les
fichiers dans tous les cas, lus ou non : ce qu'ils tiennent a été mesuré pour le compte qui
s'en va. Une ligne abîmée que la compaction ne parvient pas à retirer n'empêche pas de rendre
les fenêtres lues.

**Un document que le moteur refuse ne retient que lui-même.** Sa création refusée (un `4xx` du
moteur autre que `401`, `408` et `429`) ou ses mesures interdites (`403`), ses fenêtres restent
dans la file, dans leur ordre, et celles des autres fichiers partent. Il est redemandé au bout de
quinze minutes (`REFUSED_RETRY_MS`), ou tout de suite par *Envoyer maintenant* ; en attendant, la
fenêtre d'outils donne la raison du moteur et ne se dit pas synchronisée.

Deux IDE ouverts en même temps sous le même dossier de configuration — deux fenêtres du même
IDE n'en font qu'un processus, ce n'est pas le cas — écriraient la même file : ce n'est pas
protégé.

## Un document clôturé

Au premier `409 document_closed` ([moteur.md](moteur.md#un-document-clôturé)), `Engine.drain` note la clôture (`closed`, dans le fichier
d'état) et jette, sans les envoyer, les fenêtres en file pour ce fichier ; `enqueue` n'en accepte
plus. Le service arrête alors le capteur (`dropClosed`) et n'en ouvre plus pour ce fichier, et la
fenêtre d'outils affiche `panel.closed` à la place de l'état du document. Le plugin ne dépose
rien : il n'apprend la clôture que par une fenêtre refusée.

## Les fils

Tous les appels du capteur se font sur le fil d'interface, où l'IDE lève ses évènements. Tout ce
qui peut atteindre le réseau ou le coffre passe par **un seul fil d'arrière-plan**, dans l'ordre
des demandes : la frappe n'attend jamais le moteur. Une exception du plugin dans un gestionnaire
est rattrapée, comptée (`error.runtime`, avec l'endroit et jamais le message) et l'évènement
abandonné : elle ne doit pas casser la saisie de l'étudiant. Le tour de boucle de la minute
(`Engine.tick`) rattrape de même **toute** exception, celles du client comprises, qui ne sont pas
des `RuntimeException` : une seule qui en sortirait arrêterait la boucle jusqu'au redémarrage,
sans un mot.

La carte fichier → document que l'envoi complète est remise à l'état **par copie** : la fenêtre
d'outils la lit, et `state.json` s'écrit, depuis le fil d'interface pendant que l'envoi continue
d'y écrire.

## L'interface

Une fenêtre d'outils **Certimens**, sur le bord droit : la connexion, l'état de l'envoi (ce qui
attend, depuis quand, pourquoi), le fichier affiché et s'il est mesuré, et les boutons —
suspendre ou reprendre, envoyer maintenant, exclure le fichier, signaler un problème, se
déconnecter. *Outils › Certimens* porte les quatre commandes qui ont un sens hors de la
fenêtre, et une cinquième, *voir l'énoncé du devoir* ([plus bas](#lire-lénoncé-du-devoir)). Pas d'indicateur dans la barre d'état pour l'instant.

La fenêtre est redessinée **quand quelque chose a changé** — l'état de l'envoi, le nombre de
fenêtres en attente, un document créé, le compte, le fichier affiché — et non à chaque tour de
la boucle : la redessiner chaque minute retirait le clavier à qui était en train d'y saisir
l'adresse du moteur. Elle est reconstruite en entier, donc le composant qui avait le clavier est
retrouvé après coup (le champ d'adresse, ou le bouton ou la ligne qui dit la même chose) et le
reprend ; s'il a disparu avec l'état qu'il montrait, le premier bouton le prend. Un lecteur
d'écran ou une navigation au clavier ne sont pas renvoyés hors de la fenêtre.

Ce que le plugin ne fait pas : **rendre un fichier**. Le rendu d'un devoir se fait depuis
l'espace Certimens. Il ne liste donc aucun devoir, et ne lit ni `mine_can_hand_in` ni, pour
décider de quoi que ce soit, l'échéance ou `exam_minutes` — il les **affiche** seulement, avec
l'énoncé, quand l'étudiant le demande (cette page disait qu'il ne lisait aucun devoir : c'était
vrai avant l'énoncé) ([moteur.md](moteur.md#les-deux-autres-portes--le-devoir-fermé-lexamen-écoulé)) ;
un `403` `exam_time_over`, s'il arrivait, est reformulé (`error.examTimeOver`) et compté en
`error.rejected` ; `exam_locked`, `exam_paused` et `exam_not_started`, que le moteur ne répond
que sur des gestes que ce plugin ne fait pas, sont reformulés aussi et **ne seraient pas
comptés** ([moteur.md](moteur.md#une-épreuve-qui-retient-la-copie--verrouillée-en-pause-pas-lancée)).
Pour une épreuve, l'énoncé dit en une phrase si elle peut s'écrire dans l'IDE, d'après la liste
de l'enseignant (`exam.agents`, `examTools` dans `Statement.kt` —
[moteur.md](moteur.md#où-une-épreuve-sécrit--la-liste-de-lenseignant)). Les dictionnaires portent quand même `assignment.closed` et
`assignment.exam`, dans les mots des autres agents, pour le jour où il en listera.

## Lire l'énoncé du devoir

*Outils › Certimens › voir l'énoncé du devoir* (`Certimens.ShowStatement`) lit l'énoncé du
devoir auquel répond le fichier affiché ([moteur.md](moteur.md#lénoncé-dun-devoir)) et le montre **dans la fenêtre d'outils**, sous
la ligne du fichier : elle reste à côté de l'éditeur et ne lui prend pas le clavier.

- Le plugin ne relit jamais un document de lui-même : c'est cette commande qui fait les trois
  lectures (`Engine.readStatement`) — le document, pour savoir à quel devoir il répond, le
  devoir, la liste de ses pièces jointes —, sur le fil d'arrière-plan, derrière ce qui attend
  d'être envoyé. Un fichier sans document Certimens, un document disparu ou rendu sur aucun
  devoir : « Ce document ne répond à aucun devoir. ».
- L'énoncé est du **texte** dans une ligne de la fenêtre (une `JTextArea` en lecture seule, qui
  se replie et qu'un lecteur d'écran lit). Il n'est gardé qu'en mémoire, pour le fichier
  demandé, jusqu'à *Masquer l'énoncé*, une autre demande ou la déconnexion ; un compte qui a
  changé pendant la lecture ne voit rien.
- **Les pièces jointes sont nommées, pas ouvertes** : `Http.kt` lit les courtes réponses JSON du
  moteur (du texte, 1 Mio au plus), pas un fichier. La fenêtre dit qu'elles s'ouvrent depuis le
  devoir, et *Ouvrir le devoir dans Certimens* ouvre sa page dans le navigateur
  (`Engine.assignmentUrl`, construite d'une adresse de moteur acceptée et d'un identifiant
  vérifié).
- La fenêtre d'outils ne montre rien de neuf tant que la commande n'a pas été lancée : sans
  lecture du document, le plugin ne sait pas quel fichier répond à un devoir.

## Ce que l'agent dit de lui-même

Les compteurs techniques de [moteur.md](moteur.md#ce-que-lagent-dit-de-lui-même), mêmes mots et
même cadence que les autres agents, envoyés au **receveur Faro** du moteur
(`POST /faro/agents`) : **avec le jeton de l'agent** (`Authorization: Bearer <jeton>`, celui
que le plugin détient au moment de l'envoi) et `Content-Type: application/json`, **sans en-tête
d'agent** ; le type `jetbrains` et la version du plugin sont dans `meta.app`. Le moteur vérifie le
jeton puis le retire avant d'écrire le rapport : ce qui est gardé n'est pas rattaché au compte.
**Sans jeton** — avant l'appairage, ou après une déconnexion —, le même corps part à la porte
anonyme (`TELEMETRY_ANONYMOUS_PATH`, `POST /faro/agents/anonymous`) de l'adresse configurée,
avec `Content-Type` seul : c'est ce qui fait entendre une installation qui ne s'appaire jamais,
ou qui échoue avant. Rien d'identifiant n'y est ajouté. Une adresse refusée par
`engineUrlAllowed` ne reçoit rien, et les compteurs attendent. `Engine.reportTelemetry()` écrit
le corps lui-même ; aucun SDK.

- **L'hôte** : `host` est le nom du produit (`ApplicationNamesInfo.fullProductName` —
  `IntelliJ IDEA`, `PyCharm`, `Android Studio`…), `host_version` sa version
  (`ApplicationInfo.fullVersion`), `os` la famille tirée de `os.name` (`windows`, `macos`,
  `linux`, sinon absent). Le service de l'IDE les lit et les passe au cœur par `EngineHost`, qui
  ne connaît pas la plateforme ; le cœur les réduit à `[A-Za-z0-9 ._()+-]`, 64 caractères au
  plus, et omet une valeur vide.
- **Les erreurs** : une erreur du plugin est gardée dans `state.json` (`telemetryFaults`) par son
  type et ses frames **dans les classes du plugin seulement**, sous la forme
  `fonction@Fichier.kt:ligne` : le nom du fichier source, jamais un chemin, jamais le message de
  l'exception. À l'envoi, chaque frame devient un objet Faro (`function`, `filename`, `lineno` —
  la JVM ne donne pas de colonne) ; une frame gardée qui n'a pas cette forme n'est pas envoyée.
- **Les codes de retour** : tout 2xx (le receveur répond 202), un 400 ou un 413 oublient ce qui
  est parti ; un 401, un 429, un 5xx, un 404 ou une absence de réponse le gardent pour l'envoi
  suivant. Un 401 de ce receveur n'est pas celui de l'API : il n'est pas compté en `error.auth`,
  ne déconnecte pas le plugin et ne change pas son état — le prochain appel de l'API le dira s'il
  le faut. L'envoi lui-même n'est jamais compté.

Ce que le plugin compte de son travail, mot par mot (le vocabulaire est celui de
[moteur.md](moteur.md#ce-que-lagent-dit-de-lui-même), déclaré en entier dans
`TELEMETRY_EVENTS`) :

| Mot | Ce que le plugin y met |
| --- | --- |
| `error.rate_limited` | un 429 d'un appel de l'API, **à la place** d'`error.rejected` ; le 429 du sondage de l'appairage reste une attente, non comptée |
| `error.not_json` | une réponse dont le corps n'est pas du JSON (`Content-Type` qui ne le dit pas, ou corps illisible) : sur un refus, à la place du mot que le statut aurait donné ; sur un 2xx, pour un appel dont le corps est lu — pas le `201 Created` en texte des mesures, ni une révocation — et pour toute page HTML, qui vaut absence de réponse (statut 0) même là où le corps n'est pas lu |
| `network.timeout`, `network.dns`, `network.tls`, `network.refused` | en plus de `network.failure`, au plus un, d'après la chaîne des causes de l'exception : `HttpTimeoutException` ou `SocketTimeoutException` ; `UnresolvedAddressException` ou `UnknownHostException` ; `SSLException` ; `ConnectException` — dans cet ordre, parce que le client HTTP du JDK livre un nom introuvable dans une `ConnectException` |
| `window.rejected.*` | une fenêtre abandonnée, par la table fermée `WINDOW_REFUSALS` du code de refus (un `400` inconnu donne `invalid`), `seq_conflict` sur un 409, `too_large` sur un 413. Le 413 abandonne la fenêtre comme un 400 ou un 409 : un lot trop gros repart fenêtre par fenêtre, et une fenêtre seule de plus d'1 Mio ne passerait jamais — la garder bloquerait la file derrière elle. Un lot refusé repart fenêtre par fenêtre : seule la mauvaise est comptée. Un refus de la **création** du document n'abandonne rien et ne compte aucune fenêtre, ni un `400` ou un `409` dont le corps n'est pas le JSON du moteur (`notJson`, la page d'un proxy) ; un `413` en HTML abandonne la fenêtre comme l'autre |
| `queue.backlog_*`, `queue.stale_*` | relevés quand l'envoi des compteurs est dû, appairé ou non (sans appairage la file est vide par construction), une fois l'adresse vérifiée : la file en mémoire et l'`at` de sa plus ancienne fenêtre. Un relevé **remplace** celui qu'un envoi échoué a laissé (`TELEMETRY_SAMPLED`, remis à 1), `clock.*` compris |
| `clock.*` | relevé au même moment : l'heure du poste moins l'en-tête `Date` de la dernière réponse de l'API reçue depuis le relevé précédent (calculé à la réception, gardé en mémoire, oublié une fois relevé) — appairage compris, si bien qu'un poste jamais appairé le dit aussi. La réponse du receveur Faro n'en fait pas partie |
| `sensor.unavailable` | **jamais** : un écouteur de documents s'enregistre sur l'`EditorFactory` sans pouvoir échouer, et un fichier que le plugin ne sait pas mesurer (hors projet, binaire, exclu) n'est pas un échec. Le mot est déclaré, et vaut zéro |

**L'accord de partage de données de l'IDE n'est pas suivi**, faute d'API pour le lire. Ce que la
plateforme 2025.3 en expose — `ConsentOptions`, le sujet `DataSharingSettingsChangeListener` —
est marqué `@ApiStatus.Internal`, et `StatisticsUploadAssistant` vit dans un paquet `internal`
et décrit les statistiques envoyées à JetBrains, pas un accord général : le *Plugin Verifier*
signalerait le premier, et le Marketplace le relève à la relecture d'un plugin. Le
plugin compte donc comme les agents qui n'ont pas de réglage à suivre ; c'est à revoir si la
plateforme publie un jour cet accord.

## Notification de mise à jour

La règle est celle des autres agents
([extension-navigateur.md](extension-navigateur.md#certimens-a-été-mis-à-jour)), dite par une
notification de l'IDE et non par une ligne dans la fenêtre d'outils. Au démarrage, sur le fil
d'arrière-plan, `Engine.noteStart()` compare la version du plugin — celle que l'IDE déclare
(`PluginManagerCore`) — à la dernière notée dans `state.json`, sous `telemetryVersion` : la même
clé sert aux compteurs `installed` et `updated`, il n'y a pas de `seenVersion` à part.

- **La même** : rien.
- **Une autre** : elle est notée, `updated` est compté, et une notification (groupe `Certimens`,
  en bulle) dit une fois « Certimens a été mis à jour en version X », avec l'action *Voir les
  nouveautés*, qui ouvre `RELEASE_NOTES_URL`.
- **Aucune**, sans réglages enregistrés (`config`) ni session : c'est une première installation
  — `installed` est compté, la version notée, rien n'est dit.
- **Aucune**, mais des réglages ou une session existent : lu comme une mise à jour depuis une
  version inconnue (`?`), et la notification s'affiche.

`EngineTest.kt` tient la première installation et la mise à jour ; le cas `?` et la
notification elle-même (`announceUpdate`, dans `src/ide`) n'ont aucun test.

## Installer en développement

```bash
make -C jetbrains test     # les tests du cœur, sans IDE
make -C jetbrains dev      # un IDE jetable avec le plugin (télécharge l'IDE la première fois)
make -C jetbrains build    # dist/certimens-jetbrains.zip
make -C jetbrains verify   # le Plugin Verifier, contre l'IDE contre lequel on compile
```

Le *Plugin Verifier* lit le bytecode du paquet et le confronte à celui d'un IDE : une classe ou
une méthode absente, une API interne, dépréciée (pour suppression ou non) ou expérimentale. Il
ne lance rien — ce n'est pas un test d'intégration : qu'un écouteur se déclenche ou que la
fenêtre d'outils s'affiche, seul un IDE réel le dit (`make dev`, [`TESTING.md`](../jetbrains/TESTING.md)).
Par défaut, il vérifie contre **un seul IDE, celui contre lequel le plugin compile** (IntelliJ
IDEA 2025.3.6.3, le minimum déclaré : `current()` dans `build.gradle.kts`) ; Gradle l'a déjà
téléchargé, rien d'autre ne l'est, et la CI le lance après le paquet. Les IDE que JetBrains
recommande pour l'intervalle déclaré — plusieurs, de plus d'un gigaoctet chacun, téléchargés —
se vérifient à la demande :

```bash
make -C jetbrains verify VERIFY_FLAGS=-PverifyRecommended
```

Le plugin compile avec `jvmDefault = NO_COMPATIBILITY` : dans le mode par défaut, Kotlin
recopie dans chaque classe qui implémente une interface de la plateforme un pont vers chacune
de ses méthodes par défaut, dépréciées comprises (`ToolWindowFactory.isApplicable`,
`isDoNotActivateOnStart`), et le verifier les compte comme des usages du plugin. Aucun code ne
compile contre les classes du plugin : la compatibilité que ces ponts assurent ne sert à
personne.

Il faut un **JDK 21** et **Gradle 9.9.4** sur le poste ([developpement.md](developpement.md)).
Le `.zip` s'installe par *Settings › Plugins › ⚙ › Install Plugin from Disk*.

Les versions de l'outillage sont dans `build.gradle.kts` et `core/build.gradle.kts` : Kotlin
2.5.0 (langage et API au niveau 2.2, celui de la bibliothèque standard que 2025.3 embarque),
IntelliJ Platform Gradle Plugin 2.20.1 (qui exige Gradle 9), IntelliJ IDEA 2025.3.6.3 comme IDE
de compilation — **le minimum déclaré**, pour que ce qui compile soit ce que tourne l'étudiant
dont l'IDE n'a pas bougé —, JUnit 6.1.3. La bibliothèque standard de Kotlin n'est pas
embarquée : l'IDE la fournit. Le cache de configuration de Gradle est activé
(`gradle.properties`).

**Le minimum suit Kotlin.** Un compilateur Kotlin n'accepte que les trois niveaux de langage
qui précèdent le sien, et le niveau visé ne peut pas dépasser la bibliothèque standard de l'IDE
le plus ancien. Kotlin 2.5 accepte encore 2.2 avec un avertissement de dépréciation : le Kotlin
suivant le refusera, et le relever imposera de relever `since-build` avec lui (2026.1 embarque
la 2.3.20). C'est ce qui a fait passer le minimum de 2024.2 à 2025.3 en décembre 2026.

## Le corps de référence

`jetbrains/tests/fixtures/body.json` est un envoi complet — une enveloppe, trois fenêtres d'une
même session, tous les genres de suites que cet agent écrit — et
`jetbrains/tests/fixtures/scenario.json` la séance qui le produit. `FixtureTest.kt` rejoue la
séance dans le capteur Kotlin et exige le même corps, **octet pour octet**.

Ce corps n'a pas été produit par le Kotlin, qui ne pouvait pas tourner : il vient du capteur de
référence, `vscode/src/sensor.js`, piloté par la même séance, le texte retiré lui étant donné
comme l'IDE le donne. Le test dit donc deux choses à la fois quand il passe — le port est
fidèle, et le corps est celui que le moteur reçoit déjà de VS Code — et, s'il échoue au premier
passage, c'est le port qu'il faut lire, pas le fichier.

## Ce qui n'a pas encore tourné

**Depuis, le code a changé sans être recompilé** : la déconnexion, l'appairage, la file, les
exclusions, le client HTTP et le rangement du jeton ont été repris le 23 décembre 2026 sur un
poste sans JDK ; puis, le 29 décembre 2026 et sur le même poste, la fermeture de l'IDE
(`HttpTransport.close`), la lecture de la file, le remplacement des fichiers, l'origine de la
page d'appairage, le redessin de la fenêtre d'outils et la borne d'`active`. La CI est le
premier juge de ces changements, tests compris. Le point le moins sûr du second lot :
`HttpClient.shutdownNow()` (JDK 21) est supposé faire échouer l'appel en cours — c'est ce que
`HttpTest` vérifie, et ce test n'a pas encore tourné.

**Le 31 décembre 2026, le cœur a tourné, hors de Gradle** : `src/core` et `tests/kotlin`
compilés par le compilateur Kotlin 2.5.0 en ligne de commande (langage et API 2.2, cible 21) sur
un JDK 21.0.13, puis lancés par le lanceur de console de JUnit 6.1.3 — **192 tests, tous
passent**, `HttpTest` et les deux lots ci-dessus compris, et [l'énoncé d'un
devoir](#lire-lénoncé-du-devoir) ajouté ce jour-là (`StatementTest`, 13 cas). Ce n'est pas
`make test` : ni Gradle ni sa configuration n'ont tourné. Et **`src/ide` n'a pas été recompilé**
— il faut l'IDE sur le chemin de classes : la commande de l'énoncé, ce que le service en garde
et ce que la fenêtre d'outils en dessine sont écrits sans avoir été compilés.

Ce qui a tourné, le 17 décembre 2026, dans un conteneur `gradle:9.9.4-jdk21` (le dépôt entier
monté, parce que la version se lit dans les tags) :

- **le cœur** : il compile, et ses 140 tests passent (`make -C jetbrains test`), dont
  `FixtureTest`, qui rejoue la séance de référence et retrouve le corps de VS Code octet pour
  octet ;
- **`src/ide`** compile contre IntelliJ IDEA 2025.3.6.3 (`make -C jetbrains lint`) du premier
  coup, sans API dépréciée signalée par le compilateur — le seul avertissement est celui du
  niveau de langage 2.2. Une API **interne**, elle, ne se voit qu'au *Plugin Verifier* ;
- **le *Plugin Verifier*** (`make -C jetbrains verify`), contre IntelliJ IDEA 2025.3.6.3 :
  *Compatible*, sans usage d'API dépréciée, interne ou expérimentale — une fois les ponts de
  Kotlin retirés (`jvmDefault`, plus haut) ;
- **le paquet** se construit (`make -C jetbrains build`) : le jar du plugin et celui du cœur,
  `LICENSE` et `NOTICE` dedans, `since-build` 253 posé, et aucune bibliothèque Kotlin
  embarquée.

Reste, dans l'ordre où il faut le lever :

1. **Le *Plugin Verifier* contre les IDE recommandés** (`VERIFY_FLAGS=-PverifyRecommended`) :
   la dernière version et les autres IDE de la plateforme, plus d'un gigaoctet chacun, pas
   encore lancé. Contre l'IDE minimum, il passe à chaque CI.
2. **Tout `src/ide`**, qui n'a aucun test automatique : la liste de
   [`jetbrains/TESTING.md`](../jetbrains/TESTING.md), dans un IDE réel.

Les points les moins sûrs de la couche IDE, à regarder d'abord : l'enveloppe des gestionnaires
de collage (`PasteHandler`, enregistrée `order="first"`), la reconnaissance du glisser-déposer,
l'ordre entre enregistrement automatique et perte du focus, le moment où `editorReleased` est
levé par rapport à la liste des éditeurs d'un document, la langue dans laquelle l'IDE lit les
noms des commandes du menu, et la commande de l'énoncé, qui montre la fenêtre d'outils
(`ToolWindowManager`) avant que la lecture ne revienne.

## Côté moteur

Trois choses doivent être connues du moteur **avant** qu'une version soit publiée
([moteur.md](moteur.md)) :

- le type d'agent **`jetbrains`** dans `X-Certimens-Agent` ;
- la famille de client reconnue au préfixe de `User-Agent` **`Certimens-JetBrains/`** — sans
  elle, chaque envoi est marqué `client_unknown` ;
- ce que ce capteur envoie, pour `evidence_withheld` : `runs`, `counts` (dont `rewrites`,
  toujours), `flight`, `text` ; pas de `dwell`, pas d'`unseen`. Et la forme de ses frames de
  télémétrie, des fichiers `Fichier.kt` sans colonne (`fonction@Fichier.kt:ligne` sur le poste).

Et, pour l'énoncé, que le moteur ouvre à un jeton d'agent `GET /api/assignments/:id` et
`GET /api/assignments/:id/attachments` : sans cela la commande dit `statement.refused`.

Aucun CORS : les appels partent de la JVM, pas d'une page.
