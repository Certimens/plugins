# Ce qui reste à vérifier à la main — extension LibreOffice

Ce fichier est à la racine de l'agent : il n'est, par construction, jamais livré dans le `.oxt`.

## Ce qui est déjà tenu par les tests

| Commande | Ce qu'elle voit |
| --- | --- |
| `make test` | les règles de comptage, la fenêtre telle qu'elle part (déroulé et forme de chaque suite, silences, rythme, texte, session et cumuls — et chaque relation que le moteur recoupe, sur des séances jouées), l'envoi au moteur sur un vrai corps HTTP (file, `offline`, ordre des clés à chaque niveau, lots, fenêtre refusée abandonnée — `413` compris —, entrée de file d'une autre forme jetée), les compteurs que l'agent tient sur lui-même (comptes, plafond, quart d'heure, remise à zéro sur un `2xx` seulement, corps et en-têtes de l'envoi ; le détail des échecs — `429`, réponse qui n'est pas le JSON du moteur, délai, DNS, TLS, connexion refusée —, les fenêtres abandonnées par code, les relevés de file et d'horloge pris une fois par envoi dû, `sensor.unavailable` une fois par document) et les erreurs qui partent avec eux (frames de l'extension seulement, sous leur nom nu, jamais le message ; dix au plus ; oubliées avec les compteurs), le lien « Signaler un problème » (forme, ordre des clés, `unknown`, plafond, moteur refusé, ce qui n'y est jamais) et le bouton qui l'ouvre (`SystemShellExecute`, `URIS_ONLY`), la liste des devoirs (échu, fermé — `mine_can_hand_in` —, examen chronométré ; refus à la sortie ; `exam_time_over` reformulé), ce que la fenêtre Certimens dit du compte et de la file (expiration du jeton gardée, relue une fois et annoncée quatorze jours avant ; compte dispensé qui ne met rien en file ; fenêtres en attente et depuis quand ; `Retry-After` lu, borné, tenu par la boucle et ignoré par « Envoyer maintenant » ; dernière mesure reçue et document archivé) et où elle le montre, sur des doublures de `uno` (lignes propres, bouton hors du fil de l'interface, question avant une déconnexion), le dictionnaire — **sans LibreOffice**, où une épreuve s'écrit d'après la liste de l'enseignant (`exam.agents`) et les trois refus d'une épreuve qui retient la copie (dits, jamais comptés), l'énoncé du devoir (`tests/test_statement.py` : la description convertie en texte sur les cas communs aux cinq agents ; les lectures sur un vrai corps HTTP — 404, 403, épreuve pas commencée, pièce jointe en octets, trop lourde, page à sa place ; la fenêtre de l'énoncé et l'ouverture d'une pièce jointe, sur des doubles d'UNO) |
| `make test-host` | un **vrai LibreOffice**, en conteneur : le `.oxt` s'installe, le bureau liste l'extension, il enregistre le composant `fr.certimens.Agent`, celui-ci démarre comme au lancement (`XJob.execute`), la version de LibreOffice que lit « Signaler un problème » se lit dans sa configuration et écrit son état dans le profil, **la boîte de question d'une déconnexion** (`MessageBoxType.QUERYBOX`, Oui/Non) se construit sur une vraie fenêtre — construite et relue, jamais exécutée —, un document déjà identifié se rouvre et **l'agent s'y branche** — il en retient le titre —, **le compte de Writer est bien la longueur du corps du texte** sur des paragraphes simples (ce dont dépend la portée du texte) ; puis, Writer relancé sur un **écran virtuel** (Xvfb) et de **vraies touches et de vrais clics** envoyés par `xdotool`, l'agent appairé à un moteur qui ne répond pas garde ses fenêtres en file, où la suite les lit : **une touche arrive au gestionnaire avant que le curseur bouge**, un déplacement (Ctrl+Fin, puis un clic) qui laisse le curseur à la fin du texte n'est ni un saut ni le début d'une reformulation, `caret_at_end` répond juste sur des paragraphes vides, un tableau, une note et un cadre, Ctrl+A, Ctrl+C puis Ctrl+V est reconnu comme le texte de l'étudiant, **le texte qu'une touche va retirer se lit bien avant qu'elle agisse** — treize Retour arrière puis une autre formulation, deux mots effacés d'un coup (Ctrl+Retour arrière, lus après coup dans leur paragraphe), une sélection faite à Maj+flèche puis remplacée : `counts.rewrites` vaut ce que la règle dit —, et *Enregistrer sous* lève `OnSaveAsDone`, fait suivre les fenêtres en file et le dossier au nouveau fichier — l'ancien, rouvert, reçoit une identité neuve ; enfin l'extension se désinstalle |

Deux limites à connaître :

- **L'écran du conteneur est virtuel, et son clavier aussi.** La seconde moitié de la suite
  lance Writer sous Xvfb et tape avec `xdotool` : c'est le chemin d'un vrai clavier X11 jusqu'au
  `XKeyHandler`, mais **sous X11 seulement**, sans gestionnaire de fenêtres, sur un document de
  deux paragraphes et pour quelques gestes. Wayland, Windows et macOS livrent les touches
  autrement (répétition automatique, AltGr, Cmd), et une vraie séance de rédaction n'a rien à
  voir avec dix touches : la mesure reste à vérifier à la main, première ligne ci-dessous.
- **La version testée est celle de Debian** (LibreOffice 7.4), pas la minimale déclarée par
  `description.xml` (7.0) ni celle qu'un étudiant aura.

## À faire à la main

### Avant chaque release

- [ ] **Le capteur, dans une vraie fenêtre Writer** : taper, effacer, coller, cliquer, et
      vérifier que les suites du déroulé (`runs`) et les `counts` suivent. C'est le trou
      principal de l'automatisation ci-dessus, et le cœur de l'agent.
- [ ] **La matière réécrite** (`counts.rewrites`, lue en mode debug) **sous Windows et macOS,
      et sous Wayland** : effacer une proposition au Retour arrière **maintenu** puis écrire
      autre chose ; sélectionner à la souris et taper par-dessus ; effacer mot par mot
      (Ctrl+Retour arrière, **Option**+Retour arrière n'étant pas lié dans Writer) ; annuler par
      le menu au milieu d'un remplacement (rien n'est compté). `make test-host` le tient sous
      X11, touche par touche ; il ne dit ni si chaque **répétition** d'une touche maintenue
      arrive ailleurs avant que Writer agisse, ni ce que `KeyChar` porte pour un caractère
      composé (touche morte, palette d'accents de macOS, IME) — le remplacement est fait de ces
      caractères. Vérifier aussi qu'un Retour arrière ne saccade pas dans un tableau ou une
      note : c'est là que la lecture du caractère voisin sort du corps du texte. Son coût dans
      LibreOffice même n'a pas été mesuré, seulement à travers le pont UNO du conteneur (3 ms,
      qui est le coût du pont).
- [ ] **Le corps, contre un vrai moteur** : une séance courte — frappe, silence de deux secondes,
      collage, enregistrement — doit être acceptée (201) fenêtre après fenêtre, sans `400`. Les
      tests jouent le moteur par une doublure qui ne valide pas le corps ; seul le moteur dit
      qu'une clé est de trop.
- [ ] **Le collage, au clavier puis par le menu** : Ctrl/Cmd+V, Maj+Inser, et *Édition ▸ Coller*
      doivent donner **le même** chiffre — une frappe pour son propre texte qui revient, aucune
      pour un texte venu d'ailleurs. C'est `sensor.py` qui reconnaît ces touches et les classe en
      `PASTE` ; `make test` ne voit que la suite de la règle, la catégorie lui étant donnée toute
      faite. Sur un Mac, la même chose avec Cmd : `MOD1` *est* Cmd, et rien d'autre ne le dit.
- [ ] **Les relâchements de touches**, que seul un vrai clavier livre : taper une phrase,
      maintenir une lettre deux secondes, puis lire la fenêtre partie (mode debug).
      `dwell.bins` doit porter à peu près autant de valeurs que de frappes `type`, la touche
      maintenue une seule valeur dans la dernière tranche, et jamais plus de valeurs que de
      frappes. À refaire
      sous **X11, Wayland, Windows et macOS** : la répétition automatique n'y arrive pas de la
      même façon, et c'est `sensor.py` qui les réconcilie.
- [ ] **AltGr sous Windows** : taper `@`, `#` ou `€` au milieu d'un mot ne doit **pas** couper
      la suite `type` du déroulé. Le capteur lit Ctrl+Alt comme une frappe qui écrit ; ce que
      LibreOffice livre réellement pour AltGr sous Windows n'a pas été observé.
- [ ] **La portée du texte sur un vrai mémoire** : notes de bas de page, titres numérotés,
      tableau, cadre. Le bloc `text` doit se réduire à `{len}` quand le compte de Writer et le
      corps du texte diffèrent, et porter la portée sinon — et la frappe ne doit pas saccader sur un document de
      deux cent mille caractères, la lecture du corps étant faite toutes les cinq secondes sur
      le fil de l'interface. Son coût côté LibreOffice n'a pas été mesuré, seul celui de la
      comparaison l'a été.
- [ ] **Les fenêtres UNO** : la fenêtre Certimens, l'appairage, et les aides au survol
      (`HelpText`) — elles remplacent les icônes des autres agents, qui n'existent pas
      ici. Vérifier qu'aucune ne s'ouvre vide ni ne tombe.
- [ ] **« Signaler un problème »**, depuis la fenêtre de connexion puis depuis celle du
      document : le bouton est sous la ligne de message, son aide au survol s'affiche, et le
      **navigateur du système** s'ouvre sur le formulaire d'aide de l'espace Certimens, **en
      mode « problème »**, le bloc affiché à part avec ses onze lignes (`host: LibreOffice
      7.x.y.z`, jamais de jeton, d'e-mail ni de nom de document). Le refaire après une erreur
      (moteur injoignable) : le bouton est juste sous le message. `make test` vérifie le lien
      et l'appel à `SystemShellExecute` sur des doublures, `make test-host` la lecture de la
      version ; que le navigateur s'ouvre, et sur la bonne page, aucun test ne le voit.
      **Sous macOS et Windows aussi** : `SystemShellExecute` y passe par le système, et un
      fragment encodé (`%0A`, `%3A`) doit arriver intact au navigateur.
- [ ] **Les lignes du compte et de la file, dans la vraie fenêtre** — `make test` tient les
      règles et l'endroit, sur des doublures ; ce qu'on **voit** ne se vérifie qu'ici :
  - **le jeton qui expire** : dans `certimens.json` (LibreOffice fermé), mettre
    `config.tokenExpiresAt` à une date dans cinq jours, puis à demain. La ligne d'avertissement
    est sous « Connecté : … », **entière** (trois lignes réservées : aucun mot coupé, en
    français comme en anglais), et elle y reste quand la ligne de message change. Supprimer la
    clé : à l'ouverture suivante, l'agent la relit une fois (`GET /api/auth/tokens`) et la
    fenêtre se rouvre d'elle-même si l'avertissement s'applique. Se reconnecter l'efface ;
  - **le compte dispensé** : avec un compte que le moteur dit `measurement_exempt`, la ligne
    « dispensé de mesure » est là, la file reste vide pendant qu'on écrit, et rien ne part ;
    la dispense levée côté moteur, la ligne disparaît à l'ouverture suivante de la fenêtre et
    les fenêtres repartent ;
  - **la file** : réseau coupé, écrire une minute, ouvrir la fenêtre — « N mesures en attente
    depuis HH:MM » et le bouton *Envoyer maintenant* (absent quand rien n'attend, son aide au
    survol présente). Réseau rétabli, le bouton vide la file **sans figer Writer** et la ligne
    s'efface. Le lendemain, la ligne porte la date ;
  - **la question avant de se déconnecter** : avec des fenêtres en attente, *Se déconnecter*
    ouvre une boîte Oui/Non qui dit leur nombre ; **Entrée et Échap répondent non** et rien
    n'est effacé. `make test-host` construit la boîte sans l'exécuter : le bouton par défaut
    et la modalité au-dessus de la fenêtre Certimens ne se voient qu'à la main, **sous macOS
    et Windows aussi** ;
  - **`Retry-After`, contre un vrai moteur** : provoquer un `429` (ou un `503` de maintenance)
    porteur de l'en-tête ; la ligne dit « nouvel essai à HH:MM », aucune requête ne part
    avant, *Envoyer maintenant* en envoie une tout de suite. Pendant un appairage limité par
    le débit, la fenêtre attend la durée demandée au lieu de son intervalle. La doublure
    envoie l'en-tête qu'on lui dit ; seul le moteur (et ce qui est devant lui) dit lequel
    arrive vraiment ;
  - **ce que le moteur a reçu** : après quelques fenêtres parties, rouvrir la fenêtre — « Dernière
    mesure reçue par Certimens : … » en **heure locale** ; archiver le document dans l'espace
    Certimens, rouvrir : la ligne « archivé » est là. Le format de date suit la langue du
    compte, mais le nom du mois en anglais (`%b`) suit la locale du Python de LibreOffice.
- [ ] **Le menu Certimens** (`Addons.xcu`) et la **barre d'info** d'un document non encore lié :
      les deux chemins qui appellent `service:fr.certimens.Agent?open`.
- [ ] **Un document repris d'un éditeur à l'autre** : écrire dans un `.odt` suivi par
      l'extension, l'enregistrer en `.docx`, l'ouvrir dans Word avec le complément. Word doit
      poursuivre **le même** document Certimens, et non en ouvrir un second. Puis dans l'autre
      sens, un `.docx` écrit dans Word et rouvert dans Writer : la barre d'info nomme le
      document repris, à la place de l'invite de liaison. C'est le seul endroit où les deux
      agents se rencontrent, et ils ne se rencontrent que dans le fichier.
- [ ] **Les deux propriétés sont là, et lisibles** : *Fichier ▸ Propriétés ▸ Propriétés
      personnalisées* montre `CertimensDocumentId` et `CertimensEngineDocument`. La seconde
      n'apparaît qu'une fois le document Certimens créé.
- [ ] ***Enregistrer sous* par la boîte de dialogue** : ouvrir `A.odt` suivi, *Fichier ›
      Enregistrer sous* `B.odt`, écrire. Les fenêtres vont au **même** dossier, renommé « B » ;
      fermer, rouvrir `B.odt` : toujours le même dossier, sans barre d'info. Rouvrir `A.odt`
      (laissé derrière) : un document neuf, et la barre d'info de liaison. `make test-host` le
      fait par `storeAsURL`, pas par la boîte de dialogue ; refaire aussi avec un enregistrement
      au format `.docx` (la boîte demande de confirmer le format).
- [ ] **Un document créé depuis un modèle suivi** (`.ott`, *Nouveau › Modèles*) : il reçoit son
      propre document Certimens, et le modèle garde le sien.
- [ ] ***Enregistrer une copie*** : la copie, rouverte, reçoit son propre document Certimens ;
      le document ouvert garde le sien.
- [ ] **La fin du texte, au vrai clavier et à la vraie souris** : écrire trois paragraphes,
      remonter au milieu (clic), revenir à la fin par Ctrl+Fin puis par un clic sous le texte,
      continuer d'écrire. La fenêtre partie (mode debug) ne compte qu'**un** saut (le clic au
      milieu) et aucune reformulation pour ce qui suit le retour à la fin. Refaire en finissant
      dans un tableau, une note de bas de page et un cadre : là, le retour compte (le curseur
      n'est pas dans le corps du texte). Puis Maj+Haut depuis la fin : compté.
- [ ] **Une copie massive ne fige pas Writer** : Ctrl+A puis Ctrl+C sur un mémoire de deux cent
      mille caractères, sur un poste modeste. La frappe reprend aussitôt (les empreintes sont
      calculées sur un autre fil), et un Ctrl+V immédiat est bien une restitution (`self`), pas
      un collage. Seule la lecture de la sélection reste sur le fil de l'interface, et son coût
      côté LibreOffice n'a pas été mesuré.
- [ ] **Les compteurs de l'agent, contre un vrai moteur** : un démarrage puis un appairage
      doivent faire partir, dans le quart d'heure, un `POST /faro/agents` portant le jeton de
      l'agent (`Authorization: Bearer`, sans `X-Certimens-Agent`) que le receveur accepte (`202`) avec `installed` ou `updated` et `started`, et dont le `context`
      nomme la suite et sa version comme le fait sa boîte « À propos » (à refaire une fois sous
      Collabora Office ou OpenOffice : `ooName` doit suivre). La doublure des tests répond ce
      qu'on lui dit ; seul le moteur dit si la route existe et si le corps lui convient. Puis débrancher le réseau, écrire une minute, rebrancher : `network.failure`
      doit arriver au rapport suivant. Enfin une exception levée dans un écouteur de l'extension
      installée : son `fonction@fichier.py:ligne` doit arriver dans `exceptions` (frames `function`,
      `filename`, `lineno`), sans le chemin du profil — les tests le vérifient depuis un checkout, pas depuis un `.oxt` déployé.
- [ ] **L'appairage complet** avec un vrai compte : le code, la confirmation dans l'espace
      Certimens, le retour. Aucun mot de passe nulle part.
- [ ] **La suspension survit au redémarrage de LibreOffice**, et son message reste affiché —
      c'est le seul agent sans bandeau permanent, son message *est* l'affichage de l'état.
- [ ] **La version minimale déclarée** (`LibreOffice-minimal-version` de `description.xml`) :
      installer le `.oxt` sur cette version-là au moins une fois par cycle. Le conteneur en
      teste une autre.

- [ ] **La mise à jour depuis le gestionnaire d'extensions**, et c'est la vérification que rien
      d'autre ne fait : installer le `.oxt` d'une version publiée, puis *Outils › Gestionnaire
      des extensions › Vérifier les mises à jour*. La version du flux doit être proposée, le
      `.oxt` se télécharger depuis la release GitHub et s'installer. Un flux qui ne répond pas,
      une adresse de téléchargement fausse ou un identifiant qui ne correspond pas se voient
      **là et nulle part ailleurs** : aucun test ne joint le réseau, et le gestionnaire ne dit
      rien quand il ne trouve rien. Vérifier aussi ce que `curl` renvoie sur
      `https://certimens.fr/plugins/libreoffice/update.xml`.

- [ ] **La ligne « Certimens a été mis à jour »** apparaît une fois dans la fenêtre Certimens
      après cette mise à jour, et le bouton ouvre bien les notes de release dans le navigateur.

- [ ] **Les lettres accentuées en roulé** : taper vite « déçu », « élève », « où ça » sur un
      clavier français. Autant de frappes que de touches — ces lettres arrivent sans code de
      touche, et deux d'entre elles enchaînées passaient pour une touche maintenue.
- [ ] **Maj+Inser sur une sélection** : une révision, comme Ctrl+V — pas deux.
- [ ] **Se déconnecter en pleine phrase** : la fenêtre en cours part avant la révocation (elle
      est côté moteur), et rien n'attend dans `certimens.json` pour le compte suivant.
- [ ] **Fermer la fenêtre pendant l'appairage**, juste après avoir confirmé le code : l'extension
      reste déconnectée et le jeton n'est plus dans la liste de l'espace Certimens.
- [ ] **Se déconnecter, profil en lecture seule** : la fenêtre dit que la session peut revenir.
- [ ] **Un fichier qui nomme son document, ouvert avant de se connecter** : une fois connecté,
      la première fenêtre rejoint le document nommé, et la barre d'information le dit.
- [ ] **Un nom déjà pris**, par les deux chemins : depuis la fenêtre Certimens (c'est dit, rien
      n'est créé) et par la mesure seule (le document arrive sous `Nom (date heure)`).
- [ ] **HTTPS sur macOS et Windows** : appairer contre le moteur de production. Le Python
      embarqué par LibreOffice n'y trouve pas toujours un magasin de certificats, et chaque
      appel serait alors compté en `network.failure` sans autre signe — et, depuis que l'échec
      se détaille, en `network.tls` : c'est ce mot qui doit arriver au rapport suivant, et pas
      un autre. Les tests le tiennent sur des erreurs construites ; seul un vrai poste dit
      laquelle le Python embarqué lève.
- [ ] **La liste des devoirs contre un vrai moteur** : un devoir échu, un devoir dont la classe
      a été archivée (`mine_can_hand_in` à `false`) et un examen chronométré. Chacun dit sa
      porte sur sa ligne ; les deux premiers sont refusés au clic avec leur phrase, l'examen
      se rend. Puis, l'examen écoulé, le rendu doit répondre la phrase de `error.examTimeOver`
      et non celle, en anglais, du moteur.

- [ ] **Le clavier et le lecteur d'écran** dans les deux fenêtres (Orca sous Linux, NVDA sous
      Windows, VoiceOver sous macOS). Les tests tiennent l'ordre des contrôles et le focus
      demandé, pas ce que la boîte à outils en fait : la fenêtre de connexion s'ouvre sur *Se
      connecter* ; le code arrive dans un champ en lecture seule **qui prend le focus et est
      lu avec son libellé** ; Tab parcourt tout de haut en bas ; Échap ferme. Le message d'état
      n'est **pas** annoncé quand il change (un dialogue UNO n'a pas de zone vivante) : noter
      ce que le lecteur d'écran en dit, c'est la limite connue.

### L'énoncé du devoir — jamais vu dans un vrai LibreOffice

Les tests le tiennent sur des doubles d'UNO ; `make test-host` ne l'ouvre pas. Avec un document
rendu sur un devoir :

- [ ] La fenêtre du document montre **Voir l'énoncé**, et pas pour un document rendu sur aucun
      devoir (ni trou ni bouton mort à sa place — noter ce que laisse le bouton masqué).
- [ ] **La fenêtre de l'énoncé n'est pas modale** — le point le moins sûr, jamais vu tourner :
      *Voir l'énoncé* ferme la fenêtre du document et ouvre l'énoncé ; **on tape dans Writer
      pendant qu'il est ouvert**, et les frappes sont mesurées ; la fenêtre reste au-dessus du
      document (noter ce qu'elle fait quand Writer reprend le focus, sous chaque système).
- [ ] Elle se ferme par *Fermer*, par sa barre de titre, **avec le document**, et à la
      déconnexion (qui la détruit depuis un autre fil que celui de l'interface) — sans exception
      dans le journal ni fenêtre fantôme. *Voir l'énoncé* une seconde fois remplace la première.
- [ ] La fenêtre de l'énoncé : le champ est en lecture seule, **défile** (propriété `VScroll`
      acceptée par la boîte à outils), reçoit le focus à l'arrivée de l'énoncé et est lu avec
      son libellé ; le texte n'a aucune balise. Sans pièce jointe, ni liste ni bouton.
- [ ] *Ouvrir la pièce jointe* sur un PDF : la visionneuse du système s'ouvre.
      `SystemShellExecute` avec `URIS_ONLY` accepte-t-il une adresse `file://` sur ce système ?
      S'il refuse, la fenêtre dit « Pièce jointe non ouverte : … » : le noter, c'est le point le
      moins sûr, sous Linux, Windows et macOS.
- [ ] Un type non ouvert (`.exe` joint par un moteur de test) : rien n'est téléchargé, la phrase
      renvoie à l'espace Certimens.
- [ ] **Une épreuve dont l'enseignant a autorisé l'extension** (`libreoffice` dans les outils de
      l'épreuve) : la ligne du devoir dit « peut s'écrire ici » et l'énoncé dit « Cette épreuve peut s'écrire ici. » puis
      « Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant. » Retiré de la liste,
      la ligne redit « à passer dans l'éditeur Certimens » et l'énoncé « Cette épreuve s'écrit dans l'éditeur Certimens. Écrire ici sera
      signalé à votre enseignant. » — ou nomme les autres outils autorisés.
- [ ] **Une épreuve qui retient la copie, contre un vrai moteur** : copie verrouillée par
      l'enseignant, épreuve en pause, épreuve pas lancée. Rendre ou déposer dit la phrase de
      chacune (« Votre copie est verrouillée : votre enseignant doit la débloquer. »,
      « L'épreuve est en pause. », « L'épreuve n'a pas encore commencé. »), jamais l'anglais du
      moteur ; l'état d'envoi ne vire pas au rouge, et les mesures continuent de partir.
- [ ] Une épreuve pas commencée, un devoir pas encore commencé : la phrase de chacun, dans le
      champ.

### Hors Linux

- [ ] **macOS et Windows** : le `.oxt` est le même, le Python embarqué par LibreOffice ne l'est
      pas, et les chemins du profil non plus.

### Au dépôt

- [ ] **extensions.libreoffice.org** se remplit à la main — le site n'a pas d'API. La licence
      s'y choisit dans une liste, et la fiche (`store/`) doit dire la même chose que le code sur
      ce qui est collecté.
