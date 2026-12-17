# Extension LibreOffice

Une extension **Writer** en Python (UNO) dans `libreoffice/`, paquet `libreoffice/dist/libreoffice.oxt`
(LibreOffice 7.0+ ; sous Linux, le paquet `libreoffice-script-provider-python` de la
distribution est nécessaire).

Contrairement au complément Word, LibreOffice laisse une extension écouter le clavier et la
souris d'un document : **mêmes mesures et mêmes définitions que l'extension navigateur**, flight
times, durées d'appui et sorties du document compris. Seule exception, son gestionnaire de clic ne donne pas de
coordonnées, donc une sélection tracée à la souris n'y est pas détectable
([mesures.md](mesures.md)).

## Les fichiers

- `certimens.py` : le composant UNO `fr.certimens.Agent`, démarré au lancement de LibreOffice
  (`Jobs.xcu`) et appelé par le menu **Certimens** de Writer (`Addons.xcu`).
- `pythonpath/certimens_agent/` :
  - `measure.py` : les fenêtres de mesure (la logique de `content.js`), sans LibreOffice ;
  - `sensor.py` : touches et clics du document (`XUserInputInterception`), collages de toute
    origine (commandes `.uno:Paste*` interceptées), copies (`.uno:Copy`, `.uno:Cut`), dont
    l'empreinte sert à reconnaître un texte revenu d'un correcteur ([mesures.md](mesures.md)),
    annulations (`.uno:Undo`, `.uno:Redo`),
    sortie de LibreOffice, enregistrement ; la fenêtre ouverte est scellée après deux secondes
    sans geste par **un seul fil par document** (`IdleTimer`), qu'une touche ne fait que
    repousser — et non un fil créé puis jeté à chaque touche ; une barre d'information propose d'associer un
    document encore inconnu ;
  - `engine.py` : moteur et file hors-ligne (`certimens.json` du profil LibreOffice, lisible par
    l'utilisateur seul), envoyée depuis un fil dédié, et les compteurs que l'agent tient sur
    lui-même ([plus bas](#ce-que-lagent-dit-de-lui-même)) ; pas de CORS, les appels partent de
    LibreOffice ;
  - `statement.py` : l'énoncé du devoir auquel un document répond — la description convertie
    en texte, la page affichée, le nom sous lequel une pièce jointe est écrite —, sans UNO ni
    réseau ([plus bas](#lire-lénoncé-du-devoir)) ;
  - `agent.py` : un agent par session, attaché à chaque document Writer ;
  - `dialogs.py` : les fenêtres du menu **Certimens** (l'équivalent de la popup de l'extension),
    construites contrôle par contrôle faute de HTML : appairage (un code court à recopier dans
    son espace Certimens — **aucun mot de passe n'est demandé**, voir
    [moteur.md](moteur.md#adresse-et-authentification) ; le code s'affiche dans un champ en
    lecture seule qui reçoit le focus, voir
    [developpement.md](developpement.md#accessibilité)), puis document Certimens du
    document, devoir et envoi du .docx — ces trois derniers **désactivés** quand l'échéance du
    devoir est passée ([moteur.md](moteur.md)) : une fenêtre UNO place ses contrôles en absolu,
    donc ce qu'elle masque laisse son trou, et sa liste n'a pas de ligne désactivée — un devoir
    échu (`error.deadlinePassed`) ou fermé à l'étudiant (`mine_can_hand_in` à `false`,
    `error.notEnrolled`) y est donc refusé au clic, avec la phrase qui dit pourquoi
    (`assignment_refusal`). Chaque ligne de la liste dit sa porte, dans l'ordre des quatre autres
    agents (`assignment_label`) : échéance passée, puis devoir fermé, puis examen chronométré
    (`exam_minutes`), qui reste choisissable et dit où il s'écrit d'après la liste de
    l'enseignant (`exam.agents`, lue par `exam_tools`, `statement.py`) — `assignment.examHere`
    quand elle nomme `libreoffice`, `assignment.exam` sinon ; l'énoncé le redit en une phrase
    ([moteur.md](moteur.md#où-une-épreuve-sécrit--la-liste-de-lenseignant)) ; les dates passent par
    `read_instant`, comme tout instant venu du moteur. UNO n'a pas non plus de `<details>` : l'adresse du moteur est
    révélée par une case **Paramètres avancés**, cochée d'avance quand l'adresse enregistrée
    n'est pas celle par défaut. Elle suit la règle commune (`engine_url_allowed`), et un hôte
    écrit avec un `%` est refusé : `urllib` le décode avant de se connecter, si bien que
    `http://evil%2Ecom` passait pour un nom sans point — un hôte local — et partait en clair
    vers `evil.com`. Les appels au moteur partent d'un fil dédié — sinon LibreOffice
    resterait figé le temps de la réponse. Les deux fenêtres finissent par *Signaler un
    problème* ([plus bas](#signaler-un-problème)) ; celle du document dit aussi l'état du compte
    et de la file ([plus bas](#ce-que-la-fenêtre-dit-du-compte-et-de-la-file)) ;
  - `i18n.py` : les deux dictionnaires d'interface ([langues.md](langues.md)) ;
  - `log.py` : `warn()`, ce que l'agent dit quand il rattrape une erreur. LibreOffice ne donne
    pas de console à une extension : le message part par `logging`, vers le terminal d'où
    LibreOffice a été lancé, et jamais avec ce que l'étudiant a écrit.
- `tests/` : `make -C libreoffice test`, sans LibreOffice. `test_sensor.py` tient, contre des
  doublures d'`uno`, les règles que `sensor.py` ajoute au câblage — quels relâchements sont
  chronométrés, quand une session recommence, quelle lecture du texte une fenêtre porte, à quel
  évènement un déplacement est réglé, sur quel fil une copie est hachée, ce que suit un
  *Enregistrer sous*. `test_dialogs.py` fait de même pour ce que `dialogs.py` porte de règles :
  la place du bouton *Signaler un problème*, l'adresse qu'il ouvre et comment, la lecture de la
  version de LibreOffice ([plus bas](#signaler-un-problème)).
  `test_package.py` y parse **tous les
  XML du paquet** : un commentaire portant un double tiret est interdit par XML et fait refuser
  le paquet entier par `unopkg`, ce que ni le build ni les linters ne voyaient — seul un vrai
  LibreOffice le disait, des minutes plus tard.

Chaque document garde son identifiant dans ses **propriétés personnalisées** (il suit le
fichier, `.odt` comme `.docx`).

**Après *Enregistrer sous*, le document continue dans le nouveau fichier.** Cette page promettait
deux choses qui se contredisaient : que le nom suit un *Enregistrer sous*, et qu'une version
enregistrée sous un autre nom reçoit une identité neuve. La règle tranche ainsi : le document
ouvert dans Writer est celui que l'étudiant continue d'écrire, il garde donc son identité et son
dossier. Sur `OnSaveAsDone` — que Writer lève après avoir déplacé le document, `make test-host`
le vérifie —, le capteur relit l'adresse du fichier, le lien du dossier est rattaché au nouveau
fichier (`Engine.rebind`), les fenêtres encore en file le suivent, et le dossier prend le nouveau
nom. **La version enregistrée sous un autre nom, c'est le fichier laissé derrière** : il porte
toujours la même identité, et le contrôle du lien ci-dessous la lui refuse à sa prochaine
ouverture — il reçoit une identité neuve et l'invite de liaison. Auparavant, l'adresse n'était
lue qu'à l'ouverture : les fenêtres écrites après l'enregistrement restaient liées à l'ancien
fichier, et la réouverture du nouveau, trouvant l'ancien encore sur le disque, scindait le
dossier en deux. *Enregistrer une copie* et l'envoi du `.docx` (`storeToURL`) ne déplacent pas le
document ouvert : c'est la copie qui, rouverte, reçoit une identité neuve.

Le rattachement ne prend que le verrou de l'état, sans réseau, donc il se fait sur le fil de
l'interface. Trois endroits nomment le fichier et tous trois suivent : le lien d'un document
Certimens qui existe ; les fenêtres en file, d'où un document pas encore créé prendra son
fichier ; et, pour une création déjà en vol qui a lu l'ancien fichier en tête de file,
`Engine.moved`, qu'elle enregistre à la place.

L'identifiant voyage **dans le fichier**, donc ce qu'il contient a été écrit par qui a produit ou
détenu ce fichier — personne la plupart du temps, un tiers parfois. Deux contrôles le séparent du
document Certimens qu'il désigne :

- **la forme** : une valeur que l'agent n'aurait pas pu frapper lui-même n'est pas adoptée, elle
  est remplacée. Cela écarte aussi bien une chaîne fabriquée qu'une propriété vide, fausse ou
  d'un autre type, qui donnait une identité inutilisable et jamais réparable — toutes les
  fenêtres de ce document étaient alors jetées en silence, pour la vie du fichier ;
- **le lien** : une entrée créée pour un fichier n'accueille pas un autre fichier. Une simple
  copie du document de l'étudiant porte la même identité, sans attaquant nulle part : un double
  gardé à côté de l'original, un brouillon qu'un correcteur a renvoyé, le fichier qu'un *Enregistrer sous* a laissé derrière lui. Sans ce contrôle, les frappes du second fichier étaient fusionnées dans
  le dossier du premier, le dossier était renommé d'après le dernier fichier touché, et le dépôt
  y remplaçait le contenu par le mauvais fichier. Le second fichier reçoit une identité neuve, et
  l'étudiant retrouve l'invite de liaison que ce chemin sautait.

Le moteur ne peut pas voir la collision — la création ne porte qu'un nom, l'identité locale ne
traverse jamais le réseau — donc le refus vit dans l'agent, **avant** l'adoption. L'emplacement
du fichier est enregistré à côté du document Certimens ; un renommage ou un déplacement ne scinde
pas le dossier, il rattache l'emplacement. Un document qui n'a pas encore de fichier et porte
l'identité d'un fichier toujours là — un document neuf créé depuis un modèle suivi — est un
document à part, qui reçoit la sienne.

## La fenêtre envoyée

L'extension envoie le corps unique du protocole ([moteur.md](moteur.md)) : des fenêtres
numérotées dans une session, faites du **déroulé** des gestes (`runs`), de ce que seul le capteur
sait classer (`counts`), du **rythme** (`flight`, `dwell`), de la **portée du texte** (`text`) et
des cumuls de la session (`sum`). [mesures.md](mesures.md) en donne les définitions, communes aux
cinq agents ; ce qui suit est ce qui est propre à celui-ci.

Rien de ce que le moteur déduit du déroulé n'est envoyé : ni le nombre de frappes, ni celui des
collages, ni les caractères injectés, ni les restitutions, ni les hésitations, ni les pauses.
`measure.py` ne tient plus les bornes d'une hésitation ou d'une pause ; il garde une seule règle
de comptage qui est aussi celle du moteur, `INJECTION_MIN_CHARS`, parce que le cumul des
caractères injectés (`sum.chars`) en dépend.

| Bloc | Ce que l'extension envoie |
| --- | --- |
| `runs` | toujours, jamais vide — `type`, `erase`, `nav`, `other`, `click`, `paste`, `self`, `copy`, `undo`, `gap` ; jamais `move` ni `fix` |
| `counts` | les sept clés `corrections`, `reformulations`, `revisions`, `jumps`, `exits`, `back_keys`, `back_chars`, et `rewrites` — absente de la fenêtre où un retrait n'a pas pu être lu (voir *La matière réécrite*) |
| `flight` | dès que la fenêtre porte deux écarts de moins de `FLIGHT_MAX_MS` ; omis sinon |
| `dwell` | toujours, zéros compris (`{"bins":[],"rollover":0}` pour une fenêtre sans frappe chronométrée) |
| `text` | `{len}` dès que le compte de Writer est connu, avec la portée quand elle peut être dite (voir plus bas) |
| `sum` | toujours : `keys`, `chars`, `pastes` |
| `unseen` | jamais : ce capteur voit les silences courts |

**La session.** `measure.py` la tient : un identifiant tiré par `secrets.token_urlsafe`
(`SESSION_ID_BYTES`), le numéro de la prochaine fenêtre, les cumuls, et le zéro de l'horloge
monotone (`time.monotonic()`). Elle s'ouvre à l'ouverture du document si la mesure est active,
sinon au premier geste compté ; elle se ferme quand la fenêtre est scellée pour `end` —
suspension, déconnexion, fermeture du document. Un capteur n'est prévenu ni d'une suspension
levée ni d'un nouvel appairage faits depuis la fenêtre d'un **autre** document : il lit
`Engine.epoch`, un compteur que ces trois gestes font avancer, en tête de chaque gestionnaire,
et ce qu'il compte ensuite ouvre une session neuve. Quand c'est le **compte** qui a changé
(`Engine.account`), la fenêtre ouverte et la mémoire des copies sont jetées et non scellées
(`_follow_account`) : en file, elles partiraient sous le jeton du suivant. Numéro et cumuls avancent dans
`Measure.take()`, l'opération qui scelle : une fenêtre scellée qui ne part jamais — document
sans identité, file pleine — est quand même comptée.

**Les horloges.** L'heure du poste (`time.time()`) ne donne que deux choses : `at`, la date de
la première activité de la fenêtre, et `sent`, la date de l'envoi. **Toute durée est mesurée sur
l'horloge monotone** (`time.monotonic()`) : `mono` (compté depuis le début de la session), `ms`
(de la première à la dernière activité, au moins 1 000), `active`, la durée de chaque suite et de
chaque silence, les écarts de `flight` et les appuis de `dwell`. `active` compte l'écart réel
entre deux touches jusqu'au délai d'inactivité (`IDLE_FLUSH_S`), un forfait de 250 ms
(`ACTIVE_GAP_FLAT_MS`) jusqu'à `ACTIVE_GAP_MAX_S`, rien au-delà — et **jamais plus que `ms`** :
une fenêtre qui ne valait pas d'être scellée (des touches de collage qui n'ont rien collé) laisse
le temps effectif de ses touches à la suivante, qui est donc bornée au moment où elle part. `sensor.py` lit cette horloge à
chaque événement et ne passe rien d'autre à `measure.py` : une heure changée au milieu d'une
phrase ne fabrique ni silence ni frappe instantanée, elle ne déplace que `at` — ce que le moteur
lit justement en le comparant à `mono`. Tous ces nombres partent en entiers de millisecondes,
sauf `flight.med` et `flight.mad`, à deux décimales.

**Le déroulé.** Le genre d'une suite est la catégorie que `sensor.py` donne déjà à la touche,
rien de plus fin : `erase`, `nav`, et pour tout le reste `type`, ou `other` quand Ctrl/Cmd en
fait un raccourci. Le caractère tapé n'y entre jamais : `measure.py` ne le reçoit que pour la
matière réécrite (plus bas), où il n'est gardé que le temps d'une comparaison. Ctrl+Alt ensemble,
qui est AltGr sous Windows, reste `type`. Un collage est une suite `paste` par geste, une restitution une suite
`self` — précédée de la frappe qu'elle vaut, une suite `other` sans durée. L'extension n'émet
jamais `fix` (elle ne voit pas une orthographe choisie dans le correcteur) ni `move` (tout
déplacement qu'elle voit est une touche ou un clic).

**Aller à la fin du texte n'est pas y revenir** ([mesures.md](mesures.md), *Règles de
comptage*). Un déplacement — flèche, Début/Fin, page, avec ou sans Ctrl, ou un clic — qui laisse
le curseur **à la fin du texte** ne compte ni `counts.jumps` ni trajet (`nav_steps` à zéro), et
ce qui est tapé ensuite n'est pas une reformulation. Le geste reste dans le déroulé : la suite
`nav` ou `click` est écrite, et une touche de navigation reste une frappe comptée.

La difficulté tient à LibreOffice : **la touche et le clic arrivent à leur gestionnaire avant que
le curseur bouge**. `make test-host` le montre dans un vrai Writer : un `XKeyHandler` qui lit le
curseur dans `keyPressed` de Ctrl+End le trouve encore à sa place, et c'est seulement après que
Writer l'a posé à la fin. L'écouteur de sélection (`XSelectionChangeListener`) arrive bien après
le déplacement, mais il se déclenche à chaque caractère tapé, parfois deux fois pour un seul
déplacement dont la première encore à l'ancienne position. Le capteur fait donc autrement : le
déplacement est écrit au moment où il a lieu et laissé **en attente** (`Measure.pending_move`),
puis **réglé à l'évènement suivant** — touche, clic, copie, collage ou scellement de la fenêtre —,
qui trouve le curseur là où le déplacement l'a laissé (`Measure.settle_move`). Une répétition
automatique ne règle rien : la flèche maintenue est réglée à la touche suivante, une fois
arrivée. Un déplacement avec Maj (une sélection) est compté tout de suite et n'attend jamais :
sélectionner depuis la fin vers le haut reste un déplacement. Un déplacement qui scelle lui-même
la fenêtre (`volume`) ne peut pas attendre et est compté comme avant ; personne n'ayant lu le
curseur, c'est la règle par défaut — elle ne peut que retirer des sauts, jamais en ajouter. Et
rien d'un déplacement en attente ne survit à la fin d'une session.

« La fin du texte », pour Writer (`caret_at_end`) : un curseur sans sélection, **dans le corps du
document**, après lequel ne viennent que des blancs — des espaces, et au plus `END_PARAGRAPHS`
(trois) paragraphes vides, la façon dont un document se termine le plus souvent. La fin exacte
coûte une comparaison de deux plages (`compareRegionEnds`) ; en deçà, ce qui est lu est la fin
du paragraphe du curseur et au plus trois paragraphes après lui, **jamais le document**, et une
fois par déplacement. Un curseur dans une cellule de tableau, une note, un cadre ou un en-tête
n'est pas dans le corps : la réponse y est « pas à la fin », comme pour un tableau qui suit le
curseur (c'est du contenu, même vide), et comme pour tout ce que UNO refuse de dire — jamais une
exception. La lecture se fait **hors du verrou du capteur** : un scellement sur le fil d'un
minuteur attend le verrou de LibreOffice pour lire le curseur, que le fil de l'interface tient
pendant qu'il attend le nôtre. Elle est rendue avec le déplacement pour lequel elle a été faite,
et une lecture dépassée par un autre déplacement ne règle rien.

**Une touche n'est comptée que là où la vue a du texte** (`sensor.in_text`). Writer remet au
gestionnaire les touches d'un commentaire en marge et d'un objet édité sur place (un graphique,
une formule) comme celles du texte, alors qu'elles n'y écrivent rien. Ce que la vue dit
sélectionner les distingue — des plages de texte dans le corps, un tableau, un cadre ou une
note ; l'objet incorporé ; rien pendant qu'un commentaire a le clavier — et c'est lu à chaque
touche, hors du verrou du capteur. Une touche écartée n'est ni frappe, ni rythme, ni
déplacement. `make test-host` le tient dans un vrai Writer : neuf touches remises, deux comptées.

**La matière réécrite.** `counts.rewrites` compte les caractères retirés du document et
remplacés par un texte **différent, tapé au clavier** ; la règle, ses seuils et sa table
d'exemples sont ceux des cinq agents ([mesures.md](mesures.md), *La matière réécrite*). Ce
capteur voit les touches : il suit donc la forme « geste par geste » de la règle — un effacement
**en attente** (`Measure.rewrite`), ce qui est tapé à sa suite, une résolution — et tout ce qui
lui est propre tient à la façon de lire **ce qu'une touche va retirer**. Elle repose sur le même
fait que la fin du texte : *la touche arrive avant que Writer agisse*, donc le texte est encore
là.

| Geste | Ce qui est lu, et quand |
| --- | --- |
| Retour arrière, Suppr | **le caractère** voisin du curseur, dans le gestionnaire de la touche (`erased_text`) — y compris à chaque répétition d'une touche maintenue |
| une touche, Retour arrière, Suppr ou Ctrl/Cmd+X **sur une sélection** | **la sélection** (`selected_text`), si elle tient en `REWRITE_MAX_CHARS` (2 000) caractères ; sa longueur est établie en faisant avancer un curseur d'autant et en comparant les fins, sans lire son texte — une dissertation entière sélectionnée puis remplacée ne coûte que cette marche |
| Ctrl/Cmd+Retour arrière ou Suppr (un mot d'un coup) | **le côté du paragraphe** où la touche va mordre — du début du paragraphe au curseur, ou du curseur à sa fin — lu avant la touche puis **à l'évènement suivant** : ce qui manque est ce qui est parti (`paragraph_side`, `_settle_word_erase`) |
| une touche qui écrit | **son caractère** (`KeyChar`), sans rien lire du document — y compris à chaque répétition d'une lettre maintenue |

La troisième ligne vient d'un constat fait dans un vrai Writer (`make test-host`) : l'étendue
d'un effacement par mot est l'affaire de Writer — après une virgule ou un point il ne retire que
la ponctuation, devant une espace il emporte le mot suivant — et aucun curseur de l'API
(`XWordCursor`) ne s'arrête aux mêmes endroits. Le lire d'avance donnait un texte faux dans
sept cas sur dix-huit ; le lire après coup donne exactement ce qui est parti.

**Rien n'est lu pendant qu'on tape.** Une sélection ne peut exister qu'après autre chose
qu'une frappe — un déplacement, un clic, un raccourci, un collage, le retour à la fenêtre. Le
capteur ne regarde donc le curseur qu'à la **première** touche qui suit l'un d'eux
(`caret_plain`) : une suite de frappes ne fait aucun appel UNO de plus, et Retour arrière lit
un caractère. Ces lectures se font hors du verrou du capteur, comme celle du curseur.

**Ce qui résout l'attente** — elle est classée, et ce qu'elle vaut va à la fenêtre ouverte à ce
moment-là : autant de caractères tapés que retirés ; une touche de déplacement, avec ou sans
Maj ; un clic ; Ctrl/Cmd+A ; une autre sélection supprimée, coupée ou remplacée ; la sortie de
LibreOffice ; la fin de la mesure (suspension, déconnexion, fermeture du document), où elle part
dans la dernière fenêtre. Un scellement ordinaire (`idle`, `volume`, `save`) ne la résout pas, et
Ctrl/Cmd+S la laisse en attente.

**Ce qui l'abandonne**, sans rien compter : un collage, quelle qu'en soit l'origine et même
illisible ; une annulation ou un rétablissement — au clavier, ou par le menu et la barre
d'outils, `.uno:Undo` et `.uno:Redo` étant interceptées comme le sont les collages ; tout
raccourci Ctrl/Cmd que le capteur ne nomme pas, qui a pu modifier le texte ; une fenêtre de
LibreOffice passée au premier plan (Rechercher & remplacer, le correcteur) ; plus de 2 000
caractères d'un côté ou de l'autre.

**Où la clé est absente.** `rewrites` part à chaque fenêtre, zéro compris, **sauf** de celle où
un retrait a eu lieu sans pouvoir être lu : la vue ne répond plus, le curseur n'est pas dans un
texte (une image, une bordure de tableau sélectionnée), un mot effacé d'un coup ne se retrouve
pas dans son paragraphe, ou Ctrl/Cmd+Suppr en fin de paragraphe, qui mord dans le paragraphe
suivant, non lu. L'attente est alors abandonnée et la fenêtre dit qu'elle ne sait pas
(`Window.rewrites_unread`) ; les suivantes repartent normalement.

Quatre choses sont propres à ce capteur :

- **les sauts de paragraphe et de ligne ne sont pas des caractères**, ici comme dans `text` :
  Entrée n'ajoute rien au remplacement, et un Retour arrière qui joint deux paragraphes ne
  retire rien ;
- **« au même endroit », pour l'aller-retour, se lit dans le texte** : le capteur suit des
  touches, pas des positions. Il retient du dernier remplacement compté ce qu'il a retiré *et*
  ce qui a été tapé à sa place, et il y a aller-retour quand ce qu'on retire maintenant est ce
  qui avait été tapé alors, et qu'on remet ce qui avait été retiré ;
- ce que Writer écrit de lui-même — autocorrection, majuscule de début de phrase, complétion
  d'un mot acceptée par Entrée — n'est pas vu : le remplacement est fait des caractères des
  touches, le texte retiré est celui du document ;
- un effacement résolu par la sortie de LibreOffice dans une fenêtre sans frappe ni collage
  passe à la fenêtre suivante avec les clics, comme leurs comptes.

**Ce qui est gardé en mémoire**, et seulement là : le texte retiré et les caractères tapés de
l'effacement en attente, 2 000 caractères chacun au plus, lâchés à la résolution ; le côté de
paragraphe d'un effacement par mot, jusqu'à l'évènement suivant ; les deux textes du dernier
remplacement compté, jusqu'au suivant ou à la fin de la session. Rien n'en est journalisé, écrit
dans `certimens.json` ni envoyé — la fenêtre porte un nombre. La comparaison (alignement
optimal de chaînes) est faite une fois par effacement, sur des entiers dont chaque bit est un
caractère : 3 ms au plafond de 2 000 caractères de part et d'autre, sur un poste de
développement, là où la table qu'elle remplace compterait quatre millions de cases en Python
sur le fil de l'interface.

**Les copies.** Une copie est lue sur le fil de l'interface, avant que la commande s'exécute —
une coupe ne laisse rien derrière elle — et sa suite `copy` est écrite aussitôt
(`Measure.take_copy`). Ses empreintes non : un hachage par mot de la sélection, c'est environ
0,15 s pour Ctrl+A, Ctrl+C sur une dissertation sur un poste de développement, trois à cinq fois
plus sur celui d'un étudiant, et LibreOffice resterait figé autant. Elles sont calculées sur un
fil à part et rangées sous le verrou du capteur (`Measure.hash_copy`). Un collage arrivé avant la
fin du calcul ne manque pas la copie et ne la compare pas à moitié faite : il calcule lui-même
les empreintes en attente, et le fil qui s'en chargeait trouve le travail fait. Le texte copié
reste en mémoire le temps de ce calcul, et pas plus. Les valeurs des empreintes ne changent pas :
c'est un contrat entre les trois agents qui en calculent.

**Les silences.** `["gap", ms]` pour tout silence d'au moins `GAP_MIN_MS` (1 000 ms) entre deux
frappes comptées, à sa durée réelle arrondie à la milliseconde, sans plafond. Un clic, un
collage et la touche de collage ne terminent ni ne commencent un silence. LibreOffice ne signale
pas de composition (palette d'accents, IME) à un `XKeyHandler` : l'exception que le protocole
prévoit pour elle n'a pas lieu de s'appliquer ici. **Un silence ne traverse jamais une session** :
il se mesure depuis la dernière frappe comptée de la session en cours, et l'horloge des silences
repart de zéro quand une session s'ouvre (`Measure.start_session()`). La première fenêtre d'une
session ne s'ouvre donc par aucun silence — pas par celui qu'a duré une suspension.

**Le déroulé n'est jamais amputé.** Une fenêtre est scellée (`volume`) à
`TIMELINE_MAX_RUNS − TIMELINE_HEADROOM` suites (504), **quoi qu'elle contienne** : aucune suite
n'est jetée pour tenir sous le plafond. Des clics et des copies seuls ne valent pas une fenêtre —
leurs suites partent avec la suivante — sauf dans ce cas, où la fenêtre part sans frappe ni
collage, scellée par le clic ou la copie qui l'a remplie.

**Le rythme.** `XKeyHandler` donne `keyReleased` : `dwell` est envoyé à chaque fenêtre. Les
histogrammes partent sans leurs zéros de queue. Trois précautions tiennent à ce que LibreOffice
livre réellement :

- pendant une répétition automatique, X11 envoie un relâchement avant chaque appui répété. Un
  relâchement n'est donc compté qu'à l'événement clavier **suivant** (ou au scellement) : si
  c'est la même touche qui revient en répétition, elle n'avait pas été relâchée ;
- un relâchement peut manquer — une fenêtre de dialogue ouverte à l'appui, un changement
  d'application touche enfoncée. La touche n'est alors chronométrée nulle part, et
  `HELD_KEYS_MAX` (dix) borne ce qui est suivi ;
- les touches **sans code UNO** — un `é` ou un `ç` d'un clavier français — partagent le code 0 :
  leur relâchement ne peut pas être apparié à leur appui, et elles ne sont pas chronométrées.
  Elles comptent dans `type` comme les autres ; `dwell` porte donc moins de valeurs que la
  fenêtre n'a de frappes `type`, ce que le contrat admet.

Un relâchement qui arrive après le scellement de la fenêtre où l'appui a été compté n'est
chronométré nulle part : une fenêtre ne porte jamais plus d'appuis que de frappes `type`.

**Le texte.** `text.len` est le `CharacterCount` de Writer, lu au plus toutes les
`VOLUME_REFRESH_S` ; le corps du texte (`getText().getString()`, sauts de paragraphe et de ligne
retirés) est lu **au même moment, jamais plus souvent**, et comparé à la lecture précédente quand
la fenêtre est scellée. Les deux ne comptent pas toujours la même chose : le compte de Writer
prend aussi ce que le corps ne contient pas — une note de bas de page, un cadre, l'étiquette
d'une liste numérotée. La règle qui dit quand le corps lu peut être cru n'a pas changé : **une
portée n'est dite que d'une lecture dont la longueur est exactement le compte envoyé**. Ce que
devient le bloc, cas par cas :

| Situation | `text` |
| --- | --- |
| lecture neuve, de la longueur du compte, qui en suit une autre dans la session | `{len, since, at, cut, add, kept?}` — y compris identique à la précédente (`cut` et `add` à 0) |
| première lecture de la session | `{len}` ; elle devient la référence de la portée suivante |
| compte repris du cache (moins de `VOLUME_REFRESH_S` depuis la lecture) | `{len}` |
| lecture dont la longueur **n'est pas** le compte (note, cadre, liste numérotée) | `{len}` seul, avec le compte de Writer ; la lecture est écartée et la **référence reste la dernière lecture crue** — la portée suivante se mesure depuis elle, et son `since` désigne la fenêtre qui la portait |
| corps illisible (le pont UNO ne répond plus) alors que le compte l'est | `{len}` |
| compte jamais lu | bloc **omis** |

Sur un mémoire qui porte des notes de bas de page, le compte et le corps diffèrent à chaque
lecture : l'extension n'y envoie donc **jamais de portée**, seulement la taille. `make test-host`
vérifie l'égalité dans un vrai Writer, sur des paragraphes simples.

`kept` est calculé par `difflib.SequenceMatcher` sur les deux côtés découpés en mots. Ses blocs
communs sont une sous-suite commune, pas toujours la plus longue : ce qu'ils manquent compte
comme du texte neuf, jamais l'inverse. Outre la borne commune de 2 000 mots, le calcul est
abandonné au-delà de `TEXT_KEPT_MAX_PAIRS` (25 000) paires de mots égaux entre les deux côtés,
qui est ce qu'il coûte : une prose ordinaire l'atteint vers mille mots par côté. Mesuré sur un
poste de développement : 5 à 10 ms à cette borne, contre 600 ms sans elle pour deux mille mots
identiques — sur le fil qui scelle la fenêtre. Au-delà, `kept` est omis.

La lecture précédente vit dans `Measure.previous_text`, en mémoire vive, et est lâchée quand la
session se ferme.

**L'envoi.** `Measure.take()` rend la fenêtre telle qu'elle partira, et `engine.py` la met en
file avec sa session — rien d'autre de la session n'est écrit. Seul `offline` s'y ajoute, à la
mise en file, quand la dernière tentative d'envoi avait échoué. À l'envoi, `wire_window()`
reconstruit chaque niveau clé par clé, dans l'ordre du protocole (la file est relue du profil,
dans l'ordre du fichier), et le corps est écrit sans espace (`separators=(',', ':')`) ; `sent`
est l'heure du poste en millisecondes, réécrite à chaque tentative. Une fenêtre en direct part
seule ; une file qui a attendu hors ligne part par lots de `BATCH_MAX_WINDOWS` fenêtres
**consécutives** d'un même document et d'une même session, toutes marquées `offline` ; un lot
refusé (`400`, `409`, `413`) est renvoyé fenêtre par fenêtre, pour ne perdre que celle que le
moteur refuse.

**Un document refusé ne retient que lui.** Un refus durable du moteur — la création du document
refusée parce qu'un quota est atteint, par exemple — ne dit rien des autres documents, qui
partagent la même file : ses fenêtres passent derrière les leurs, dans leur ordre, et sont
retentées à l'envoi suivant. L'état d'envoi ne dit alors pas « à jour » : il compte les documents
refusés et donne le motif (`sync.documentsRefused`). Un `404` ne fait oublier le document
Certimens que si c'est le moteur qui l'a écrit, et un `401` ne demande une reconnexion qu'à la même
condition.

**Un document clôturé est fini.** Au premier `409 document_closed`
([moteur.md](moteur.md#un-document-clôturé)), `_mark_closed` retire de la file toutes les fenêtres du document et note la clôture
(`closed`, dans le profil) ; `enqueue()` n'en accepte plus, et le capteur ferme sa session au
prochain évènement (`_measured`). Un dépôt refusé ainsi et une lecture qui rend `closed_at` font
pareil. La fenêtre Certimens le dit à la place de l'échéance (`doc.closed`) et désactive le devoir
et le dépôt.

**Il n'y a qu'un corps.** Un `400`, un `409` ou un `413` abandonne la fenêtre, quel que soit son
code — pourvu que le moteur l'ait écrit : un `400` ou un `409` dont le corps n'est pas son JSON
(`HttpError.not_json`, la page d'un proxy) la laisse en file, alors qu'un `413` l'abandonne quel
que soit son corps —, et la compte dans la télémétrie sous ce code (`window.rejected.*`,
[plus bas](#ce-que-lagent-dit-de-lui-même)) :
l'agent ne la renvoie sous aucune autre forme et n'en retire rien pour un moteur plus ancien. Une
entrée de la file qui n'a pas cette forme — le profil d'une autre version de l'extension, un
fichier modifié à la main — est **jetée à la lecture du profil**, jamais convertie ; et
`Engine.enqueue()` refuse une fenêtre qui ne l'a pas.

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
  distinguer, les deux sont de cet étudiant — et rien de ce qu'elle nomme n'est repris : la copie
  reçoit une identité neuve et perd `CertimensEngineDocument`, qui nommait le dossier de
  l'original ;
- **le dossier d'un autre fichier** (`Engine._bound_elsewhere`) : un document Certimens déjà lié
  ici à une autre identité, dont le fichier existe toujours, n'est pas repris, quelle que soit
  l'identité que le fichier présente. Une copie dont l'identité a été changée, ou un fichier
  préparé avec l'identifiant lu dans un autre, écrirait sinon dans le même dossier que l'original.

Un fichier ouvert sur une autre machine, lui, est indiscernable d'une reprise légitime : c'est
exactement le signal qu'on a choisi de croire.

La reprise est un appel réseau, donc elle ne retarde rien : la mesure démarre tout de suite, les
fenêtres s'empilent dans la file sous l'identité locale, et le document Certimens n'est résolu
qu'à l'envoi. Une fenêtre mesurée pendant que la reprise est en vol rejoint le document repris
plutôt que d'en ouvrir un second à côté.

La reprise se voit : une barre d'information dit quel document Certimens ce fichier poursuit, à
la place de l'invite de liaison, qui n'a plus rien à proposer.

**Elle est demandée deux fois plutôt qu'une.** À l'ouverture du fichier, pour la barre
d'information ; et de nouveau **au moment où un document serait créé** (`Engine._ensure_document`),
parce que la première peut ne pas avoir eu lieu : personne n'était encore connecté (le fichier
ouvert sur la machine de la maison *avant* l'appairage), ou le moteur était hors d'atteinte. Le
capteur confie donc au client l'identifiant que le fichier porte (`Engine.carry`), et le client
pose la question avant de créer. Une reprise restée sans réponse n'a rien décidé : rien n'est
créé à sa place, la fenêtre attend. Sans cela, la première fenêtre ouvrait un second dossier,
et le fichier était ré-estampillé avec lui — la scission devenait définitive.


## Envoyer le document

Le bouton *Envoyer le document* exporte le document ouvert au format .docx par le filtre Word de
Writer (`storeToURL`, une copie : le document garde son URL, son format et son état enregistré)
et l'envoie au document Certimens.

Si cet export est refusé (filtre absent de l'installation, dossier temporaire en lecture seule),
la fenêtre affiche à la place *Choisir un fichier .docx…*, comme la popup le fait pour Word
Online : l'étudiant enregistre lui-même une copie .docx et la désigne. Dans les deux cas, un
nouvel envoi remplace le document déjà envoyé, et le moteur plafonne la requête à 25 Mio (soit
18 Mo de document).

## Lire l'énoncé du devoir

La fenêtre du document porte un bouton **« Voir l'énoncé »**, visible seulement quand la lecture
du document dit qu'il répond à un devoir (`assignment_id`), et qui le reste pour une copie
close : c'est ce qui était demandé. Il **ferme la fenêtre du document** et ouvre celle de
l'énoncé (`StatementWindow`, `dialogs.py`), qui le lit hors du fil d'interface ([moteur.md](moteur.md#lénoncé-dun-devoir)).

- L'énoncé est du **texte** dans un champ multiligne **en lecture seule**, qui défile, se
  sélectionne et se copie. Un dialogue UNO n'a pas de zone vivante : chaque réponse — l'énoncé,
  « L'épreuve n'a pas encore commencé. », « n'est pas disponible » — est écrite dans ce champ,
  qui reçoit le focus, et c'est ainsi qu'un lecteur d'écran la lit.
- Les pièces jointes sont une liste déroulante (nom et taille) et un bouton *Ouvrir la pièce
  jointe*, absents quand il n'y en a pas. Le fichier est lu sous le jeton (`Engine.read_attachment`,
  20 Mio au plus), écrit par `write_handout` dans un dossier temporaire créé pour lui (`0700`,
  fichier `0600`, jamais par-dessus un autre) et confié à `SystemShellExecute` **comme une
  adresse** (`URIS_ONLY`) : la visionneuse du système l'ouvre. Seuls les types qu'un enseignant
  peut joindre le sont ; pour les autres, rien n'est téléchargé.

**Cette fenêtre n'est pas modale, et c'est la seule de l'agent.** Les fenêtres de connexion et
du document sont des questions auxquelles on répond avant de retourner au texte
(`Window.run`, qui exécute le dialogue) ; un énoncé se lit **en écrivant**, et un dialogue
exécuté retire le clavier à Writer tant qu'il est ouvert. `StatementWindow.open` pose donc le
dialogue sur la fenêtre de Writer et le rend visible sans l'exécuter. Trois conséquences :

- la fenêtre du document, modale, se ferme d'abord : par-dessus elle, l'énoncé n'aurait pu être
  ni lu en écrivant, ni même cliqué ;
- personne n'attend la fenêtre, donc personne ne la détruit à sa place : son bouton *Fermer* et
  sa barre de titre (`XTopWindowListener.windowClosing` — un dialogue non exécuté ne se ferme
  pas tout seul) passent par `close`, qui ne la détruit qu'une fois ; une réponse du moteur
  arrivée après ne touche plus rien ;
- l'agent en garde **une par document** (`Agent.statements`, par `RuntimeUID`) : la redemander
  remplace celle qui était ouverte — c'est aussi ainsi qu'on relit un énoncé —, elle se ferme
  avec son document (`OnUnload`) et à la déconnexion (`before_logout`), pour que ce qu'un compte
  a lu ne reste pas à l'écran du suivant.

Tout cela est tenu par les tests sur des doubles d'UNO, et **rien n'a tourné dans un vrai
LibreOffice** ([TESTING.md](../libreoffice/TESTING.md)) : qu'un dialogue visible sans être
exécuté laisse bien le clavier à Writer, qu'il reste au-dessus de son document, et qu'il se
détruise sans dommage depuis son propre bouton ou depuis un autre fil que celui de l'interface
(la déconnexion) restent à voir.

## Ce que la fenêtre dit du compte et de la file

Cinq choses que la fenêtre **Certimens** dit en plus du document, les mêmes que dans les trois
autres agents. Leur logique est dans `engine.py`, sans `uno`, et testée sans LibreOffice ;
`dialogs.py` ne fait que la poser dans la fenêtre. Aucune ne touche au corps des mesures.

### Ce qui dit qu'une session est finie

- **« Révoqué » ne se dit que sur la parole du moteur.** La déconnexion présente le jeton à
  `POST /api/auth/logout`, et seul un `204` vaut révocation. Un moteur plus ancien, qui n'ouvre
  pas cette route aux agents (`403 agent_scope_forbidden`), est servi comme avant : le jeton est
  révoqué par son identifiant, puis l'agent demande au moteur s'il l'accepte encore. Toute autre
  réponse — la page d'un proxy, un `429`, une panne — laisse le jeton peut-être valable, et
  l'étudiant le lit.
- **Un appairage abandonné ne connecte personne.** Fermé ou annulé pendant que le moteur remet
  le jeton, il n'est pas adopté, et le jeton reçu est révoqué : personne d'autre ne le détient.
- **Un appairage que le profil ne peut pas garder ne connecte personne non plus.** Si
  `certimens.json` ne peut pas être écrit au moment d'adopter le jeton (disque plein, droits
  perdus), `adopt_token` remet l'état d'avant — la session précédente, sa file et ses liens
  compris — et lève `STATE_UNWRITTEN` ; la fenêtre révoque le jeton et le dit
  (`error.stateUnwritten`). Sans cela l'étudiant était connecté jusqu'à la fermeture de
  LibreOffice, plus jamais ensuite, avec un jeton vivant que rien sur ce poste ne savait nommer.
- **La page où recopier le code est celle du moteur demandé.** L'adresse que le moteur donne
  (`verification_uri`) n'est gardée que si elle a la même origine que lui — schéma, hôte et
  port ; sinon la fenêtre montre `<moteur>/device` (`engine.verification_uri`). C'est une
  chaîne venue du réseau, affichée à quelqu'un qui va y saisir un code.
- **Une réponse arrivée trop tard n'écrit rien.** Un document créé ou repris, un état d'envoi : le
  jeton qui a posé la question est comparé à celui de la session en cours avant d'écrire.
- **Un compte se reconnaît à son identifiant** (`user_id` de l'appairage, `id` de
  `GET /api/auth/me`), et à son adresse e-mail seulement quand l'un des deux manque. Si rien ne
  permet de trancher, c'est un autre compte : la file et les liens du précédent sont effacés.

### Les lignes de la fenêtre

La fenêtre n'a pas de bandeau permanent, et sa ligne de message est réécrite par la première
chose qui arrive ensuite. Ce qui doit rester **tant que c'est vrai** a donc sa propre ligne :

- **Le jeton va expirer.** À l'appairage, l'agent garde `tokenExpiresAt` à côté de `tokenId`
  dans `config` de `certimens.json` : le `expires_at` de son propre jeton dans
  `GET /api/auth/tokens`, ou `''` s'il n'expire pas ou si la date est illisible. Ce n'est pas un
  justificatif. Une installation appairée avant ne l'a pas : la fenêtre le demande **une fois**,
  sur son fil de travail (`Engine.read_token_expiry`), et retient la réponse quelle qu'elle
  soit — clé absente veut dire « jamais demandé », `''` « demandé, rien à dire ». Sans réponse,
  la question reste ouverte pour l'ouverture suivante. À `TOKEN_EXPIRY_WARN_DAYS` (14) jours ou
  moins de l'échéance, une ligne le dit sous « Connecté : … », en jours de **calendrier** du
  poste (c'est une date, pas une durée) ; se reconnecter l'efface. Le jeton n'y figure jamais.
- **Le compte est dispensé de mesure.** `measurement_exempt` de `GET /api/auth/me` est gardé
  dans `config.exempt` chaque fois que l'agent lit cette route — appairage, reprise d'un
  document, chargement de la fenêtre — et **jamais par un appel de plus**. Tant qu'il est vrai,
  `enqueue` refuse la fenêtre, au même endroit et de la même façon que lorsque personne n'est
  connecté : rien n'attend, rien ne part (le moteur répondrait `201` et jetterait). Le capteur
  n'est pas modifié. Une ligne le dit, et elle disparaît quand `/me` ne le dit plus.

Une fenêtre UNO se dispose en positions absolues : ces deux lignes ne sont construites que si
elles s'appliquent, et quand la réponse du moteur en ajoute ou en retire une pendant le
chargement, la fenêtre se **rouvre** — comme elle le fait déjà quand le document gagne son
document Certimens.

- **La file se voit.** Au-dessus de *Suspendre la mesure*, une ligne dit combien de fenêtres
  attendent **et depuis quand** : le `at` de la plus ancienne, en heure locale, avec la date si
  ce n'est pas aujourd'hui. Le bouton *Envoyer maintenant* n'apparaît que si quelque chose
  attend ; il lance **le même vidage** que la boucle de la minute (`Engine.send_now`, donc
  `drain_lock`, le curseur, et un jeton refusé reste refusé), depuis le fil de travail de la
  fenêtre — jamais dans le gestionnaire du clic. *Se déconnecter* avec des fenêtres en attente
  **demande d'abord** (boîte LibreOffice Oui/Non, Non par défaut), en disant leur nombre lu au
  moment du clic ; la suite est inchangée : sceller, tenter l'envoi, révoquer, effacer.
- **`Retry-After` est respecté.** `_request` lit l'en-tête d'un refus et le porte sur
  l'`HttpError`, déjà borné par `retry_after_s` : secondes entières ou date HTTP, ramenées à
  [1 s, `RETRY_AFTER_MAX_S` = 15 min], tout le reste étant « rien de lisible ». Sur un `429` ou
  un `503` qui en porte un, le vidage écrit `retryAt` (horloge murale, en millisecondes) dans
  l'état d'envoi — `{state: 'offline', reached: true, retryAt}` — et ni la boucle ni le réveil
  d'une fenêtre mise en file n'appellent le moteur avant. *Envoyer maintenant* et une
  déconnexion le font : une personne l'a demandé. Un envoi réussi ou un nouvel appairage
  l'effacent, et la ligne de la file dit « nouvel essai à HH:MM ». Relu du fichier, un `retryAt`
  plus lointain que la borne n'est pas cru. Pendant l'appairage, un `429` qui porte l'en-tête
  fait attendre cette durée, une fois, à la place de l'intervalle (`Engine.pairing_wait`) ; sans
  en-tête lisible, rien ne change — cinq secondes de plus.
- **Une déconnexion va toujours au bout.** Si `certimens.json` ne peut pas être réécrit (disque
  plein, droits perdus), la session est effacée en mémoire et le fichier, qui tient encore le
  jeton, est supprimé. Si même cela échoue, la fenêtre le dit : la session peut revenir au
  prochain démarrage (`account.loggedOutUnwritten`). Une copie temporaire laissée par une écriture
  interrompue est supprimée au démarrage suivant.
- **Le fichier est sur le disque avant de remplacer le précédent** (`_save` : écriture dans une
  copie temporaire, `fsync`, puis `os.replace`) : une coupure de courant laisse l'ancien état ou
  le nouveau, pas un fichier vide. Il est encodé d'un seul tenant (`json.dumps`, sans espaces) —
  l'écriture se fait verrou tenu, à chaque fenêtre scellée.
- **Un état illisible est mis de côté, pas écrasé.** Un `certimens.json` qui n'est plus du JSON
  est renommé `certimens.json.unreadable` (`0o600`, il peut contenir le jeton) et l'agent repart
  d'un état vide ; une seule copie est gardée, la dernière. La déconnexion la supprime avec le
  reste. Une entrée de la file sans `id` lisible est écartée à la lecture (`queued_window`) :
  renvoyée à chaque minute, elle retenait tous les documents derrière elle.
- **Ce que le moteur a reçu.** La lecture du document que la fenêtre fait déjà
  (`GET /api/documents/:id`) dit quand le moteur a reçu une mesure pour la dernière fois — le
  plus grand `end` lisible de `recent_metrics` — et si le document est archivé (`archived_at`
  qui est une date). Deux lignes sous « Document Certimens associé », vides quand la réponse ne
  le dit pas. **Aucune requête de plus.** Les dates du moteur sont lues par `read_instant`, à la
  main : le Python que LibreOffice embarque peut être antérieur à celui dont `fromisoformat` lit
  un `Z` ou neuf chiffres de fraction.

`tokenExpiresAt`, `exempt` et `retryAt` sont des clés ordinaires de `certimens.json` : relues,
elles ne sont gardées que dans le type où l'agent les écrit (`_load`) — comme toutes les
chaînes de `config` (`CONFIG_STRINGS` : adresse, jeton, e-mail…) et `seenVersion`. Une adresse
qui n'était pas une chaîne arrêtait chaque appel.

## Ce que l'agent dit de lui-même

Comme les autres, l'extension compte ce qui lui arrive — installation, mise à jour,
démarrage, erreurs, échecs réseau et leur cause, fenêtres que la file pleine a dû lâcher ou que
le moteur a refusées, état de la file et de l'horloge, capteur qui ne s'accroche pas — et envoie ces
compteurs au receveur Faro du moteur, au plus tous les quarts d'heure : `POST /faro/agents` avec
le jeton de l'agent une fois appairée, `POST /faro/agents/anonymous` sans jeton avant. Le
vocabulaire, le plafond, la fréquence, la forme du corps et ce qui remet à zéro sont le contrat de [moteur.md](moteur.md#ce-que-lagent-dit-de-lui-même) ; ce
qui est propre à cet agent :

- **où ils vivent** : dans `certimens.json`, à côté de la file, donc sous la même règle `0o600`.
  Un compte s'ajoute en mémoire et s'écrit avec l'état suivant, que la boucle d'envoi écrit de
  toute façon chaque minute (son statut) : une écriture par compte remettrait tout l'état sur le
  disque à chaque frappe qui échoue. Ce que cela coûte : la dernière minute de comptes si
  LibreOffice est tué. L'heure du dernier envoi est dans le même fichier, si bien qu'un
  redémarrage ne contourne pas le quart d'heure ;
- **`error.runtime` sans `sys.excepthook`** : LibreOffice fait tourner toutes les extensions
  Python dans un seul interpréteur, ce crochet-là — comme `threading.excepthook` — appartient à
  toutes. L'agent compte donc là où **ses propres** points d'entrée rattrapent : écouteurs UNO
  (touches, clics, collages, focus, évènements du document), `execute` et `trigger` du
  composant, boutons et fils des fenêtres, minuteurs et fils du capteur, fil d'envoi. Une
  exception d'une autre extension n'y passe jamais. Une réponse qui n'est pas du HTTP à l'envoi
  de ces compteurs (`http.client.HTTPException`) est une panne du réseau, pas une faute de
  l'agent : elle n'y passe pas non plus ;
- **où son code a échoué** : chaque `error.runtime` garde aussi l'endroit (`fault_of`), tiré de
  la trace Python (`traceback.extract_tb`), de la frame la plus interne à la plus externe, au
  plus douze : `fonction@fichier.py:ligne`, sans colonne, que Python ne donne pas. Seules les
  frames des fichiers de l'extension restent — le paquet `certimens_agent/` et `certimens.py` —
  sous leur **nom nu** : le chemin d'une extension installée passe par le profil, donc par le nom
  du compte de l'utilisateur. La bibliothèque standard, le Python de LibreOffice et les autres
  extensions n'y figurent jamais, et le message de l'exception non plus. Au plus dix erreurs
  distinctes, chacune avec son nombre, attendent l'envoi dans `certimens.json` (`telemetryFaults`
  du contrat, ici sous `telemetry.faults`) ; relues depuis le fichier, seules celles qui ont
  exactement cette forme sont gardées ;
- **`installed` et `updated`** comparent la version du paquet (`installed_version()`) à celle
  que le profil a retenue pour ces compteurs. Un profil d'avant ces compteurs n'en a pas, mais
  peut connaître la version que la ligne « Certimens a été mis à jour » a vue en dernier : c'est
  alors une mise à jour, pas une installation. Un checkout n'a pas de version et ne dit ni l'un
  ni l'autre ; `started` vaut **un chargement par session LibreOffice**, quel que soit le nombre
  de documents ouverts ;
- **l'envoi** : le corps Faro est écrit à la main dans `engine.py` (`telemetry_body`), sans
  SDK, et part par le même `OPENER` que le reste — mais pas par `new_request` :
  `Authorization: Bearer <jeton>` et `Content-Type`, sans `X-Certimens-Agent` (qui parle est
  dans le corps). Le jeton est celui que l'agent tient au moment de l'envoi ; le moteur le
  vérifie puis le retire avant d'écrire le rapport, si bien que ce qui est gardé ne désigne pas
  le compte. Les frames gardées en
  `fonction@fichier.py:ligne` deviennent à l'envoi des objets Faro (`faro_frame` : `function`,
  `filename`, `lineno`, jamais de colonne) ; le fichier d'état garde l'ancienne forme. Un 2xx (le
  receveur répond 202), un 400 ou un 413 les oublie ; tout le reste, et un échec réseau, les
  garde. Un 401 aussi les garde, et rien de plus : il n'est pas compté en `error.auth` et ne
  déconnecte pas l'agent — le prochain appel à l'API le découvrira. **Sans jeton**, le même corps
  part à la porte anonyme (`TELEMETRY_ANONYMOUS_PATH`) de l'adresse configurée, sans
  `Authorization` : c'est ce qui fait entendre une installation qui ne s'appaire jamais, ou qui
  échoue avant ; rien d'identifiant n'y est ajouté, ni nom de machine, ni compte. Une adresse
  qu'`engine_url_allowed` refuse ne reçoit rien. Un jeton que le moteur a déjà refusé (état
  `auth_error`) attend, relevés compris, comme avant : il sera remplacé par le prochain
  appairage ou effacé à la déconnexion. Les relevés se font appairé ou non : sans appairage la
  file est vide par construction, et l'horloge ne vient que d'une réponse du moteur — celle d'un
  appairage commencé ;
- **dans quoi il tourne** (`context` de la mesure, `host_context`) : `host` et `host_version`
  sont le nom et la version de la suite **tels que sa configuration les donne**
  (`ooName`, et `ooSetupVersionAboutBox` ou à défaut `ooSetupVersion`, sous
  `/org.openoffice.Setup/Product`) — `LibreOffice`, `Collabora Office`, `OpenOffice`… : une
  version d'un autre éditeur se nomme elle-même. Ils sont lus par `agent.py` au démarrage
  (`dialogs.office_product`) et posés sur `Engine.host` : `engine.py` reste sans `uno`. `os` vient
  de `sys.platform` (`win32` → `windows`, `darwin` → `macos`, `linux…` → `linux`, sinon absent).
  Chaque valeur est réduite à `[A-Za-z0-9 ._()+-]` et à 64 caractères, et omise si elle est vide ;
- **le détail des échecs** (`_request`, `_count_refusal`), dans l'ordre des cinq agents : un
  `429` compte `error.rate_limited`, quel que soit son corps (la couche devant le moteur le
  répond souvent en texte) ; puis un refus dont le corps n'est pas le JSON du moteur compte
  `error.not_json` **au lieu** de ce que son statut aurait compté ; sinon le statut décide (5xx,
  401, autre 4xx). Un `2xx` dont le corps devait être lu en JSON et ne l'est pas — un `GET` qui
  ne répond pas en JSON, un JSON d'une autre forme (`_shaped`), une mesure acquittée autrement
  que par le `201` de l'adresse appelée : un portail captif — compte `error.not_json` et vaut
  **absence de réponse** (`_not_json`, statut 0) : la fenêtre reste en file, la suivante est
  marquée `offline`. Un `201` ou un `204` sans corps que l'appelant ne lit pas reste un succès —
  jamais une page HTML, quel que soit son `2xx`.
  **Aucune réponse n'est lue sans borne** : un corps de plus de 4 Mio (`RESPONSE_MAX_BYTES`), ou
  un refus de plus de 64 Kio (`REFUSAL_MAX_BYTES`), n'est pas celui du moteur — le premier vaut
  absence de réponse, le second un refus que le moteur n'a pas écrit (donc jamais un `404` qui
  ferait oublier un document) ; les deux comptent `error.not_json`.
  Un appel resté sans réponse compte toujours `network.failure`, et en plus, quand l'erreur
  Python le dit (`network_event`, qui déballe `URLError.reason`) : `network.timeout`
  (`socket.timeout`, `TimeoutError`), `network.dns` (`socket.gaierror`), `network.tls`
  (`ssl.SSLError`, refus de certificat compris) ou `network.refused` (`ConnectionRefusedError`,
  `ConnectionResetError`, dont la connexion coupée sans réponse) ;
- **les fenêtres abandonnées** : une par fenêtre lâchée après un refus, par la table fermée
  `WINDOW_REJECTED` (`rejected_window_event`) — `409` donne `seq_conflict`, `413` `too_large`,
  un code inconnu `invalid` ; jamais un nom fabriqué avec le code ;
- **les relevés** (`readings`), pris dans `flush_telemetry` quand l'envoi est dû (quart d'heure
  écoulé, agent connecté), avant de demander s'il y a quelque chose à envoyer : taille de la
  file et âge de sa plus ancienne fenêtre (`at`), et décalage d'horloge. Le décalage est l'heure
  du poste moins l'en-tête `Date` de la dernière réponse de l'API, noté à la réception
  (`_note_date`), en mémoire seulement, et effacé à chaque relevé : une réponse ne compte
  qu'une fois. L'envoi des compteurs lui-même n'est pas lu. Un relevé **remplace** celui qu'un
  envoi échoué a laissé dans les compteurs (`TELEMETRY_SAMPLED`, remis à 1), il ne s'y ajoute
  pas. Un agent déconnecté ou dont le jeton
  est refusé ne relève rien : sans quoi la file bloquée derrière lui serait comptée chaque
  minute ;
- **`sensor.unavailable`** : une vue de Writer sur laquelle le capteur n'a pas pu s'accrocher
  (`Agent.attach` : écouteurs de touches ou de souris, intercepteur, fenêtre refusés), une fois
  par document (`RuntimeUID`), en plus de l'`error.runtime` qui dit où ;
- **ce qui n'est pas une erreur** : pendant l'appairage, « personne n'a encore confirmé » et
  « demandé trop souvent » (`429` compris) disent d'attendre, et la reprise d'un document lit
  `403` et `404` comme « rien à reprendre » ([plus haut](#reprendre-un-document-dun-éditeur-à-lautre)).
  Ces réponses-là ne sont pas comptées, quel que soit leur corps ; tout autre refus du moteur
  l'est. Un `403` `exam_time_over` est reformulé (`error.examTimeOver`) comme `deadline_passed`
  et reste un `error.rejected`. Les trois états d'une épreuve qui retient la copie
  (`exam_locked`, `exam_paused`, `exam_not_started`, `EXAM_HOLD`) ont chacun leur phrase et ne
  sont **pas** comptés ([moteur.md](moteur.md#une-épreuve-qui-retient-la-copie--verrouillée-en-pause-pas-lancée)).

## Signaler un problème

Le lien, le bloc et ce qui n'y figure jamais sont le contrat de
[moteur.md](moteur.md#signaler-un-problème) ; ce qui est propre à cet agent :

- **où est le bouton** : *Signaler un problème*, en bas des **deux** fenêtres (connexion et
  document), juste **sous la ligne de message**. C'est là que la fenêtre dit ce qui a échoué —
  un appairage refusé, un moteur injoignable, un envoi rejeté —, si bien que le moyen de le
  signaler est la ligne suivante, quelle que soit la disposition du dessus. Une fenêtre UNO se
  dispose en positions absolues : un bouton qui n'apparaîtrait qu'avec une erreur laisserait sa
  place vide le reste du temps, ou décalerait tout. Il n'est **pas bloquant** — il n'appelle
  pas le moteur, il ouvre le navigateur —, et reste donc actif pendant un appel, y compris un
  appairage qui n'en finit pas. Son aide au survol (`HelpText`) dit ce qui part, comme celles
  des autres boutons ;
- **comment il ouvre** : `SystemShellExecute` avec `URIS_ONLY`, comme *Ouvrir dans Certimens* et
  les notes de release — le système ouvre une adresse, jamais un programme. Le lien est fabriqué
  par `Engine.report_url` (`engine.py`, sans `uno`) ; les constantes `REPORT_FRAGMENT` et
  `REPORT_KEYS` sont comparées aux quatre autres agents par `make check` ;
- **`host`** : `LibreOffice` suivi de la version de la boîte *À propos* (`ooSetupVersionAboutBox`,
  à défaut `ooSetupVersion`, sous `/org.openoffice.Setup/Product`), lue par la fenêtre
  (`dialogs.office_version`) et passée au moteur client : `engine.py` reste sans `uno`. Illisible,
  la ligne dit `unknown`. `make test-host` vérifie qu'un vrai LibreOffice la donne ;
- **`os`** : `platform.system()` et `platform.machine()` (`Linux x86_64`, `Darwin arm64`,
  `Windows AMD64`) ;
- **`status`** : le mot que l'agent a écrit dans `certimens.json` (`idle`, `synced`, `offline`,
  `auth_error`, `unconfigured`), suivi de `(reached)` ou `(unreachable)` pour `offline`. Le
  fichier est à l'étudiant : un autre mot y devient `unknown` ;
- **`counters`** : les compteurs de la section précédente pas encore partis, dans l'ordre du
  vocabulaire (`none` s'il n'y en a pas) ;
- **`engine`** : l'origine seule (schéma, hôte, port) — ni chemin ni identifiants écrits dans
  l'adresse. **Depuis la fenêtre de connexion**, c'est l'adresse saisie dans *Paramètres avancés*
  qui compte, avant même d'être enregistrée : un appairage qui échoue contre le moteur d'un
  établissement se signale à ce moteur-là. Refusée (`engine_url_allowed`), elle cède la place
  au moteur par défaut, pour l'adresse du lien comme pour la ligne.

Lire l'état pour le bloc n'écrit rien et n'appelle rien : la fenêtre peut le faire sur le fil
de l'interface.

## Installer

L'étudiant installe depuis [extensions.libreoffice.org](https://extensions.libreoffice.org) :
*Download latest* sur la page de Certimens, puis il ouvre le fichier téléchargé — LibreOffice
l'ouvre dans sa fenêtre *Extensions*, demande confirmation (*OK*), et propose *Redémarrer
maintenant* à la fermeture. Le catalogue est un site : LibreOffice n'a pas de boutique dans sa
propre fenêtre (son lien *Obtenir des extensions supplémentaires en ligne…* ouvre ce site), et
le fichier passe donc toujours par le disque. La page d'installation le montre ainsi
([publication.md](publication.md#le-site-github-pages)).

Un build local s'installe par *Outils › Extensions… › Ajouter* (*Gestionnaire des extensions*
avant LibreOffice 7.6) → `libreoffice.oxt`, puis *Fermer* : LibreOffice propose *Redémarrer
maintenant*. En ligne de commande :

```bash
unopkg add dist/libreoffice.oxt
```

## Mettre à jour une extension déjà installée

C'est le seul des cinq agents que **personne ne met à jour**. Un navigateur met à jour ses
extensions, le Marketplace les siennes, et le volet Word est repris du site à chaque ouverture ;
un `.oxt` installé, lui, ne sait rien — et extensions.libreoffice.org n'y change rien : le site
est un catalogue, il ne sert aucun flux de mise à jour, et c'est à l'extension de dire où
demander.

Elle le dit dans `description.xml`, par un `<update-information>` qui pointe
`https://certimens.fr/plugins/libreoffice/update.xml`. Le gestionnaire d'extensions
compare, propose, télécharge et installe : **il n'y a pas une ligne de code à nous dans ce
chemin**, rien à traduire, aucun appel sur le fil de l'étudiant.

Le flux est écrit par `build.py` (`make -C libreoffice feed`, ou `make build` quand un tag le
nomme) et déployé sur GitHub Pages par la release. Il porte l'identifiant et les
`<dependencies>` **recopiés de `description.xml`** — une version qui relèverait la version
minimale de LibreOffice ne doit pas être proposée à qui ne peut pas l'installer —, la dernière
version taguée, un lien vers les notes de la release et l'adresse du `.oxt` de cette release.

Deux conséquences à connaître :

- **l'adresse du flux est gelée** chez chaque étudiant installé, comme l'identifiant : ce qui
  est publié là doit le rester ;
- le flux ne connaît que des **tags**. Un build de branche (`1.4.2-a9085f3`) n'a pas de release,
  donc pas de `.oxt` à télécharger : `build.py` refuse de l'annoncer, et un dépôt sans tag
  n'écrit pas de flux du tout. Une release est `libreoffice-vX.Y.Z` et rien d'autre : un tag d'une
  autre forme est refusé s'il est demandé, ignoré s'il traîne dans le dépôt.

Le site Pages porte donc deux choses, et **un déploiement remplace tout le site** : voir
[publication.md](publication.md#le-site-github-pages).

### Une fois installée

La fenêtre **Certimens** dit alors la même ligne que les quatre autres agents, avec un bouton
vers les notes de release : le gestionnaire d'extensions a montré celles-ci pendant la mise à
jour et ne les remontrera jamais. La règle est écrite une fois :
[extension-navigateur.md](extension-navigateur.md#certimens-a-été-mis-à-jour).

C'est le seul des cinq agents dont le code ne voit pas sa propre version : il la lit dans le
`description.xml` du paquet, deux dossiers au-dessus de lui (`installed_version()`). Depuis un
checkout, ce manifest porte encore `{{VERSION}}` — un gabarit n'est pas une version, et rien
n'est annoncé.

## Publier

[extensions.libreoffice.org](https://extensions.libreoffice.org) n'a pas d'API : déposer à la
main le `.oxt` de chaque release GitHub (`certimens-libreoffice-X.Y.Z.oxt`). L'identifiant
`fr.certimens.agent` (`description.xml`) ne doit plus changer.

Ce dépôt-là ne conditionne plus les mises à jour : le flux ci-dessus les sert depuis la release,
le jour où elle est publiée. La fiche du site reste ce qui fait **découvrir** l'extension.
