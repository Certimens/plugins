# Extension VS Code

Une extension pour **Visual Studio Code** dans `vscode/`, paquet `vscode/dist/certimens-vscode.vsix`
(la version minimale de VS Code est `engines.vscode`, qui suit `@types/vscode`, donc la dernière
API), pour
les devoirs qui se rendent en code plutôt qu'en traitement de texte.

C'est le seul agent qui mesure **un projet entier, fichier par fichier** : chaque fichier écrit
devient un document Certimens distinct, avec ses propres fenêtres de mesure — ce qu'un enseignant
corrige, ce sont des fichiers, pas un projet en bloc.

## Les fichiers

- `sensor.js` : les fenêtres de mesure, une instance par document ouvert, sans aucune dépendance
  à l'API de VS Code — c'est ce qui rend les règles vérifiables sans éditeur
  (`tests/sensor.test.mjs`).
- `engine.js` : moteur et file hors-ligne (stockage **de l'espace de travail** — voir
  [*Deux stockages*](#deux-stockages)), jeton d'API dans le
  **SecretStorage** de l'éditeur et non dans `settings.json`, qui se synchronise entre machines
  et se lit par-dessus l'épaule. Pas de CORS : les appels partent de Node, pas d'une page. Aucun
  appel ne suit une redirection (`redirect: 'error'`) : suivie vers un autre hôte, elle perdrait
  le jeton en route mais y renverrait le corps — un nom de fichier, une copie rendue.
- `queue-file.js` : la file hors-ligne dans un fichier du dossier de stockage de l'espace de
  travail, en ajout seul ([*Deux stockages*](#deux-stockages)). `engine.js` n'en sait rien : il
  reçoit de l'hôte un objet qui charge, ajoute, avance et réécrit, et en garde le miroir en
  mémoire.
- `extension.js` : l'hôte. Il traduit les événements de l'éditeur en mesures, tient un capteur
  par document, la barre d'état et les commandes.
- `panel.js` : le panneau latéral (webview), le même écran que la popup de l'extension et que le
  volet Word ; il réutilise `ui.css`, ne détient aucun état et ne voit jamais le jeton.
- `statement.js` : l'énoncé du devoir auquel un fichier répond — la description convertie en
  texte, la page affichée, le nom sous lequel une pièce jointe est écrite — sans dépendance à
  l'API de VS Code ([*Lire l'énoncé du devoir*](#lire-lénoncé-du-devoir)).
- `i18n.js` : les deux dictionnaires d'interface, plus ceux qui n'ont de sens que dans un éditeur
  — `bar.*` pour la barre d'état, `notify.*` pour les notifications ([langues.md](langues.md)).
- `README.md` : la fiche du Marketplace, écrite pour l'étudiant. Le build la copie dans le
  paquet ; la documentation de référence, elle, reste ici.

## Ce que voit l'éditeur

VS Code ne livre pas les frappes : il signale **ce qui change** dans le document
(`onDidChangeTextDocument`, un événement par modification, avec le texte inséré et la longueur
de ce qu'il remplace) et **d'où vient le curseur** (`onDidChangeTextEditorSelection`, avec
l'origine du déplacement — clavier, souris ou commande — et la position où il est allé, jamais
la touche : c'est à la distance que le capteur distingue une flèche d'un saut).

C'est plus que ce que donne Office — l'origine d'un déplacement étant connue, la règle « une
suppression solde le déplacement qui la précède » y tient — et moins qu'un navigateur, aucune
touche n'étant jamais vue. Un déplacement qui suit une frappe de moins de 50 ms
(`SELECTION_ECHO_MS`) est l'écho du curseur, pas une navigation.

### Ce qui a apporté un bloc

L'événement de modification donne le texte qu'un geste a inséré, jamais le geste : un collage,
une complétion d'IntelliSense acceptée, la suggestion d'un assistant, un extrait de code, une
action de code arrivent tous de la même façon. Jusqu'ici, tout bloc de plus
d'`INJECTION_MIN_CHARS` caractères partait donc en `paste` — une accusation d'import pour
quiconque code avec une complétion.

Ce que l'éditeur donne, depuis **VS Code 1.97** — en deçà du minimum que l'extension déclare —,
c'est un regard sur chaque collage et chaque glisser-déposer **avant** qu'il soit appliqué :
`vscode.languages.registerDocumentPasteEditProvider` et `registerDocumentDropEditProvider` avec
ses métadonnées. L'hôte (`watchPastes`, dans
`extension.js`) enregistre les deux pour les schémas mesurés (`file`, `vscode-remote`), types
`text/plain` et `text/uri-list` (plus `files` pour un dépôt), genre d'édition déclaré
`DocumentDropOrPasteEditKind.Text`. Les deux fournisseurs **ne rendent aucune édition** : l'éditeur
applique alors son propre collage, celui qu'il aurait fait sans nous — il fait déjà passer chaque
collage par ses fournisseurs intégrés, et n'en revient à son collage de base que lorsque seule
son édition de texte a répondu —, sans widget « coller comme… » et sans choix proposé à
l'étudiant. Ils notent une seule chose : un collage ou un dépôt arrive dans ce document. **Ce qui
est collé n'est jamais lu** : ni les plages, ni le `DataTransfer` ; le capteur voit le texte
inséré de l'événement de modification, comme avant, et rien d'autre. Le coût est un aller-retour
vers l'hôte d'extensions par collage, en parallèle des fournisseurs de l'éditeur ; l'éditeur
n'affiche son indicateur d'attente qu'au-delà de 500 ms, qu'un fournisseur qui répond sans rien
calculer n'atteint pas — sauf un hôte d'extensions occupé par une autre extension, qui retarde
alors le collage ; c'est déjà le cas dans un fichier TypeScript ou Markdown, dont les
fournisseurs de collage livrés avec l'éditeur vivent dans ce même hôte.

La règle, appliquée par `Agent.pastedInto` et transmise au capteur avec la modification
(`sensor.change(changes, raison, heure, { pasted })`, le capteur restant libre de toute API) :

- **La modification qui suit une note est le collage**, quelle que soit sa taille, et elle
  dépense la note — c'est le collage annoncé, ou une frappe qui l'a annulé (l'éditeur abandonne
  un collage dont le document change pendant que ses fournisseurs répondent). `pasted: true` :
  le bloc part en `paste`, exactement comme avant.
- **Une note expire** au bout de `PASTE_NOTICE_MS` (10 s) si rien ne l'a dépensée : l'éditeur
  attend tous ses fournisseurs avant d'appliquer — l'un d'eux peut interroger un serveur de
  langage — et propose le collage de base sur un clic après une demi-seconde. Un « Coller
  comme… » attend le choix de l'étudiant dans une liste : sa note dure `PASTE_AS_NOTICE_MS`
  (2 min). Une note périmée ne peut que faire lire une suggestion comme un collage, la lecture
  d'avant.
- **Un bloc sans note, là où l'éditeur l'aurait donnée**, est une suggestion (`pasted: false`) :
  une suite `["suggest", n]`.
- **Là où l'éditeur ne peut pas la donner, rien n'est dit** (`pasted` indéfini) et tout bloc
  reste un `paste` : ne pas savoir n'est pas une suggestion. C'est le cas d'un éditeur **dans un
  navigateur**
  (un codespace ou un code-server ouvert dans un onglet), où la commande Coller du menu ou de la palette écrit le
  presse-papiers sans consulter aucun fournisseur — rien n'y est enregistré ; du réglage
  `editor.pasteAs.enabled` désactivé, qui fait sauter tous les fournisseurs de collage ; et d'un
  mode **Vim ou Neovim** installé (`PASTES_ON_ITS_OWN`), dont le `p` écrit le presse-papiers par
  ses propres éditions. Ces deux derniers ne sont lus que pour une modification assez longue pour
  être un bloc : une frappe ordinaire ne demande rien de plus à l'éditeur.

Dans le capteur, une suite `suggest` est **une par bloc**, jamais fondue dans sa voisine (comme
`paste` et `self`). Elle ne compte ni dans `sum.pastes` ni dans `sum.chars`, ni dans
`counts.back_chars` si tôt qu'elle suive un retour ; ce n'est pas une frappe : rien dans
`sum.keys`, aucun flight time, aucun silence clos ni remis à zéro, rien vers `FLUSH_KEYSTROKES`.
Elle est une activité : une fenêtre qui ne porte qu'elle est scellée et envoyée (`hasActivity`),
et le plafond de `TIMELINE_MAX_RUNS` la traite comme toute suite. Comme toute insertion, elle
solde le trajet et la rafale de suppression. Un texte que le document contenait déjà reste un
`self`, quel que soit le geste qui l'y remet ; une annulation reste une frappe et une correction.
Et **ce qu'une suggestion remplace n'est pas une suppression** : une complétion reprend le préfixe
tapé pour écrire le mot entier, une action de code réécrit une expression. Compté par `erase`,
trois lettres complétées faisaient trois corrections, une réécriture une révision massive, pour
un geste que l'étudiant n'a pas fait ; rien n'est compté, la sélection et le trajet sont soldés,
et ce qui a réellement quitté le texte est dans la portée (`text`).

Ce que la règle ne sait pas, et qui part donc en `suggest` alors qu'un geste de l'étudiant l'a
apporté d'ailleurs : une extension de presse-papiers non répertoriée qui écrit par ses propres
éditions ; un « Coller comme… » lancé par un raccourci qui demande d'avance un genre précis
(`editor.action.pasteAs` avec `kind`), qui ne consulte que les fournisseurs de ce genre ; et le
changement de forme après coup dans le widget de collage, que l'éditeur applique sans
reconsulter les fournisseurs. Et ce qui part en `suggest` sans être une suggestion au sens
courant, mais reste l'éditeur agissant sur commande : le formatage, un remplacement dans tout le
fichier, une ligne déplacée (Alt+flèche) ou un bloc glissé **dans le même éditeur**.

**Les insertions courtes ne changent pas.** De 2 à `INJECTION_MIN_CHARS` caractères en une
modification non annoncée — une paire de parenthèses fermée d'elle-même, une complétion courte,
le texte validé d'une composition (IME) — restent autant de frappes `type`. L'API ne distingue
pas une complétion courte d'une composition qui se valide, et cette dernière doit rester de la
frappe ; une composition en cours remplace d'ailleurs son propre texte à chaque touche, comme une
complétion remplace son préfixe. Un collage court **annoncé**, lui, serait lisible pour ce qu'il
est (une suite `paste` par geste, quelle que soit sa taille, comme dans l'extension navigateur) :
ce n'est pas fait ici, la règle commune des capteurs par différences restant le seuil.

## Ce que porte une fenêtre

Une fenêtre part dans le corps de mesure du moteur ([moteur.md](moteur.md)) — il n'y en a
qu'un. Elle porte ce que le capteur a **observé**, et rien de ce qui s'en déduit : le nombre de
frappes, de collages, de caractères injectés, d'hésitations et de pauses est tiré du déroulé
par le moteur, et le capteur ne tient donc aucun seuil d'hésitation ni de pause. Ce que cet
agent envoie, et comment il le construit :

- **La session, c'est un fichier mesuré d'une traite** — pas la fenêtre de l'éditeur, puisque
  chaque fichier a son capteur et son document. Elle commence à la première activité du capteur
  et finit quand la mesure s'arrête pour lui : fichier fermé, mesure suspendue, déconnexion,
  arrêt de l'éditeur (les déclencheurs que `WIRE_FLUSH_REASONS` traduit par `end`). La suivante
  reçoit un nouvel identifiant, `SESSION_ID_BYTES` (16) octets tirés par `crypto.randomBytes`
  et dérivés de rien — ni du compte, ni du poste, ni du chemin. Le capteur ne l'écrit nulle
  part ; il n'est sur le disque que dans une fenêtre restée en file.
- **`seq` et `sum` sont tenus par le capteur, au scellement**, dans `flush` : une fenêtre est
  numérotée et ajoutée aux cumuls (`keys`, `chars`, `pastes`) qu'elle parte ou non. Les cumuls
  sont comptés là où les suites dont ils sortent sont écrites : `keys` dans `countKeystrokes`,
  `chars` et `pastes` dans la branche qui écrit le `paste`. Une suite `suggest` n'entre dans
  aucun des trois.
- **`at`, `mono`, `ms`** : `at` est l'horloge du poste à la première activité ; `mono` le même
  instant sur `performance.now()`, compté depuis le début de la session ; `ms` va de la
  première à la dernière activité sur cette horloge-là, `1000` au moins.
- **`active`** : le temps effectif, où un écart d'au plus le délai d'inactivité compte pour sa
  durée, un écart plus long et de moins d'`ACTIVE_GAP_MAX_S` (60 s) pour un forfait de
  `ACTIVE_GAP_FLAT_MS` (250 ms), et rien au-delà. Il ne dépasse jamais `ms` : une fenêtre de
  seuls déplacements est reportée à la suivante avec ses suites mais sans sa durée, et ce
  qu'elle avait ajouté au temps effectif est ramené à ce que dure la fenêtre qui le porte.
- **Toute durée est mesurée sur l'horloge monotone** : `ms`, `active`, la durée des suites et
  des silences, les écarts de `flight`, et les délais que comparent les règles
  (`SELECTION_ECHO_MS`, `RETURN_WINDOW_MS`). L'hôte donne à chaque événement l'heure du poste,
  que `Sensor.tick` ne retient que pour dater la fenêtre (`at`) ; une heure remontée ou avancée
  en cours de séance déplace `at` et rien d'autre.
- **`why`** : le mot que `WIRE_FLUSH_REASONS` donne au déclencheur. Une fenêtre le dit
  toujours ; un déclencheur absent de la table est scellé `idle`.
- **`runs`** : le capteur travaille sur les **modifications** du document, et chacune nourrit
  une suite de son genre — deux modifications voisines du même genre prolongent la même suite,
  sauf un bloc, qui a toujours la sienne. Les genres de cet agent : `type` (insertion de la
  taille d'une frappe, jusqu'à `INJECTION_MIN_CHARS`), `erase` (suppression), `other` (une
  frappe qui n'est ni l'un ni l'autre : une annulation, un rétablissement, un bloc du document
  reposé) — ces trois-là sont des frappes, `[genre, n, ms]` ; `paste` (un bloc arrivé d'un
  coup que l'éditeur a annoncé comme un collage ou un glisser-déposer — ou tout bloc, là où il
  ne sait pas l'annoncer), `suggest` (un bloc arrivé d'un coup sans cette annonce, là où
  l'éditeur l'aurait faite : complétion, suggestion d'un assistant, extrait, action de code —
  voir [*Ce qui a apporté un bloc*](#ce-qui-a-apporté-un-bloc)), `self` (un bloc que le
  document contenait déjà ailleurs, quel que soit le geste), `click` (déplacement d'origine souris), `move`
  (déplacement d'origine clavier — pas `nav`, qui compte des frappes), `undo` — ceux-là sont
  `[genre, n]`, sans durée. Une suite `type` ne se coupe que sur un geste d'un autre genre ou
  sur un silence, jamais sur un caractère. Un déplacement d'origine commande compte dans
  `counts.jumps` et n'écrit aucune suite.
- **`["gap", ms]`** : tout silence d'au moins `GAP_MIN_MS` (1 000 ms) entre deux frappes
  comptées, à sa durée réelle, écrit par `countKeystrokes` juste avant la frappe qui le clôt —
  un clic ou un bloc n'en clôt aucun. Celui qui a précédé la première frappe de la fenêtre en
  est la première suite. Un silence ne traverse pas une session : l'horloge repart quand une
  session s'ouvre, et sa première fenêtre n'a pas de silence de tête.
- **`TIMELINE_MAX_RUNS` (512)** est tenu comme le plafond de frappes : la fenêtre pleine est
  scellée (`volume`) et le geste ouvre la suivante — y compris une fenêtre qui ne porte que des
  déplacements, qui sans cela aurait attendu la suivante. Aucune suite n'est jamais retirée
  pour faire de la place, et un silence n'est jamais scellé sans la frappe qui le clôt.
- **`counts`** : ce que seul le capteur sait classer — `corrections`, `reformulations`,
  `revisions`, `jumps`, `exits`, `back_keys`, `back_chars` ([mesures.md](mesures.md)) — et
  `rewrites`, la matière réécrite, dans les fenêtres où ce qui a été retiré a pu être lu
  (*La matière réécrite*, plus bas).
- **`flight`** : `med`, `mad` et l'histogramme `bins` (`FLIGHT_BINS_MS`, zéros de queue
  retirés) du même échantillon, envoyés dès qu'il y a deux écarts. Pas de `dwell` : aucune
  touche n'est vue, donc aucun relâchement.
- **`text`** : `len`, la taille du texte (caractères, sauts de ligne exclus), seule à la
  première lecture d'une session ; puis, à chaque lecture qui en suit une autre, la portée de
  la modification entre les deux, en longueurs dans la même unité — `since`, `at`, `cut`,
  `add`. `kept` y dit ce qui, dans `add`, était déjà dans `cut` : la sous-suite commune de
  **mots** la plus lourde, chaque mot pesant ses caractères et l'espacement qui le suit des
  deux côtés (`keptBetween`). Les mots sont comparés par un numéro le temps de l'appel, jamais
  gardés. Omis au-delà de `TEXT_KEPT_MAX_WORDS` (2 000) mots d'un côté ou de l'autre.

**Confidentialité : une lecture du texte est gardée en mémoire.** Pour mesurer la portée d'une
modification il faut deux lectures : celle faite au scellement d'une fenêtre — la **même**
lecture que celle de la taille, `getText()` n'est pas appelé une fois de plus — est conservée
telle quelle,
jusqu'à ce que la fenêtre suivante la remplace. Elle n'existe qu'en mémoire vive, dans l'hôte
d'extensions, une par fichier mesuré ; elle ne sert qu'à cette comparaison ; elle n'est ni
écrite, ni mise en file, ni envoyée — ce qui part, ce sont des longueurs — et elle est
relâchée à la fin de la session (fichier fermé, mesure suspendue, déconnexion). La lecture
faite quand un bloc arrive d'un coup, elle, est toujours cherchée puis relâchée dans l'appel.

Ce que cela coûte, mesuré sous Node sur un fichier de 216 000 caractères (40 000 mots), par
fenêtre scellée — donc jamais par frappe, la lecture n'ayant lieu qu'au scellement :

| Cas | par fenêtre |
| --- | --- |
| décompte de la taille seule | 0,27 ms |
| frappe en fin de fichier, ou au milieu (`cut` à 0 : rien à comparer) | 0,36 à 0,43 ms |
| deux retouches aux deux bouts du fichier (40 000 mots : `kept` omis) | 1,2 ms |
| deux retouches à 500 mots d'écart | 1,6 ms |
| deux retouches à 1 990 mots d'écart — le pire cas calculé | 18 ms |

Les deux lectures sont comparées par blocs de `SCAN_BLOCK` unités, que le moteur JavaScript
compare nativement, puis unité par unité dans le bloc où elles se séparent ; seul le plus court
des deux bouts communs est compté. Le coût de `kept` suit le **produit** des deux nombres de
mots, d'où la borne : le pire cas suppose une fenêtre qui touche deux endroits distants de près
de 2 000 mots, et il est payé au scellement, pas dans une frappe. Sur le poste d'un étudiant
(facteur 3 à 5) c'est le seul chiffre de ce tableau qui se verrait ; abaisser `TEXT_KEPT_MAX_WORDS`
est le levier, le contrat permettant d'omettre `kept`.

### La matière réécrite

`counts.rewrites` — les caractères retirés puis remplacés par un texte différent, tapé — est
défini une fois, dans [mesures.md](mesures.md#la-matière-réécrite). Ici la difficulté est
celle que cette page dit depuis le début : une modification porte le texte inséré et la
**longueur** de ce qu'elle retire (`rangeLength`), jamais son contenu, et l'API n'a pas
d'évènement « avant modification ».

**Le capteur suit donc le texte.** Il tient, par fichier mesuré, le texte tel que les
modifications l'ont laissé (`shadow`) : chaque modification y est appliquée à son décalage
(`rangeOffset`, que l'hôte transmet désormais avec le reste), et ce que la suivante retire s'y
lit avant qu'elle soit appliquée. Trois choses le rendent tenable :

- **il ne coûte aucune lecture.** Il part de la lecture qu'une fenêtre scellée fait déjà pour
  `text` — la **même chaîne**, tenue une fois — et n'appelle jamais `getText()` de lui-même. La
  contrepartie : la **première fenêtre d'une session** n'a rien d'où partir, et part sans
  `rewrites` ;
- **il est vérifié à chaque scellement** contre le texte de l'éditeur, par une comparaison
  native. S'ils diffèrent — une modification que le capteur n'a pas vue —, la fenêtre part sans
  `rewrites`, l'effacement en attente est abandonné, et le texte de l'éditeur redevient la
  référence. Une modification faite à un fichier mesuré **qui n'est pas devant l'étudiant** (un
  renommage de symbole, un formateur) n'est toujours pas comptée, mais elle est maintenant
  transmise au capteur (`Sensor.foreign`) pour que ce qu'il suit reste le document ;
- **il est borné** : au-delà de 300 000 unités UTF-16 (`REWRITE_SHADOW_MAX_UNITS`), le fichier
  n'est pas suivi et la clé n'est jamais envoyée pour lui. Appliquer une modification recopie
  le texte ; mesuré sous Node 22 :

| Taille du fichier | par modification |
| --- | --- |
| 20 000 unités | 3 à 9 µs |
| 200 000 unités | 18 à 29 µs |
| 1 000 000 d'unités | 650 µs — au-delà de la borne, donc jamais payé |

En mémoire, cela fait une copie du fichier au scellement (celle que `text` gardait déjà) et une
seconde au plus entre deux scellements, dans l'hôte d'extensions ; rien n'est écrit, mis en
file ni envoyé, et tout est relâché à la fin de la session.

**Ce qu'est un remplacement ici.** Les modifications arrivent une à une, avec leur position :
un retrait voisin de l'effacement en attente le prolonge, dans l'ordre du document — devant
(Retour arrière) ou derrière (Suppr) ; un retrait qui mord la fin du remplacement le raccourcit,
et le prolonge au-delà de son début s'il le traverse (un mot effacé au raccourci, que l'éditeur
livre en une modification, se lit donc sans peine) ; une insertion à la suite du remplacement
l'allonge. Ailleurs, l'effacement en attente est d'abord résolu.

- **Ce qui est tapé** est ce que le capteur compte déjà en frappes : une insertion qui n'est pas
  un bloc. Un bloc — `paste`, `suggest`, `self` — abandonne l'effacement en attente, de même
  qu'une annulation ou un rétablissement. Une complétion courte reste de la frappe, comme
  partout dans cet agent, mais elle reprend le préfixe qu'on tapait : c'est « le même texte »,
  elle n'ajoute rien.
- **Le curseur qui s'en va** est un déplacement qui n'est pas l'écho d'une frappe — et, pour
  cette mesure, qui ne laisse pas le curseur juste après le remplacement : l'hôte transmet le
  décalage du curseur, si bien qu'un écho arrivé après `SELECTION_ECHO_MS` ne résout rien.
  La perte du focus de la fenêtre résout aussi.
- **Une modification à plusieurs endroits** (plusieurs curseurs, une balise fermée avec celle
  qu'on tape) n'est pas *un* remplacement : rien n'est compté, l'effacement en attente est
  abandonné, et le texte est suivi quand même.
- **Fichier fermé, mesure suspendue, déconnexion** : l'effacement en attente est classé avec ce
  qu'il y a, dans la dernière fenêtre — si elle porte une frappe ou un bloc ; sinon il n'y a pas
  de fenêtre pour le porter.

`make test-host` éprouve dans un vrai VS Code ce qu'aucun double ne peut dire : que les
décalages et l'ordre des modifications d'un même évènement laissent le texte suivi égal à celui
de l'éditeur.

### Hors ligne, et devant un refus

Une fenêtre mesurée pendant que le moteur répond part **seule**. Une file rattrapée après une
coupure part par paquets : les fenêtres voisines dans la file, marquées `offline`, d'une même
session, dans l'ordre de leur `seq`, `BATCH_MAX_WINDOWS` (64) au plus par requête. Le curseur
`queueSent` avance du paquet entier. Un paquet refusé (`400` ; `409` pour un `seq` déjà
enregistré avec un autre début ou une autre durée ; `413` pour un corps trop gros) est repris
fenêtre par fenêtre, pour qu'une fenêtre refusée ne coûte pas les soixante-trois autres — et
qu'un paquet trop gros cesse de l'être ; refusée seule, elle est abandonnée, sans quoi elle
bloquerait la file, et comptée sous le code du refus (`window.rejected.*`). Un `413` bloquait
la file jusqu'ici : il était traité comme une panne et renvoyé chaque minute.

**Un document clôturé** (`409 document_closed`, [moteur.md](moteur.md#un-document-clôturé)) n'est pas un refus de fenêtre :
`markClosed` retire de la file tout ce qui attend pour ce fichier, note la clôture (`closed`, dans
l'espace de travail ; elle suit un fichier renommé) et prévient l'hôte, qui arrête le capteur
(`dropClosed`). Le fichier n'est plus mesuré (`explain` répond `closed`) : la barre d'état dit
« document clôturé », le panneau aussi, et la commande « rendre » le refuse avant tout envoi. Un
dépôt refusé ainsi et une lecture qui rend `closed_at` font pareil. La marque tombe avec le compte
ou avec le document Certimens supprimé, et la barre d'état du fichier au premier plan suit.

**Une réponse qui n'est pas celle du moteur n'est pas un refus.** Un portail captif ou un proxy
répond à la place du moteur, en HTML : un `2xx` de cette sorte n'est **pas** un envoi reçu (il
faisait abandonner la fenêtre comme si le moteur l'avait prise) mais un moteur hors d'atteinte —
la fenêtre attend, marquée `offline` comme derrière une coupure. Est tenu pour tel : un corps HTML,
quel que soit l'appel ; un corps qui se dit JSON et ne l'est pas ; un corps absent ou d'un autre
type là où l'appel lit la réponse (l'appel qui ne la lit pas — le `201` « Created » d'un envoi de
mesures, le `204` d'une révocation — reste un succès). Un **refus** au corps d'un autre type
(`400` d'un proxy en HTML) n'abandonne pas non plus la fenêtre, sauf un `413` : c'est le frontal
du moteur qui borne la taille d'un corps.

**Aucun refus ne fait changer de corps.** Il n'y en a qu'un : l'agent ne se replie sur rien, ne
retire aucune mesure pour un moteur plus ancien, et ne retient rien d'un refus. La seule
réponse qui fait renvoyer une fenêtre est un `404` **écrit par le moteur** — le document a été
supprimé côté moteur : il est recréé, une fois. Le `404` d'un proxy ou d'un portail captif, au
corps qui n'est pas celui du moteur, ne dit rien du document : rien n'est recréé ni oublié (le
vrai document resterait orphelin, et un second s'ouvrirait), la fenêtre attend. La même règle
vaut pour la lecture d'un document avant un rendu. Une entrée de la file qui n'est pas une fenêtre de ce corps (laissée
par une version de l'extension qui en mettait une autre forme en file) est retirée de la file
sans être envoyée (`sendable`, dans `engine.js`).

**`offline` dit un moteur hors d'atteinte, pas un moteur qui a refusé.** L'état d'envoi porte
`reached` dès que le moteur a répondu quelque chose, fût-ce une erreur : une fenêtre scellée
derrière un `5xx` ou un `429` attend sans être marquée, et repart seule. Un renommage que le
moteur refuse (`4xx` hors `401`, `408`, `429`) est tenu pour fait : il ne repart pas à chaque
minute et ne fait pas virer l'état au rouge. Après un `401`, les fenêtres suivantes sont mises
en file sans nouvel essai — la boucle redemande une fois par minute, et se reconnecter remet
l'état à zéro. Un `401` que le moteur n'a pas écrit (un proxy qui demande sa propre connexion) ne
dit rien du jeton : c'est une panne comme une autre. Aucun appel n'attend plus de 30 s (5 min pour le dépôt d'un fichier). Une panne
réseau se dit « erreur réseau », jamais la phrase anglaise de Node (`fetch failed`).

**Un document refusé n'arrête que lui.** Quand le moteur refuse un document — de le créer, ou d'en
recevoir encore des mesures : un `4xx` écrit par lui, hors `401`, `408` et `429` —, ses fenêtres
sont mises de côté, derrière celles des autres fichiers (`Engine.setAside`), et les autres
partent. Rien n'est perdu : il est redemandé au bout de `PARKED_MS` (15 minutes), au redémarrage,
ou tout de suite par *Envoyer maintenant*. L'état d'envoi reste celui d'un refus tant qu'il
attend. Auparavant ce premier refus bloquait la file entière, à chaque minute. Un `5xx`, un
`429`, un `401` ou une réponse qui n'est pas du moteur arrêtent toujours l'envoi : ils ne disent
rien de ce document-là.

**Un `Retry-After` est respecté, dans des bornes.** `retryAfterMs` lit l'en-tête d'un refus —
un nombre entier de secondes ou une date HTTP — et le ramène entre une seconde et
`RETRY_AFTER_MAX_MS` (15 minutes) ; tout le reste (pas d'en-tête, une fraction, une phrase) ne
vaut rien, et rien ne change. Sur un `429` ou un `503` qui en porte un lisible, l'état d'envoi
garde l'instant du prochain essai (`{ state: 'offline', reached: true, retryAt }`, horloge
murale) : ni la boucle de la minute ni la fenêtre suivante n'envoient avant lui
(`Engine.retryAt`, consulté par `drain`). Un envoi réussi ou un nouvel appairage l'efface, et un
instant plus lointain que la borne — une horloge reculée — n'est pas obéi. Pendant l'appairage,
un `429` qui dit combien attendre fixe le délai du **prochain** sondage (`pollDelay`), sans
toucher à l'intervalle ; sans en-tête lisible, l'intervalle s'allonge de cinq secondes, comme
avant.

### La file, visible

La ligne d'état du panneau dit **combien de fenêtres attendent et depuis quand** : le début
(`at`) de la plus ancienne encore en file, en heure locale si c'est aujourd'hui, en date et
heure sinon (`Engine.oldestWaiting` — lu dans le miroir que le client tient de la file, jamais
dans `queue.jsonl`). Elle ajoute, s'il y en a un, l'essai que le moteur a demandé d'attendre.
L'infobulle de la barre d'état dit la même phrase.

**Envoyer maintenant** — le bouton du panneau, affiché seulement quand quelque chose attend, et
la commande *Certimens : envoyer maintenant* (`certimens.sendNow`) — lance le `drain`
ordinaire : même verrou, même ordre, mêmes refus, et un jeton refusé reste refusé. La seule
différence est qu'il n'attend pas le `Retry-After` en cours, parce que c'est une personne qui
demande (`drain({ force: true })`). *Certimens : envoyer les mesures en attente*
(`certimens.flush`) fait la même chose après avoir scellé les fenêtres ouvertes.

**Se déconnecter avec des fenêtres en file demande d'abord confirmation** : un avertissement
modal qui dit leur nombre — lu au moment du clic — et dont le seul bouton nomme l'action
(`notify.confirm`). Refusé, rien ne se passe. Accepté, ou avec une file vide, l'ordre est celui
d'avant : sceller, tenter d'envoyer, révoquer, effacer.

### Deux stockages

| Où | Ce qui s'y trouve | Pourquoi |
| --- | --- | --- |
| `globalState` (partagé par toutes les fenêtres) | `config`, `signedIn`, `paused`, `accountEpoch`, les compteurs de télémétrie | ce qui appartient à l'installation ou au compte |
| `workspaceState` (un par espace de travail) | `engineIds`, `names`, `syncedNames`, `status`, `epoch` | ce qu'**une seule fenêtre** écrit |
| `storageUri` (un dossier par espace de travail) | la file : `queue.jsonl` et son curseur `queue.sent` | ce qui grossit pendant une coupure, et ne doit pas tout réécrire à chaque fenêtre |

L'éditeur garde le `globalState` d'une extension comme **une seule valeur**, que chaque fenêtre
réécrit en entier : la file y était, et la fenêtre qui finissait de la vider effaçait les
mesures qu'une autre venait d'y ajouter. Un espace de travail n'est ouvert que dans une fenêtre
à la fois, donc son stockage n'a qu'un rédacteur.

Ce que les fenêtres partagent reste le compte. Se déconnecter (ou se connecter sous un autre
compte, ou le même sur un autre moteur) relève `accountEpoch` ; chaque espace de travail retient
l'époque sous laquelle son état a été écrit (`epoch`), et un espace en retard se lit **vide**,
puis est vidé pour de bon au premier passage sous le verrou (`Engine.reconcile`). Une file
restée dans une autre fenêtre ne part donc jamais sous le jeton du compte suivant.

**L'époque suit tout ce qui dure**, parce que le jeton, lui, est relu à chaque requête et que le
verrou d'une fenêtre n'arrête pas les autres :

- **chaque requête** la compare après avoir lu le jeton (`Engine.credentials`), et celles qui
  visent un document exigent en plus que l'espace de travail soit de ce compte (`documentApi`) :
  un envoi en cours s'arrête à la requête suivante. L'adresse du moteur est comparée de même,
  pour qu'un jeton n'aille jamais au moteur du compte d'avant ;
- **chaque capteur** garde celle sous laquelle il est né. Changée dans une autre fenêtre, les
  capteurs ouverts ici sont abandonnés au premier évènement (`Agent.followAccount`) et leur
  dernière fenêtre n'est mise en file pour personne. Changée ici — un autre compte se connecte
  sans que le premier se soit déconnecté —, ils sont scellés et leurs fenêtres tentées **avant**,
  sous le jeton qui les a mesurées ;
- **un appairage** et **un rendu** aussi : voir [*Se connecter*](#se-connecter) et
  [*Rendre un fichier*](#rendre-un-fichier).

**Le même compte** se reconnaît à son identifiant (`id` de `GET /api/auth/me`, à défaut le
`user_id` rendu avec le jeton ; gardé dans `accountId`), et à son e-mail seulement quand l'un des
deux identifiants manque. Un compte qui ne donne ni l'un ni l'autre n'est jamais tenu
pour le précédent : dans le doute, l'état est vidé. La **suspension** est remise à zéro avec le
reste ([mesures.md](mesures.md)) ; choisie alors que personne n'est connecté, elle reste.
`tests/engine.test.mjs` compare ce qui survit à une déconnexion à une liste close : une clé
ajoutée un jour est soit effacée, soit inscrite dans cette liste.

La file n'est pas dans le `workspaceState` : un `Memento` sérialise tout son contenu à chaque
écriture, et une file de plusieurs milliers de fenêtres, après une longue coupure, s'y
réécrivait plusieurs fois à chaque fenêtre scellée. Elle est dans le dossier que l'éditeur
réserve à l'extension pour cet espace de travail (`context.storageUri`), en deux fichiers
(`queue-file.js`) :

- `queue.jsonl` : une fenêtre par ligne, en JSON, chaque ligne terminée par un saut de ligne.
  Mettre une fenêtre en file **ajoute une ligne**, quelle que soit la longueur de la file ;
- `queue.sent` : le nombre de lignes de tête déjà parties, en décimal. C'est la seule écriture
  entre deux envois, et elle fait quelques octets.

Le fichier n'est réécrit que dans trois cas : tout est parti (il est vidé), la file est pleine
et ses plus anciennes fenêtres sont abandonnées (`MAX_QUEUE`, chacune comptée
`queue.dropped`), ou un fichier renommé renomme les fenêtres qui l'attendaient (`moveFile`).
Une réécriture passe par un fichier voisin, puis **remet le curseur à zéro, puis remplace le
fichier** : arrêtée entre deux écritures, la file relue peut renvoyer des fenêtres déjà
parties — le moteur y reconnaît le renvoi qu'elles sont — et n'en saute jamais une. L'ordre
inverse relirait le nouveau fichier depuis l'ancien curseur. Une dernière ligne coupée par un
arrêt au milieu d'un ajout est une fenêtre jamais acquittée : elle est retirée au chargement,
avant que la suivante s'y colle. Un curseur tronqué par le même arrêt est un préfixe du nombre
écrit, donc plus petit : il renvoie, il ne saute pas. `tests/queue-file.test.mjs` arrête un
scénario à chacune de ses écritures et vérifie les deux propriétés. La fin des lignes complètes
est cherchée **dans les octets**, pas dans le texte décodé : un ajout coupé au milieu d'un
caractère de plusieurs octets — l'accent d'un nom de fichier — se décode en un caractère de
remplacement d'une autre longueur, et une taille calculée sur le texte entamait la ligne
d'avant.

**À la fermeture de l'éditeur, écrire passe avant envoyer.** Une fenêtre est ajoutée à la file
sous le verrou qu'un envoi tient pendant tout son appel, et l'éditeur ne laisse à l'extension
que quelques secondes : derrière un moteur qui ne répond pas, la dernière fenêtre attendait les
trente secondes de l'appel et n'était jamais écrite. `deactivate` scelle donc les fenêtres
ouvertes, **interrompt l'appel en cours** (`Engine.stop`), attend que ce qui vient d'être scellé
soit dans la file (`Engine.settled`), et seulement alors tente un envoi — que l'éditeur peut
couper, ce qui coûte un renvoi et jamais une fenêtre. Un appel interrompu ainsi n'est pas une
panne : il n'est pas compté (`network.failure`) et ne change pas l'état d'envoi.

La fenêtre de l'éditeur est la seule à écrire ce dossier : pas de verrou entre processus. Les
fichiers sont créés lisibles par l'étudiant seul (`0600`). Se déconnecter, ici ou dans une autre
fenêtre (l'époque ci-dessus), vide le fichier comme le reste. **Un fichier illisible ou
verrouillé** au démarrage laisse la place au `workspaceState` jusqu'au suivant, mais n'est pas
oublié : un changement de compte tente quand même de le vider, et s'il n'y parvient pas, la
marque `queueUncleared` le fait vider au prochain démarrage qui peut le lire, avant d'en lire une
ligne. La déconnexion, elle, aboutit toujours. Sans dossier de stockage — aucun dossier ouvert, ou un stockage qui n'est pas un chemin
local — la file reste dans le `workspaceState`, sous `queue` et `queueSent`, comme avant ; sans
dossier ouvert, rien n'est mesuré de toute façon. Une file qu'une version précédente y avait
laissée passe dans le fichier au premier chargement : le fichier est écrit **avant** que les
deux clés soient effacées, pour la même raison.

`Engine.windowOf` réécrit chaque fenêtre clé par clé, dans l'ordre du contrat : ce qui sort de
la file a été relu du stockage de l'éditeur, qui ne promet rien sur l'ordre des clés, et une clé
que le corps ne connaît pas n'est jamais transmise. `offline` est la seule chose que le client
ajoute à ce que le capteur a scellé, entre `why` et `active` ; `sent` est réécrit à chaque
tentative.

## Quels fichiers sont mesurés

### Ce que dit la barre d'état du fichier au premier plan

`Agent.identify` a toujours su pourquoi un fichier n'est pas mesuré ; rien ne le disait. La barre
d'état le dit pour l'éditeur actif, d'un texte et d'une infobulle par raison (`bar.*`) :

| Raison (`Agent.front.reason`) | Ce que c'est | Barre d'état |
| --- | --- | --- |
| `excluded` | le chemin correspond à un motif de `certimens.exclude` | fichier exclu |
| `outside` | le fichier n'est dans aucun dossier ouvert | hors projet |
| `untitled` | le fichier n'a jamais été enregistré | fichier non enregistré |
| `scheme` | ni `file` ni `vscode-remote` : une comparaison, une sortie, un fichier virtuel, la saisie d'une fenêtre interactive | non mesuré |
| `notebookSource` | le texte brut d'un fichier ouvert aussi comme notebook | texte brut non mesuré |

L'absence de session est lue **sur la session elle-même** (`signedIn`), pas seulement sur l'état
d'envoi : cet état est celui de l'espace de travail, et une déconnexion faite dans une autre
fenêtre est connue ici avant que rien ne l'y ait écrit — la barre disait alors « mesure active »
à un étudiant déconnecté. Pour la même raison, `drain` remet l'espace de travail à l'époque du
compte (`reconcile`) **avant** d'écrire « personne n'est connecté ».

L'ordre de ce que dit la barre : la suspension, l'absence de session, un compte dispensé de
mesure, **puis** la raison du fichier au premier plan (la file, s'il y en a une, passe dans
l'infobulle), puis la file, puis le nombre de fichiers mesurés.

**Rien n'est calculé à la frappe.** La réponse est prise quand un autre éditeur passe au
premier plan (`onDidChangeActiveTextEditor`, `onDidChangeActiveNotebookEditor`), quand
`certimens.exclude` change, quand l'espace de travail est approuvé, quand un dossier est ajouté
ou retiré, quand un notebook s'ouvre ou se ferme (`Agent.lookFront`) ; la barre et le panneau
lisent `Agent.front`.

### Exclure le fichier au premier plan

*Certimens : exclure ce fichier de la mesure, ou le mesurer de nouveau*
(`certimens.toggleExclude`) modifie `certimens.exclude` pour le fichier actif :

- **exclure** ajoute son chemin **relatif au projet** à la liste en vigueur, à la portée du
  **dossier** (`ConfigurationTarget.WorkspaceFolder`). La fenêtre ouverte est d'abord scellée et
  sa session terminée (`Agent.retire`, comme le fait la suspension) : ce qui a été mesuré
  jusque-là part, et rien ne l'est ensuite ;
- **mesurer de nouveau** retire cette entrée de la liste qui la porte, à la portée où elle est
  écrite (dossier, espace de travail ou utilisateur) ;
- un fichier exclu par un **motif plus large** que son propre chemin — un motif livré par
  défaut, un dossier — n'est pas touché : la notification nomme le motif. Le retirer mesurerait
  des fichiers dont personne n'a parlé ;
- dans un espace de travail **non approuvé**, rien n'est écrit, et la notification le dit : le
  réglage y est ignoré (configuration restreinte), l'écrire ne changerait rien.

Le réglage est de portée `resource` : dans un espace de travail à plusieurs dossiers, chaque
projet a sa liste, et la décision est lue avec l'adresse du fichier. Écrire à la portée du
dossier **fige** la liste en vigueur dans les réglages du projet : les motifs par défaut d'une
version ultérieure n'y arrivent plus d'eux-mêmes.

### Les notebooks

Un notebook est **un fichier, donc un capteur et un document moteur** — identifié par le chemin
relatif du notebook, comme tout fichier — et jamais un par cellule : deux sessions alimentant un
même document enverraient des fenêtres qui se recouvrent, ce que le moteur refuse. Chaque
cellule est pourtant, pour l'éditeur, un document texte à part (schéma `vscode-notebook-cell`) :

- **le texte du capteur** est celui des cellules, code et texte, dans l'ordre du notebook,
  jointes par un saut de ligne (`notebookText`). Le volume (`text.len`) se compte comme pour un
  fichier, et le saut de ligne n'y entre pas. Les sorties ne sont jamais lues ;
- **une modification dans une cellule** arrive au capteur avec son décalage augmenté de la
  longueur de ce qui précède la cellule, et **le curseur** de même, ligne comprise (`placeIn`).
  Cette longueur est demandée à l'éditeur à chaque évènement (`offsetAt` de la fin de chaque
  cellule précédente — il tient les débuts de ligne, aucun texte n'est reconstruit) plutôt que
  tenue à côté : un compte tenu en double est un compte qui dérive ;
- **une cellule ajoutée, retirée ou déplacée, ou une sortie remplacée**, n'est pas une frappe :
  rien n'est compté, et le capteur apprend que son texte n'est plus celui qu'il suivait
  (`foreign`, sans décalage). La fenêtre en cours part sans `counts.rewrites`, le texte est
  repris à son scellement, et la suivante est mesurée de nouveau. Une cellule modifiée pendant
  qu'une autre est au premier plan est suivie sans être comptée, comme un fichier modifié en
  arrière-plan ;
- **un collage dans une cellule** est annoncé comme dans un fichier : les deux fournisseurs sont
  enregistrés pour le schéma des cellules aussi, et la note est tenue au nom du notebook. Le
  texte d'une cellule recollé dans une autre est une restitution (`self`) ;
- **la fin du texte** est la fin du notebook : un curseur en fin de cellule n'y est que si les
  cellules qui suivent sont vides ;
- l'enregistrement et la fermeture sont ceux du **notebook**
  (`onDidSaveNotebookDocument`, `onDidCloseNotebookDocument`) ; la fermeture du document d'une
  cellule ne dit rien.

Les règles de comptage du capteur ne changent pas : seul l'endroit d'où viennent ses évènements
change, et tout cela est dans `extension.js`.

**Ce qui n'est pas mesuré, et le dit** dans la barre d'état : un notebook jamais enregistré, hors
projet ou exclu, la fenêtre interactive (son notebook n'est pas un fichier), et le **texte brut**
d'un `.ipynb` ouvert en éditeur de texte pendant qu'il l'est aussi en notebook — un fichier n'a
qu'un capteur, et c'est le notebook qui le tient. Ouvert en texte brut seul, le fichier est
mesuré comme n'importe quel fichier ; l'ouvrir ensuite en notebook termine cette session-là.

**Un notebook ne se rend pas encore depuis l'éditeur** : la commande le dit
(`error.notebookSubmit`) et le panneau n'affiche pas le bouton. Ce qui partirait — le texte des
cellules, que le volume mesuré décrit, ou le fichier `.ipynb`, sorties comprises — n'est pas
décidé, et l'envoi de texte est la seule promesse que cet agent ne prend pas par défaut.

Deux limites connues. Un déplacement **entre deux cellules** n'est vu que s'il change la
sélection de la cellule d'arrivée : l'éditeur ne signale pas le changement de cellule lui-même.
Et exécuter une cellule remplace sa sortie, donc retire `counts.rewrites` de la fenêtre où cela
arrive — le texte, lui, n'a pas bougé ; c'est le prix d'une règle unique pour tout ce qui change
un notebook sans être une frappe.

### Ce qui est mesuré, ce qui est écarté

**Rien n'est créé tant que l'étudiant n'a pas écrit** : ouvrir un projet de quatre cents fichiers
n'en crée aucun côté moteur. Et seul le fichier **au premier plan** est écrit par lui :
l'évènement de modification se lève pour tout document de l'espace de travail, quel que soit
l'auteur du changement — un symbole renommé dans vingt fichiers, un journal rechargé depuis le
disque. Ces changements-là ne sont pas comptés et ne créent rien.

Un fichier d'une fenêtre distante (WSL, conteneur, SSH — schéma `vscode-remote`) est mesuré
comme un fichier local : l'extension tourne côté interface dans les deux cas, et l'éditeur lui
remet les documents des deux. Le réglage `certimens.exclude` écarte en plus les dépendances, la
sortie de compilation et les fichiers générés.

Les motifs sont comparés **segment par segment**, jamais par une expression régulière construite
à la volée. Les deux raisons tiennent dans la même fonction. Compiler le motif par
remplacements successifs laissait chaque passe réécrire les métacaractères que la précédente
venait d'émettre : aucun des douze motifs livrés par défaut ne correspondait à quoi que ce soit,
et le seul levier dont dispose l'étudiant pour tenir un chemin hors du moteur ne faisait rien —
sans rien dire. Et l'expression produite revenait en arrière sans borne, de sorte qu'un motif
fourni par le `.vscode/settings.json` d'un dépôt cloné figeait **le fil de l'hôte d'extensions**,
partagé par toutes les extensions, pendant des minutes sur une seule frappe. Comparer
directement coûte un temps proportionnel au motif et au chemin, quel que soit le contenu du
motif.

Deux conséquences à connaître : le réglage est déclaré **configuration restreinte**, donc un
espace de travail non fiable ne peut pas le poser ; et la décision d'exclusion est mise en cache
par fichier, rejetée au changement du réglage — un fichier exclu n'a pas de capteur pour s'en
souvenir, et la liste était donc reparcourue à chaque évènement. Un fichier **déjà mesuré**
que le nouveau réglage exclut cesse de l'être aussitôt : sa fenêtre est scellée et son capteur
retiré, sans attendre qu'il soit fermé.

Un fichier est identifié par un condensé du chemin du dossier de travail et son chemin
**relatif** dans le projet ; ce qui part au moteur est `projet/chemin/du/fichier`, jamais le
chemin absolu, qui nomme le compte de l'étudiant. **Le nom du projet est celui du dossier
ouvert, sauf quand ce nom est celui du compte** : un dossier personnel (`/home/<nom>`,
`/Users/<nom>`, `/root`, avec ou sans lecteur devant, ou le dossier personnel que le système
déclare) ou la racine d'un disque ouverts comme projet ne prêtent pas leur nom, et ce qui part
est le chemin relatif seul (`documentNameOf`, `extension.js`). Dans une fenêtre distante le
dossier personnel de l'autre machine ne se demande pas : seule la forme du chemin le dit. Un fichier renommé ou déplacé garde ses
mesures : le document Certimens est renommé (`PUT /api/documents/:id`), pas remplacé. Tout ce
qui était connu sous l'ancien chemin suit le fichier (`Engine.moveFile`) — le document moteur,
le nom à lui envoyer et les fenêtres encore en file — sans quoi le fichier rouvert sous son
nouveau chemin n'avait pas de document et en créait un second. Un **dossier** renommé arrive en
une seule entrée et emporte chaque fichier qu'il contient. **Déplacé vers un chemin que
`certimens.exclude` écarte, un fichier mesuré ne dit pas son nouveau chemin au moteur** : rien
n'est déplacé, le document Certimens garde le dernier nom reçu, et le fichier cesse d'être
mesuré. Le réglage est le seul levier de l'étudiant pour tenir un chemin hors du moteur ;
ramené à son ancien chemin, le fichier retrouve son document.

Un document ne se reprend pas d'un éditeur à l'autre ici, et il n'y a rien à y faire : le
complément Word et l'extension LibreOffice écrivent dans le fichier le document Certimens qu'il
alimente ([moteur.md](moteur.md)), là où un fichier de projet est du texte et n'a aucun endroit
où porter quoi que ce soit. Ce qui le remplace est déjà là : le chemin relatif dans le projet
identifie le fichier d'une ouverture à l'autre.

## Se connecter

Le panneau ne demande **aucun mot de passe** : son bouton **Se connecter** obtient un code court
auprès du moteur, l'étudiant le saisit dans son espace Certimens, et l'extension reçoit un jeton
d'API — le flux est décrit dans [moteur.md](moteur.md#adresse-et-authentification). L'adresse du
moteur est repliée dans ses **paramètres avancés**, qui ne s'ouvrent d'eux-mêmes que pour une
adresse autre que celle par défaut.

L'attente vit **côté extension**, pas dans la webview : VS Code démonte une vue dès qu'une autre
passe devant, et c'est précisément le moment où l'étudiant est parti confirmer le code. La
commande *Certimens : se connecter* (palette) fait la même chose sans ouvrir le panneau : elle
affiche le code dans une notification avec le bouton qui ouvre l'espace, et reprend l'adresse
déjà enregistrée — une adresse à changer passe par le panneau.

**L'adresse à ouvrir pour confirmer le code est celle du moteur, ou rien d'autre.** Le moteur la
donne avec le code (`verification_uri_complete`) ; elle n'est suivie que si son **origine** est
celle du moteur configuré — même schéma, même hôte, même port — et remplacée sinon par
`<moteur>/device`, où le code se saisit à la main. C'est la page où l'étudiant se connecte :
une autre origine, ou le même hôte en clair, serait une page de connexion derrière un bouton
Certimens que Certimens ne sert pas.

**Un appairage que plus personne n'attend ne connecte personne** : annulé, remplacé par un autre,
ou suivi d'une déconnexion, ici ou dans une autre fenêtre (`CertimensPanel.wanted`, redemandé sous
le verrou au moment d'adopter le jeton). Si le moteur a remis un jeton entre-temps, il est rendu
— révoqué, au mieux (`CertimensPanel.giveBack`) — plutôt que laissé vivant 180 jours. Un trousseau
qui refuse le jeton est dit à l'étudiant et met fin à l'appairage. Il en va de même quand
l'extension est désactivée, désinstallée ou que l'éditeur se ferme : le panneau fait partie de
ce que l'éditeur libère (`CertimensPanel.dispose`), sa minuterie s'arrête et le jeton déjà remis
est rendu.

**Se déconnecter sans être connecté ne fait rien, et le dit** (`logout.none`) : aucun jeton à
révoquer, aucun état de compte à effacer. La phrase d'une révocation non confirmée y parlait
d'un jeton « qui peut rester valable », et l'époque du compte était relevée — ce qui vidait
l'état de toutes les autres fenêtres pour personne. Un appairage en attente est arrêté quand
même.

**« Le jeton a été révoqué » ne se dit que si c'est vrai** (`Engine.revoke`) : l'extension
présente le jeton à `POST /api/auth/logout`, qui révoque celui-là et aucun autre, et seul le
`204` du moteur compte. Un refus, une panne, la page d'un proxy ou un jeton que le trousseau ne
rend plus ne prouvent rien : la phrase est alors `logout.doneLocal`. La même règle vaut pour le
jeton qu'un nouvel appairage remplace (`notify.replacedAlive`).

Un moteur plus ancien refuse cette route à un agent (`403 agent_scope_forbidden`) et n'a rien
révoqué : là seulement, `Engine.revokeById` révoque le jeton par son identifiant, puis l'essaie
sur `GET /api/auth/me` : seul un `401` écrit par le moteur prouve la révocation, jamais une
absence de réponse. L'identifiant est le `token_id` rendu avec le jeton ; un moteur qui ne le
donne pas le laisse lire comme le plus récent de la liste, et un autre agent appairé au même
moment ferait révoquer le sien — d'où l'essai.

### Le jeton qui expire, le compte dispensé

**L'expiration du jeton est gardée à côté de son identifiant** (`tokenExpiresAt`, dans la
configuration non secrète du `globalState` : une date, pas un justificatif — le jeton, lui, ne
quitte pas le SecretStorage). Elle est lue à l'adoption, dans la liste que `GET /api/auth/tokens`
rend déjà : l'`expires_at` du jeton dont l'identifiant est `tokenId`, ou `''` pour un jeton qui
n'expire pas. Une installation appairée avant ne l'a pas : la liste est relue **une fois**
(`Engine.readTokenExpiry`, au démarrage ou à la construction de l'état du panneau) — une fois
par démarrage au plus tant que le moteur n'a pas répondu, plus jamais ensuite, `''` étant une
réponse.

À `TOKEN_EXPIRY_WARN_DAYS` (14) jours de l'échéance, comptés en **dates** du calendrier du poste
et non en durées, le panneau affiche une ligne qui reste, et l'éditeur une notification — une
seule par démarrage. Se reconnecter l'efface. La webview reçoit la phrase, jamais la date ni la
configuration.

**Un compte dispensé de mesure n'envoie rien.** `measurement_exempt`, lu partout où l'agent lit
déjà `GET /api/auth/me` (l'adoption, la liste des devoirs, la vérification qui distingue un jeton
mort d'un document supprimé) et nulle part ailleurs, est gardé dans la même configuration
(`exempt`). Tant qu'il est vrai, `Engine.enqueue` refuse la fenêtre : rien n'entre en file, rien
ne part, et les capteurs ne sont pas touchés. Le panneau et la barre d'état le disent en
permanence, et l'état d'envoi ne lit jamais « synchronisé ». Il se lève de lui-même au prochain
`/me` qui ne le dit plus — donc au prochain rendu ou au prochain appairage, aucun appel n'étant
ajouté pour le surveiller.

## Rendre un fichier

La commande *Certimens : rendre ce fichier* (palette de commandes, ou le bouton du panneau)
envoie le fichier ouvert (`PUT /api/documents/:id`, base64, 18 Mo au plus) puis propose les devoirs
auxquels l'étudiant est rattaché. C'est **la seule** action qui fait sortir du texte du poste ;
la mesure, elle, n'envoie que des nombres et des catégories. Il ne part que vers le moteur
configuré, n'est écrit dans aucun journal ni compteur, et appartient au compte qui l'a demandé :
si le compte change pendant la commande — la liste des devoirs peut rester ouverte longtemps —,
elle s'arrête (`error.accountChanged`) et rien de plus ne part.

L'état du document est relu **avant** l'envoi, et non après : une copie dont l'échéance est
passée (`assignment_deadline`) arrête la commande là, plutôt que de lire le fichier et de
l'envoyer pour un refus. La *quick pick* n'ayant pas de ligne désactivée, un devoir qui ne prend
plus de copie y est listé, le dit dans son libellé, porte un cadenas (`ThemeIcon('lock')`) et
est refusé à la sortie ([moteur.md](moteur.md)) : échu, avec `error.deadlinePassed` ; **fermé à
l'étudiant** (`mine_can_hand_in === false`, la seule comparaison qui ferme : un champ absent ne
ferme rien), avec `error.notEnrolled`. Le libellé suit l'ordre des autres agents
(`assignmentLabel`, `engine.js`) : l'échéance passée d'abord, puis le devoir fermé, puis
l'**examen** (`exam_minutes` est un nombre), qui dit où il s'écrit d'après la liste de
l'enseignant (`exam.agents`, lue par `examTools`, `statement.js`) : `assignment.examHere` quand
elle nomme `vscode`, sinon `assignment.exam`, qui dit qu'il se passe dans l'éditeur Certimens
(`…NoDate` sans échéance) ; l'énoncé le redit en une phrase, sous la durée
([moteur.md](moteur.md#où-une-épreuve-sécrit--la-liste-de-lenseignant)). Sinon l'échéance. Un examen reste
un choix. Un devoir sans échéance n'a que son titre. La liste est triée par échéance, les devoirs
sans échéance à la fin (`byDeadline`), comme dans les autres agents. Le `403` `exam_time_over` d'une
copie d'examen dont le temps est écoulé est reformulé (`error.examTimeOver`), comme
`deadline_passed`. Une copie verrouillée, une épreuve en pause ou pas lancée ont chacune leur
phrase, ne sont pas comptées, et un renommage qu'elles refusent n'est pas redemandé
([moteur.md](moteur.md#une-épreuve-qui-retient-la-copie--verrouillée-en-pause-pas-lancée)).

Cette relecture est, avec celle de la commande [*voir l'énoncé*](#lire-lénoncé-du-devoir), la
seule que l'agent fasse d'un document, et le panneau en montre ce
qu'elle a rendu, sans rien demander de plus (`Engine.receivedBy`) : **« Dernière mesure reçue
par Certimens »** — la plus grande fin (`end`) valide de `recent_metrics` — et **« Ce document
est archivé »** quand `archived_at` est une date. Les autres agents relisent le document à
chaque ouverture de leur fenêtre ; ici, avec un document par fichier, aucune lecture n'est faite
à l'affichage : ces deux lignes n'apparaissent donc qu'après un rendu, pour le fichier rendu, et
jusqu'à la fermeture de l'éditeur.

## Lire l'énoncé du devoir

La commande *Certimens : voir l'énoncé du devoir* (`certimens.statement`, palette) lit l'énoncé
du devoir auquel répond le fichier au premier plan ([moteur.md](moteur.md#lénoncé-dun-devoir)) et l'ouvre **à côté** du fichier,
dans un document en lecture seule qui ne prend pas le clavier (`ViewColumn.Beside`,
`preserveFocus`) : on lit ce qui est demandé sans quitter ce qu'on écrit.

- Le document est servi par un `TextDocumentContentProvider` (schéma `certimens-statement`) :
  c'est du **texte**, que l'éditeur ne peut ni modifier ni enregistrer, et que le capteur ne
  mesure pas — seuls les schémas `file` et `vscode-remote` le sont. Huit énoncés au plus sont gardés
  en mémoire, rien sur le disque.
- La commande relit d'abord le document (`GET /api/documents/:id`) pour savoir à quel devoir il
  répond. Un fichier sans document Certimens, ou rendu sur aucun devoir : « Ce document ne
  répond à aucun devoir. », et rien d'autre n'est demandé. Relancée depuis l'énoncé lui-même,
  elle relit ce même énoncé.
- **Le bouton « Voir l'énoncé » du panneau** n'apparaît que pour un fichier dont l'agent sait
  déjà qu'il répond à un devoir : après un rendu, ou après cette commande. Aucune lecture n'est
  faite à l'affichage, comme pour les autres lignes du panneau ; ce que l'agent a appris est
  gardé par compte dans le stockage de l'espace de travail (`assignments`) et part avec la
  déconnexion.
- Si le compte change pendant la lecture, la commande s'arrête (`error.accountChanged`) et rien
  n'est affiché.

Quand l'énoncé a des pièces jointes, une notification propose *Ouvrir une pièce jointe…* : une
liste (nom et taille), puis le fichier choisi est lu sous le jeton, écrit dans un dossier
temporaire créé pour lui (`0700`, fichier `0600`, jamais par-dessus un autre) et confié à
`env.openExternal`. Seuls les types qu'un enseignant peut joindre sont ouverts ; pour les
autres, rien n'est téléchargé. Dans une fenêtre distante (SSH, conteneur, WSL), le fichier est
écrit du côté de l'hôte d'extension : **non vérifié** ([TESTING.md](../vscode/TESTING.md)).

## Installer

```bash
code --install-extension vscode/dist/certimens-vscode.vsix
```

Ou *Extensions › … › Installer à partir d'un VSIX*. En développement, `make -C vscode dev`
ouvre une fenêtre VS Code sur le dossier `vscode/` lui-même, sans rien construire : `media/`
(la feuille de style, les polices et l'icône partagées avec l'extension navigateur) y est fait
de **liens symboliques** vers `browser/`, que l'hôte d'extension suit comme des fichiers.

## « Certimens a été mis à jour »

Après une mise à jour, le panneau dit une fois quelle version tourne, avec un lien vers les
notes de release. La règle est la même dans les cinq agents et elle est écrite une
fois : [extension-navigateur.md](extension-navigateur.md#certimens-a-été-mis-à-jour).

La version vient de `context.extension.packageJSON`, et elle est lue au moment où la vue est
résolue : l'éditeur détruit et reconstruit une webview dès qu'une autre vue passe devant,
et la ligne se dirait à chaque retour si elle n'était pas consommée là. Une extension
chargée depuis un dossier (`make dev`) n'a pas de descripteur : rien n'est annoncé.

## Signaler un problème

Le lien, le bloc et ce qui n'y est jamais sont écrits une fois pour les cinq agents :
[moteur.md](moteur.md#signaler-un-problème). Ce qui est propre à celui-ci :

- trois portes, un seul chemin : la commande *Certimens : signaler un problème*
  (`certimens.reportProblem`, palette), le lien discret au pied du panneau — affiché connecté
  ou non, puisqu'un appairage qui échoue est le moment où l'on a besoin d'écrire —, et le bouton
  **Signaler un problème** de chaque notification d'erreur de l'extension (`notify.failure`,
  `panel.js` : les commandes, le panneau, l'appairage). Le panneau et le bouton exécutent la
  commande ; la webview **ne construit pas le lien et ne reçoit pas le bloc**, elle poste
  `reportProblem` et rien d'autre ;
- le lien est bâti par `Engine.reportUrl` (`REPORT_FRAGMENT`, `REPORT_KEYS`, comparés par
  `make check`). Le client ne connaît pas l'éditeur : c'est l'hôte qui lui passe `host`
  (`VS Code <vscode.version>`, suivi de `vscode.env.appName` quand ce n'est pas VS Code —
  VSCodium, Cursor…), `os` (`process.platform process.arch`, suivi de
  `remote <vscode.env.remoteName>` dans une fenêtre distante : son genre, `wsl`, `ssh-remote`,
  jamais la machine) et `paused`. `signed_in` est le drapeau `signedIn`, `queued` le
  `pending()` de la file, `counters` les compteurs de télémétrie pas encore envoyés, dans
  l'ordre du vocabulaire ; `status` est le mot d'état seul (`offline (reached)`,
  `offline (unreachable)`, `synced`…), **jamais son message**, qui peut citer le moteur ou un
  nom de fichier ;
- chaque valeur est ramenée à une ligne (caractères de contrôle remplacés) et bornée à
  120 caractères : onze lignes tiennent toujours sous les 1 500 du contrat, et la coupe du bloc,
  qui ne tombe qu'entre deux lignes, n'a jamais à en retirer une ;
- l'adresse est remise à `vscode.env.openExternal` **telle quelle, en chaîne** : un
  `vscode.Uri` la réécrit en encodant le `?`, le `=` et le `&` du fragment, que le formulaire
  ne lirait plus. Le cas de `make test-host` le vérifie (l'éditeur laisse `vscode.env`
  modifiable pendant une suite de tests, et seulement là).

Exemple de bloc, déconnecté du réseau dans une fenêtre WSL de VSCodium :

```
agent: vscode/1.4.2
host: VS Code 1.150.0 VSCodium
os: linux x64 remote wsl
language: fr
engine: https://monespace.certimens.fr
signed_in: yes
paused: no
status: offline (unreachable)
queued: 12
counters: network.failure=5
at: 2026-11-25T14:32:07Z
```

## Ce que l'agent dit de lui-même

Les compteurs d'installation, de démarrage, d'erreurs et d'échecs réseau, leur vocabulaire et
leur envoi sont décrits une fois pour les cinq agents :
[moteur.md](moteur.md#ce-que-lagent-dit-de-lui-même). Ce qui est propre à celui-ci :

- les compteurs vivent dans le `globalState` (clé `telemetry`, la dernière version vue dans
  `telemetryVersion`), à côté de la file, et **une déconnexion ne les efface pas** : ils sont à
  l'installation, pas au compte ;
- **le réglage de télémétrie de l'éditeur est suivi** (`telemetry.telemetryLevel`) :
  `vscode.env.isTelemetryEnabled` est lu à chaque compte et à chaque envoi (`telemetryEnabled`,
  passé à `Engine` par l'hôte). Désactivé, rien n'est compté, aucune erreur n'est gardée, rien ne
  part ; et ce qui avait été compté sans être envoyé est **effacé** — à l'activation si le réglage
  a changé pendant que l'éditeur était fermé, sinon dès `onDidChangeTelemetryEnabled`
  (`Engine.forgetTelemetry`). Seule `telemetryVersion` reste : elle ne quitte jamais le poste, et
  c'est elle qui dira, le réglage réactivé, qu'un démarrage n'est pas une mise à jour. `make
  test-host` lance l'éditeur avec `--disable-telemetry` et vérifie que l'agent ne compte rien ;
- les échecs sont comptés là où passent tous les appels du travail de l'agent,
  `Engine.request` (`countAnswer`) ; l'envoi des compteurs (`Engine.reportTelemetry`) n'y passe
  pas, et n'est donc jamais compté lui-même. Les réponses « continuez d'attendre » de
  l'appairage (`device_authorization_pending`, `device_slow_down`, `429`, quel que soit son
  corps) ne sont pas des refus : elles arrivent toutes les cinq secondes pendant que l'étudiant
  confirme son code. Ailleurs, un `429` compte `error.rate_limited`, quel que soit son corps — la
  couche devant le moteur répond en texte ; puis une réponse qui n'est pas le JSON du moteur
  (voir *Hors ligne, et devant un refus*) compte `error.not_json` au lieu de ce que son statut
  aurait compté ; sinon le statut décide ;
- un appel resté sans réponse compte `network.failure` et, quand Node le dit, **un** mot de plus,
  lu dans le `code` de la cause de `fetch failed` (ou de la première erreur d'un
  `AggregateError`, les deux adresses d'un hôte essayées) — `networkWord` : `TimeoutError`,
  `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT` et `ETIMEDOUT` →
  `network.timeout` ; `ENOTFOUND`, `EAI_AGAIN` → `network.dns` ; `ECONNREFUSED`, `ECONNRESET`,
  `EPIPE` → `network.refused` ; `CERT_*`, `DEPTH_ZERO_*`, `SELF_SIGNED*`, `UNABLE_TO_*`
  (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY` est le proxy d'établissement qui intercepte),
  `ERR_TLS_*`, `ERR_SSL_*` → `network.tls`. Tout autre code n'ajoute rien. Un corps coupé en
  route est un appel sans réponse, pas une exception de l'agent ;
- une fenêtre abandonnée compte un `window.rejected.*` (`rejectedWord`, table fermée
  `REJECTED_WINDOW`) en plus du `error.rejected` de la réponse : un `409` est `seq_conflict`, un
  `413` `too_large`, les codes `metric_period_*` et `field_unknown`, `body_shape_unknown`,
  `metric_type_unknown` (`outdated`) ont le leur, et tout autre `400` est `invalid` ;
- les **relevés** sont faits au moment où un envoi est dû, appairé ou non, et seulement si
  l'adresse est acceptée (sinon rien ne partirait, et la boucle revient chaque minute ; sans
  appairage la file est vide par construction, et l'horloge ne vient que d'une réponse
  d'appairage) : `queue.backlog_*` sur `pending()`,
  `queue.stale_*` sur `now − Engine.oldestWaiting()`, et `clock.*` sur l'écart entre l'heure du
  poste et l'en-tête `Date` de la dernière réponse de l'API (`noteClock`, en mémoire seulement,
  oublié une fois relevé). Un relevé **remplace** le précédent au lieu de s'y ajouter : un envoi
  qui n'est pas parti ne renvoie pas deux fois le même état au suivant (`sampleTelemetry`) ;
- `sensor.unavailable` est déclaré et jamais compté : l'éditeur enregistre chaque écouteur à
  l'activation, et il n'y a pas de page dans laquelle chercher un éditeur ;
- `error.runtime` ne compte que **les exceptions de l'extension**. L'hôte d'extension est
  partagé avec toutes les autres extensions installées : aucun gestionnaire `uncaughtException`
  ou `unhandledRejection` n'est posé, il compterait — et avalerait — les leurs. Ce sont les
  points d'entrée qui sont gardés : les écouteurs d'événements et les minuteries par
  `Engine.guard` (qui relance l'exception, pour que l'éditeur la journalise comme avant), les
  commandes et le panneau dans leur `catch`. Un `HttpError` n'y est pas compté : c'est une
  réponse du moteur, déjà comptée à l'appel, ou un refus que l'agent formule lui-même ;
- chaque exception comptée en `error.runtime` garde aussi **où** elle a été levée
  (`faultOf`, clé `telemetryFaults`, dix erreurs distinctes au plus) : son type et les frames de
  la pile qui sont des fichiers de l'extension, `fonction@engine.js:ligne:colonne`. Seules les
  lignes `at` de la pile de Node sont lues — jamais le message — et une frame ne garde que le nom
  du fichier, jamais son répertoire : l'extension est installée dans le dossier personnel de
  l'étudiant, dont le chemin nomme son compte. Une frame hors du dossier `src` de l'extension
  (l'éditeur, une autre extension, Node) est ignorée ;
- `installed` et `updated` comparent la version de `context.extension.packageJSON` à
  `telemetryVersion`. Une installation antérieure à ces compteurs n'a pas cette clé : la
  dernière version vue est alors le `seenVersion` du panneau, et à défaut une `config` ou une
  session (`signedIn`) suffit à compter `updated` plutôt qu'`installed` ;
- les 403/404 d'un document qu'on tente de **reprendre** ne concernent pas cet agent : il ne lit
  aucun identifiant de document dans un fichier, il ne connaît que ceux qu'il a créés (sa table
  `engineIds`). Un 404 sur l'un d'eux — document supprimé côté moteur — reste compté
  `error.rejected`, comme tout refus ;
- l'envoi part sur la boucle de la file (`Engine.tick`, chaque minute), après le vidage, et la
  date du dernier envoi tenté (`telemetryAt`) est persistée : recharger la fenêtre ne le
  rapproche pas ;
- il part au receveur Faro du moteur (`POST /faro/agents`) **avec le jeton de l'agent**
  (`Authorization: Bearer`, lu dans le `SecretStorage` au moment de l'envoi, le même que pour
  l'API) et `Content-Type`, mais **sans `X-Certimens-Agent`** : le type et la version sont dans
  `meta.app`. **Sans jeton**, le même corps part à la porte anonyme (`TELEMETRY_ANONYMOUS_PATH`,
  `POST /faro/agents/anonymous`) de l'adresse configurée, sans `Authorization` : c'est ce qui
  fait entendre une installation qui ne s'appaire jamais, ou qui échoue avant ; rien
  d'identifiant n'y est ajouté (ni `machineId`, ni compte), et le réglage de télémétrie de
  l'éditeur reste suivi. Une adresse refusée ne reçoit rien. Le moteur vérifie le jeton puis le retire avant d'écrire le rapport, qui n'est donc pas
  rattaché au compte. Un 401 de ce receveur garde les compteurs comme toute réponse autre que
  2xx, 400 ou 413 ; il n'est pas compté `error.auth` et ne déconnecte pas l'agent — c'est
  l'appel suivant à l'API qui l'apprendra. Le corps est écrit par
  `Engine.faroReport` ; les frames restent gardées en chaînes `fonction@fichier.js:ligne:colonne`
  et ne sont relues en objets Faro qu'à l'envoi (une chaîne d'une autre forme est sautée) ;
- le contexte de la mesure vient de l'hôte, qui le passe à `Engine` (`runtime`, construit par
  `runtimeOf()` dans `extension.js` — `engine.js` n'importe pas `vscode`) : `host` est
  `vscode.env.appName`, ce qui distingue VS Code de VSCodium, Cursor ou Windsurf, `host_version`
  est `vscode.version`, et `os` la famille tirée de `process.platform` (`win32` → `windows`,
  `darwin` → `macos`, `linux` → `linux`, sinon absent). Dans une fenêtre distante, c'est le
  système de la machine où tourne l'hôte d'extension.

## Côté moteur

La famille de client `vscode` doit être connue de l'ingestion du moteur, sinon chaque envoi est
marqué `client_unknown` sur le document : voir [moteur.md](moteur.md).
