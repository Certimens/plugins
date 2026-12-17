# Ce qui reste à vérifier à la main — extension VS Code

Ce fichier est à la racine de l'agent : il n'est, par construction, jamais livré dans le `.vsix`
(`.vscodeignore` n'y laisse entrer que ce qu'il nomme, et `tests/package.test.mjs` compare ce que
vsce emballerait à la liste exacte).

## Ce qui est déjà tenu par les tests

| Commande | Ce qu'elle voit |
| --- | --- |
| `make test` | l'hôte sur un double de l'éditeur (`tests/editor-double.mjs` : ce que la barre d'état dit du fichier au premier plan, la commande d'exclusion, un notebook mesuré comme un fichier — décalages, cellules ajoutées, sorties, texte brut), le capteur (les suites, les silences, la portée du texte, les cumuls de session), l'envoi au moteur (file, `offline`, ordre des clés du corps, paquets, refus abandonnés), les compteurs que l'agent tient sur lui-même (mots, plafond, cadence, corps Faro avec le jeton en `Authorization` et sans en-tête d'agent, 401 qui garde les compteurs sans déconnecter, contexte de l'hôte, frames relues, codes de retour), le panneau (dont le lien *Signaler un problème*, qui ne fait que poster un message, et le bouton des notifications d'erreur), le lien de signalement (forme, ordre des clés, `unknown`, ni jeton ni e-mail ni chemin même présents, borne de 1 500 caractères, moteur refusé), le dictionnaire, où une épreuve s'écrit d'après la liste de l'enseignant (`exam.agents`) et les trois refus d'une épreuve qui retient la copie (dits, jamais comptés), l'énoncé du devoir (`tests/statement.test.mjs` : la description convertie en texte sur les cas communs aux cinq agents, la page affichée, les lectures et ce que répond le moteur — 404, 403, épreuve pas commencée, énoncé vide, pièces jointes —, la commande sur le double de l'éditeur, et une pièce jointe écrite puis passée à `openExternal`, ou refusée pour son type) |
| `make test-host` | un **vrai VS Code**, à la version **minimale** déclarée par `engines.vscode` : l'extension s'active, suit le réglage de télémétrie de l'éditeur (lancé avec `--disable-telemetry`, elle ne compte rien), toutes les commandes du manifest sont enregistrées, le réglage est lisible, le SecretStorage répond, le panneau s'ouvre, *Certimens : signaler un problème* passe à `openExternal` (remplacé le temps du cas) un lien en chaîne, au bon format, un document modifié pour de vrai ne fait rien jeter, et, un dossier ouvert, la file s'écrit dans un fichier du dossier de stockage de l'espace de travail. Pour les collages : la surveillance s'enregistre sans jeter, un vrai collage par `editor.action.clipboardPasteAction` arrive intact, annoncé, et part en `paste` ; une édition par l'API et un extrait (`insertSnippet`) partent en `suggest` ; et le texte que le capteur suit de modification en modification reste celui de l'éditeur (décalages, plusieurs modifications dans un même évènement), un mot effacé puis remplacé y étant compté en matière réécrite. **La barre d'état** dit, pour un fichier du projet, un fichier exclu, un fichier hors projet et un fichier jamais enregistré, la raison attendue ; *exclure ce fichier* écrit le chemin relatif dans les réglages du dossier, retire le capteur, puis le reprend, et ne touche à rien pour un fichier exclu par un motif livré. **Un vrai notebook** (`.ipynb`, par l'extension intégrée de l'éditeur) : des touches tapées pour de vrai (`type`, `deleteLeft`) dans sa troisième cellule, un seul capteur au nom du notebook, `text.len` égal au texte des cellules, un mot remplacé compté en matière réécrite derrière deux cellules dont une vient de grandir, une cellule ajoutée (`NotebookEdit`) puis une sortie retirée (`notebook.cell.clearOutputs`, sur un notebook enregistré avec une sortie — aucun noyau dans le conteneur) qui retirent `counts.rewrites` de leur fenêtre et pas de la suivante, et un collage réel dans une cellule qui part en `paste`, une édition en `suggest` |

`make test-host` répond à « est-ce que ça s'installe et fait quelque chose ». Il ne regarde
rien : le panneau s'ouvre, personne ne dit qu'il est lisible.

Et le **SecretStorage y est celui d'un Linux sans trousseau** : le conteneur n'en a pas, donc
l'éditeur est lancé avec `--password-store=basic`, qui est le repli réel de VS Code dans ce cas.
Le chemin éprouvé est donc un vrai chemin, mais pas celui d'un poste de bureau — gnome-keyring,
KWallet, le Trousseau macOS et DPAPI restent à vérifier à la main.

## À faire à la main

### Avant chaque release

- [ ] **Le `.vsix` installé depuis le fichier** (`Extensions : Install from VSIX…`), pas le
      dossier de développement. C'est ce que `.vscodeignore` décide ; le test compare des noms de
      fichiers, pas ce que l'éditeur en charge, et une ressource oubliée
      s'y voit — pas avant.
- [ ] **L'appairage complet** avec un vrai compte : la commande *Certimens : se connecter*, le
      code, la confirmation dans l'espace Certimens, le retour. Aucun mot de passe nulle part.
      C'est aussi le seul moment où le **trousseau du système** est éprouvé : fermer l'éditeur,
      le rouvrir, et vérifier que la session tient. Sur un Linux de bureau, un trousseau
      verrouillé fait échouer la lecture du jeton — le conteneur ne peut pas le voir.
- [ ] **La barre d'état** : son texte au repos, pendant la mesure, hors ligne, en pause ; et ce
      que son clic ouvre. Les icônes `$(…)` ne se rendent que dans l'éditeur.
- [ ] **La barre d'état, fichier par fichier** : un fichier du projet, un fichier de
      `node_modules`, un fichier ouvert depuis un autre dossier (*Fichier › Ouvrir un fichier…*),
      un fichier jamais enregistré (Ctrl+N), une comparaison git. Chacun a son texte et son
      infobulle, et la barre change **en passant de l'un à l'autre**, pas à la frappe. Les tests
      comparent des chaînes ; que l'icône `$(circle-slash)` se rende et que le texte tienne dans
      la barre ne se voit qu'ici.
- [ ] **Exclure, puis mesurer de nouveau**, par la palette, sur un fichier en cours d'écriture :
      la notification, `.vscode/settings.json` du dossier (le chemin relatif ajouté à la liste,
      puis retiré), la fenêtre scellée côté moteur avant l'exclusion et plus rien ensuite. Sur un
      fichier de `dist/` : la notification nomme le motif et rien n'est écrit. Dans un **espace
      de travail à plusieurs dossiers** : le réglage s'écrit dans le dossier du fichier et
      n'exclut rien dans l'autre — le test d'hôte n'ouvre qu'un dossier. Dans un espace **non
      approuvé** (mode restreint) : la notification le dit, rien n'est écrit.
- [ ] **Un notebook avec un vrai noyau** (extension Jupyter, Python installé) : écrire dans
      plusieurs cellules, en exécuter, en ajouter, en déplacer une à la souris, en supprimer une,
      annuler la suppression. Côté moteur : **un seul document**, au nom du `.ipynb`, des
      fenêtres qui se suivent sans se recouvrir, un volume qui est celui du texte des cellules
      (les sorties n'y sont pas). Le test d'hôte n'a aucun noyau : il retire une sortie enregistrée et ajoute
      une cellule par l'API ; une exécution réelle, un glisser-déposer de cellule et l'annulation ne se voient
      qu'ici. Regarder aussi la frappe dans une grande cellule d'un notebook de plusieurs
      centaines de cellules : aucune saccade (le décalage d'une cellule se recalcule à chaque
      frappe, sans lire de texte).
- [ ] **Un notebook : collage, et ce qui n'est pas mesuré.** Ctrl+V dans une cellule →
      `["paste", n]` ; une complétion acceptée → `["suggest", n]` ; coller une **cellule entière**
      (mode commande) → rien de compté. Le même `.ipynb` rouvert en éditeur de texte à côté :
      la barre dit « texte brut non mesuré ». La **fenêtre interactive** de Jupyter : « non
      mesuré ». *Rendre ce fichier* sur un notebook : le refus dit pourquoi, et le panneau
      n'affiche pas le bouton.
- [ ] **Le jeton qui expire** : avec un jeton à moins de quatorze jours de son échéance (ou une
      date avancée côté moteur), une notification au démarrage — une seule — et la ligne dans
      le panneau ; se reconnecter les retire. Sur une installation appairée **avant** cette
      version : la ligne apparaît sans se reconnecter (un appel à `/api/auth/tokens`, un seul).
- [ ] **Un compte dispensé de mesure** (`measurement_exempt` côté moteur) : après un appairage,
      le panneau et la barre le disent, rien n'entre dans `queue.jsonl` en écrivant, rien ne
      part. Lever la dispense côté moteur : elle ne se lève ici qu'au prochain rendu ou au
      prochain appairage — aucun appel ne la surveille, c'est voulu, et c'est à savoir.
- [ ] **La file, visible** : réseau coupé, écrire, puis lire la ligne du panneau (« n mesures en
      attente depuis … », heure seule aujourd'hui, date et heure pour une file de la veille) et
      l'infobulle de la barre. Réseau rétabli, **Envoyer maintenant** (bouton et commande) :
      tout part, le bouton disparaît. Se déconnecter avec une file : la boîte modale, son
      nombre, son bouton ; *Annuler* et Échap ne déconnectent pas.
- [ ] **Un `Retry-After` réel** : faire répondre `429` avec `Retry-After: 120` par le moteur (ou
      un mandataire) à un envoi : le panneau dit l'heure du prochain essai, rien ne part avant,
      *Envoyer maintenant* essaie tout de suite. Pendant un appairage, un `429` avec l'en-tête
      espace le sondage suivant d'autant. Les tests donnent l'en-tête à `fetch` ; que la couche
      placée devant le moteur le transmette ne se voit qu'ici.
- [ ] **« Dernière mesure reçue »** : rendre un fichier déjà mesuré, puis lire le panneau — la
      ligne donne la date de la dernière mesure, en heure locale ; sur un document archivé côté
      moteur, la ligne d'archive.
- [ ] **Le panneau**, à l'œil, en thème clair **et** sombre : il emprunte `ui.css` à l'extension
      navigateur et doit suivre les couleurs de l'éditeur, pas les siennes.
- [ ] **`certimens.exclude` sur un vrai projet** : `node_modules`, `.git`, `dist` ignorés. Un
      document moteur par fichier, et un projet qui en crée trois cents est un bug visible côté
      moteur, pas ici.
- [ ] **La ligne « Certimens a été mis à jour »** : installer un `.vsix`, ouvrir le panneau,
      installer un `.vsix` d'une autre version, rouvrir. La ligne s'affiche une fois ; passer sur
      une autre vue et revenir ne doit pas la redire (l'éditeur reconstruit la webview à chaque
      retour). Le lien doit s'ouvrir dans le navigateur, malgré la CSP du panneau.

- [ ] **La suspension survit au redémarrage de l'éditeur**, et le dit en permanence.

- [ ] **La matière réécrite avec de vraies touches** (`counts.rewrites`). `make test-host` fait
      ses modifications par l'API ; ce qu'il ne voit pas, ce sont les gestes d'un clavier.
      Dans un fichier déjà mesuré depuis une fenêtre au moins : effacer un nom au Retour
      arrière, en taper un autre, déplacer le curseur — la fenêtre suivante (`queue.jsonl`,
      `counts.rewrites`) porte la taille du nom effacé plus celle du nom tapé. À refaire avec
      `Ctrl`+Retour arrière, avec une sélection remplacée en tapant, puis en acceptant une
      complétion à la place (elle ne doit rien ajouter). Et vérifier que la clé **revient** dans
      les fenêtres suivantes après un *Format Document*, un renommage de symbole et un
      enregistrement avec `editor.formatOnSave` : une clé qui disparaît pour de bon dirait que
      le texte suivi ne se retrouve plus égal à celui de l'éditeur.

- [ ] **Les compteurs de l'agent arrivent au moteur** : après l'appairage, attendre un tour de
      boucle (au plus quinze minutes après le précédent envoi), et vérifier côté moteur que
      `POST /faro/agents` a répondu `202` et qu'un `started` est compté pour cette version, et
      `installed` ou `updated` selon le cas, avec l'hôte (`host`, `host_version`, `os`) qu'on
      attend — à refaire dans VSCodium ou Cursor, dont `vscode.env.appName` doit ressortir tel
      quel. Les tests voient le corps que `fetch` reçoit, pas un receveur qui l'accepte. Pour une erreur :
      dans l'extension installée (pas en développement, dont le dossier diffère), provoquer une
      exception d'un écouteur, puis vérifier que la ligne `agent fault` du moteur porte des frames
      `fonction@fichier.js:ligne:colonne` sans aucun chemin.

- [ ] **Le panneau a ses marges.** Sa CSP n'autorise une feuille de style que sous nonce, et
      aucun attribut `style` : un test le refuse dans le HTML généré, mais seul l'œil dit que la
      webview applique bien la feuille (espacement entre les blocs, liste des fichiers mesurés
      bornée en hauteur, lien vers le code d'appairage) — elle s'est affichée sans, longtemps.
- [ ] **Deux fenêtres, un compte.** Écrire dans deux fenêtres de l'éditeur ouvertes sur deux
      dossiers, réseau coupé, puis le rétablir : les fenêtres de mesure des deux partent, aucune
      n'est perdue. Se déconnecter dans l'une : la barre d'état de l'autre le dit dès qu'elle
      revient au premier plan, et sa file ne part pas sous le compte suivant.
- [ ] **Changer de compte pendant un envoi.** Deux fenêtres, une longue file dans la première
      (réseau coupé, plusieurs fichiers), un moteur ralenti ; pendant qu'elle part, se déconnecter
      dans la seconde puis y connecter un **autre** compte : aucun fichier du premier dans l'espace
      du second. Les tests partagent un seul stockage entre deux clients ; ce qu'ils supposent, et
      que seul l'éditeur montre, est qu'une fenêtre voit `accountEpoch` changer **avant** de lire
      le nouveau jeton — deux stockages que VS Code propage chacun de son côté. Continuer ensuite à
      écrire dans un fichier resté ouvert dans la première : une session neuve (`seq` 0).
- [ ] **Se déconnecter pendant un appairage** (le code affiché, puis *se déconnecter* par la
      palette, puis confirmer le code dans l'espace) : l'extension reste déconnectée, et la liste
      des jetons de l'espace n'en garde pas un de plus.
- [ ] **Renommer un fichier mesuré, puis un dossier** dans l'explorateur : côté moteur, le
      document est renommé — pas de second document du nouveau nom.
- [ ] **Une fenêtre distante** (WSL, conteneur de développement ou SSH) : un fichier y est
      mesuré comme un fichier local. Ce cas n'a jamais tourné que sur le papier — l'hôte de
      test est local. Y regarder aussi où va la file : `queue.jsonl` sous le dossier de
      stockage si l'éditeur en donne un chemin local, sinon le `workspaceState` (plus lent,
      mais rien ne se perd).
- [ ] **La file survit à un éditeur tué.** Réseau coupé, écrire quelques minutes dans un
      dossier, tuer l'éditeur (`kill -9`, pas *Quitter*), le relancer, rétablir le réseau :
      tout part, rien deux fois côté moteur, et `queue.jsonl` est vide ensuite. Les tests
      coupent les écritures une à une sous Node ; un vrai arrêt brutal, c'est ici.
- [ ] **Collage ou suggestion, geste par geste** —
      `make test-host` fait un collage par la commande et une édition par l'API, rien de ce
      qu'une main fait. Connecté, ouvrir un fichier du projet, et pour chaque geste ci-dessous
      (un bloc de plus de quinze caractères, chacun dans une fenêtre à lui : attendre deux
      secondes entre deux) regarder la fenêtre scellée — la file (`queue.jsonl`, sous le dossier
      de stockage de l'espace de travail, réseau coupé) ou le corps envoyé côté moteur :
      - Ctrl+V (Cmd+V) → `["paste", n]` ;
      - *Édition › Coller* et *Coller* du menu contextuel → `["paste", n]` ;
      - un bloc glissé depuis **une autre fenêtre** (un navigateur, un autre éditeur) →
        `["paste", n]` ;
      - une complétion IntelliSense de plus de quinze caractères acceptée par Tab ou Entrée, et
        celle qui reprend un préfixe tapé → `["suggest", n]`, aucune suite `erase` ni
        correction pour le préfixe ;
      - une suggestion en ligne d'un assistant (Copilot ou autre) acceptée par Tab, et un bloc
        appliqué depuis sa fenêtre de discussion, si l'un est disponible → `["suggest", n]` ;
      - un extrait de code (`for` + Tab) → `["suggest", n]` ;
      - une ligne du fichier copiée puis recollée → `["other", 1]`, `["self", n]` ;
      - *Coller comme…* (`editor.action.pasteAs`), en prenant son temps dans la liste →
        `["paste", n]`.
      Et à chaque collage : **rien de nouveau à l'écran** — ni widget « coller comme… » qui
      n'apparaissait pas sans l'extension, ni indicateur d'attente, ni délai perceptible. Un
      fichier TypeScript ou Markdown affiche déjà ses propres options de collage : comparer
      avec l'extension désactivée. Puis `editor.pasteAs.enabled` à `false` : Ctrl+V doit
      toujours donner `paste`, et une complétion aussi (l'extension ne sait plus faire la
      différence).
- [ ] **Un collage dans un navigateur** (un codespace ou un code-server ouvert dans un onglet — vscode.dev ne charge pas l'extension, qui n'a pas de point d'entrée web) :
      tout bloc doit partir en `paste` — la commande Coller du menu y écrit le presse-papiers
      sans consulter aucun fournisseur, et l'extension n'y enregistre rien. Et **avec VSCodeVim**
      installé, `p` après un `"+y` : `paste`, jamais `suggest`.
- [ ] **Signaler un problème, jusqu'au formulaire** : la commande, le lien du panneau
      (connecté **et** déconnecté) et le bouton d'une notification d'erreur (moteur coupé,
      *Certimens : rendre ce fichier*) ouvrent le navigateur sur le formulaire d'aide de
      l'espace, en mode « problème », le bloc affiché à part, en clair, avec sa case. Le test
      d'hôte remplace `openExternal` : que le navigateur reçoive le fragment intact — `?`, `=`,
      `&` non encodés — ne se voit qu'ici, et de même sous VSCodium et dans une fenêtre distante,
      où `openExternal` passe par l'interface locale.
- [ ] **La télémétrie suit l'éditeur** : `telemetry.telemetryLevel` à `off`, l'extension ne
      compte plus rien et efface ce qu'elle n'avait pas envoyé (`telemetry` disparaît du
      `globalState` — *Developer: Inspect Extension State*, ou le rapport de *Signaler un
      problème*, dont la ligne `counters` dit `none`) ; remis à `all`, elle recompte. Les tests
      d'hôte ne voient que l'éditeur lancé avec `--disable-telemetry`, pas le basculement.
- [ ] **Un devoir fermé, un examen** : un devoir dont la classe est archivée apparaît dans la
      liste de *rendre ce fichier* avec un cadenas et « fermé, rendu impossible », et le choisir
      dit « vous n'êtes pas rattaché à ce devoir » ; un examen chronométré dit sa durée et qu'il
      se passe dans l'éditeur Certimens, et se choisit ; une copie d'examen au temps écoulé dit
      « le temps de cet examen est écoulé ».
- [ ] **Un lien dans une notification** : nommer un devoir `[x](command:workbench.action.quit)`
      côté moteur, rendre un fichier pour ce devoir — la notification affiche le texte, sans
      lien cliquable.

### L'énoncé du devoir — jamais vu dans un vrai VS Code

Les tests le tiennent sur le double de l'éditeur ; `make test-host` vérifie seulement que la
commande est enregistrée. Avec un fichier rendu sur un devoir :

- [ ] *Certimens : voir l'énoncé du devoir* : l'énoncé s'ouvre **à côté**, en lecture seule (on
      ne peut ni y taper ni l'enregistrer), et le curseur reste dans le fichier. Le texte n'a
      aucune balise ; le fichier de l'énoncé n'est pas mesuré (la barre d'état le dit).
- [ ] Le bouton **Voir l'énoncé** apparaît dans le panneau pour ce fichier, pas pour un fichier
      rendu sur aucun devoir, et survit à un rechargement de la fenêtre.
- [ ] Avec des pièces jointes : la notification, *Ouvrir une pièce jointe…*, la liste, puis le
      PDF choisi s'ouvre dans la visionneuse du système. Un `.exe` joint (par un moteur de test)
      n'est ni téléchargé ni ouvert, et le message renvoie à l'espace Certimens.
- [ ] **Dans une fenêtre distante** (SSH, conteneur de développement, WSL) : le fichier est
      écrit du côté de l'hôte d'extension. Noter ce que `openExternal` en fait — c'est la limite
      connue.
- [ ] **Une épreuve dont l'enseignant a autorisé l'extension** (`vscode` dans les outils de
      l'épreuve) : la ligne du devoir dit « peut s'écrire ici » et l'énoncé dit « Cette épreuve peut s'écrire ici. » puis
      « Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant. » Retiré de la liste,
      la ligne redit « à passer dans l'éditeur Certimens » et l'énoncé « Cette épreuve s'écrit dans l'éditeur Certimens. Écrire ici sera
      signalé à votre enseignant. » — ou nomme les autres outils autorisés.
- [ ] **Une épreuve qui retient la copie, contre un vrai moteur** : copie verrouillée par
      l'enseignant, épreuve en pause, épreuve pas lancée. Rendre ou déposer dit la phrase de
      chacune (« Votre copie est verrouillée : votre enseignant doit la débloquer. »,
      « L'épreuve est en pause. », « L'épreuve n'a pas encore commencé. »), jamais l'anglais du
      moteur ; l'état d'envoi ne vire pas au rouge, et les mesures continuent de partir.
- [ ] Une épreuve pas commencée, un devoir dont la date de début est à venir, un fichier sans
      devoir : la phrase de chacun, et rien d'ouvert.

### Quand le parcours de l'étudiant change

- [ ] **VSCodium, Cursor, Gitpod** — les éditeurs servis par Open VSX, où la publication reste
      manuelle. Ils n'ont pas le même ensemble d'API, et `engines.vscode` ne dit rien d'eux.
- [ ] **Une version plus récente de VS Code** : `VSCODE_VERSION=stable make test-host` passe la
      suite sur la dernière. La suite par défaut vise la **minimale**, celle de l'étudiant dont
      l'éditeur n'a pas bougé.
- [ ] **Les notes de la fiche du Marketplace** (`store/marketplace/README.md`), si le parcours a
      changé.
- [ ] **Le lecteur d'écran et les thèmes à contraste élevé**. Les tests tiennent le gabarit du
      panneau et l'étiquette de la barre d'état, pas ce qui est dit. À écouter (NVDA, VoiceOver,
      Orca) : la barre d'état lue avec son infobulle ; la ligne d'état du panneau annoncée une
      fois, pas à chaque rafraîchissement ; le focus sur le lien du code après *Se connecter*,
      sur le bloc du compte une fois connecté. À regarder : les quatre familles de thèmes, dont
      le **clair à contraste élevé**, et un compte anglais appairé dans un éditeur français —
      le panneau doit être reconstruit en anglais sans rester vide.
