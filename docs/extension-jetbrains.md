# Extension JetBrains

Un plugin pour la **plateforme IntelliJ** dans `jetbrains/`, paquet
`jetbrains/dist/certimens-jetbrains.zip` : un seul plugin pour IntelliJ IDEA, PyCharm, WebStorm,
PhpStorm, GoLand, CLion, Rider, RubyMine, RustRover, DataGrip et Android Studio, parce qu'il ne
dépend que du module `com.intellij.modules.platform` et d'aucun langage. Version minimale :
**2024.2** (`since-build` 242), sans borne haute.

Comme l'extension VS Code, dont il reprend le capteur règle pour règle, il mesure **un projet
entier, fichier par fichier** : chaque fichier écrit devient un document Certimens distinct.

> **Ce plugin n'a pas encore tourné.** Il a été écrit sur un poste sans JDK : rien n'y a été
> compilé ni exécuté. Voir [*Ce qui n'a pas encore tourné*](#ce-qui-na-pas-encore-tourné) avant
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
- `Storage.kt` : l'état (`state.json`) et la file (`queue.jsonl`, en ajout seul, avec son
  curseur `queue.sent`).
- `Json.kt` : un écrivain et un lecteur JSON minimaux. L'ordre des clés du corps de mesure est
  un contrat ([moteur.md](moteur.md#le-corps-de-mesure)) et l'agent n'a aucune dépendance
  d'exécution : l'écrivain garde l'ordre d'insertion et écrit un nombre entier sans décimale.
- `Messages.kt` : les deux dictionnaires ([langues.md](langues.md)).
- `Files.kt` : les motifs d'exclusion et la règle « le curseur est à la fin du texte ».

`src/ide/kotlin/fr/certimens/jetbrains/ide/` — la couche mince, qui ne porte aucune règle de
mesure :

- `CertimensService.kt` : l'hôte, un service d'application. Il traduit les évènements de l'IDE
  en appels du capteur, tient un capteur par fichier, et confie le réseau à un fil d'arrière-plan.
- `Platform.kt` : ce que l'IDE prête au cœur — le client HTTP du JDK, le coffre de mots de
  passe, et l'enveloppe des gestionnaires de collage.
- `Settings.kt` : les motifs d'exclusion du projet.
- `ToolWindow.kt` : la fenêtre d'outils Certimens, en Swing.
- `Actions.kt` : le démarrage et les quatre commandes du menu *Outils › Certimens*.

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
envoie — marquées `offline`, comme tout ce qui a attendu.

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
verrous. *Exclure ce fichier* ajoute le chemin relatif du fichier affiché à la liste du
**projet**, gardée dans son `workspace.xml` (jamais versionné, donc propre au poste) ; la même
commande le retire. Un fichier couvert par un motif plus large n'est pas modifiable par cette
commande, et la notification nomme le motif. Il n'y a pas encore d'écran pour éditer la liste.

Ce qui n'est pas fait, et que VS Code fait : suivre un **renommage** (le fichier renommé ouvre
un second document), mesurer un **notebook**, mesurer un fichier distant.

## Se connecter

Par appairage, comme tous les agents ([moteur.md](moteur.md)) : la fenêtre d'outils affiche un
code court, ouvre la page de confirmation, et interroge le moteur depuis le fil d'arrière-plan
jusqu'à recevoir le jeton. **Aucun mot de passe n'est demandé dans l'IDE.**

Le jeton est gardé dans le **coffre de mots de passe de l'IDE** (`PasswordSafe`) — le trousseau
du système ou le fichier KeePass de l'IDE, selon le réglage de l'étudiant —, jamais dans un
fichier de réglages ni dans un journal. Si l'étudiant a réglé son IDE sur « ne pas enregistrer
les mots de passe », la session ne survit pas au redémarrage.

L'adresse du moteur suit la règle commune (`LOCAL_ENGINE_HOST`) : `https`, ou `http` vers un
hôte local seulement. Le client ne suit **aucune redirection** — la requête porte le jeton — et
borne une réponse à 1 Mio. Il passe par le proxy configuré dans l'IDE ; les certificats ajoutés
à l'IDE seul (et non au système ou à la JVM) ne sont pas pris en compte.

## Où l'état est gardé

Dans `<dossier de configuration de l'IDE>/certimens/`, donc **par IDE et par poste**, commun à
tous les projets :

| Fichier | Contenu |
| --- | --- |
| `state.json` | l'adresse du moteur, ce que `GET /api/auth/me` dit du compte, la suspension, la correspondance fichier → document, les compteurs de télémétrie. Aucun jeton |
| `queue.jsonl` | la file hors-ligne, une fenêtre par ligne, en ajout seul, au plus `MAX_QUEUE` |
| `queue.sent` | combien de lignes de la file sont déjà parties |

Deux IDE ouverts en même temps sous le même dossier de configuration — deux fenêtres du même
IDE n'en font qu'un processus, ce n'est pas le cas — écriraient la même file : ce n'est pas
protégé.

## Les fils

Tous les appels du capteur se font sur le fil d'interface, où l'IDE lève ses évènements. Tout ce
qui peut atteindre le réseau ou le coffre passe par **un seul fil d'arrière-plan**, dans l'ordre
des demandes : la frappe n'attend jamais le moteur. Une exception du plugin dans un gestionnaire
est rattrapée, comptée (`error.runtime`, avec l'endroit et jamais le message) et l'évènement
abandonné : elle ne doit pas casser la saisie de l'étudiant.

## L'interface

Une fenêtre d'outils **Certimens**, sur le bord droit : la connexion, l'état de l'envoi (ce qui
attend, depuis quand, pourquoi), le fichier affiché et s'il est mesuré, et les boutons —
suspendre ou reprendre, envoyer maintenant, exclure le fichier, signaler un problème, se
déconnecter. *Outils › Certimens* porte les quatre commandes qui ont un sens hors de la
fenêtre. Pas d'indicateur dans la barre d'état pour l'instant.

Ce que le plugin ne fait pas : **rendre un fichier**. Le rendu d'un devoir se fait depuis
l'espace Certimens.

## Ce que l'agent dit de lui-même

Les compteurs techniques de [moteur.md](moteur.md) (`POST /api/plugins/telemetry`), mêmes mots
et même cadence que les autres agents. Une erreur du plugin y est rapportée par son type et ses
frames **dans les classes du plugin seulement**, sous la forme `fonction@Fichier.kt:ligne` : le
nom du fichier source, jamais un chemin, jamais le message de l'exception.

## Installer en développement

```bash
make -C jetbrains test     # les tests du cœur, sans IDE
make -C jetbrains dev      # un IDE jetable avec le plugin (télécharge l'IDE la première fois)
make -C jetbrains build    # dist/certimens-jetbrains.zip
make -C jetbrains verify   # le Plugin Verifier, contre les IDE recommandés
```

Il faut un **JDK 21** et **Gradle 8.10.2** sur le poste ([developpement.md](developpement.md)).
Le `.zip` s'installe par *Settings › Plugins › ⚙ › Install Plugin from Disk…*.

Les versions de l'outillage sont dans `build.gradle.kts` et `core/build.gradle.kts` : Kotlin
2.0.21 (langage et API au niveau 1.9, celui que 2024.2 embarque), IntelliJ Platform Gradle
Plugin 2.2.1, IntelliJ IDEA Community 2024.2.5 comme IDE de compilation — **le minimum
déclaré**, pour que ce qui compile soit ce que tourne l'étudiant dont l'IDE n'a pas bougé —,
JUnit 5.10.2. La bibliothèque standard de Kotlin n'est pas embarquée : l'IDE la fournit.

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

Tout ce qui est en Kotlin. Dans l'ordre où il faut le lever :

1. **La compilation** des deux modules (`make -C jetbrains lint`). Les API de la plateforme ont
   été écrites de mémoire, contre 2024.2.
2. **Les tests du cœur** (`make -C jetbrains test`). Leurs attentes ont été recopiées de la
   suite VS Code ou dérivées à la main ; `FixtureTest` est le plus solide, son attendu venant
   d'une exécution réelle.
3. **Le *Plugin Verifier*** (`make -C jetbrains verify`).
4. **Tout `src/ide`**, qui n'a aucun test automatique : la liste de
   [`jetbrains/TESTING.md`](../jetbrains/TESTING.md), dans un IDE réel.

Les points les moins sûrs de la couche IDE, à regarder d'abord : l'enveloppe des gestionnaires
de collage (`PasteHandler`, enregistrée `order="first"`), la reconnaissance du glisser-déposer,
l'ordre entre enregistrement automatique et perte du focus, le moment où `editorReleased` est
levé par rapport à la liste des éditeurs d'un document, et la langue dans laquelle l'IDE lit les
noms des commandes du menu.

## Côté moteur

Trois choses doivent être connues du moteur **avant** qu'une version soit publiée
([moteur.md](moteur.md)) :

- le type d'agent **`jetbrains`** dans `X-Certimens-Agent` ;
- la famille de client reconnue au préfixe de `User-Agent` **`Certimens-JetBrains/`** — sans
  elle, chaque envoi est marqué `client_unknown` ;
- ce que ce capteur envoie, pour `evidence_withheld` : `runs`, `counts` (dont `rewrites`,
  toujours), `flight`, `text` ; pas de `dwell`, pas d'`unseen`. Et la forme de ses frames de
  télémétrie, `fonction@Fichier.kt:ligne`.

Aucun CORS : les appels partent de la JVM, pas d'une page.
