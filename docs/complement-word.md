# Complément Word

Un **complément Office** (*Office Add-in*) dans `word/`, qui mesure la rédaction dans **Word pour
Windows et Mac (Microsoft 365, Mac 2019+) et Word sur le web**, avec le même volet que la popup
de l'extension : appairage (un code court, **jamais de mot de passe** — voir
[moteur.md](moteur.md#adresse-et-authentification)), document Certimens du document, rendu sur un
devoir, envoi du .docx
(lu directement dans Word, sans téléchargement). Comme la popup, il retire le rendu et l'envoi
quand l'**échéance du devoir est passée** ([moteur.md](moteur.md)), et son sélecteur de devoirs
— celui de `ui.js`, partagé — dit aussi les deux autres portes : un devoir **fermé** à cet
étudiant (`mine_can_hand_in` à `false`) reste listé, grisé, et un **examen chronométré**
(`exam_minutes`) dit où il s'écrit, d'après la liste de l'enseignant (`exam.agents`) : ici quand
elle nomme `word` — le volet le dit au panneau partagé par `setAgentKind('word')` —, dans
l'éditeur Certimens sinon, sans être interdit. Autorisé, l'énoncé ajoute la phrase propre à
Word : les collages sont mesurés, **les sorties ne le sont pas** (`exam.hereNoExits`,
[moteur.md](moteur.md#où-une-épreuve-sécrit--la-liste-de-lenseignant)). Passé le temps
d'un examen, le `403` `exam_time_over` est reformulé (`error.examTimeOver`) comme
`deadline_passed` ([moteur.md](moteur.md#les-deux-autres-portes--le-devoir-fermé-lexamen-écoulé)) ;
une copie verrouillée, une épreuve en pause ou pas lancée ont chacune leur phrase et ne sont pas
comptées ([moteur.md](moteur.md#une-épreuve-qui-retient-la-copie--verrouillée-en-pause-pas-lancée)).

## Les fichiers

- `sensor.js` : un complément ne reçoit pas les frappes du document. Chaque modification locale
  (changement de sélection, paragraphe modifié, WordApi 1.6) déclenche une relecture du texte ;
  la différence avec la lecture précédente dit ce qui a été inséré ou effacé. Les modifications
  des co-auteurs sont ignorées. Mêmes définitions que l'extension, moins ce qu'Office ne laisse
  pas voir : ni rythme (`flight`, `dwell`), ni sorties du document (`exits`, `back_keys`,
  `back_chars`), ni silences courts (voir *Écarts assumés* dans [mesures.md](mesures.md)). Une « frappe » y est
  un caractère inséré ou effacé ; le détail est en tête du fichier. Office ne signalant ni
  l'enregistrement ni la sortie du document, ses fenêtres partent sur l'inactivité, sur les
  200 frappes et à la fermeture du volet.
- `agent.js` : l'équivalent de `background.js` (file hors-ligne dans `localStorage`, renvoyée
  chaque minute, par paquets quand elle a été remplie hors ligne). Chaque document garde son
  identifiant dans ses **propriétés personnalisées** (`CertimensDocumentId`, le nom que lit
  l'extension LibreOffice), il suit donc le .docx — avec les deux contrôles décrits plus bas, qui
  sont ceux de l'extension LibreOffice, mot pour mot.
- `taskpane.html` / `taskpane.js` : le volet. Il reste chargé volet fermé (runtime partagé) ;
  une fois le fichier créé, Word rouvre le complément avec le document.
- `index.html` : la page d'accueil du site. Word ne la charge jamais (il va droit à
  `taskpane.html`), mais GitHub Pages ne sert aucun listing de dossier : sans elle, l'adresse du
  site répond 404 alors que tous les fichiers sont bien là. Le build y injecte la version.

## Ce que ce capteur envoie

Le corps d'une mesure est le même pour les cinq agents ([moteur.md](moteur.md) le décrit,
[mesures.md](mesures.md) en donne les définitions) : une fenêtre part avec son numéro dans une
**session**, ses deux horloges, le **déroulé** de ce qui s'y est passé (`runs`), les quelques
classements que seul le capteur sait faire (`counts`), le **texte lu** (`text`) et les cumuls de
la session (`sum`). Le moteur **déduit** du déroulé les frappes, les collages, les caractères
injectés, les restitutions et les pauses : aucun de ces nombres ne part. Ce que le complément en
fait tient à ce qu'il est — un capteur par différences :

- **La session est celle d'une instance du volet.** Elle s'ouvre à la première chose comptée et
  se ferme quand la mesure s'arrête : suspension, déconnexion, fermeture du volet. Reprendre en
  ouvre une autre, numérotée depuis zéro. Son nom est tiré au hasard (`SESSION_ID_BYTES`,
  128 bits), ne vient ni du compte ni du poste, et ne vit qu'en mémoire — la seule copie qui lui
  survit est celle que porte une fenêtre en file. La suspension étant partagée par tous les
  documents ouverts et leur mémoire ne l'étant pas, un capteur apprend celle qu'un autre volet a
  décidée **en la demandant**, à son événement suivant ou à sa relecture suivante (20 s au plus) :
  il scelle alors la fenêtre qu'il avait ouverte, avec le mot `end`.
- **Le numéro et les cumuls sont pris au scellement**, dans `flush()`, que la fenêtre parte ou
  non. Les cumuls (`sum` : `keys`, `chars`, `pastes`) sont **tirés du déroulé** par la même
  déduction que celle du moteur (`tally`) — c'est aussi elle qui dit si une fenêtre porte quelque
  chose et quand elle atteint les 200 frappes : le capteur ne tient aucun compte de frappes ou
  de collages à côté de ses suites, donc rien qui puisse les contredire. Un collage n'entre dans
  `chars` qu'au-delà de `INJECTION_MIN_CHARS` caractères. Deux volets ouverts sur le même
  document sont deux capteurs, donc deux sessions : aucun ne peut numéroter une fenêtre de
  l'autre, et le bail de vidage n'a rien à arbitrer là-dessus — l'instance qui vide la file
  envoie les fenêtres des autres telles qu'elles ont été scellées.
- **Les deux horloges, et les durées sur une seule.** `at` est l'heure du poste à la première
  activité de la fenêtre, `mono` le même instant sur `performance.now()` compté depuis le début
  de la session. `ms` (la durée, au moins `1000`), `active` (le temps de frappe effectif) et les
  silences sont tous lus sur l'horloge monotone : une durée ne bouge pas avec l'heure du poste.
- **Le déroulé a une suite par différence** : `["type", n, 0]` pour ce qui est inséré à la
  taille d'une frappe, `["erase", n, 0]` pour ce qui est retiré, `["paste", n]` pour un collage,
  `["self", n]` pour une restitution — suivie d'un `["other", 1, 0]` quand elle ne remplace
  rien, la frappe pour laquelle elle compte. Dans une même différence, ce qui est retiré précède
  ce qui est posé. Deux suites `type`, `erase`, `other` ou `move` qui se suivent n'en font
  qu'une, et une suite `type` **ne se coupe jamais sur ce qui a été tapé** : une espace, un
  retour à la ligne et une lettre sont du même genre. Un collage et une restitution ne
  fusionnent jamais : une suite, un geste — c'est ce qui laisse lire le plus gros collage.
- **Aucune durée de suite** (`ms` à `0`) : les instants que tient le capteur sont ceux des
  événements de Word, pas des touches. Pour la même raison, **ni `flight` ni `dwell`**.
- **Un `["gap", ms]` par silence de plus de 3 s** (`SILENCE_RESOLUTION_MS`) entre deux
  différences tapées, à sa durée réelle, sans plafond : de la dernière différence tapée au
  premier événement de la suivante. Le capteur ne le classe pas et ne compte aucune pause — le
  silence est le fait, le moteur y lit une pause ou un départ. En dessous de ce seuil, ce qui
  serait mesuré est l'espacement des événements de Word : ces silences ne sont pas émis, et
  chaque requête le déclare par `"unseen": ["hesitations"]` — sans quoi le moteur lirait leur
  absence comme une rédaction sans une seule recherche de mot. Le silence qui précède la
  première différence tapée de la fenêtre va en tête, même si un collage a été lu avant lui.
  **Un silence ne traverse jamais une session** : l'horloge du silence repart à l'ouverture de
  chacune, et sa première fenêtre ne porte donc aucun `gap` de tête — le temps écoulé depuis la
  dernière frappe de la session précédente couvre une suspension, pas une réflexion.
- **Un `["move", n]` par déplacement vu** : le curseur ou la sélection a bougé sans que le texte
  change, un par événement de Word. Ce n'est pas une frappe ici — `counts.jumps` le compte, la
  somme des frappes non — donc ce n'est pas un `nav`. Des déplacements seuls ne scellent rien :
  leur suite et leur compte passent à la fenêtre suivante, **pas leur temps**, faute de quoi
  celle-ci annoncerait plus de temps effectif qu'elle n'a duré, ce que le moteur refuse.
- **Ni `nav`, ni `click`, ni `copy`, ni `undo`, ni `fix`** : Office ne livre ni la touche d'un
  déplacement, ni le clic, ni le presse-papiers, ni l'annulation, ni le choix dans le correcteur.
- **`counts` porte cinq clés** : `corrections`, `reformulations`, `revisions`, `rewrites`,
  `jumps`. `exits`, `back_keys` et `back_chars` sont **absentes**, pas à zéro : Office ne dit
  pas qu'on a quitté le document, il n'y a donc aucun retour d'où dater quoi que ce soit.
- **`rewrites` se lit dans la différence elle-même** — le texte retiré et celui qui le remplace
  y sont tous les deux : voir [plus bas](#la-matière-réécrite).
- **Le déroulé est obligatoire et n'est jamais amputé.** Son plafond, `TIMELINE_MAX_RUNS`, se
  tient comme celui des 200 frappes : la fenêtre est scellée (`volume`) avant de l'atteindre.
  Rien n'est retiré d'un déroulé : c'est de lui que le moteur tire tout ce qu'il compte.
- **`text` donne la taille, puis la portée.** `len` est la taille du texte lu, en points de
  code, sans les caractères de structure de Word. La première fenêtre d'une session n'a rien à
  quoi se comparer : elle envoie `{"len": n}` seul. Les suivantes ajoutent la portée — `since`,
  `at`, `cut`, `add`, et `kept` quand il est calculé — y compris quand le texte n'a pas changé
  (`cut` et `add` à `0`).
- **La portée compare le texte de la fenêtre à celui de la fenêtre précédente**, pas à la
  lecture précédente : entre deux fenêtres le texte est relu plusieurs fois. La session garde
  donc **un texte de plus** tant qu'une fenêtre est ouverte — celui que la dernière fenêtre a
  annoncé. C'est la règle de la lecture précédente, étendue d'un cran : en mémoire vive
  seulement, jamais envoyé, remplacé à chaque scellement, lâché à la fermeture de la session ;
  et ce n'est pas une copie, c'est la chaîne même qu'était la lecture précédente à ce moment-là.
  **Le texte annoncé est celui de la lecture qui a scellé la fenêtre** : la lecture devient la
  référence *avant* d'être analysée, si bien qu'une fenêtre scellée par les 200 frappes en
  pleine analyse annonce le texte que sa dernière différence a produit. L'inverse laisserait ce
  qui vient d'être tapé ou collé apparaître dans la portée de la fenêtre suivante, le geste qui
  l'explique étant resté dans celle-ci.
- **`kept` dit ce que l'enveloppe a gardé.** Deux endroits éloignés modifiés dans la même
  fenêtre font une seule portée, du premier au dernier, où tout le texte intact figure dans
  `cut` comme dans `add`. `kept` est la plus longue sous-suite commune des deux milieux, **par
  mots** (chaque mot avec les blancs qui le suivent), comptée en caractères : le texte neuf est
  `add − kept`. Les mots sont réduits à des numéros le temps du calcul et ne sortent pas de
  la fonction. Au-delà de `TEXT_KEPT_MAX_WORDS` (2 000) mots d'un côté ou de l'autre, le champ
  est **omis** — ce qui n'est pas zéro. Un mot touché par une modification ne compte pas comme
  gardé : `kept` est une borne basse.
- **Toute relecture y entre, celles de référence comprises** : le texte d'un co-auteur est du
  texte arrivé sans geste de l'étudiant, et il est annoncé comme tel — dans la portée, dans
  aucune suite. Les relectures faites **pendant une suspension** n'y entrent pas : il n'y a
  alors pas de session, et la première fenêtre de la suivante n'a rien à quoi se comparer.

### La matière réécrite

`counts.rewrites` compte les caractères retirés du document et remplacés par un texte
**différent, tapé** ; la règle, ses seuils et sa table d'exemples sont ceux des cinq agents
([mesures.md](mesures.md), *La matière réécrite*). Ce qui est propre à ce capteur est la façon
d'obtenir les deux textes : il n'a pas de touches, mais chaque différence entre deux lectures
lui donne, passé le préfixe et le suffixe communs, **la tranche retirée et la tranche insérée
au même endroit**. Il n'y a donc rien à lire de plus : la règle s'applique à ces deux tranches,
celles que le capteur compte déjà en frappes, sous la même attribution — une insertion qu'il
lit comme un collage (plus d'`INJECTION_MIN_CHARS` caractères d'un coup pour peu d'événements)
n'est pas de la frappe ici non plus.

**Un remplacement tient rarement dans une lecture.** La sélection part avec la première lettre
tapée par-dessus, ou sous Retour arrière, et la nouvelle formulation arrive au fil des lectures
suivantes, quelques caractères à la fois. Ce qu'une différence tapée a retiré reste donc **en
attente** (`pendingRewrite`), avec l'endroit où c'était, et chaque différence tapée qui touche
cet endroit s'y ajoute (`followRewrite`) :

- du texte inséré là, c'est le remplacement qui grandit ;
- du texte retiré **dans** le remplacement, c'est le remplacement qu'on corrige ;
- du texte retiré juste avant ou juste après, c'est l'effacement qui se prolonge — Retour
  arrière tenu sur plusieurs lectures, ou Suppr.

L'attente est résolue — classée, et comptée dans la fenêtre **ouverte à ce moment-là**, qu'un
scellement soit passé entre-temps ou non — dans trois cas : autant de caractères tapés que
retirés ; une différence tapée **ailleurs** dans le texte ; la fin de la mesure (suspension,
déconnexion, fermeture du volet), où elle est classée avec ce qu'il y a et part dans la dernière
fenêtre de la session.

**Ce qui n'ajoute rien, et ce qui abandonne l'attente :**

| Ce que le capteur lit | Effet |
| --- | --- |
| l'insertion est un collage ou une restitution, seule ou par-dessus une sélection | l'attente est **abandonnée**, rien n'est compté |
| le texte a changé **sans geste local** (co-auteur, relecture de référence, texte écrit pendant une suspension) | l'attente et le dernier retrait compté sont **abandonnés** : leurs positions ne veulent plus rien dire |
| plus de `REWRITE_MAX_CHARS` (2 000) caractères retirés, ou tapés | l'attente est abandonnée, rien n'est gardé |
| un déplacement du curseur, sans que le texte change | **rien** — ni résolution ni abandon |

La dernière ligne est un écart assumé avec les capteurs qui voient les touches, où le curseur
qui s'en va résout l'effacement. Word lève un événement de sélection **à chaque frappe**, et
une lecture arrivée entre deux frappes trouve le texte tel que la précédente l'a laissé : la
lire comme un départ couperait chaque remplacement en deux. Ici, c'est donc la **position de la
modification suivante** qui dit qu'on est parti, pas le curseur, que le complément ne voit pas.

**Une différence ne dit pas toujours où la frappe est tombée.** Elle partage le plus long
préfixe possible : une lettre tapée devant la même lettre se lit une place plus loin, et un
Retour arrière devant un caractère identique se lit comme un Suppr. Avant de dire qu'une
modification est « ailleurs », le capteur essaie donc de la faire glisser jusqu'à l'endroit
attendu (`slides`) — c'est le même texte des deux façons, et la comparaison porte sur la
distance à parcourir, jamais sur le document.

**L'aller-retour** (règle 5) retient le dernier retrait compté **et sa position**, décalée à
chaque modification faite avant lui : remettre les mêmes mots ailleurs dans le texte n'est pas
un aller-retour.

**La clé part à chaque fenêtre**, zéro compris : ce capteur a toujours les deux tranches.
Trois choses sont à savoir sur ce qu'elle vaut :

- la différence est **minimale** : taper « receive » par-dessus « recieve » retire « ie » et
  pose « ei », deux caractères, donc un petit effacement. C'est la règle appliquée « aux
  tranches que le capteur mesure », et elle ne peut que sous-compter ;
- un bloc **court** collé à la place d'un autre (15 caractères au plus) est de la frappe pour
  ce capteur, dans cette mesure comme dans les autres ; une annulation et un mot choisi dans le
  correcteur lui arrivent aussi comme une différence. L'annulation remet le texte retiré : c'est
  « le même texte », elle n'ajoute rien. Le mot du correcteur est compté comme réécrit quand ce
  qui le distingue de l'ancien fait quatre caractères ou plus et n'en est pas proche ;
- un remplacement résolu à la fin de la mesure dans une fenêtre qui n'a ni frappe ni collage ne
  part pas, faute de fenêtre pour le porter.

**Ce qui est gardé en mémoire**, et seulement là : le texte retiré et le texte tapé de
l'attente, 2 000 caractères chacun au plus, lâchés à la résolution ; et le dernier retrait
compté, jusqu'au suivant ou à la fin de la session. Rien n'en est journalisé, stocké ni envoyé
— la fenêtre en file porte un nombre. La comparaison (alignement optimal, limité à la bande où
la distance peut rester sous le seuil) se fait une fois par remplacement : 21 ms au pire, à
2 000 caractères de part et d'autre, sous Node 22 sur un poste de développement.

### Un document clôturé

Au premier `409 document_closed` ([moteur.md](moteur.md#un-document-clôturé)), `markClosed` retire de la file partagée toutes les
fenêtres du document et note la clôture dans `closed` (`localStorage`), que chaque volet relit :
`measuring()` répond non dans le volet de ce document, et `enqueue` n'accepte plus rien pour lui.
Un dépôt refusé ainsi et une lecture qui rend `closed_at` font pareil. Le volet affiche une ligne
permanente (`doc.closed`) et retire le dépôt et le devoir.

### Un autre compte dans le même volet

Le jeton est refusé, quelqu'un d'autre se connecte sans que personne se soit déconnecté : le volet
ne cesse pas un instant d'être connecté, et continuait la session du compte précédent — sa fenêtre
ouverte partait sous le nouveau. `clearAccountState` relève donc `accountEpoch` (`localStorage`)
**avant** d'effacer et avant d'écrire la nouvelle connexion ; le capteur de ce volet, et celui de
chaque autre volet par l'évènement `storage`, jette alors sa fenêtre ouverte, sa session, ses
cumuls et ce qu'il retenait des copies (`followAccount`, `sensor.js`). Jetée et non scellée : le
compte qui l'a produite n'est plus là pour l'envoyer.

Seul un `401` **écrit par le moteur** met le volet en « reconnexion nécessaire » : celui d'un proxy
laisse la file attendre, comme une panne.

### L'envoi

Côté envoi (`agent.js`) : **il n'y a qu'un corps**, reconstruit clé par clé à partir de la
fenêtre en file — l'ordre des clés est celui que le moteur attend, et `localStorage` ne promet
pas de le rendre. Une fenêtre mesurée moteur joignable part seule ; une file remplie hors ligne
part par paquets d'au plus `BATCH_MAX_WINDOWS` fenêtres **de la même session et du même
document**, toutes marquées `offline`, dans l'ordre de leurs numéros. Deux volets remplissent
la même file à tour de rôle : leurs fenêtres partent alors par petits paquets, jamais mélangées.
Un paquet refusé (`400`, `409` pour un numéro déjà tenu avec un autre instant ou une autre
durée, ou `413` pour un corps au-delà de la limite du moteur) repart fenêtre par fenêtre, et
seule celle que le moteur refuse est perdue — une fenêtre seule refusée en `413` le serait à
chaque essai, et bloquait la file. Chaque fenêtre perdue est comptée (`window.rejected.*`, voir
plus bas) : l'étudiant ne le voit pas, l'équipe si. Une réponse qui n'est pas celle du moteur —
un portail captif qui répond `200` en HTML — n'est **pas** une fenêtre reçue : elle se lit comme
une absence de réponse, et la fenêtre attend ; une page HTML ne vaut jamais succès, quel que soit
son `2xx`. De même, un `400` ou un `409` dont le corps n'est pas le JSON du moteur (`notJson`) ne
fait pas perdre la fenêtre, qui reste en file ; un `413` la fait perdre quel que soit son corps. **Aucun refus
ne fait envoyer autre chose** : le complément ne négocie pas, ne se replie pas et ne retire
aucune mesure ; seul un `404` (document supprimé côté moteur) est suivi d'un second essai, vers
un document recréé. `sent` est l'heure du poste à chaque tentative. Une entrée de la file qui
n'est pas une fenêtre de cette forme — laissée par un build antérieur — n'a pas de corps
possible : elle est **écartée** à la lecture de la file, et disparaît du stockage à l'écriture
suivante. Une fenêtre mise en file par un build qui ne mesurait pas `rewrites` part **sans la
clé** : elle n'est pas inventée à l'envoi.

Le build reprend de `browser/` la feuille de style `ui.css`, le code partagé des deux volets
`ui.js`, le dictionnaire `i18n.js` ([langues.md](langues.md)), les règles de lecture des
réponses du moteur `rules.js` (partagées avec le *service worker*), le bloc de *Signaler un
problème* `report.js` (partagé, lui, avec le *service worker*), les polices et les icônes : le
volet Word et la popup sont le même écran, ils n'ont pas deux jeux de textes.

`ui.js` ne contient **que** ce que les deux écrans ont en commun — l'en-tête, les messages, le
sélecteur de devoirs — et **rien qui touche à `chrome.*`** : ce que seule l'extension peut faire
vit dans son `pages.js`, que le volet ne charge pas. Ce volet-ci n'a aucun navigateur à qui
demander une permission, et sa langue vient de Word. Dans l'autre sens, `agent.js` déclare
`DEFAULT_ENGINE_URL` comme chaque agent le déclare chez lui, et `make check` compare les cinq
([developpement.md](developpement.md)).

### Ce que le volet dit de ce que le moteur sait

Quatre choses que le moteur savait déjà et que le volet ne montrait pas
([moteur.md](moteur.md#ce-que-lagent-dit-à-létudiant-de-ce-que-le-moteur-sait)), lues dans des
réponses qu'il recevait déjà. Les phrases et leurs règles sont dans `ui.js`, partagées avec la
popup de l'extension ; ce qui les nourrit est dans `agent.js` (`accountNotices()`, `syncView()`),
relu dans le stockage à chaque appel, parce qu'un autre volet a pu le changer.

- **L'expiration du jeton.** `adoptToken` garde `tokenExpiresAt` à côté de `tokenId`
  (l'`expires_at` de ce jeton-là dans `GET /api/auth/tokens`, ou `''`). À moins de
  `TOKEN_EXPIRY_WARN_DAYS` (14) jours **calendaires**, une ligne permanente le dit sous le
  compte ; se reconnecter l'efface. Un stockage appairé avant n'a pas la clé : le volet relit la
  liste **une fois** par ouverture tant que le moteur n'a pas répondu (`learnTokenExpiry`), sans
  attendre la réponse pour se dessiner.
- **La dispense de mesure.** `measurement_exempt` est relu à chaque `/api/auth/me` que le volet
  fait déjà (`readMe` : appairage, liste des devoirs, reprise d'un document, vérification
  derrière un `404`). Tant qu'il est vrai, `enqueue` refuse la fenêtre — au même endroit que
  celle d'un volet déconnecté —, une ligne permanente le dit, et l'état d'envoi ne dit jamais
  « à jour ». Le capteur n'est pas modifié.
- **La file visible.** « N mesures en attente depuis … » — l'instant de début de la plus
  ancienne, la tête de la file commune — et **Envoyer maintenant**, qui lance le `drain` de la
  boucle d'une minute : même verrou, **même bail**. Si le volet d'un autre document est en train
  d'envoyer, le bouton le laisse faire. Le bail (`LEASE_MS`) dure plus longtemps que le plus
  long appel qu'il couvre (`REQUEST_TIMEOUT_MS`), et il est relu juste après avoir été pris :
  deux volets qui le trouvent libre au même instant ne partent pas tous les deux.
- **Un stockage plein ne casse rien.** `save()` ne lève jamais : un `localStorage` qui refuse
  une écriture (quota de l'origine atteint) rend `false`, et sceller une fenêtre, finir une
  session ou se déconnecter vont au bout. La fenêtre qui n'a pas pu être écrite est perdue —
  l'envoi est tenté quand même, ce qui vide la file et rend de la place.
- **Les vieilles webviews.** Sans `crypto.randomUUID`, les identifiants sont tirés de
  `getRandomValues` (même forme) ; sans `AbortSignal.timeout`, la limite d'un appel est faite
  d'un `AbortController` et d'un minuteur.
- **Se déconnecter avec des mesures en attente demande confirmation**, nombre lu au clic,
  *avant* de sceller la fenêtre ouverte : « Annuler » laisse tout en l'état. La question est
  dessinée dans le volet (Office bloque `confirm()`), deux vrais boutons, focus sur celui qui ne
  perd rien. Ensuite, comme avant : sceller, tenter l'envoi en forçant le bail, révoquer,
  effacer.
- **Ce que le moteur a reçu** : la dernière mesure reçue (la plus tardive des `end` valides de
  `recent_metrics`) et « ce document est archivé » (`archived_at`), lus dans la réponse de
  `GET /api/documents/:id` qui affichait déjà le document.

**Un document refusé ne retient que lui.** Un refus durable du moteur — la création du document
refusée parce qu'un quota est atteint, par exemple — ne dit rien des autres documents, qui
partagent la même file : ses fenêtres passent derrière les leurs, dans leur ordre, et sont
retentées à l'envoi suivant. L'état d'envoi ne dit alors pas « à jour » : il compte les documents
refusés et donne le motif (`sync.documentsRefused`). Un `404` ne fait oublier le document
Certimens que si c'est le moteur qui l'a écrit.

**`Retry-After` : lu, puisque le moteur l'expose.** `retryAfterMs` est le même que dans les
quatre autres agents — et le même fichier que dans l'extension, `rules.js` — (secondes ou date HTTP, borné à [1 s, 15 min], `null` sinon), et un `429` ou
un `503` qui en porte un lisible inscrit `retryAt` dans l'état d'envoi partagé : aucun volet ne
retente avant, sauf **Envoyer maintenant** et une déconnexion ; l'état d'envoi dit l'heure du
prochain essai, et le sondage d'appairage attend ce délai une fois au lieu de son intervalle. Le
volet appelle le moteur **depuis une autre origine**, et une page ne lit d'une réponse que les
en-têtes que le serveur nomme dans `Access-Control-Expose-Headers` : le moteur y nomme
`Retry-After` et `Date` pour l'origine du volet. Un moteur qui ne le ferait pas (un moteur
d'établissement plus ancien) rend `null` à `headers.get` quoi qu'il ait envoyé, et le volet
retombe sur ses délais fixes — la boucle d'une minute pour la file, cinq secondes de plus par
`429` pour le sondage d'un appairage.

**Aucune redirection n'est suivie** (`redirect: 'error'`) : le moteur répond là où il est, et une
redirection emporterait le jeton, un code d'appairage ou un `.docx` vers une adresse que personne
n'a vérifiée.

### L'énoncé du devoir

Le même panneau repliable **« Voir l'énoncé »** que la popup de l'extension, par les mêmes
fonctions (`ui.js` et `rules.js` sont des liens) : présent quand le document répond à un devoir,
relu chaque fois qu'il est déplié (`readStatement`, `agent.js`), la description en texte et
jamais en HTML ([moteur.md](moteur.md#lénoncé-dun-devoir)).

**Les pièces jointes y sont nommées, pas ouvertes.** Le volet est une webview — WebView2,
WKWebView, ou un cadre de Word pour le web — où un téléchargement lancé par la page n'est ni
fiable ni vérifiable sans un vrai Word, et cet agent n'a pas d'hôte de test. Le volet dit donc
qu'elles s'ouvrent depuis le devoir (`statement.attachmentsInApp`) et donne le lien vers sa page
dans l'espace Certimens (`<moteur>/assignments/:id`, construit ici d'une adresse de moteur
acceptée et d'un identifiant vérifié).

### Ce qui dit qu'une session est finie

- **« Révoqué » ne se dit que sur la parole du moteur.** La déconnexion présente le jeton à
  `POST /api/auth/logout`, et seul un `204` vaut révocation. Un moteur plus ancien, qui n'ouvre
  pas cette route aux agents (`403 agent_scope_forbidden`), est servi comme avant : le jeton est
  révoqué par son identifiant, puis l'agent demande au moteur s'il l'accepte encore. Toute autre
  réponse — la page d'un proxy, un `429`, une panne — laisse le jeton peut-être valable, et
  l'étudiant le lit.
- **Un appairage abandonné ne connecte personne.** Fermé ou annulé pendant que le moteur remet
  le jeton, il n'est pas adopté, et le jeton reçu est révoqué : personne d'autre ne le détient.
- **Une réponse arrivée trop tard n'écrit rien.** Un document créé ou repris, un état d'envoi : le
  jeton qui a posé la question est comparé à celui de la session en cours avant d'écrire.
- **Un compte se reconnaît à son identifiant** (`user_id` de l'appairage, `id` de
  `GET /api/auth/me`), et à son adresse e-mail seulement quand l'un des deux manque. Si rien ne
  permet de trancher, c'est un autre compte : la file et les liens du précédent sont effacés.

Tout ce qui s'écrit là dans le stockage commun — `exempt`, `tokenExpiresAt`, `retryAt` — est
relu puis écrit sans rien attendre entre les deux, seulement si le jeton est toujours celui de
la question, et deux volets qui lisent la même réponse écrivent la même valeur. Aucun fichier
n'a été ajouté au volet : la liste `FILES` du rattrapage de cache ne change pas.

## Hébergement

Le complément est une page web servie par **GitHub Pages**
(`https://certimens.fr/plugins/word/`, variable `WORD_BASE_URL` du build). Le moteur
autorise cette origine en CORS sur `/api` et sur les deux portes de son receveur Faro
(`/faro/agents` et `/faro/agents/anonymous`, où partent les compteurs du complément, avec les
en-têtes `Authorization` et `Content-Type`), et lui expose `Date` et `Retry-After` — voir
[moteur.md](moteur.md).

**L'origine est celle du site vitrine.** `certimens.fr` sert aussi le site vitrine et tout site
Pages d'un autre dépôt du compte, et `localStorage` est indexé par origine : le jeton du volet
est lisible par chacune de ces pages. C'est un choix assumé — un sous-domaine propre au volet
n'a pas été retenu —, avec sa règle : un script ajouté à l'un de ces sites tourne à côté du
jeton, et se relit comme tel. L'ancienne adresse, `certimens.github.io/plugins/word/`, redirige
vers celle-ci.

### Ce qui est installé, et ce qui est servi

C'est la particularité de cet agent, et elle va dans les deux sens :

- **Le manifest est installé chez l'étudiant.** Il fige cinq adresses — `taskpane.html` et les
  quatre icônes — et plus rien de ce qu'on y change n'atteint quelqu'un de déjà installé. Un
  nouveau manifest veut dire revue AppSource, ou déploiement par l'admin du tenant.
- **Le code, lui, est relu à chaque ouverture du volet.** Un déploiement part donc chez tout le
  monde immédiatement, sans revue — c'est l'intérêt du montage, et c'est aussi le risque : un
  mauvais déploiement casse tous les étudiants d'un coup, et le seul recours est d'en refaire
  un.

**Ne jamais déplacer `taskpane.html` ni `icons/`** : ce sont les seules adresses que le
manifest connaît, et un étudiant installé ne les reverra jamais changer.

### Le volet se rattrape tout seul

Toutes les adresses sont stables, et le cache est traité **à l'exécution** plutôt que dans les
URL. Le site publie un `version.txt`, et un script **inline** en tête du volet le compare à la
version gravée dans la page à la construction.

Le problème qu'il règle : le volet charge sept fichiers, chacun avec sa propre durée de vie de
dix minutes sur Pages — et Word garde un cache à lui, plus tenace encore. Après un déploiement,
ils peuvent être repris à des moments différents, et un `taskpane.js` neuf tourne alors sur
l'`ui.js` précédent. Le symptôme typique : une fonction qui n'existe pas, et un volet
inutilisable jusqu'à ce que l'autre cache expire.

Deux déclencheurs, une seule action :

| Déclencheur | Ce qu'il attrape |
| --- | --- |
| `version.txt` diffère de la version de la page | la page elle-même est périmée |
| une erreur est levée pendant le chargement | les fichiers sont dépareillés |

L'action reprend les sept fichiers par-dessus les caches (`fetch(…, { cache: 'reload' })`, qui
réécrit la copie fraîche dans le cache HTTP) puis recharge.

**Le garde-fou compte plus que la fonction.** Une boucle de rechargement toucherait tous les
étudiants d'un coup et serait bien pire que le bug qu'elle poursuit : le rattrapage ne s'exécute
donc **qu'une fois par session** (`sessionStorage`), ne réessaie jamais, et ne fait rien du tout
si `sessionStorage` est indisponible. L'erreur n'est écoutée que pendant les quinze premières
secondes — passé le démarrage, on ne touche plus à rien.

Il contrôle au chargement et **ne scrute jamais** : le volet peut rester ouvert des heures, et
recharger pendant que l'étudiant écrit coûterait la fenêtre de mesure en cours.

Le script est inline à dessein : c'est le seul code qui arrive avec la page, donc le seul qui
tourne encore quand les fichiers chargés en dessous sont cassés. GitHub Pages ne permet pas à un
dépôt de régler `Cache-Control` — tout est servi en `max-age=600` — et ce rattrapage est ce qui
remplace l'en-tête qu'on ne peut pas poser.

> Sur Word pour le web, ne pas l'utiliser en même temps que l'extension navigateur : la
> rédaction serait comptée deux fois (le volet le rappelle).

## « Certimens a été mis à jour »

Après une mise à jour, le volet dit une fois quelle version tourne, avec un lien vers les
notes de release. La règle est la même dans les cinq agents et elle est écrite une
fois : [extension-navigateur.md](extension-navigateur.md#certimens-a-été-mis-à-jour).

Le volet ne lit pas sa version d'un manifest : elle est gravée dans la page par le build
(`<body data-build>`), la même valeur que celle que compare la reprise de cache. Un volet
servi sans elle ne dit rien plutôt que d'annoncer une version qu'il ignore.

## Ce que le complément dit de lui-même

Le contrat — vocabulaire, plafonds, cadence, remise à zéro — est dans
[moteur.md](moteur.md#ce-que-lagent-dit-de-lui-même) ; ce qui suit est ce que le complément en
fait, et qui ne s'y lit pas. Tout vit dans `agent.js`, section `SELF-TELEMETRY`.

- **Où c'est compté.** Les compteurs sont dans le `localStorage` du volet (`telemetry`,
  `telemetryAt`, `telemetryVersion`), partagé par tous les documents ouverts. Ils ne sont pas de
  l'état de compte : la déconnexion les garde. Les appels au moteur passent par `request()` (pas
  de réponse → `network.failure`, et `network.timeout` en plus quand c'est le délai de l'appel
  qui a expiré) puis `readResponse()` (5xx → `error.engine`, 401 → `error.auth`, 429 →
  `error.rate_limited`, tout autre 4xx → `error.rejected` ; un corps qui n'est pas du JSON →
  `error.not_json`, **au lieu** de ce que le statut aurait compté). Les réponses que le
  complément lit comme ordinaires ne sont pas comptées : l'attente d'un appairage
  (`device_authorization_pending`, `device_slow_down`, un `429` sur l'interrogation), et un
  `403`/`404` sur un document repris ou consulté (`resumeEngineDocument`, `docInfo`) — « pas à ce
  compte » ou « supprimé », la réponse attendue. Un refus que le complément construit lui-même sans
  appeler le moteur (adresse refusée, pas de jeton) ne se compte nulle part. `queue.dropped` se
  compte à la mise en file, quand `MAX_QUEUE` pousse dehors les plus anciennes ;
  `window.rejected.*` dans `drain()`, une fois par fenêtre abandonnée, par la table fermée
  `WINDOW_REFUSALS` (`windowRefusalEvent()`) : un code inconnu tombe dans `invalid`, jamais un nom
  formé du code.
- **Ce que le complément ne sait pas dire.** Un `fetch` de navigateur rejette du même
  `TypeError` hors ligne, sur un nom qui ne se résout pas, un certificat refusé ou une connexion
  refusée : `network.dns`, `network.tls` et `network.refused` sont déclarés et jamais comptés.
  **`sensor.unavailable`** se compte quand Word refuse
  d'enregistrer un des gestionnaires du capteur (changement de sélection, paragraphes) : le volet
  dit alors que la mesure est indisponible (`startSensor()`), une fois par volet.
- **Les relevés** (`sampleReadings()`) : au moment où un envoi des compteurs est dû (quart
  d'heure écoulé, appairé ou non), **avant** de se demander s'il y a quelque chose à dire, le
  complément lit la file commune — `queue.backlog_10` (10 à 99 fenêtres) ou `queue.backlog_100`
  (100 et plus), `queue.stale_1h` (la plus ancienne scellée depuis 1 h à 24 h) ou
  `queue.stale_1d` (24 h et plus) — et l'horloge. La plus ancienne l'est par son instant `at`,
  pas par sa place : les fenêtres retenues sont rangées derrière les autres. Au plus un mot de
  chaque famille par envoi ; un envoi qui échoue relève de nouveau au suivant, et ce relevé
  **remplace** celui qu'il a laissé dans les compteurs (`TELEMETRY_SAMPLED`, remis à 1) au lieu
  de s'y ajouter. Sans appairage la file est vide par construction, et ne dit rien.
- **L'horloge** (`clock.*`) : chaque réponse du moteur passée par `request()` — appairage
  compris — note son en-tête `Date` (`noteEngineClock()`), que le moteur expose à l'origine du
  volet ; le relevé prend l'écart de la **dernière** (heure du poste moins celle du moteur) et
  l'oublie, pour qu'une réponse ne soit relevée qu'une fois. L'écart vit **dans la mémoire du
  volet**, jamais dans le `localStorage` commun : chaque volet relève les réponses qu'il a
  reçues. Un moteur qui n'exposerait pas `Date` ne donne aucun relevé, pas un zéro. Le complément
  ne faisait aucun `clock.*` tant que le moteur n'exposait pas l'en-tête.
- **Plusieurs instances, un seul stockage.** Compter est une lecture et une écriture
  synchrones : deux instances ne perdent un incrément qu'en comptant au même instant depuis deux
  processus, un compteur faux d'une unité, qui ne vaut pas un bail. L'envoi, lui, ne doit pas
  partir deux fois : il est réservé (`telemetryAt`) avant de partir, et les autres instances le
  voient.
- **`started` à chaque ouverture du volet** — chaque document a son instance, et chacune est un
  démarrage. **`installed` ou `updated` contre le build enregistré** (`telemetryVersion`), Word
  n'annonçant ni l'un ni l'autre : le complément est une page, et son build est celui que la page
  a reçu. Un stockage sans build enregistré est une installation, **sauf si le complément y a
  déjà laissé une trace** (`seenVersion`, `config`, `queue`, `engineIds`) : le jour où ceci est
  livré, tous les étudiants déjà équipés n'ont aucun build enregistré et doivent compter comme
  mis à jour. D'où l'ordre dans `taskpane.js` : `noteLaunch()` avant `updatedVersion()`, qui
  écrit `seenVersion` dès la première ouverture. Un volet construit depuis un dépôt (gabarit non
  remplacé) enregistre un build vide.
- **`error.runtime` ne compte que notre code.** Le volet est notre page, mais Office.js y tourne
  aussi, chargé depuis le CDN de Microsoft, et ses erreurs sont celles de l'hôte.
  `watchErrors()`, posé avant tout le reste de `taskpane.js`, compte une `error` dont le script
  est servi par **l'origine du volet** (le script *inline* de reprise de cache compris), et une
  promesse rejetée sans gestionnaire dont la pile **passe par l'un de nos scripts**. Une erreur
  d'Office.js nomme l'origine de Microsoft ; celle d'un script d'une autre origine arrive sans
  aucun détail (« Script error. ») ; un rejet qui n'est pas une erreur n'a pas de pile : aucune
  n'est comptée. On compte donc un peu moins que tout plutôt qu'un peu de ce qui n'est pas à nous.
- **Et où notre code a cassé.** Une erreur comptée est aussi gardée comme *erreur localisée*
  (`countRuntimeError`, clé `telemetryFaults` du `localStorage`) : son type et les lignes de sa
  pile qui sont **nos fichiers**, de la plus interne à la plus externe, en
  `fonction@fichier.js:ligne:colonne` (`faultOf`). Un fichier n'est retenu que s'il est servi
  **directement dans le dossier du volet** (`new URL('.', location.href)`), et n'en garde que le
  nom nu : ni l'adresse, ni les lignes d'Office.js, ni celles d'un script *inline* de
  `taskpane.html`. Dans la pile de V8 (Word sous Windows, Word en ligne dans Edge ou Chrome),
  seules les lignes `at` sont lues — celles d'avant sont le message, qui ne part **jamais** ;
  Word pour Mac (Safari) écrit `fonction@url:ligne:colonne`, lu tel quel. Dix erreurs distinctes
  au plus, chacune avec son compte ; une onzième est comptée sans être localisée. Elles partent
  avec les compteurs et s'effacent avec eux.
- **Les compteurs partent sur la boucle d'une minute** de `startAgent()`, bornés à
  `TELEMETRY_FLUSH_MS`, vers le receveur Faro du moteur (`TELEMETRY_PATH`, `/faro/agents`), au
  format Faro écrit à la main (`telemetryBody`) : pas de SDK, pas de dépendance. L'appel est
  *cross-origin* comme les autres et porte **le jeton de l'agent** (`Authorization: Bearer`, celui
  que le volet détient au moment d'envoyer) et `Content-Type` — ni `X-Certimens-Agent`, ni cookie
  (`credentials: 'omit'`) : le moteur autorise l'origine du volet sur ce chemin avec ces deux
  en-têtes seulement. Le moteur vérifie le jeton puis le retire avant d'écrire le rapport : ce qui
  est gardé ne désigne pas le compte. **Sans jeton** (`hasAuth`), le même corps part à la porte
  anonyme (`TELEMETRY_ANONYMOUS_PATH`, `/faro/agents/anonymous`) de l'adresse configurée — celle
  par défaut, sauf si l'étudiant l'a changée —, avec `Content-Type` seul : c'est ce qui fait
  entendre une installation qui ne s'appaire jamais, ou qui échoue avant. Rien d'identifiant n'y
  est ajouté, ni identifiant d'installation, ni compte. Une adresse que `engineBase` refuse ne
  reçoit rien, et les compteurs attendent. Un `401` sur l'envoi appairé garde les compteurs pour
  la fois suivante et ne fait rien d'autre — ni `error.auth`, ni déconnexion, ni état
  « reconnexion nécessaire » : c'est le prochain appel à l'API qui le découvrira. L'envoi a le même délai que
  les autres appels (`REQUEST_TIMEOUT_MS`) — il n'en avait aucun, et un portail captif le tenait
  des minutes sur la boucle de chaque volet ; son échec, délai compris, ne se compte pas.
- **Les erreurs gardées changent de forme à l'envoi, pas sur le poste.** Le stockage garde
  `fonction@fichier.js:ligne:colonne` ; `faroFrame()` en fait au moment d'envoyer un objet
  `{function, filename, lineno, colno}`, `function` omis sans nom. Une frame d'une autre forme
  (écrite par un build plus ancien, par exemple) est laissée de côté plutôt qu'envoyée telle
  quelle.
- **L'hôte vient d'`Office.context.diagnostics`** (`telemetryContext()`), chaque accès gardé : un
  Word trop ancien pour le dire, ou un test, ne donne que `host`. `host` vaut `Word`, ou
  `Word Online` quand la plateforme est `OfficeOnline` ; `host_version` est le build d'Office ;
  `os` se déduit de la plateforme — `PC` et `Universal` → `windows`, `Mac` → `macos`, `iOS` →
  `ios`, `Android` → `android` — et manque sur le web, où Office ne dit pas quel système est
  derrière le navigateur. Chaque valeur est réduite à `[A-Za-z0-9 ._()+-]`, 64 caractères au plus.
- **Oubliés sur un 2xx, un 400 ou un 413** ; gardés sur tout le reste — 401, 429, 5xx, le 404
  d'un moteur sans receveur, et l'absence de réponse.

## Signaler un problème

Le bas du volet porte un lien discret **« Signaler un problème »**. Il ouvre le formulaire d'aide
de l'espace Certimens en mode « problème », prérempli d'un bloc qui décrit le complément ; le
contrat est dans [moteur.md](moteur.md#signaler-un-problème), et la façon dont le bloc est fait
— `report.js`, partagé avec le *service worker* de l'extension par un lien symbolique — dans
[extension-navigateur.md](extension-navigateur.md#signaler-un-problème).

- **Les valeurs viennent d'`agent.js`** (`reportValues()`), qui tient déjà la configuration,
  l'état, la file et les compteurs. **`host`** est ce qu'Office dit de lui-même
  (`Office.context.diagnostics` : hôte, plateforme, build — `Word PC 16.0.18129.20158`) ;
  **`os`** se déduit de la seule plateforme qui le désigne (`PC` → `Windows`, `Mac` → `macOS`,
  `iOS`, `Android`) et reste `unknown` sur Word pour le web, où Office ne dit pas quel système
  est derrière le navigateur. Ni le nom ni l'adresse du document n'y entrent.
- **Le lien s'ouvre dans le navigateur de l'étudiant**, pas dans le volet. Sur Word pour Windows
  et Mac, un `window.open` reste dans la *webview* d'Office — une fenêtre sans barre d'adresse,
  sans gestionnaire de mots de passe, sans la session de son espace Certimens.
  `Office.context.ui.openBrowserWindow` (ensemble `OpenBrowserWindowApi 1.1`) confie l'adresse au
  navigateur du système ; la table des ensembles de Microsoft le donne pour Word sur Windows
  (version 1810 et suivantes, Office 2021 en licence en volume), Mac et iPad, et **pas pour Word
  sur le web**. Le volet teste donc l'ensemble (`isSetSupported`) et retombe sur
  `window.open(url, '_blank', 'noopener')`, qui sur le web est déjà un onglet du navigateur où
  l'étudiant se trouve.

## La page d'accueil de `/plugins/word/`

C'est la **page de documentation** du complément qui est servie là, pas `src/index.html` : le
site de doc a une page à l'adresse de chaque agent, et l'assemblage la pose par-dessus les
fichiers du complément ([publication.md](publication.md#le-site-github-pages)). Seul `index.html`
est concerné — `taskpane.html`, `manifest.xml` et les icônes, c'est-à-dire tout ce qu'un manifest
installé pointe, sont intacts.

`src/index.html` reste livré et reste utile : c'est ce que `make serve` affiche à la racine du
site local, où aucune doc n'est servie.

## Tester en local

```bash
make -C word build && make -C word serve   # HTTPS sur localhost:3000, certificat de dev au 1er lancement
```

Puis charger `word/dist/word-localhost.xml` :

- Word sur le web : *Accueil › Compléments › Plus de compléments › Mes compléments › Charger mon
  complément* ;
- Windows / Mac : `npx office-addin-debugging start word/dist/word-localhost.xml desktop`.

Le bouton **Certimens** apparaît dans l'onglet *Accueil*. Pour un moteur local, ouvrir les
**paramètres avancés** de la fenêtre de connexion et y saisir `http://localhost:8080`.

## Publier le site sans faire de release

Le complément est une page web : il suffit de republier GitHub Pages. Le workflow
`.github/workflows/pages.yml` le fait à la demande, **depuis `main` seulement** — le correctif
est donc fusionné d'abord — et **il faut le demander**, avec `word=branch` :

```bash
gh workflow run pages.yml --ref main -f word=branch   # ou Actions › Site (GitHub Pages) › Run workflow
```

Sans ce drapeau, le run publie la documentation et le flux LibreOffice et **laisse le complément
tel qu'il est publié**, reconstruit à son dernier tag. C'est ce qui permet de republier le site
pour une autre raison — une page de doc corrigée — sans mettre devant tous les étudiants un code
Word que personne n'a tagué ([publication.md](publication.md#le-site-github-pages)).

Avec le drapeau, il construit `main`, valide le manifest et déploie `word/dist/word/` sur
`https://certimens.fr/plugins/word/` — les mêmes adresses que la release, donc **rien à
recharger côté Word** : fermer et rouvrir le volet suffit. Deux réserves :

- lancé depuis une autre branche, le run s'arrête à sa première étape. Si GitHub répond *branch
  is not allowed to deploy to github-pages*, c'est la règle de l'environnement, **qui ne doit pas
  être élargie** : ce site est le code que Word charge chez tous les étudiants
  ([publication.md](publication.md#le-site-et-les-tags--deux-protections-de-plus)) ;
- c'est le site de **production** qui est remplacé : les étudiants déjà équipés reçoivent ce
  build. La prochaine release le réécrasera avec celui du tag. Pour un essai qui n'engage
  personne, `make -C word serve` et `word/dist/word-localhost.xml` restent la bonne piste.

## Vérifier ce qui est en ligne

L'adresse du site sert `index.html`, et chaque fichier se teste directement, sans Word :

```bash
for f in manifest.xml taskpane.html taskpane.js agent.js sensor.js ui.css ui.js i18n.js; do
  curl -s -o /dev/null -w "%{http_code} $f\n" "https://certimens.fr/plugins/word/$f"
done
curl -s https://certimens.fr/plugins/word/src/manifest.xml | grep -E '<Version>|SourceLocation'
```

Huit `200` et la version attendue dans le manifest : le site est bon. Un `404` **sur tous** les
fichiers veut dire que Pages n'est pas activé (*Settings › Pages › Source : GitHub Actions*) ou
qu'aucun déploiement n'a eu lieu ; un `404` sur un seul fichier vient du build.

Si le volet montre encore l'ancien code, **rouvrir le volet suffit en principe** : au
chargement, il compare sa version à `version.txt` et se rattrape tout seul (voir
[Le volet se rattrape tout seul](#le-volet-se-rattrape-tout-seul)). Il ne le fait qu'une fois
par session, donc si l'ancien code persiste après réouverture, c'est que le rattrapage a déjà
joué sans succès : vider alors le cache de Word à la main (*Insérer › Compléments › Mes
compléments* pour recharger, ou `%LOCALAPPDATA%\Microsoft\Office\16.0\Wef` sous Windows,
`~/Library/Containers/com.microsoft.Word/Data/Library/Caches` sous macOS).

## L'identifiant du document

L'identifiant voyage **dans le fichier**, donc ce qu'il contient a été écrit par qui a produit ou
détenu ce fichier — personne la plupart du temps, un tiers parfois. Deux contrôles le séparent du
document Certimens qu'il désigne :

- **la forme** : une valeur que l'agent n'aurait pas pu frapper lui-même n'est pas adoptée, elle
  est remplacée. Cela écarte aussi bien une chaîne fabriquée qu'une propriété vide, fausse ou
  d'un autre type, qui donnait une identité inutilisable et jamais réparable — toutes les
  fenêtres de ce document étaient alors jetées en silence, pour la vie du fichier ;
- **le lien** : une entrée créée pour un fichier n'accueille pas un autre fichier. Une simple
  copie du document de l'étudiant porte la même identité, sans attaquant nulle part : un double
  gardé à côté de l'original, une version enregistrée sous un autre nom, un brouillon qu'un
  correcteur a renvoyé. Sans ce contrôle, les frappes du second fichier étaient fusionnées dans
  le dossier du premier, le dossier était renommé d'après le dernier fichier touché, et le dépôt
  y remplaçait le contenu par le mauvais fichier. Le second fichier reçoit une identité neuve, et
  l'étudiant retrouve l'invite de liaison que ce chemin sautait.

Le moteur ne peut pas voir la collision — la création ne porte qu'un nom, l'identité locale ne
traverse jamais le réseau — donc le refus vit dans l'agent, **avant** l'adoption. L'emplacement
du fichier est enregistré à côté du document Certimens.

### Renommé, déplacé, ou copié ?

Un fichier renommé ou déplacé présente lui aussi son identité depuis un emplacement auquel elle
n'est pas liée — `mémoire.docx` devenu `mémoire_v2.docx`, ou passé d'un dossier SharePoint à un
autre. Rien ne le distingue d'une copie, et c'est une limite de Word : un complément ne peut pas
demander si l'ancien emplacement existe encore. L'extension LibreOffice pose la question au
système de fichiers ; le complément, lui, **la pose à l'étudiant**, une fois.

La question ne se pose que dans ce cas-là : un fichier dont l'identité est déjà liée, sur ce
poste et pour ce compte, à un **autre** emplacement — ou qui n'a pas encore d'emplacement, comme
un document neuf créé depuis un modèle déjà suivi. Le volet se montre de lui-même — un document
lié rouvre le complément sans son volet, et c'est le seul moment où l'étudiant est nécessaire —
et demande s'il s'agit du même fichier, renommé ou déplacé, ou d'une copie.

- **Le même fichier** : le lien suit le fichier vers son nouvel emplacement, l'identité d'origine
  est gardée (aucune nouvelle n'est frappée, celle d'origine est réécrite dans le fichier), la
  reprise redevient possible, et les mesures continuent dans le dossier existant. Son nom suit
  par la synchronisation ordinaire des titres : le dossier « mémoire » devient « mémoire_v2 ».
- **Une copie**, et aussi **pas de réponse** (document fermé sans répondre, compte déconnecté) :
  exactement ce qui précède — une identité neuve, un dossier à elle, l'invite de liaison.

La réponse est retenue **par identité et par emplacement** : le même fichier n'est pas
redemandé à chaque ouverture, même resté sans enregistrement et portant encore l'identité
d'origine.

**La mesure n'attend pas la réponse, l'envoi si.** En attendant, le fichier est mesuré comme la
copie qu'il est peut-être : sous une identité provisoire, dont les fenêtres entrent dans la file
comme les autres mais sont **retenues** — aucune ne part, aucun dossier n'est créé pour elle.
Une fenêtre envoyée avant la réponse aurait dû aller quelque part : dans un dossier neuf, que
« le même fichier » aurait alors scindé, ou dans celui d'origine, que « une copie » aurait
pollué. À la réponse :

- « le même fichier » **ramène** les fenêtres retenues sous l'identité d'origine, dans la file
  même, et le volet comme le capteur passent à cette identité dans le même pas, sous le verrou
  de la file : une fenêtre est scellée avant (et ramenée) ou après (sous la bonne identité),
  jamais entre les deux. La session du capteur continue — toutes ses fenêtres finissent sous la
  même identité, elle reste un seul tronçon de mesure d'un seul document ;
- « une copie » les **libère**, et la première ouvre le dossier de la copie.

La file est commune à tous les documents ouverts : les fenêtres retenues passent derrière les
autres plutôt que de les bloquer. La retenue est renouvelée par le volet qui pose la question à
chaque vidage, et s'éteint au bout de dix minutes sans lui — un volet disparu sans un mot ne
retient rien pour toujours : ses fenêtres partent comme celles d'une copie. Une déconnexion
envoie tout, retenu compris, pour la même raison.

**Ce qu'on rattache, on le voit.** L'identité voyage dans le fichier, et un fichier préparé par
un tiers peut porter celle de l'étudiant. Trois choses empêchent qu'une réponse « le même
fichier » fusionne deux travaux plus facilement qu'avant :

- la question **nomme** le dossier qu'elle rejoindrait, sous le nom que le moteur lui donne
  (`GET /api/documents/:id`), et le fichier sous lequel l'identité a été vue la dernière fois.
  Moteur injoignable, elle est posée sans le nom du dossier ; mais « le même fichier » ne
  s'accepte qu'une fois le moteur interrogé ;
- le **moteur** reste l'autorisation : `403` ou `404` sur ce dossier, et il n'y a rien à
  rejoindre — la question n'est pas posée, ou la réponse est refusée et le fichier garde son
  propre dossier ;
- la question ne porte que sur une identité **déjà liée sur ce poste, pour ce compte** : la
  réponse ne peut atteindre qu'un dossier de l'étudiant, et jamais plus facilement qu'un fichier
  resté à sa place ne le fait déjà.

## Reprendre un document d'un éditeur à l'autre

Un mémoire commencé dans Word et poursuivi dans Writer est **un seul travail**, et doit rester un
seul dossier côté moteur. Ce qui le permet tient dans deux propriétés personnalisées, écrites
dans le fichier lui-même — `.odt` comme `.docx` — et lues sous le même nom par les deux agents :

| Propriété | Ce qu'elle porte |
| --- | --- |
| `CertimensDocumentId` | l'identité locale du document, qui ne traverse jamais le réseau |
| `CertimensEngineDocument` | le document Certimens que ce fichier alimente |

La seconde est écrite une fois le document Certimens créé, jamais avant : un identifiant inscrit
pour un document qui n'existe pas enverrait l'éditeur suivant chercher le vide. À l'ouverture
d'un fichier qui la porte, l'agent **reprend** ce document au lieu d'en ouvrir un second — en
silence, sans rien demander à l'étudiant, parce que c'est le comportement qu'il attend et que la
question se poserait à chaque ouverture.

C'est la seule valeur que ces agents lisent **dans un fichier**, donc la seule dont personne
n'a vérifié la forme avant eux. Cinq refus la séparent du document qu'elle désigne :

- **la forme**, vérifiée à l'entrée et non à l'usage (`^[A-Za-z0-9_-]{1,64}$`, le même motif dans
  les trois agents qui en lisent un, comparé par `make check`) : une barre oblique ou un `..`
  dedans n'est plus un identifiant, c'est une autre route, appelée avec un jeton valable 180
  jours ;
- **le propriétaire** : le moteur répond `404` ou `403` pour un document que ce compte ne peut
  pas lire (`400` pour un identifiant qui n'est pas des siens). Un document **public** se lit
  sans être à soi : son `user_id` est comparé à l'`id` du compte. Le fichier qu'un camarade
  envoie est donc un fichier comme un autre, qui reçoit son propre dossier ;
- **le rôle** : seul un `student` reprend. Un enseignant a le droit de lire la copie qu'on lui a
  rendue, donc le moteur répondrait `200` — et ses propres frappes iraient grossir le dossier de
  son étudiant ;
- **le double** : c'est le refus qui vit ici et nulle part ailleurs. Si l'identité du fichier est
  déjà liée à un autre fichier sur ce poste, celui-ci est une copie — le moteur ne peut pas les
  distinguer, les deux sont de cet étudiant — et rien de ce qu'elle nomme n'est repris, tant que
  l'étudiant n'a pas répondu qu'il s'agit du même fichier, déplacé (voir
  [Renommé, déplacé, ou copié ?](#renommé-déplacé-ou-copié-)). La copie qui reçoit une identité
  neuve perd aussi `CertimensEngineDocument`, qui nommait le dossier de l'original ;
- **le dossier d'un autre fichier** : un document Certimens déjà lié ici à une autre identité
  n'est pas repris, quelle que soit celle que le fichier présente. Une copie dont l'identité a
  été changée, ou un fichier préparé avec l'identifiant lu dans un autre, écrirait sinon dans le
  même dossier que l'original. Seule exception : l'autre identité a été vue pour la dernière fois
  à cet emplacement même, c'est donc ce fichier.

Un fichier ouvert sur une autre machine, lui, est indiscernable d'une reprise légitime : c'est
exactement le signal qu'on a choisi de croire.

La reprise est un appel réseau, donc elle ne retarde rien : la mesure démarre tout de suite, les
fenêtres s'empilent dans la file sous l'identité locale, et le document Certimens n'est résolu
qu'à l'envoi. Une fenêtre mesurée pendant que la reprise est en vol rejoint le document repris
plutôt que d'en ouvrir un second à côté.

Deux choses propres au complément :

- l'identité **a changé de contenant**. Elle vivait dans les réglages Office du document, qui
  voyagent bien dans le `.docx` mais dans une partie que personne d'autre ne lit : Writer ne
  voyait rien. Elle est désormais une propriété personnalisée, c'est-à-dire exactement ce que
  LibreOffice écrit de son côté. **Les liens existants ne sont pas repris** : un document déjà
  suivi dans Word reçoit une identité neuve, et son dossier précédent reste tel quel ;
- les propriétés personnalisées sont **WordApi 1.3**. Aucun hôte capable d'exécuter ce
  complément n'est en dessous — le *runtime* partagé exclut déjà les autres — mais la détection
  est faite plutôt que supposée : à défaut, l'identité retombe sur les réglages Office, la mesure
  continue, et ce document-là ne voyage pas.
