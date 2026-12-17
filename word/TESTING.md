# Ce qui reste à vérifier à la main — complément Word

Ce fichier est à la racine de l'agent : il n'est, par construction, jamais livré dans un paquet.

## Ce qui est déjà tenu par les tests

| Commande | Ce qu'elle voit |
| --- | --- |
| `make test` | le capteur par différences de texte (déroulé et ses relations, silences, classements, session, texte lu et sa portée), l'envoi au moteur (file, paquets hors ligne, `offline`, octets et ordre des clés du corps, aucun repli sur un refus, entrées de file d'une autre forme écartées, fichier renommé ou copié et fenêtres retenues jusqu'à la réponse, appairage, l'échéance du jeton gardée et relue une fois, la dispense de mesure, `Retry-After` lu et sa borne, *Envoyer maintenant* sous le bail, compteurs de l'agent et leur envoi — refus par fenêtre, relevés de la file, délai dépassé, corps qui n'est pas du JSON, capteur qui ne s'accroche pas —, l'échéance passée et l'examen écoulé reformulés, le lien *Signaler un problème* et ses valeurs), le dictionnaire, où une épreuve s'écrit d'après la liste de l'enseignant (`exam.agents`) et les trois refus d'une épreuve qui retient la copie (dits, jamais comptés), l'énoncé du devoir (ses lectures et ce que répond le moteur ; le panneau du volet, où aucune pièce jointe ne s'ouvre) |
| `make lint` | ESLint, le vérificateur de types (Office.js typé par `@types/office-js`), html-validate |
| `make lint-manifest` | la validation Microsoft du manifest, celle d'AppSource (réseau requis) |

**Cet agent n'a pas de `make test-host`, et n'en aura pas.** Office.js ne s'exécute que dans
Word, il n'existe pas de Word sans affichage, et charger `taskpane.html` dans un navigateur
contre un faux Office.js reviendrait à remplacer l'hôte par un double — ce que les tests
unitaires font déjà. Les trois autres agents ont un hôte qu'on peut lancer dans un conteneur ;
celui-ci n'en a pas. **Tout ce qui suit est donc la seule vérification qui existe.**

## À faire à la main

### Avant chaque release

- [ ] **Charger le complément** (`make build`, puis `make serve` et le manifest
      `dist/word-localhost.xml`) dans **Word Desktop** et dans **Word Online** : ce sont deux
      hôtes différents, et `isWordOnline()` les distingue pour de bonnes raisons.
- [ ] **Le volet s'ouvre et parle la bonne langue** : celle du compte Certimens une fois
      appairé, celle de Word avant. Le nom dans le ruban peut rester dans l'autre langue, c'est
      Office qui le traduit depuis le manifest — vérifier que ce n'est pas autre chose.
- [ ] **Le capteur par différences** : taper une phrase, vérifier que le compteur monte ;
      remplacer une sélection ; coller un paragraphe. Word ne livre pas les frappes, tout passe
      par la comparaison du texte, et c'est la partie la plus facile à casser sans le voir.
- [ ] **La matière réécrite** (`counts.rewrites`, lue dans l'onglet réseau du volet) : sélectionner
      une proposition d'une douzaine de caractères et taper autre chose par-dessus — la fenêtre
      où le remplacement s'achève porte environ le double de ce qui a été retiré ; refaire la
      même chose en retapant **le même texte** — `0` ; effacer la proposition au Retour arrière
      maintenu puis écrire autre chose — compté ; la remplacer par un **collage** — `0`. Les
      tests jouent des différences écrites à la main : seul un vrai Word dit comment ses
      lectures découpent un remplacement tapé vite (une lecture par quart de seconde, un
      événement de sélection par frappe), et c'est de ce découpage que dépend le suivi d'une
      lecture à l'autre. À refaire dans **Word Online**, et avec la **correction automatique**
      active : un mot qu'elle remplace ne doit pas faire monter le compte.
- [ ] **La restitution de son propre texte** : sélectionner une phrase du document, Ctrl+C,
      cliquer plus bas, Ctrl+V. Le compteur de restitutions monte, celui d'injection ne bouge
      pas. C'est le seul endroit où la chaîne complète s'éprouve — `SelectionChanged`,
      `getSelectedDataAsync`, puis le hachage sur le tour suivant — car les tests appellent le
      capteur directement et n'en voient rien. À refaire dans **Word Online**, et sur une
      sélection qui contient un tableau ou une image : `getSelectedDataAsync` n'en rend que ce
      qu'il sait réduire à du texte.
- [ ] **Le runtime partagé** : fermer le volet et continuer à écrire. La mesure doit continuer —
      c'est toute la raison du `<Runtimes>` du manifest.
- [ ] **La réouverture automatique** : un document lié doit rouvrir le complément tout seul
      (`Office.addin.setStartupBehavior`). Sur un Word trop ancien, l'appel échoue en silence et
      l'étudiant ouvre le volet lui-même : vérifier que rien ne casse.
- [ ] **Le dépôt du .docx** depuis le volet, sur un devoir réel.
- [ ] **Deux documents ouverts en même temps** : une seule file, un seul bail de vidage
      (`RUNTIME_ID`, `LEASE_MS`), deux documents moteur distincts.
- [ ] **Deux sessions, pas une** : avec ces deux documents, écrire dans l'un puis dans l'autre
      et lire les corps envoyés (onglet réseau du volet). Chaque document a son `session`, ses
      `seq` repartent de `0`, et aucune requête ne mêle les deux. Suspendre depuis l'un des
      volets, écrire dans l'autre document, reprendre : les deux repartent sur une session neuve.
- [ ] **Les deux horloges** : `mono` avance d'une fenêtre à l'autre comme `at`, et `ms` est la
      durée lue sur l'horloge monotone. Les tests
      pilotent `performance.now()` ; seul un vrai Word dit ce que son moteur de rendu en fait
      quand le poste se met en veille, volet fermé.
- [ ] **Une file rattrapée** : couper le réseau, écrire assez pour sceller plusieurs fenêtres,
      le rétablir. Elles partent en une requête (`offline` à `true` sur chacune), dans l'ordre.
- [ ] **Un document partagé** (Word Online, un co-auteur qui écrit) : ses frappes ne sont
      toujours pas comptées, et son texte apparaît dans `text.add` de la fenêtre suivante.
- [ ] **Le corps, lu dans l'onglet réseau** : `unseen` vaut `["hesitations"]` sur chaque
      requête ; chaque fenêtre a un `runs` non vide, cinq clés dans `counts` (`rewrites`
      comprise, zéro compris), ni `flight` ni `dwell` ; la première fenêtre d'une session a `text` réduit à `len`, les suivantes la
      portée. Réfléchir plus de trois secondes puis reprendre : la fenêtre s'ouvre sur un `gap`.
- [ ] **Un document repris d'un éditeur à l'autre** : écrire dans un `.docx` suivi par le
      complément, l'enregistrer, l'ouvrir dans LibreOffice Writer avec l'extension installée.
      Writer doit poursuivre **le même** document Certimens — sa barre d'info le nomme — et non
      en ouvrir un second. Puis dans l'autre sens, un `.odt` enregistré en `.docx`. C'est le seul
      endroit où les deux agents se rencontrent, et ils ne se rencontrent que dans le fichier :
      `make check` compare les noms des propriétés, rien ne compare ce que les hôtes en font.
- [ ] **Les deux propriétés sont là, et lisibles** : *Fichier ▸ Informations ▸ Propriétés ▸
      Propriétés avancées ▸ Personnalisation* montre `CertimensDocumentId` et
      `CertimensEngineDocument`. La seconde n'apparaît qu'une fois le document Certimens créé.
- [ ] **Une copie ne reprend pas le dossier de l'original** : *Enregistrer sous* un document
      suivi, l'ouvrir, répondre « Une copie » à la question du volet, écrire dans la copie. Elle
      doit recevoir son propre document Certimens, et l'invite de liaison avec.
- [ ] **Un document créé depuis un modèle suivi** (`.dotx`, *Nouveau à partir de*) : relever ce que
      vaut `Office.context.document.url` avant le premier enregistrement (vide, ou un nom sans
      dossier), et vérifier que la question est posée ou que le document reçoit son propre
      dossier. Un modèle dont l'adresse n'a jamais été connue ici ne se distingue pas d'un volet
      rechargé : son premier document neuf rejoint encore son dossier.
- [ ] **La copie enregistrée puis rouverte ne nomme plus l'original** : `CertimensEngineDocument`
      y est vide ou absent (Word accepte-t-il d'enregistrer une propriété vide ?), puis porte le
      nouveau document une fois celui-ci créé.
- [ ] **Un fichier renommé garde son dossier (Word Desktop)** : fermer un document suivi, le
      renommer dans l'Explorateur ou le Finder (`mémoire.docx` → `mémoire_v2.docx`), le rouvrir.
      Le volet doit **se montrer de lui-même** (`Office.addin.showAsTaskpane`, que les tests ne
      voient pas) et poser la question en nommant le dossier Certimens et l'ancien fichier.
      Écrire **avant** de répondre, puis répondre « Le même fichier » : aucune requête ne doit
      être partie avant la réponse (onglet réseau), puis les fenêtres partent vers le document
      d'origine, aucun `POST /api/documents`, et le dossier est renommé « mémoire_v2 ». Fermer,
      rouvrir : plus de question. C'est la partie qui compte le plus — c'est
      `Office.context.document.url` qui dit l'emplacement, et seul un vrai Word dit ce qu'il
      vaut juste après un renommage, et si l'identité réécrite tient à l'enregistrement.
- [ ] **Un fichier déplacé sur SharePoint/OneDrive (Word Online et Desktop)** : déplacer un
      document suivi dans un autre dossier depuis le navigateur, le rouvrir dans les deux hôtes.
      Même question, même parcours ; vérifier que l'adresse ne change pas d'une ouverture à
      l'autre sans déplacement (un paramètre de requête variable ferait poser la question à
      chaque fois).
- [ ] **La question elle-même** : rendu dans le volet étroit (texte long, deux boutons pleine
      largeur), dans les deux langues ; moteur coupé, elle est posée sans le nom du dossier, et
      « Le même fichier » affiche l'erreur et laisse la question. Fermer le document sans
      répondre : rouvert après enregistrement, il est une copie et n'est plus questionné.
- [ ] **La ligne « Certimens a été mis à jour »** : ouvrir le volet (ce qui enregistre le
      build vu), republier le site avec un autre build, rouvrir le volet. La reprise de cache le
      recharge, puis la ligne s'affiche une fois — et une seule, même avec deux documents
      ouverts, qui partagent ce `localStorage`.

- [ ] **La suspension survit au redémarrage de Word**, et elle est globale : les deux documents
      ouverts la voient.
- [ ] **Les compteurs de l'agent** ([docs/complement-word.md](../docs/complement-word.md#ce-que-le-complément-dit-de-lui-même)) :
      `POST /faro/agents` part dans l'onglet réseau du volet, au plus tous les quarts
      d'heure **pour tous les documents ouverts ensemble**, **avec** `Authorization: Bearer`
      (le jeton du volet) et **sans** `X-Certimens-Agent`, avec un corps Faro dont la mesure
      `agent.counters` porte les compteurs et un `context` juste pour la plateforme (`host` `Word` ou `Word Online`,
      `host_version`, `os` absent sur le web) — plus `"exceptions":[…]` quand une erreur de nos
      scripts a été gardée, dont les `frames` ont pour `filename` des noms de fichiers nus du
      volet (`agent.js`), jamais une adresse, et dont `value` est vide, sur chaque plateforme
      (pile V8 sous Windows et en ligne, pile Safari sur Mac) — la requête de contrôle CORS
      (`OPTIONS`) est acceptée par le moteur, et il répond 202. Puis
      ce que seul un vrai Word montre : une erreur levée par Office.js lui-même (document fermé
      sous le volet, par exemple) **n'augmente pas** `error.runtime`, alors qu'une exception de
      nos scripts l'augmente — à lire dans `localStorage` (`certimens.telemetry`) depuis les
      outils de développement du volet.
- [ ] **Derrière un portail captif** (le Wi-Fi d'un hôtel ou d'une gare, avant d'avoir accepté
      ses conditions) : écrire, laisser une fenêtre se sceller. Elle **reste en file** — le volet
      dit le moteur injoignable —, `error.not_json` monte dans `certimens.telemetry`, et elle
      part une fois le portail passé. Les tests jouent une réponse HTML écrite à la main ; seul un
      vrai portail dit ce que la *webview* d'Office fait de sa redirection.
- [ ] **Les relevés de la file** : couper le réseau, laisser une dizaine de fenêtres se sceller,
      le rétablir un quart d'heure plus tard — le premier `POST /faro/agents` porte
      `queue.backlog_10` dans ses `values`. Et l'envoi des compteurs abandonne au bout de trente
      secondes derrière un pare-feu qui avale les paquets, comme les autres appels.

- [ ] **Deux documents ouverts, un seul stockage.** Suspendre dans le volet de l'un : le
      bandeau de l'autre le dit aussitôt (évènement `storage` — rien ne prouve ici qu'il
      traverse deux webviews de Word, sur chaque plateforme). Se déconnecter dans l'un pendant
      qu'on écrit dans l'autre : rien ne reste en file pour le compte suivant.
- [ ] **Reprendre après une suspension** : suspendre, taper une phrase, reprendre, taper un mot.
      La fenêtre suivante porte le mot en `type`, pas la phrase en `paste`.
- [ ] **Un fichier qui nomme son document, ouvert avant de se connecter** (ou réseau coupé) :
      une fois connecté, la première fenêtre rejoint le document nommé — pas de second document,
      et la propriété `CertimensEngineDocument` du fichier n'a pas changé.
- [ ] **Un nom déjà pris** : créer depuis le volet un document du nom d'un document existant —
      le volet le dit, et ne crée rien. Laisser la mesure le créer seule pour un second fichier
      du même nom : il arrive sous `Nom (date heure)`, avec ses fenêtres.
- [ ] **Un fichier nommé avec un `%`** (`Rapport 100% final.docx`, sur le bureau) : le volet
      s'ouvre, le nom est le bon, la mesure part.
- [ ] **Signaler un problème**, dans **Word Desktop** (Windows et Mac) : le lien du bas du volet
      ouvre le formulaire d'aide dans le **navigateur du système** (`openBrowserWindow`), pas
      dans une fenêtre d'Office sans barre d'adresse ; le formulaire est en mode « problème »,
      le bloc affiché à part, `host` nomme Word, sa plateforme et son build, `os` le système.
      Dans **Word Online** : un onglet du même navigateur (`window.open`), et `os` vaut
      `unknown`. Ni le nom ni l'adresse du document dans le bloc.
- [ ] **Un moteur qui ne répond pas** (pare-feu qui avale les paquets) : au bout de trente
      secondes le volet le dit, et le bouton de déconnexion répond encore. `AbortSignal.timeout`
      n'existe pas dans les plus vieilles webviews d'Office : y vérifier que rien ne casse.

- [ ] **Ce que le moteur sait, dans le volet.** Les règles et les phrases sont tenues par les
      tests (`tests/agent.test.mjs`, et `browser/tests/ui.test.mjs` pour la fenêtre partagée) ;
      de `taskpane.js`, seul l'appairage est testé (`tests/taskpane.test.mjs`) — le reste de ce
      qu'il branche ne se voit qu'ici.
      - *La file* : couper le réseau, taper, attendre une fenêtre — « N mesures en attente
        depuis HH:MM » et **Envoyer maintenant** sous le message ; réseau rétabli, cliquer : la
        file part sans attendre la minute. Avec **deux documents ouverts**, cliquer dans l'un
        pendant que l'autre envoie ne double rien (même bail).
      - *La déconnexion* : des mesures en attente, cliquer sur l'icône — la question donne le
        nombre, focus sur **Annuler**, Échap annule, et **la fenêtre en cours n'a pas été
        scellée** ; **Se déconnecter** scelle, tente l'envoi, déconnecte. Office bloque
        `confirm()` : vérifier que la question s'affiche bien dans le volet, sur Windows, Mac et
        le web.
      - *L'échéance du jeton* : la ligne sous le compte à moins de quatorze jours ; sur un
        stockage appairé avant cette version, elle apparaît d'elle-même peu après l'ouverture
        du volet (un seul `GET /api/auth/tokens` dans l'onglet réseau), y compris dans le volet
        d'un **second document** déjà ouvert.
      - *Un compte dispensé* : la ligne « dispensé de mesure », aucun `POST …/metrics`, jamais
        « Mesures à jour. » ; la dispense levée, rouvrir le volet la retire.
      - *`Retry-After`* : derrière un `429` qui en porte un, « nouvel essai à HH:MM », aucun
        essai avant dans aucun volet, et un sondage d'appairage qui attend le délai dit.
      - *Le document* : « Dernière mesure reçue par Certimens : … » et « archivé ».
      - *Les devoirs* : un devoir dont la classe a été archivée apparaît grisé, « fermé, rendu
        impossible » ; un examen chronométré dit sa durée et qu'il se passe dans l'éditeur
        Certimens, et reste sélectionnable. Passé le temps de la copie d'examen, envoyer le
        .docx dit « le temps de cet examen est écoulé », pas la phrase anglaise du moteur. Le
        rendu des `<option>` désactivées dans un `<select>` diffère d'une *webview* à l'autre :
        à regarder sur Windows, Mac et le web.

### L'énoncé du devoir — jamais vu dans un vrai Word

Avec un document rendu sur un devoir, dans Word pour Windows, pour Mac et pour le web :

- [ ] Le volet montre **Voir l'énoncé**, et ne le montre pas pour un document rendu sur aucun
      devoir. Déplié : titre, échéance, description **en texte**, bloc défilable.
- [ ] Les deux lectures passent le CORS du moteur depuis l'origine du volet (onglet Réseau des
      outils de la webview) : sinon le volet dit « Énoncé non chargé ».
- [ ] Les pièces jointes sont **nommées** (nom et taille), suivies de la phrase qui renvoie à
      l'espace Certimens ; *Ouvrir le devoir dans Certimens* ouvre la page du devoir dans le
      navigateur, pas dans le volet.
- [ ] **Une épreuve dont l'enseignant a autorisé le complément** (`word` dans les outils de
      l'épreuve) : la ligne du devoir dit « peut s'écrire ici » et l'énoncé dit « Cette épreuve peut s'écrire ici. » puis
      « Les collages sont mesurés et montrés à votre enseignant ; les sorties ne sont pas
      mesurées. » Retiré de la liste,
      la ligne redit « à passer dans l'éditeur Certimens » et l'énoncé « Cette épreuve s'écrit dans l'éditeur Certimens. Écrire ici sera
      signalé à votre enseignant. » — ou nomme les autres outils autorisés.
- [ ] **Une épreuve qui retient la copie, contre un vrai moteur** : copie verrouillée par
      l'enseignant, épreuve en pause, épreuve pas lancée. Rendre ou déposer dit la phrase de
      chacune (« Votre copie est verrouillée : votre enseignant doit la débloquer. »,
      « L'épreuve est en pause. », « L'épreuve n'a pas encore commencé. »), jamais l'anglais du
      moteur ; l'état d'envoi ne vire pas au rouge, et les mesures continuent de partir.
- [ ] Une épreuve pas commencée : « L'épreuve n'a pas encore commencé. ».

### Quand le parcours de l'étudiant change

- [ ] **Les notes aux relecteurs d'AppSource** (`store/appsource/README.md`) rejouées geste par
      geste. Microsoft relit à la main, en quelques jours, et un champ déplacé les périme sans
      qu'aucun test n'échoue.
- [ ] **Le clavier et le lecteur d'écran** dans le volet : il est étroit, et c'est là que les
      pièges d'ordre de tabulation se voient. À écouter avec Narrateur ou NVDA (Windows) et
      VoiceOver (Mac) : les messages annoncés, le code d'appairage dit avec le lien qui reçoit
      le focus, et surtout **le focus qui ne quitte jamais le document** quand l'appairage
      aboutit pendant que l'étudiant écrit (`keepFocus` ne bouge rien si le volet n'a pas le
      clavier — à vérifier dans Word sur le web, où le volet est une iframe).
- [ ] **Les thèmes d'Office** : le volet choisit son thème par `prefers-color-scheme`. À
      regarder sous Office noir avec un système clair, et l'inverse, puis sous un thème de
      contraste de Windows : le volet doit rester lisible dans les quatre cas, même quand il
      ne prend pas le thème d'Office.
- [ ] **CORS** : le moteur doit autoriser l'origine GitHub Pages du complément, sur `/api` et
      sur `/faro/agents` (en-têtes `Authorization` et `Content-Type`). Un changement d'adresse
      du site est un changement des deux côtés.

### Deux chantiers connus, qui attendent un vrai Word

- [ ] **Vérifier le volet sur `certimens.fr`.** Le site est servi sous le domaine du site
      vitrine, origine que le volet partage avec lui et avec tout dépôt Pages du compte : le
      jeton vit dans le `localStorage` de cette origine (choix assumé, voir
      `docs/complement-word.md`). À vérifier dans un vrai Word avant la première release : le
      manifest construit nomme bien `https://certimens.fr/plugins/word/` partout, le volet se
      connecte, et les compteurs partent (le moteur autorise cette origine en CORS).
- [ ] **Poser une CSP sur `taskpane.html`.** C'est la seule des quatre fenêtres web des agents qui
      n'en a aucune. Elle n'est pas posée parce qu'elle ne se vérifie nulle part ici — Office.js
      ne s'exécute que dans Word, et cet agent n'a pas de `test-host` : une directive trop
      étroite casserait le volet de tous les étudiants à la fois. À poser et à éprouver dans un
      vrai Word, en même temps : `script-src` doit nommer `https://appsforoffice.microsoft.com`
      et porter l'empreinte du script *inline* de reprise de cache, calculée au build (son
      contenu change à chaque version) ; `style-src` a besoin de `'unsafe-inline'` tant que les
      pages portent des attributs `style` ; `connect-src` doit laisser passer l'adresse d'un
      moteur que l'étudiant peut changer. **Elle ne remplace pas le point ci-dessus** : une CSP
      sur cette page n'empêche pas une autre page de la même origine de lire son `localStorage`.
