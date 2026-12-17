# Ce qui reste à vérifier à la main — extension navigateur

Ce fichier est à la racine de l'agent : il n'est, par construction, jamais livré dans un paquet.

## Ce qui est déjà tenu par les tests

| Commande | Ce qu'elle voit |
| --- | --- |
| `make test` | les règles de comptage du capteur, le service worker (file, `offline`, ordre des clés du corps de mesure, refus du moteur, appairage, compteurs de l'agent et leur envoi — table des refus, relevés de la file et de l'horloge, `error.not_json`, `network.timeout`, `sensor.unavailable` —, l'examen écoulé reformulé, le lien *Signaler un problème* : forme, ordre des clés, `unknown`, plafond, adresse refusée, ni jeton ni e-mail, refusé à un capteur ; l'échéance du jeton gardée et relue une fois, la dispense de mesure, `Retry-After` et sa borne, *Envoyer maintenant*, le dernier envoi avant une déconnexion, ce qu'elle efface clé par clé, la révocation, l'appairage annulé en route, le document mis de côté, l'autorisation retirée), la fenêtre partagée `ui.js` (les phrases de la file, du jeton, de la dispense, de la dernière mesure reçue, la confirmation de déconnexion, le choix du devoir : échu, fermé, examen), le dictionnaire, les contrastes du thème, où une épreuve s'écrit d'après la liste de l'enseignant (`exam.agents`) et les trois refus d'une épreuve qui retient la copie (dits, jamais comptés), l'énoncé du devoir (`tests/rules.test.mjs` : la description convertie en texte sur les cas communs aux cinq agents ; les lectures du worker — 404, 403, épreuve pas commencée, pièces jointes, une page à la place d'une pièce jointe ; le panneau de la popup et le téléchargement, sur des doubles) |
| `make test-host` | un **vrai Chromium** : le manifest accepté, le service worker démarré, la popup et la page d'options affichées sans erreur, le capteur injecté dans une page que le manifest nomme, des frappes réelles qui arrivent jusqu'à la file, la sonde d'insertion qui entend un bloc qu'aucune touche n'a tapé, `chrome.storage.local` refusé depuis le monde isolé du capteur (le jeton hors de sa portée), une suspension qui atteint un onglet ouvert après un redémarrage du worker, le lien *Signaler un problème* de la popup qui ouvre un onglet sur le bon fragment (servi par nous, à l'adresse du moteur par défaut), et la fin du texte sur un site ajouté (`<textarea>` et `contenteditable`, avec le vrai ordre des évènements), et la matière réécrite sur ce même site (un mot effacé puis remplacé, dans le `<textarea>` et dans le `contenteditable` : le caractère lu sous le curseur est bien celui que la touche retire) |

`make test-host` sert une page **à nous** à l'adresse d'Overleaf : ce qu'il éprouve, c'est la
règle du manifest et le capteur, pas le DOM d'Overleaf. D'où la première ligne ci-dessous.

## À faire à la main

### Avant chaque release

- [ ] **Le DOM des trois éditeurs**, dans un vrai document, un par un : Google Docs, Word Online,
      Overleaf. C'est la **première cause de panne réelle** — ces trois pages changent leur
      structure sans prévenir, et aucun test ne peut le voir sans compte ni sans dépendre de
      leurs sélecteurs. Taper quelques phrases et vérifier dans la page d'options (mode debug)
      que les compteurs montent. Un éditeur muet se reconnaît à un journal vide — et, depuis
      qu'il y a une vérification au chargement, à un avertissement dans la console de la page
      disant quelle zone d'édition est introuvable, et à un `sensor.unavailable` dans les
      compteurs de l'agent. Le geste qui produit chaque compteur est en
      fin de fichier.
- [ ] **La matière réécrite sur un vrai site ajouté** (`counts.rewrites`), dans l'éditeur riche
      d'un Moodle ou d'un Canvas — TinyMCE ou CKEditor, dans leur iframe — et dans un champ
      « texte brut ». `make test-host` l'éprouve sur notre page, pas sur leur DOM : un éditeur
      riche réécrit ses nœuds à la frappe, et c'est là que le caractère lu sous le curseur peut
      ne pas être celui qui part. Effacer un mot de sept lettres au Retour arrière, en taper un
      autre, cliquer ailleurs : la fenêtre (file, `window.counts.rewrites`) doit porter 7 + la
      taille du mot tapé. Retaper **le même** mot : `0`. Refaire avec un accent composé par une
      touche morte (`^` puis `e`) et, sur macOS, par la palette d'accents : le texte d'une
      composition est lu à sa fin. Sur Google Docs, Word Online et Overleaf, la clé doit être
      **absente** de toutes les fenêtres.
- [ ] **L'appairage complet** avec un vrai compte : demander le code, le confirmer dans l'espace
      Certimens, revenir sur la popup. Aucun mot de passe ne doit être demandé nulle part.
- [ ] **Le dépôt de la copie**, une fois par mode : export sur Google Docs (la permission
      `googleusercontent.com` est demandée **au clic**, pas avant), fichier choisi sur Word
      Online et Overleaf, texte de la page sur un site ajouté.
- [ ] **Firefox**, qui n'est pas Chromium : charger `dist/firefox.zip` (`about:debugging`),
      vérifier que `background.scripts` démarre et que la permission d'hôte du moteur est bien
      **demandée** — Firefox n'accorde pas les `host_permissions` de MV3 tout seul.
- [ ] **La ligne « Certimens a été mis à jour »** : installer une version, ouvrir la popup
      (ce qui enregistre la version vue), charger une version différente, rouvrir. La ligne
      apparaît une fois, dans la première des deux fenêtres ouvertes, et le lien s'ouvre dans un
      onglet. Une **première** installation ne doit rien afficher du tout.

- [ ] **La mesure suspendue survit au redémarrage du navigateur** : suspendre, fermer, rouvrir,
      le badge doit toujours afficher `II`.
- [ ] **Les compteurs de l'agent** ([docs/extension-navigateur.md](../docs/extension-navigateur.md#ce-que-lextension-dit-delle-même)) :
      dans l'onglet réseau du *service worker*, `POST /faro/agents` part au plus tous les quarts
      d'heure, **avec** `Authorization: Bearer` et le jeton de l'extension, **sans**
      `X-Certimens-Agent` ni cookie, et le moteur répond `202` ; un jeton révoqué côté moteur
      fait répondre `401`, et l'extension reste connectée jusqu'à son prochain appel à l'API ; dans le corps, `meta.app` dit `browser` et la version, et le `context` de la mesure
      nomme **ce** navigateur, sa version majeure et son système (`Google Chrome`/`141`/`linux`,
      `Microsoft Edge`, `Opera`, `Firefox`, `Safari`) — c'est la lecture de
      `userAgentData`/`getBrowserInfo`/`getPlatformInfo` que les doubles ne font que simuler. Ce que les doubles ne
      voient pas : `installed` après une vraie installation et `updated` après une vraie mise à
      jour (`runtime.onInstalled`, y compris sous **Safari**, dont `previousVersion` n'est pas
      garanti), **un seul** `started` par lancement du navigateur malgré les réveils du worker,
      et une extension **désactivée puis réactivée** qui en compte un de plus. Et deux lectures
      que les doubles ne font que simuler : l'en-tête `Date` d'une réponse du moteur **lisible**
      par le *worker* (Chrome et Firefox, moteur par défaut et moteur personnalisé accordé) —
      une horloge du poste avancée de deux minutes doit faire partir `clock.ahead_1m` — et un
      délai dépassé qui lève bien un `TimeoutError` (`network.timeout`), par exemple vers un
      moteur qui ne répond jamais.
- [ ] **Sous Firefox, l'accord pour les données techniques** : à l'installation de
      `dist/firefox.zip`, Firefox propose « données techniques et d'interaction » comme
      **facultatives**. Refusées, aucun `POST /faro/agents` ne part ; accordées ensuite
      depuis `about:addons` › Permissions, l'envoi suivant part. C'est aussi le seul endroit où
      `permissions.contains({ data_collection })` est appelé pour de vrai.

- [ ] **Un éditeur riche en iframe** (le TinyMCE d'un Moodle ou d'un Canvas réel) : cliquer
      dans le texte puis effacer donne une reformulation ; tracer une sélection et taper, une
      révision. Les écouteurs de souris y sont posés sur le document du cadre, et les doubles
      des tests n'ont pas de cadre.
- [ ] **Glisser du texte depuis une autre fenêtre** dans Word Online, Overleaf et un champ de
      texte d'un site ajouté : une suite `paste` de sa taille.
- [ ] **Un site ajouté, page sans zone d'édition** (page de cours d'un Moodle) : la fenêtre de
      création ne s'ouvre pas, aucun badge `NEW`. Sur la page du devoir, si.
- [ ] **Retirer un site pendant qu'un de ses onglets est ouvert** : le journal du mode debug
      n'avance plus dans cet onglet, sans le recharger.
- [ ] **Retirer l'autorisation d'un site dans les réglages du navigateur**, un onglet ouvert
      dessus : le site quitte la liste de la page d'options et le journal du mode debug n'avance
      plus dans l'onglet.
- [ ] **Bouton Précédent** : écrire sur un site ajouté, suivre un lien, suspendre depuis la popup,
      revenir en arrière et écrire — rien n'est compté.
- [ ] **Se déconnecter réseau coupé** : la popup et la page d'options disent que le jeton reste
      valable. Réseau rétabli : elles disent qu'il a été révoqué, et l'espace Certimens ne le liste plus.
- [ ] **Annuler un code, puis le confirmer dans l'espace Certimens** : l'extension reste
      déconnectée au bout d'une minute.
- [ ] **Désactiver puis réactiver l'extension** (dans Firefox surtout, qui garde ses alarmes en
      mémoire) : une file en attente repart dans la minute, sans redémarrer le navigateur.
- [ ] **Sous Firefox, rien n'a changé pour le stockage** : Firefox n'a pas
      `storage.local.setAccessLevel`, le capteur lit donc la zone lui-même. Suspendre depuis la
      popup avec un document ouvert : le journal du mode debug s'arrête dans l'onglet ; se
      déconnecter : de même. (Le jeton y reste lisible des content scripts — c'est l'écart
      documenté, pas une panne.)
- [ ] **Sous Safari**, la même vérification, plus : sur Safari 27.2 ou plus, la console du
      capteur (Web Inspector, onglet de la page) refuse `chrome.storage.local.get('config')` ;
      sur un Safari plus ancien, elle le lit et la suspension arrive quand même. La donnée de
      compatibilité de MDN est la seule source sur ce point, aucun test ne l'a vue.
- [ ] **Après un redémarrage du navigateur**, onglets restaurés : la suspension et la
      déconnexion atteignent encore un document ouvert. Le niveau d'accès est reposé au réveil
      du worker ; ce que vaut une lecture faite par un onglet restauré *avant* ce réveil n'est
      documenté nulle part.
- [ ] **La fin du texte sur un vrai Moodle** (TinyMCE en iframe) et dans un `<textarea>` réel :
      cliquer sous le texte puis taper ne compte ni saut ni reformulation (mode debug :
      « click to the end of the text → no jump ») ; cliquer au milieu, si. Les doubles n'ont
      pas de cadre, et `make test-host` n'a pas le TinyMCE d'un établissement.
- [ ] **Copier dans un `<textarea>` sous Firefox**, recoller après correction : une restitution
      (`self`), pas un collage — Firefox ne rend pas cette sélection par `getSelection()`.
- [ ] **Déposer le texte d'une longue page** (plus de 150 000 caractères) depuis la popup :
      l'envoi part.
- [ ] **Signaler un problème**, depuis la popup puis depuis la page d'options, connecté et non
      connecté, contre le **vrai** espace Certimens : un onglet s'ouvre sur le formulaire d'aide
      en mode « problème », le message vide, le bloc affiché à part avec sa case ; le fragment a
      disparu de la barre d'adresse une fois lu. Le bloc ne porte ni l'e-mail ni le nom d'un
      document, et `host` nomme le navigateur — sous **Firefox** (`getBrowserInfo`) et **Safari**
      (le `User-Agent`), que `make test-host` ne lance pas. `make test-host` sert une page à nous :
      ce que fait le formulaire du fragment, seul le moteur le sait.

- [ ] **Ce que le moteur sait, dans la popup**, avec un vrai compte. Les tests tiennent les
      règles ; ce qu'ils ne voient pas, c'est la popup dessinée et un vrai moteur en face.
      - *La file* : couper le réseau, taper dans un document, rouvrir la popup — « N mesures en
        attente depuis HH:MM » et **Envoyer maintenant** ; rétablir le réseau, cliquer : la
        ligne passe à « Mesures à jour. » sans attendre l'alarme, et le bouton disparaît.
      - *La déconnexion* : réseau coupé, des mesures en attente, cliquer sur l'icône de
        déconnexion — la question donne le nombre, le focus est sur **Annuler**, Échap annule et
        rien n'a changé ; **Se déconnecter** déconnecte. À refaire depuis la page d'options, et
        sous **Firefox** et **Safari**, que `make test-host` ne lance pas.
      - *L'échéance du jeton* : avec un jeton qui expire dans moins de quatorze jours (ou en
        avançant l'horloge du poste), la ligne « expire dans N jours » sous le compte ; se
        reconnecter l'efface. Sur une installation appairée **avant** cette version, la ligne
        apparaît à la seconde ouverture de la popup, et l'onglet réseau du worker ne montre
        qu'**un** `GET /api/auth/tokens`.
      - *Un compte dispensé* (`measurement_exempt`) : la ligne « dispensé de mesure », aucun
        `POST …/metrics` dans l'onglet réseau du worker pendant qu'on tape, jamais « Mesures à
        jour. » ; la dispense levée côté moteur, rouvrir la popup sur un document (la liste des
        devoirs relit `/me`) : la ligne disparaît et les fenêtres repartent.
      - *`Retry-After`* : derrière un moteur (ou un proxy) qui répond `429` avec
        `Retry-After: 120`, la ligne « nouvel essai à HH:MM », aucun nouvel essai dans l'onglet
        réseau avant l'heure dite **même après un arrêt du worker** (`chrome://serviceworker-internals`),
        et **Envoyer maintenant** qui tente tout de suite.
      - *Le document* : « Dernière mesure reçue par Certimens : … » dans la langue et le fuseau
        du poste, et « archivé » sur un document archivé depuis l'espace Certimens.
      - Au **lecteur d'écran** : les nouvelles lignes sont annoncées quand elles apparaissent,
        et pas relues à chaque ouverture ; la question de déconnexion est lue à l'arrivée du
        focus.

### L'énoncé du devoir — jamais vu dans un vrai navigateur

Les tests le tiennent sur des doubles du DOM et de `chrome` ; `make test-host` ne le regarde
pas. Avec un document rendu sur un devoir :

- [ ] La popup montre **Voir l'énoncé** sous « Rendu sur : … », et ne le montre pas pour un
      document rendu sur aucun devoir. Déplié : titre, échéance, description **en texte** (aucune
      balise interprétée, retours à la ligne gardés), bloc défilable atteint au clavier.
- [ ] Une pièce jointe cliquée est **téléchargée** par le navigateur sous son nom, lisible une
      fois ouverte. **Sous Firefox et Safari**, vérifier que la popup ne se ferme pas avant que
      le téléchargement ne parte — c'est le point le moins sûr.
- [ ] **Une épreuve dont l'enseignant a autorisé l'extension** (`browser` dans les outils de
      l'épreuve) : la ligne du devoir dit « peut s'écrire ici » et l'énoncé dit « Cette épreuve peut s'écrire ici. » puis
      « Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant. » Retiré de la liste,
      la ligne redit « à passer dans l'éditeur Certimens » et l'énoncé « Cette épreuve s'écrit dans l'éditeur Certimens. Écrire ici sera
      signalé à votre enseignant. » — ou nomme les autres outils autorisés.
- [ ] **Une épreuve qui retient la copie, contre un vrai moteur** : copie verrouillée par
      l'enseignant, épreuve en pause, épreuve pas lancée. Rendre ou déposer dit la phrase de
      chacune (« Votre copie est verrouillée : votre enseignant doit la débloquer. »,
      « L'épreuve est en pause. », « L'épreuve n'a pas encore commencé. »), jamais l'anglais du
      moteur ; l'état d'envoi ne vire pas au rouge, et les mesures continuent de partir.
- [ ] Une épreuve pas commencée : « L'épreuve n'a pas encore commencé. », aucune pièce jointe.
      Un devoir dont la date de début est à venir : « Cet énoncé n'est pas disponible… ».
- [ ] Lecteur d'écran : le résumé du panneau est annoncé replié/déplié, la ligne d'état est lue
      quand elle change.

### Quand le parcours de l'étudiant change

- [ ] **Un site ajouté par l'étudiant**, sur un vrai Moodle : *Mesurer cette page* depuis la
      popup, la permission demandée pour cette origine seule, la mesure qui démarre **sans
      recharger**, le retrait depuis la page d'options.
- [ ] **Les notes aux relecteurs** de chaque boutique (`store/<boutique>/README.md`) rejouées
      geste par geste : ce sont elles que la boutique suivra, et un champ déplacé les périme
      sans qu'aucun test n'échoue.
- [ ] **Le clavier et le lecteur d'écran** sur la popup et la page d'options : tout atteignable
      au clavier, focus visible, messages d'erreur annoncés. Les tests tiennent le balisage
      (`tests/ui.test.mjs`), pas ce qui est **dit** — à écouter avec NVDA (Chrome, Firefox) et
      VoiceOver (Safari) : le message « Saisissez ce code… » puis le lien et **le code en
      description**, épelé et non lu comme un mot ; une erreur qui interrompt, une réussite qui
      attend ; le focus après *Se connecter*, *Annuler*, la déconnexion, la création du
      document ; le choix d'un `.docx` à la touche Entrée ou Espace ; *Retirer* suivi du nom du
      site dans la page d'options.
- [ ] **Un thème de contraste de Windows** (couleurs forcées) et le **zoom à 200 %** sur la
      popup : chaque bouton garde un bord, rien n'est rogné, aucun défilement horizontal.
- [ ] **Le thème sombre**, à l'œil. Les contrastes sont mesurés par `tests/theme.test.mjs` ; ce
      qu'il ne mesure pas, c'est qu'une icône reste lisible sur son fond.

### L'enquête en cours : ce qu'une complétion acceptée annonce

Les deux éditeurs qui restent sont suivis par
[Certimens/plugins#16](https://github.com/Certimens/plugins/issues/16).

Le capteur compte des touches et des collages ; les caractères qu'une suggestion acceptée pose ne
sont donc comptés nulle part (`docs/mesures.md`, *Écarts assumés*). Avant de leur donner une
metric, il faut savoir ce que chaque éditeur en dit — et cela ne se sait qu'en le faisant, sur un
vrai document. La sonde est dans `src/content.js` (*THE INSERTION PROBE*) : elle ne mesure rien,
ne compte rien, et ne parle qu'en mode debug.

La plomberie, elle, est déjà éprouvée : `make test-host` vérifie dans un vrai Chromium qu'un bloc
inséré sans touche derrière lui produit bien sa ligne. Un éditeur muet est donc muet pour son
propre compte, et c'est un résultat, pas une panne de la sonde.

| Éditeur | Ce qu'on entend | Conclusion |
| --- | --- | --- |
| **Google Docs** | des `keydown` dans `iframe.docs-texteventtarget-iframe`, qui a bien le focus — et **jamais** d'`beforeinput` ni d'`input` ; une correction validée au clic n'émet rien du tout (20 octobre 2026) | **route fermée.** Docs annule la frappe et écrit dans son propre modèle. L'agent n'a rien à ajouter pour cet éditeur : l'écart entre le volume et les frappes reste ce que le moteur en lit |
| **Word Online** | — | à faire |
| **Overleaf** | — | à faire |

Le résultat de Docs a été obtenu en écoutant **hors de l'extension**, dans la console de la page :
`keydown`, `beforeinput` et `input` posés en capture sur le document du haut et sur chaque iframe
de même origine. C'est ce qui sépare « l'éditeur est muet » de « on écoute au mauvais endroit », et
c'est le geste à refaire pour les deux autres.

- [ ] Charger `dist/chrome` dépaqueté, cocher **debug** dans la page d'options, ouvrir la console
      de la page de l'éditeur.
- [ ] Dans chacun des trois éditeurs : taper une demi-phrase, laisser la suggestion s'afficher,
      **l'accepter** au clavier. Puis relire les lignes `input probe:`.
- [ ] Noter, pour chaque éditeur : quel événement arrive (`beforeinput`, `input`, les deux,
      aucun), quel `inputType`, combien de caractères d'un coup, et le délai depuis la dernière
      frappe — c'est lui qui sépare un caractère tapé d'un bloc arrivé seul.

Taper normalement produit déjà une ligne par caractère : ce qu'on cherche est la ligne qui en
porte **plusieurs d'un coup**. Une touche d'acceptation est une frappe comme une autre pour le
capteur, donc le délai y sera court ; c'est le nombre de caractères qui trahit le geste.

| Ce que la sonde montre | Ce qu'on en fait |
| --- | --- |
| un événement portant le texte, avec un `inputType` qui distingue la complétion de la frappe | la route est ouverte : une entrée de plus dans `EDITORS`, comme `volume`, et le bloc part en suite **`suggest`** — un genre que le contrat connaît déjà et que VS Code envoie depuis 1.97 (`docs/mesures.md`, *Le déroulé*). **Rien à changer côté moteur** |
| un événement, mais sans le texte ni sa taille (`data` vide) | on saurait qu'il s'est passé quelque chose, pas combien — et un compteur de gestes sans volume est exactement ce que VS Code refuse d'envoyer : on s'en tient à l'écart assumé |
| rien du tout — l'éditeur écrit dans son DOM | la route est fermée pour cet éditeur, et il ne reste que le résidu de volume, que l'âge des lectures interdit |

Il n'y a donc **rien à réserver dans le corps** : `suggest` est déjà dans son vocabulaire fermé,
avec la même règle que pour VS Code — une suite par bloc, et ce que le bloc remplace n'est
compté ni en frappe ni en correction. Ce que l'enquête doit établir n'est pas un nom, c'est que
l'événement **nomme le geste** : d'un bloc dont on devine seulement qu'il n'a pas été tapé, on
ne fait pas une suggestion — ne pas savoir n'est pas une suggestion. Et en deçà de
`INJECTION_MIN_CHARS`, une insertion reste des frappes, annoncée ou non.

**La correction orthographique est une question voisine, et sa réponse est déjà écrite.** Une
suggestion de correcteur acceptée ne pose pas du texte que personne n'a écrit : elle **remplace**
un mot que l'étudiant a tapé, donc c'est un remaniement et non un volume à attribuer — un
`counts.corrections`, aucune frappe, et pas de saut de navigation pour le clic de menu (voir
`docs/mesures.md`, *Règles de comptage*). La sonde la croise de toute façon, puisqu'elle écoute
les mêmes événements : si un éditeur annonce un remplacement — `insertReplacementText` est le
`inputType` que la spécification prévoit pour celui-là — la route est ouverte, elle aussi
**sans rien de nouveau dans le contrat** : une suite `fix` et une correction. Noter l'`inputType`
suffit à séparer les deux cas, et le relevé de `correctionMenu` (ci-dessous) se fait dans la
même session.

Et une fois les trois lignes remplies, la sonde a fait son travail : elle devient une entrée
d'`EDITORS` à côté de `volume`, ou elle disparaît. Elle n'a pas vocation à rester livrée.

### Le menu du correcteur, à lire une fois par éditeur

Une orthographe choisie dans le correcteur est une **correction immédiate**, et le clic qui la
choisit n'est pas un saut de navigation (`docs/mesures.md`, *Règles de comptage*). Encore
faut-il reconnaître ce menu : c'est `correctionMenu`, dans l'entrée `EDITORS` de chaque éditeur,
et il vaut `null` tant que personne n'a lu le DOM — un sélecteur non vérifié ne compterait rien,
en silence, ce qui est exactement la panne que ce fichier existe pour éviter.

- [ ] **Google Docs**, **Word Online**, **Overleaf** : dans la console de la page, coller le
      relevé ci-dessous, faire un clic droit sur un mot souligné, puis cliquer une suggestion.
      La deuxième ligne imprimée nomme le menu ; en extraire le sélecteur le plus stable (une
      classe du conteneur, pas un identifiant engendré) et le poser dans `correctionMenu`.

```js
document.addEventListener('mousedown', (e) => {
    const chain = [];
    for (let n = e.target; n && n !== document.documentElement; n = n.parentElement) {
        const classes = String(n.className || '').trim();
        chain.push(n.tagName.toLowerCase() + (classes ? '.' + classes.split(/\s+/).join('.') : ''));
    }
    console.log(chain.join('  <  '));
}, true);
```

Une fois posé, le vérifier dans le journal du mode debug : choisir une suggestion doit imprimer
`spelling chosen in the corrector → immediate correction`, et **plus** `click in the document →
navigation jump`.

### Hors Linux

- [ ] **Safari** : `make safari` sur macOS, puis Xcode, macOS **et** iOS. Rien de tout cela ne
      tourne ailleurs, et la publication est manuelle.
- [ ] **Edge et Opera** : `dist/chrome.zip` chargé dépaqueté, une fois. Le paquet est le même
      que celui de Chrome, mais leurs boutiques relisent séparément.

## Les gestes qui produisent chaque mesure

De quoi faire bouger chaque partie d'une fenêtre, une par une, sur **Google Docs dans Chrome** —
l'éditeur où tout est mesurable, le seul des trois à compter une sortie quand on passe à une
autre application (`blurMeansLeaving`). Charger `dist/chrome` dépaqueté (`chrome://extensions`,
mode développeur), appairer, puis cocher **debug** dans la page d'options : chaque fenêtre
envoyée y tient une ligne, `heure · raison · chiffres non nuls`. Le journal relit la fenêtre
comme le moteur la lira (frappes, collages et restitutions y sont comptés **depuis le déroulé**) ;
les silences, eux, ne s'y lisent pas — ils se voient dans la file (`chrome.storage.local`, clé
`queue`, champ `window.runs`) ou dans la requête, onglet Réseau du *service worker*.

**La fenêtre se ferme après 2 secondes sans activité** (`IDLE_FLUSH_MS`), ou au bout de 200
frappes. Chaque geste se fait donc d'un trait, puis on attend deux secondes et on lit la ligne.
C'est la première cause d'un chiffre qu'on croit muet.

| Dans la fenêtre | Le geste | Ce qui fait rater le test |
| --- | --- | --- |
| suites `type`, `erase`, `nav`, `other` (« frappes ») | Taper. | Maj/Ctrl/Alt seules, touches mortes et répétition automatique ne comptent pas. **La touche qui colle non plus** (Ctrl/Cmd+V, Maj+Inser) : un collage est pesé là où il est posé — une frappe `other` pour une restitution, aucune pour une injection. |
| `active` | Vient seul dès deux frappes à moins de 2 s d'écart. | — |
| `counts.corrections` | Taper, puis Retour arrière **sans bouger le curseur**. Ou Ctrl+Z (qui ajoute une suite `undo`). | Ctrl+**Maj**+Z est un *refaire* : il ne compte rien. |
| `counts.reformulations` | **←** (sans Maj) puis Retour arrière, ou cliquer dans le texte puis Retour arrière. Ou Ctrl+Retour arrière. Ou six Retour arrière d'affilée — martelés ou maintenus. Ou deux flèches puis une lettre. | Une seule flèche puis une lettre n'en est pas une : un pas est un effleurement. |
| `counts.revisions` | Ctrl+A puis taper. Ou Ctrl+X sur une sélection. Ou tracer une sélection à la souris puis taper. | Un clic simple n'en donne plus : c'est une reformulation. |
| `counts.rewrites` | **Sur un site ajouté seulement** (pas sur Google Docs : la clé y est absente). Effacer au Retour arrière un mot d'au moins quatre lettres, en taper un **autre**, puis cliquer ailleurs ou continuer jusqu'à la taille du mot effacé. | Retaper le même mot, coller à la place, annuler : `0`. Un mot effacé au raccourci (Ctrl+Retour arrière) retire la clé de la fenêtre. Le compte va à la fenêtre où le remplacement **se termine**, pas à celle de l'effacement. Absent du journal : à lire dans la file. |
| `counts.jumps` (et une suite `click` par série de clics) | Flèches, Début/Fin, Page préc./suiv., clics dans le texte. | Un clic dans les menus ou la barre d'outils ne compte pas : le document, c'est `.kix-appview-editor`. |
| suite `["gap", ms]` | Taper, attendre **au moins 1 s**, retaper. | Le silence s'écrit à la **frappe** qui reprend, à sa durée réelle : après 2 s la fenêtre précédente est partie, et il est alors la **première suite** de la suivante. Un clic ou un collage ne le termine pas et ne le relance pas. Le capteur ne le classe pas : c'est le moteur qui y lit une hésitation (1 à 3 s) ou une pause (au-delà, jusqu'à 5 min). La première fenêtre d'une session n'en porte jamais en tête. |
| `flight` (`med`, `mad`, `bins`) | Taper une dizaine de caractères au rythme normal. | Il faut **au moins deux** écarts de moins de 800 ms dans la même fenêtre, sinon le bloc est absent. |
| `dwell` (`bins`, `rollover`) | Le même geste. | Toujours envoyé, vide (`[]`) si aucune touche `type` n'a été relâchée dans la fenêtre. |
| suite `["paste", n]` (« collages ») | Coller du texte venu d'ailleurs, quelle que soit sa taille. Une suite par collage. | Du texte venu du document est une restitution, pas un collage. Le moteur ne compte en caractères injectés que les collages de **plus de 15 caractères** ; `sum.chars` suit la même règle. |
| `counts.back_chars` | Alt+Tab, revenir, coller plus de 15 caractères **dans les 15 s**. | Ne se déclenche que si la sortie a été comptée (ligne suivante). |
| `counts.exits` | Alt+Tab, ou changer d'onglet. | Partir après 2 s d'inactivité trouve une fenêtre vide : le chiffre est **reporté** et n'apparaît qu'après avoir retapé en revenant. |
| `counts.back_keys` | Alt+Tab, revenir, **taper** dans les 15 s. | Mêmes conditions que `counts.back_chars` : sans sortie comptée, pas de retour. Les suppressions et Ctrl+Z en font partie, la frappe d'une restitution non. Absent du journal : à lire dans la file. |
| suites `["other", 1, 0]` puis `["self", n]` (« restitutions ») | Sélectionner un passage du document, Ctrl+C, recoller. | Un texte **modifié entre-temps** (passé à un correcteur) n'est reconnu que si 70 % de ses empreintes tiennent. `n` compte les caractères du texte **revenu**, pas ceux qui étaient sortis. |
| suite `["copy", n]` | Ctrl+C ou Ctrl+X sur une sélection du document. | `0` si le geste est vu sans que la sélection soit lisible. |
| `text` | Vient seul. | Lu au plus **une fois par 30 s** sur Google Docs, par export en tâche de fond : il faut être connecté à Google, et un échec se voit dans la console (`text export failed`). La première lecture d'une session et les fenêtres servies par le cache n'ont que `len` ; la portée (`since`, `at`, `cut`, `add`, `kept`) vient à chaque nouvel export. |
| `sum` | Vient seul. | Cumule depuis le début de la session : il repart de zéro après une suspension ou un nouvel appairage, avec `seq`. |

Google Docs reçoit les frappes dans une iframe dédiée, à laquelle le capteur s'accroche au
chargement : un document ouvert **avant** l'extension ne compte rien tant que la page n'est pas
rechargée.

Un couper-coller interne compte **deux révisions massives** — celle du Ctrl+X, puis celle du
collage reconnu. C'est voulu : le bloc a été retiré, puis reposé, et la suite de tests du
complément Word épingle ces deux-là. Ce n'est donc pas un chiffre à corriger en le voyant.
