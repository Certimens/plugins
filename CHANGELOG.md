# Journal des versions

Ce que chaque version apporte à l'étudiant et à l'enseignant. **Chaque agent suit sa propre
ligne de versions**, par un tag qui le nomme : `browser-vX.Y.Z`, `word-vX.Y.Z`,
`libreoffice-vX.Y.Z`, `vscode-vX.Y.Z`, `jetbrains-vX.Y.Z`. Une section porte donc l'agent et sa
version —
`## browser 1.0.0` — et un agent qu'aucun commit n'a touché ne sort pas : une boutique relit
chaque dépôt, et republier un paquet identique au précédent coûte une relecture pour rien
([`docs/publication.md`](docs/publication.md)).

**La section de la version s'écrit avant le tag**, pas après : la release en fait ses notes et
**échoue si elle manque**. `python3 scripts/changelog-section.py <agent> <version>` montre ce
qu'elle publiera.

Chaque version porte, en fin de section, les deux phrases à coller dans le champ
**« Nouveautés »** des boutiques de l'agent concerné — en français et en anglais, parce
qu'aucune boutique ne traduit une fiche à partir du paquet
([`browser/store/README.md`](browser/store/README.md)).

La section **Non publié** est commune aux cinq, et elle ne se vide jamais entièrement : ce qui
ne voyage dans aucun paquet — l'outillage, la CI, ce qui compare les agents entre eux —
n'appartient à la version d'aucun agent et reste là. Le reste s'y accumule jusqu'au tag qui le
publie.

La version vient de git : elle ne s'incrémente jamais à la main dans un manifest.

## Non publié

Ce qui vit dans le dépôt sans entrer dans un paquet : aucune boutique ne le verra, et aucune
version ne le porte.

- **L'énoncé du devoir, lisible depuis les cinq agents** (à reprendre dans la section de chaque
  agent à son prochain tag) : pour un document rendu sur un devoir, l'étudiant lit sans quitter
  son outil le titre, l'échéance, la description et les pièces jointes
  ([`docs/moteur.md`](docs/moteur.md#lénoncé-dun-devoir)). La description, du HTML écrit par un
  enseignant, n'est rendue nulle part : chaque agent la convertit en texte, et les mêmes cas
  sont dans les cinq suites de tests. Une épreuve que l'enseignant n'a pas lancée dit
  « L'épreuve n'a pas encore commencé. ».
- **Une épreuve dit où elle s'écrit, d'après la liste de l'enseignant** (les cinq agents).
  L'enseignant choisit les outils autorisés pour une épreuve ; chaque agent lit cette liste
  (`exam.agents`) au lieu de dire toujours « à passer dans l'éditeur Certimens ». Autorisé :
  « Cette épreuve peut s'écrire ici. Quitter le document et coller un texte sont mesurés, et
  montrés à votre enseignant. » — Word dit que les sorties ne sont pas mesurées. Sinon :
  « Cette épreuve s'écrit dans l'éditeur Certimens. Écrire ici sera signalé à votre
  enseignant. », ou la liste des outils autorisés. Sur la ligne du devoir et dans l'énoncé
  ([`docs/moteur.md`](docs/moteur.md#où-une-épreuve-sécrit--la-liste-de-lenseignant)).
- **Copie verrouillée, épreuve en pause ou pas lancée : une phrase chacune** (les cinq agents).
  Ces trois refus du moteur (`exam_locked`, `exam_paused`, `exam_not_started`) étaient dits dans
  son anglais et comptés comme des erreurs de l'agent. Ils sont reformulés, ne sont plus comptés
  en `error.rejected`, et ne relancent rien.
- **Documentation : le rendu en retard.** `docs/moteur.md` disait qu'il n'y en a pas ; le moteur
  accepte une première copie en retard, gelée à l'arrivée. Les agents ne le proposent toujours
  pas : un devoir échu reste fermé au choix dans leurs listes.
  - **navigateur** : « Voir l'énoncé » dans la popup ; une pièce jointe se télécharge ;
  - **Word** : « Voir l'énoncé » dans le volet ; les pièces jointes sont nommées, et s'ouvrent
    depuis l'espace Certimens ;
  - **VS Code** : la commande *Certimens : voir l'énoncé du devoir* ouvre l'énoncé en lecture
    seule à côté du fichier, sans lui prendre le clavier ; une pièce jointe s'ouvre dans la
    visionneuse du système ;
  - **LibreOffice** : « Voir l'énoncé » ouvre l'énoncé dans une fenêtre qui reste à côté du
    document pendant qu'on écrit ; une pièce jointe s'ouvre dans la visionneuse du système ;
  - **JetBrains** : *Outils › Certimens › voir l'énoncé du devoir* l'affiche dans la fenêtre
    d'outils ; les pièces jointes sont nommées, et s'ouvrent depuis l'espace Certimens.

- **Revue de sécurité et de fiabilité des cinq agents** (à reprendre dans la section de chaque
  agent à son prochain tag) :
  - **les cinq** : l'adresse de confirmation d'un appairage n'est gardée que sur l'origine du
    moteur demandé, sinon `<moteur>/device` ; un `404` qui ne vient pas du moteur (proxy,
    portail captif) ne fait plus oublier — ni recréer — un document ; `active` ne dépasse
    jamais `ms` ; le forfait du temps effectif est une constante nommée,
    `ACTIVE_GAP_FLAT_MS`, que `make check` compare ;
  - **navigateur** : un capteur ne peut plus nommer que le document de sa propre page ; rien
    n'est annoncé au worker (adresse, titre) sans compte connecté, ni depuis un site ajouté
    dont la mesure est suspendue ou l'adresse retirée ; la console ne reçoit plus le titre d'un
    document ni la phrase d'un refus ; une réponse `2xx` qui n'est pas un appairage n'est plus
    une erreur de type ; les messages au worker ne laissent plus de rejet non rattrapé dans la
    console de la page ;
  - **Word** : un `localStorage` plein ne fait plus échouer le scellement d'une fenêtre ni la
    déconnexion ; les vieilles webviews bornent leurs appels et tirent leurs identifiants sans
    `randomUUID` ; le bail de vidage dure plus longtemps que l'appel qu'il couvre ; la console
    ne reçoit plus le titre d'un document ;
  - **VS Code** : la barre d'état ne dit plus « mesure active » une fois déconnecté ; les
    dernières mesures sont écrites avant la fermeture de l'éditeur ; un fichier déplacé vers un
    chemin exclu ne transmet plus son nouveau chemin ; le nom du dossier personnel n'est plus
    transmis ; une fin de file tronquée au milieu d'un caractère est relue juste ;
  - **LibreOffice** : une adresse de moteur dont l'hôte contient un `%` est refusée
    (`http://evil%2Ecom` passait pour un hôte local et partait en clair vers un hôte public) ;
    un appairage que le profil ne peut pas enregistrer ne connecte plus personne (le jeton est
    révoqué et la fenêtre le dit) ; un fichier d'état illisible est mis de côté au lieu d'être
    écrasé, et l'état est synchronisé sur le disque avant de remplacer le précédent ; le message
    d'un document créé, ou disparu, s'affiche de nouveau sur la fenêtre rouverte ; un seul fil
    par document pour le délai d'inactivité, au lieu d'un par touche ; les réponses du moteur
    sont lues avec une borne ; une étiquette git qui n'est pas une version ne bloque plus
    `make build` ;
  - **JetBrains** : les mesures en cours ne sont plus perdues quand l'IDE se ferme pendant que
    le moteur tarde à répondre ; la fenêtre Certimens ne retire plus le clavier toutes les
    minutes ; une file illisible n'est plus tronquée ; les identifiants relus du disque sont
    revalidés.
- **Un fichier de règles partagé, `rules.js`.** La lecture de `Retry-After`, l'échéance du
  jeton, l'adresse d'appairage et la forme d'un frame gardé étaient écrites deux fois, dans le
  *service worker* et dans le volet Word : elles vivent dans `browser/src/rules.js`, que
  `word/src/rules.js` atteint par un lien symbolique.
- **Dependabot suit les images Docker** des environnements de `make test-host`, et
  `npm-check-updates` est épinglé dans les trois scripts `update`.

- **Le site ne sert plus que des versions que `main` contient.** Pour remettre en ligne le
  complément Word et le flux LibreOffice, `pages.yml` prenait le tag au numéro le plus haut, où
  qu'il soit posé : il ignore désormais un tag dont le commit n'a pas été fusionné. Les réglages
  GitHub qui complètent (environnement `github-pages`, protection des tags) sont dans
  [`docs/publication.md`](docs/publication.md).

- **Le site ne se publie plus que depuis `main`.** Lancé à la main depuis une autre branche,
  `word=branch` compris, `pages.yml` s'arrête à sa première étape et dit pourquoi : un correctif
  Word se fusionne avant d'atteindre les étudiants. Limiter aussi l'environnement `github-pages` à
  `main` est **obligatoire**, et se vérifie ([`docs/publication.md`](docs/publication.md)).

- **Le plugin JetBrains se publie avec le paquet que la CI a testé**, envoyé tel quel, au lieu
  d'être reconstruit par Gradle à côté du jeton du Marketplace. Les trois secrets de signature
  ne servent plus.

- **Un fichier ne reprend plus le dossier d'un autre, et une déconnexion ne dit « révoqué » que si
  c'est vrai** (`word`, `libreoffice` — à reprendre dans la section de chacun au prochain tag, avec
  ses fiches boutique) :
  - une copie, ou un fichier qui nomme un document Certimens déjà lié à un autre fichier du poste,
    reçoit son propre document ; un document public d'autrui n'est pas repris ; un document neuf
    créé depuis un modèle suivi n'écrit plus dans le dossier du modèle ;
  - la déconnexion révoque le jeton par `POST /api/auth/logout` et ne s'annonce réussie que sur la
    réponse du moteur ; un appairage abandonné révoque le jeton reçu ; deux comptes se comparent
    par leur identifiant ;
  - un document que le moteur refuse de créer (quota atteint) ne retient plus les mesures des
    autres, et le motif est affiché ;
  - *Word* : aucune redirection n'est suivie ;
  - *LibreOffice* : une déconnexion va au bout même si le profil ne peut pas être écrit ; un tag de
    release d'une autre forme que `X.Y.Z` n'entre plus dans le flux de mise à jour.

  Phrases « Nouveautés » proposées :
  *« Une copie d'un document reçoit toujours son propre suivi, et un document refusé ne bloque plus
  l'envoi des autres. Déconnexion plus sûre. »* /
  *« A copy of a document always gets its own record, and a refused document no longer holds up the
  others. Safer sign-out. »*

- **Un document clôturé n'est plus mesuré** (les cinq agents — à reprendre dans la section de
  chacun au prochain tag, avec ses fiches boutique). Quand son auteur a clôturé un document pour
  en lire le rapport, le moteur n'en prend plus rien (`409 document_closed`) : l'agent jette ce
  qu'il gardait pour lui, cesse d'y mesurer, ne réessaie pas, et le dit à l'étudiant à l'endroit
  où il montre l'état du document ([`docs/moteur.md`](docs/moteur.md), *Un document clôturé*).
  La partie JetBrains n'a pas encore été compilée.

  Phrases « Nouveautés » proposées :
  *« Un document que vous avez clôturé n'est plus mesuré, et l'agent vous le dit. »* /
  *« A document you have closed is no longer measured, and the agent tells you so. »*

- **Rien de ce qui est mesuré ne passe d'un compte au suivant, et l'état affiché dit vrai** (à
  reprendre dans la section de chaque agent au prochain tag, avec ses fiches boutique) :
  - quand une autre personne se connecte sans que la précédente se soit déconnectée — son jeton
    avait été refusé —, la mesure commencée pour l'une est jetée au lieu de continuer pour l'autre
    (`word`, dans tous ses volets ; `libreoffice` ; `jetbrains` ; `browser`, pour une page reprise
    par le bouton Précédent) ;
  - un document clôturé sous un compte est de nouveau mesuré sous le suivant, ou une fois remplacé
    par un autre document Certimens, sans recharger la page (`browser`) ; la barre d'état ne le dit
    plus clôturé (`vscode`) ;
  - la déconnexion ne dit « révoqué » que sur un refus écrit par le moteur, jamais sur une absence de
    réponse (`vscode`) ;
  - un `401` renvoyé par un proxy ne demande plus de se reconnecter : les mesures attendent (les
    cinq) ;
  - si le gestionnaire de mots de passe de l'IDE refuse la connexion, l'étudiant le lit et le jeton
    est révoqué (`jetbrains`). La partie JetBrains n'a pas encore été compilée.

  Phrases « Nouveautés » proposées :
  *« Changer de compte repart toujours de zéro, et une coupure du réseau de l'établissement ne vous
  demande plus de vous reconnecter. »* /
  *« Switching accounts always starts from scratch, and a school network interruption no longer asks
  you to log in again. »*

- **L'extension navigateur demande un accès de moins** (`browser` — à reprendre dans sa section au
  prochain tag). `https://monespace.certimens.com/*` est retiré des `host_permissions` : aucun code
  ne s'en servait.

  Phrases « Nouveautés » proposées :
  *« L'extension ne demande plus l'accès à une adresse dont elle ne se servait pas. »* /
  *« The extension no longer asks for access to an address it did not use. »*

- **Le dossier `legacy/` est retiré.** Les anciens agents de bureau ne fonctionnaient plus avec
  le moteur ; ils restent dans l'historique de git. La clé d'envoi qu'ils portaient en clair est
  publique et ne doit plus être acceptée nulle part.

- **Les pages d'installation suivent le site vitrine** : le nom de la bascule de langue commence
  par ce qu'elle affiche, et le menu s'ouvre sans JavaScript. Le menu et le pied reprennent ses
  pages nouvelles : DSI & DPO, méthode et limites, certificat commenté, quel outil pour quel devoir.

- **Un cinquième agent, et ce qui le tient avec les autres.** Le plugin JetBrains
  (`jetbrains/`, section `jetbrains 1.0.0` plus bas) est en Kotlin : `make check` lit désormais
  trois langages et compare les cinq capteurs — constantes, genres de suites, clés de `counts`,
  table des raisons de fermeture, règle `http`, déclaration d'agent, télémétrie, lien de
  signalement — et `make check-selftest` casse aussi la copie Kotlin, point par point. La CI
  gagne un job *JetBrains plugin* (JDK 21, Gradle 9.9.4 : compilation, tests du cœur, paquet),
  la release un job de dépôt sur le JetBrains Marketplace, `release-plan.py` un cinquième
  agent et Dependabot un suivi `gradle`. **Ce plugin a été écrit sans pouvoir être compilé** :
  son premier passage en CI est sa première compilation, et rien n'est publié avant la liste
  de `jetbrains/TESTING.md` (`docs/extension-jetbrains.md`, *Ce qui n'a pas encore tourné*).

- **L'outillage du plugin JetBrains passe à Gradle 9** (9.9.4, la 8.10.2 n'étant plus
  maintenue), avec Kotlin 2.5.0, l'IntelliJ Platform Gradle Plugin 2.20.1, JUnit 6.1.3 et le
  cache de configuration. Kotlin 2.5 ne compile plus au niveau 1.9 qu'embarque 2024.2 : le
  minimum du plugin passe à **2025.3** (`since-build` 253), compilé contre IntelliJ IDEA
  2025.3.6.3. Le cœur a tourné pour la première fois à cette occasion : 132 tests verts, le
  corps de référence retrouvé octet pour octet. Les conteneurs de `make test-host` passent à
  Debian 13 (trixie), et ceux à Node à Node 26, la version de la CI.

- **La télémétrie part au receveur Grafana Faro du moteur** (les cinq agents — à
  reprendre dans la section de chacun au prochain tag, avec ses fiches boutique). Les mêmes
  compteurs et le même endroit des erreurs, envoyés à `POST /faro/agents` au format Faro plutôt
  qu'à `POST /api/plugins/telemetry`, que le moteur ne sert plus. Toujours avec le jeton de
  l'agent, que le moteur vérifie puis retire avant d'écrire le rapport, mais plus avec
  `X-Certimens-Agent` : ce qui est gardé ne relie pas un envoi à un compte. Chaque envoi dit en plus **dans quoi
  l'agent tourne** — le navigateur et sa version majeure, l'éditeur (VS Code, VSCodium,
  Cursor…), l'IDE JetBrains, la suite (LibreOffice, Collabora…) ou Word et sa plateforme — et la
  famille du système. Toujours avec l'accord sur Firefox
  ([`docs/moteur.md`](docs/moteur.md), *Ce que l'agent dit de lui-même*). Une version
  antérieure ne peut plus envoyer ses compteurs : elle les garde, plafonnés, jusqu'à sa mise à
  jour.

- **Les compteurs techniques partent aussi avant la connexion** (les cinq agents — à reprendre
  dans la section de chacun au prochain tag, avec ses fiches boutique, déjà à jour). Sans jeton,
  ils partent à la porte anonyme du receveur, `POST /faro/agents/anonymous`, à l'adresse du
  moteur configurée — si elle passe la règle `https` ou réseau local —, sans `Authorization`,
  sans cookie, sans en-tête d'agent, et sans rien d'identifiant ajouté : ni identifiant
  d'installation, ni compte, deux rapports ne se relient pas. Ils n'attendaient jusqu'ici que
  l'appairage, et une installation qui ne s'appairait jamais — ou échouait avant — restait
  invisible. Appairé, rien ne change. Les relevés de file et d'horloge se font aussi sans
  appairage, et ne disent alors que ce qui est réel (la file est vide ; l'horloge vient d'un
  appairage commencé). Le **complément Word** lit désormais `Date` et `Retry-After`, que le
  moteur expose à son origine : il respecte un `Retry-After` et compte les `clock.*` comme les
  autres (`docs/moteur.md`, *Quand et comment* ; `make check` compare les deux portes dans les
  cinq).
  Phrases « Nouveautés » proposées :
  *« Les compteurs techniques de l'agent (jamais votre texte) partent aussi avant la connexion,
  sans rien qui identifie votre poste. »* /
  *« The agent's technical counters (never your text) are also sent before you sign in, with
  nothing that identifies your device. »*

- **Ce qui se perdait sans bruit se voit** (les cinq agents — à reprendre dans la section de
  chacun au prochain tag, avec ses fiches boutique). La télémétrie passe de 9 à 30 compteurs,
  toujours des nombres et rien d'autre ([`docs/moteur.md`](docs/moteur.md), *Ce que l'agent dit
  de lui-même*) :
  - **les fenêtres refusées, par motif** (`window.rejected.*`) : horloge du poste en avance de
    plus de 5 minutes, deux sessions qui mesurent le même document au même moment, agent
    périmé, fenêtre trop grosse… Chacune était abandonnée avec un simple avertissement en
    console ;
  - **le décalage d'horloge** et **l'état de la file** (taille, âge de la plus ancienne
    fenêtre), relevés à chaque envoi par tranches grossières, au plus un par envoi ;
  - **la cause d'un échec** : `429` à part, réponse qui n'est pas le JSON du moteur (portail
    captif, proxy), et, là où l'hôte sait la dire, délai, DNS, TLS ou connexion refusée ;
  - **un capteur qui ne s'accroche pas** à l'éditeur pour lequel il est chargé.

  VS Code suit désormais le réglage de télémétrie de l'éditeur : désactivé, rien n'est compté
  ni envoyé. Les IDE JetBrains n'exposent pas leur accord de partage de données par une API
  publique : le plugin ne peut pas le suivre, et sa page le dit.

- **Une fenêtre n'est plus perdue ni bloquée par une réponse qui n'est pas celle du moteur**
  (les cinq agents). Un portail captif qui répondait `200` en HTML faisait passer la fenêtre
  pour reçue : elle était retirée de la file et perdue. Elle y reste désormais, comme quand le
  moteur est injoignable. Et un `413` — un lot de plus d'1 Mio — bloquait la file pour
  toujours : le lot est maintenant renvoyé fenêtre par fenêtre, et seule la fenêtre trop grosse
  est abandonnée ([`docs/moteur.md`](docs/moteur.md), *Ce que le moteur refuse*).

- **Le devoir fermé et l'examen chronométré** (les quatre agents qui listent des devoirs). Un
  devoir qu'un étudiant ne peut plus rendre — sa classe archivée, ou lui retiré du devoir — reste
  listé, dit qu'il est fermé et ne peut plus être choisi, comme un devoir échu : il était
  proposé, puis refusé. Un examen chronométré dit sur sa ligne qu'il se passe dans l'éditeur de
  Certimens, et le refus d'une copie dont le temps est écoulé (`exam_time_over`) est dit dans la
  langue de l'étudiant au lieu de la phrase anglaise du moteur. Les devoirs sans échéance sont
  listés en dernier, sans date inventée ([`docs/moteur.md`](docs/moteur.md), *Les deux autres
  portes*).

- **Le plugin JetBrains compile entièrement.** La couche IDE, écrite sans jamais avoir été
  compilée, compile contre IntelliJ IDEA 2025.3 et le paquet se construit ; 140 tests du cœur
  passent. Le *Plugin Verifier* le déclare compatible avec IntelliJ IDEA 2025.3, le minimum
  déclaré, sans aucune API dépréciée, expérimentale ou interne, et la CI le relance à chaque
  build contre ce seul IDE, déjà téléchargé pour compiler (`-PverifyRecommended` pour la liste
  complète, plusieurs Go). Reste à le charger dans un vrai IDE (`jetbrains/TESTING.md`).

- **Corrections par agent**, à reprendre dans la section de chacun au prochain tag :
  - *LibreOffice* : une échéance écrite avec neuf chiffres de fraction n'était pas lue, et le
    devoir échu restait sélectionnable ; les devoirs sont triés par instant et non par texte ;
    un `certimens.json` retouché à la main avec une clé du mauvais type n'arrête plus l'agent ;
    un `.docx` trop gros est refusé avant d'être lu en mémoire.
  - *VS Code* : les erreurs réseau s'affichent dans la langue de l'étudiant et non plus en
    anglais (« fetch failed ») ; le collage est suivi par l'API stable de l'éditeur, sans
    détection de version ; la liste des devoirs marque d'un cadenas ceux qu'on ne peut plus
    rendre.
  - *Word* : l'envoi des compteurs a un délai, comme les autres appels ; le capteur attend que
    son gestionnaire de sélection soit enregistré, et un refus d'Office se voit.
  - *Navigateur* : le contrôle de types passe en `strictNullChecks`, et la lecture de Google
    Docs ne crée plus un tableau par caractère toutes les 30 secondes.
  - *JetBrains* : la fenêtre d'outils n'impose plus la ponctuation française au nom de fichier
    affiché en anglais.

- **Tests plus rapides** : la suite LibreOffice passe de 70 s à 3 s — son faux moteur attendait
  une demi-seconde à chaque arrêt. Les tests d'hôte de VS Code ne lancent plus qu'un éditeur,
  au minimum déclaré, avec `@vscode/test-electron` 4.

- **Le volet Word et le flux de mise à jour de LibreOffice sont servis à `certimens.fr`**
  (`https://certimens.fr/plugins/…`, `WORD_BASE_URL` du build et `update.xml`), le domaine
  vers lequel GitHub Pages redirige désormais `certimens.github.io`. Le volet s'ouvre donc sur
  l'origine du site vitrine, qu'il partage avec lui : un choix assumé, écrit dans
  [`docs/complement-word.md`](docs/complement-word.md) (*Hébergement*).

- **Chaque boutique a son environnement GitHub** (`store-chrome`, `store-firefox`, `store-edge`,
  `store-opera`, `store-vscode-marketplace`, `store-openvsx`, `store-jetbrains-marketplace`) :
  ses secrets n'existent que là, et un relecteur obligatoire peut faire attendre la publication
  jusqu'à un clic ([`docs/publication.md`](docs/publication.md), *Un environnement par
  boutique*). **Open VSX est publié par la release**, comme le Marketplace : le même `.vsix`,
  avec `ovsx` (`make -C vscode publish-openvsx`) et le jeton `OVSX_PAT`.

- **CI, publication et site.** Chaque job de la matrice des boutiques du navigateur ne reçoit
  plus que les secrets de **sa** boutique ; le déploiement Pages ne restaure plus de cache npm
  (il sert le code du volet Word) et déclare `contents: read` ; les jobs d'hôte et Safari sont
  plafonnés à 30 minutes. Le site gagne une adresse canonique, des `hreflang` absolus avec
  `x-default`, les balises Open Graph et un `sitemap.xml`, un seul titre de premier niveau par
  page, et des cartes d'agents sur une colonne sous 800 px. `make check-selftest` suit les noms
  de compteurs à chiffres et `_` ; `release-plan.py` compte `vscode/.vscodeignore` dans le
  paquet VS Code.

- **Outillage relevé** (aucun paquet ne le porte) : ESLint 10.17, Playwright 1.66, web-ext
  10.10, stylelint 18.2, html-validate 11.29, `@vscode/test-electron` 4.0, ruff 0.17.7, coverage 7.18, et la CI sur Node 26
  (LTS). Les types de VS Code passent à 1.150, et le minimum de l'extension avec eux
  (`engines.vscode`, `align-engines.mjs`).

- **Accessibilité : ce qu'un lecteur d'écran et un clavier obtiennent des quatre agents**
  (`browser`, `word`, `libreoffice`, `vscode` — à reprendre dans la section de chacun au
  prochain tag). Rien ne change dans ce qui est mesuré ni dans ce qui part
  (`docs/developpement.md`, *Accessibilité*).
  - **Les messages sont annoncés** : une réussite poliment, un échec tout de suite. Ils
    n'étaient qu'affichés.
  - **Le focus ne se perd plus** quand le bouton pressé disparaît — à la demande du code, à son
    annulation, à la déconnexion, à la création du document : il passe au contrôle suivant.
  - **Le code d'appairage est lu** : nommé par le lien qui reçoit le focus dans la popup, le
    volet et le panneau ; dans LibreOffice, un champ en lecture seule, sélectionnable, qui
    reçoit le focus.
  - **La popup se parcourt entièrement au clavier** : le choix d'un `.docx` n'était atteignable
    qu'à la souris.
  - **Un champ refusé est désigné** (`aria-invalid`, description, focus), y compris l'adresse
    du moteur repliée sous *Paramètres avancés*.
  - **Contrastes et thèmes** : le bord des champs passe de 1,74:1 à 3,36:1, les liens sont
    soulignés, le focus a le même anneau partout, les thèmes de contraste de Windows
    retrouvent des bordures, et le panneau VS Code reste clair sous le thème clair à contraste
    élevé.
  - **La langue suit** : le titre des pages est traduit, et le panneau VS Code est reconstruit
    quand le compte fait changer la langue.
  - **VS Code** : la barre d'état dit son infobulle au lecteur d'écran.
  Phrases « Nouveautés » proposées :
  *« Accessibilité : messages annoncés par les lecteurs d'écran, parcours complet au clavier,
  contrastes renforcés. »* /
  *« Accessibility: messages announced by screen readers, full keyboard access, stronger
  contrast. »*

- **Une frappe compte là où le texte lu est écrit** (`browser`, `libreoffice` — à reprendre
  dans la section de chacun au prochain tag). Des touches tapées à côté du texte partaient comme
  des frappes de rédaction (`docs/mesures.md`, *Une frappe compte là où le texte lu est écrit*).
  - **LibreOffice** : un commentaire en marge et un graphique édité sur place ne sont plus
    comptés. Mesuré dans un vrai Writer : la taille de police, *Rechercher et remplacer* et le
    texte de remplacement d'un objet ne l'ont jamais été.
  - **Extension navigateur, site ajouté** : sur un Moodle ou un Canvas reconnu, seul le champ du
    devoir compte ; ailleurs, un champ dans un dialogue (le texte de remplacement d'une image)
    ne compte plus quand la page a un champ hors dialogue.
  Phrases « Nouveautés » proposées :
  *« Ce que vous tapez à côté de votre texte — un commentaire, la description d'une image —
  n'est plus compté comme de la rédaction. »* /
  *« What you type beside your text — a comment, an image description — is no longer counted
  as writing. »*

- **Ce que l'agent dit enfin à l'étudiant** (`browser`, `word`, `libreoffice`, `vscode` — à
  reprendre dans la section de chacun au prochain tag). Cinq choses que le moteur savait et que
  la fenêtre de l'agent taisait ; aucune ne change ce qui est mesuré ni ce qui part
  (`docs/moteur.md`, *Ce que l'agent dit à l'étudiant de ce que le moteur sait*).
  - **La connexion expire, et l'agent prévient quatorze jours avant** au lieu de laisser
    l'étudiant le découvrir par un refus au milieu d'une rédaction.
  - **Un compte dispensé de mesure n'envoie plus rien, et la fenêtre le dit.** Le moteur jetait
    ces fenêtres ; l'agent affichait « synchronisé ».
  - **La file se voit** : combien de mesures attendent et depuis quand, un bouton **Envoyer
    maintenant**, et une confirmation avant une déconnexion qui en perdrait. Dans l'extension
    navigateur, la déconnexion tente désormais un envoi avant de révoquer le jeton.
  - **`Retry-After` est respecté** sur un `429` ou un `503`, borné à quinze minutes, pour la
    file comme pour l'appairage. **Sauf dans le volet Word**, qui ne voit cet en-tête que si le
    moteur l'expose aux autres origines — un changement à demander côté moteur ; d'ici là le
    volet garde son délai fixe.
  - **La dernière mesure reçue, et l'archivage**, dans la fenêtre du document. Dans VS Code,
    seulement après un dépôt : c'est la seule lecture du document que cet agent fasse.
  Phrases « Nouveautés » proposées :
  *« Certimens vous prévient avant que votre connexion n'expire, vous montre les mesures en
  attente d'envoi et vous laisse les envoyer d'un clic. »* /
  *« Certimens now warns you before your sign-in expires, shows the measurements waiting to be
  sent and lets you send them with one click. »*

- **VS Code : le fichier au premier plan, et les notebooks** (`vscode` — à reprendre au
  prochain tag). La barre d'état dit si le fichier ouvert est mesuré, et sinon pourquoi (exclu,
  hors du projet, jamais enregistré) ; la commande **Certimens : exclure ce fichier de la
  mesure / le mesurer à nouveau** modifie `certimens.exclude` pour lui seul. **Un notebook est
  mesuré** — il ne l'était pas, sans un mot : un capteur et un document par `.ipynb`, le texte
  de ses cellules mis bout à bout, ses sorties jamais lues. Une cellule ajoutée, retirée,
  déplacée ou exécutée n'est pas une frappe ; la fenêtre où cela arrive part sans
  `counts.rewrites`. Un notebook ne se dépose pas depuis l'éditeur. Éprouvé dans un vrai
  VS Code (`make -C vscode test-host`) ; un vrai noyau Jupyter reste à vérifier à la main
  (`vscode/TESTING.md`).
  *« Certimens mesure aussi vos notebooks, et la barre d'état vous dit si le fichier ouvert est
  mesuré. »* /
  *« Certimens now measures your notebooks too, and the status bar tells you whether the open
  file is measured. »*

- **L'outillage se vérifie lui-même** (CI). `make check-selftest` abîme une copie du dépôt, une
  règle à la fois, et exige que `make check` le voie — trois trous de plus y ont été trouvés et
  fermés. `actionlint` et `zizmor` relisent les workflows (`make lint-workflows`) : chaque
  action est désormais épinglée par son commit, plus par son tag. Et le déploiement du site
  vérifie ce qu'il vient de servir : le volet Word à sa version, le flux LibreOffice, et le
  `.oxt` que ce flux désigne.

- **Une relecture des quatre agents, et ce qu'elle a corrigé** (`browser`, `word`,
  `libreoffice`, `vscode` — à reprendre dans la section de chacun au prochain tag). Rien ne
  change dans ce qui part au moteur ni dans ce que l'étudiant voit ; ce sont des mesures qui se
  perdaient ou se comptaient de travers.
  - **Un jeton mort ne fait plus oublier le document** (les quatre). La lecture d'un document
    répond `404` aussi à un jeton expiré ou révoqué ; l'agent y lisait « supprimé », oubliait le
    lien, et ouvrait un second document au prochain appairage. Il demande maintenant d'abord
    qui il est (`GET /api/auth/me`), et un `401` reste un `401` (`docs/moteur.md`).
  - **Un jeton remis n'est plus lâché sur un `429` ou un `5xx`** (`browser`, `libreoffice`,
    `vscode`) : seul un `401` ou un `403` met fin à l'adoption, et un code expiré ne compte plus
    une fois le jeton tenu. VS Code **révoque le jeton qu'un nouvel appairage remplace**.
  - **Extension navigateur** : la dernière fenêtre n'est plus perdue quand un onglet Google
    Docs se ferme pendant un export ; un clic, une sélection ou une sortie d'avant une
    suspension ou une déconnexion ne tombent plus dans la première fenêtre d'après ; l'âge du
    volume lu se mesure sur l'horloge monotone ; plus de renommage inutile après chaque
    création ; l'export Google Docs et la télémétrie ont leur délai d'attente.
  - **Complément Word** : une lecture du document qui échoue rend ses évènements à la suivante
    — la frappe qu'ils portaient revenait en collage ; une reprise refusée par un `400` ou une
    erreur du moteur ne fait plus abandonner les fenêtres du fichier ; une suspension décidée
    dans un autre volet clôt la session de celui-ci.
  - **Extension LibreOffice** : seul un `201` venu de l'adresse demandée vaut « fenêtre
    reçue » — une page de maintenance ou de proxy en `200` vidait la file ; une réponse qui
    n'est pas du HTTP ou du JSON est une panne de réseau, plus une faute de l'agent ; une
    redirection hors `http(s)` est refusée ; AltGr+lettre n'est plus lu comme un raccourci ;
    un collage n'est plus haché quand rien n'a été copié.
  - **Extension VS Code** : quitter l'éditeur après le scellement de la fenêtre (deux secondes
    sans frappe) compte enfin la sortie, et date ce qui est collé au retour ; Entrée avec deux à
    quinze espaces d'indentation est une frappe, pas autant de frappes que d'espaces.
  - **Moteur injoignable** (`word`, `vscode`) : une fenêtre scellée n'ouvre plus sa propre
    tentative d'envoi ; elle attend la boucle d'une minute, et ne retient plus le verrou de la
    file derrière une connexion qui ne répond pas.

- **Une release part de `main`** (CI). Le formulaire refuse de publier depuis une autre branche,
  un tag posé à la main sur un commit que `main` ne contient pas aussi ; la version d'un tag est
  vérifiée par une expression régulière et non par un motif du shell ; le flux de mise à jour de
  LibreOffice n'est publié qu'**après** la release GitHub qu'il désigne ; la version « déjà
  publiée » du complément Word et du flux est le **plus haut tag**, non le plus proche de la
  branche d'où le site est redéployé ; les commits dépassés d'un PR n'occupent plus la CI.
  `make check` nomme désormais chaque lien symbolique attendu (une copie qui a dérivé d'une
  ligne passait) et lit les genres de suite écrits en `kind = '…'` (un genre mal orthographié
  dans le capteur du navigateur passait).

- **Une mesure de plus, facultative : la matière réécrite** (`counts.rewrites` — `browser`,
  `word`, `libreoffice`, `vscode`, à reprendre dans la section de chacun au prochain tag ; **le
  moteur d'abord** : un moteur qui ne connaît pas la clé refuse la fenêtre entière). Le moteur
  estime désormais, à part de ce qui est collé, quelle part du texte tapé a été recopiée d'une
  source plutôt que composée : qui compose réécrit en avançant, qui recopie ne fait que
  corriger. Chaque agent compte donc les caractères **retirés puis remplacés par un texte
  différent, tapé au clavier** — pas une coquille corrigée, pas le même mot retapé, pas un
  collage, pas un aller-retour (`docs/mesures.md`, *La matière réécrite*). Le texte retiré et
  son remplacement sont comparés sur le poste, en mémoire, deux mille caractères chacun au
  plus ; aucun des deux n'est conservé après la comparaison ni envoyé, et le mode debug n'en dit
  qu'un nombre. Trois constantes communes de plus (`REWRITE_MIN_CHARS`, `REWRITE_SAME_SHARE`,
  `REWRITE_MAX_CHARS`), que `make check` compare. **La clé est absente là où ce qui est retiré
  ne se lit pas**, jamais à zéro : dans l'extension navigateur, sur Google Docs, Word Online et
  Overleaf — elle n'y est envoyée que d'un site ajouté par l'étudiant, dont le champ est un vrai
  champ de texte, lu au caractère sous le curseur et jamais en entier ; dans VS Code, à la
  première fenêtre d'une session et pour un fichier de plus de 300 000 unités. VS Code ne
  donnant que la longueur de ce qu'une modification retire, son capteur **suit le texte du
  fichier en mémoire** d'une modification à la suivante — la lecture qu'il gardait déjà, plus
  une copie au plus entre deux fenêtres, vérifiée contre l'éditeur à chaque fenêtre, jamais
  écrite ni envoyée (`docs/extension-vscode.md`, *La matière réécrite*). Éprouvé dans un vrai
  Chromium et un vrai VS Code (`make test-host`). Les fiches des boutiques n'ont pas à changer :
  ce qui part reste un nombre. Phrases « Nouveautés » proposées :
  *« L'agent mesure mieux la part de votre texte que vous avez composée vous-même : il compte ce
  que vous réécrivez en cours de route. Le calcul se fait sur votre poste ; aucun texte ne le
  quitte. »* /
  *« The agent now better measures how much of your text you composed yourself: it counts what
  you rewrite along the way. The comparison happens on your device; no text ever leaves it. »*

- **Les quatre agents disent où leur code a échoué** (`browser`, `word`, `libreoffice`,
  `vscode` — à reprendre dans la section de chacun au prochain tag ; **le moteur d'abord** :
  un moteur plus ancien refuse un rapport de plus de 4 Kio, et l'agent abandonnerait alors ses
  compteurs avec). Une erreur de leur propre code part avec les compteurs, sous `faults` : son
  type et ses frames dans les fichiers de l'agent (`fonction@fichier.js:ligne:colonne`), jamais
  le message, jamais un répertoire ni une adresse ; au plus dix erreurs distinctes et douze
  frames chacune (`docs/moteur.md`, *Ce que l'agent dit de lui-même*). Sous Firefox, toujours
  derrière l'accord `technicalAndInteraction`. Phrases « Nouveautés » proposées :
  *« Quand l'agent rencontre une erreur, il indique l'endroit de son code où elle s'est
  produite, pour qu'elle soit corrigée plus vite. Jamais le texte de vos documents. »* /
  *« When the agent hits an error, it reports where in its code it happened, so it gets fixed
  faster. Never the text of your documents. »*

- **« Signaler un problème » dans les quatre agents** (`browser`, `word`, `libreoffice`,
  `vscode` — à reprendre dans la section de chacun au prochain tag ; **le moteur d'abord** : son
  interface doit savoir ouvrir le formulaire depuis le lien). Le lien ouvre, dans le navigateur,
  le formulaire d'aide de l'espace Certimens en mode « problème » — le même que celui du pied de
  page, la même route, la même boîte support — avec un bloc d'informations techniques que
  l'étudiant voit en entier et peut retirer : versions, système, état d'envoi, file, compteurs
  d'erreurs. Rien n'est envoyé par l'agent lui-même, et le lien marche sans être connecté —
  c'est quand l'appairage échoue qu'on en a le plus besoin. `make check` compare désormais les
  quatre constructeurs au contrat (`docs/moteur.md`, *Signaler un problème*). Au passage, VS Code
  ouvre son lien d'appairage tel quel : réécrit par un `vscode.Uri`, son `?user_code=` arrivait
  encodé. Phrases « Nouveautés » proposées :
  *« Nouveau : un lien « Signaler un problème » ouvre le formulaire d'aide, prérempli avec l'état
  de l'agent. Aucun texte de vos documents n'y figure, et vous relisez tout avant d'envoyer. »* /
  *« New: a "Report a problem" link opens the help form, prefilled with the agent's state. No
  text from your documents is included, and you review everything before sending. »*

- **Un genre de suite de plus, `suggest`, et la règle « fin de texte » chez les quatre**
  (`browser`, `word`, `libreoffice`, `vscode` — à reprendre dans la section de chacun au
  prochain tag ; **le moteur d'abord** : il doit connaître `suggest` avant qu'une version de
  l'extension VS Code qui l'envoie soit publiée, sans quoi il refuse la fenêtre entière).
  - **VS Code : une complétion, une suggestion d'assistant ou un extrait accepté n'est plus un
    collage.** Depuis VS Code 1.97 l'éditeur annonce ses collages et ses dépôts ; un bloc arrivé
    sans annonce part en suite `suggest`, qui n'est ni un collage ni une frappe et que le moteur
    ne compte plus en caractères injectés. Sur un éditeur plus ancien, tout bloc reste `paste`.
  - **Aller à la fin de son texte n'est plus y revenir**, maintenant aussi dans LibreOffice
    (curseur lu à l'évènement qui suit le déplacement, vérifié dans un vrai Writer) et sur les
    sites ajoutés du navigateur. Google Docs, Word Online et Overleaf ne donnent pas la position.
  - **VS Code : la file hors ligne est un fichier en ajout seul** (`queue.jsonl` sous le stockage
    de l'espace de travail) : une fenêtre scellée coûte une ligne, plus la réécriture de toute la
    file. Une file laissée dans l'ancien stockage est reprise.
  - **Word : « le même fichier, renommé ou déplacé, ou une copie ? »** Le volet le demande une
    fois quand un fichier porte l'identité d'un autre emplacement, au lieu de le prendre d'office
    pour une copie ; en attendant la réponse, la mesure continue et rien ne part pour ce fichier.
  - **LibreOffice : après *Enregistrer sous*, le document continue dans le nouveau fichier** au
    lieu de scinder son dossier à la réouverture ; et une copie massive ne fige plus Writer, ses
    empreintes étant calculées sur un fil à part.
  - **Navigateur : le jeton n'est plus lisible depuis les scripts de contenu** sous Chromium
    (`storage.local` fermé aux contextes non fiables ; l'état utile leur arrive par message).
    Firefox n'a pas ce verrou : rien n'y change.

  Phrases « Nouveautés » proposées :
  *« Les complétions et suggestions acceptées dans VS Code ne sont plus comptées comme des
  collages ; reprendre l'écriture à la fin de son texte n'est plus compté comme un retour en
  arrière. »* /
  *« Accepted completions and suggestions in VS Code are no longer counted as pastes; resuming
  at the end of your text is no longer counted as going back. »*

- **Une passe complète sur les quatre agents : ce qui perdait des mesures, ce qui les envoyait
  sous le mauvais compte, ce qui comptait à tort** (`browser`, `word`, `libreoffice`, `vscode` —
  à reprendre dans la section de chacun au prochain tag). Dans l'ordre de ce que ça coûtait :
  - **un nom de document déjà pris jetait toutes les mesures du document.** Le moteur ne tient
    qu'un document vivant par nom et par compte (`409 document_name_taken`), et les quatre
    agents lisaient ce refus de *créer* comme le refus d'une *fenêtre* : après une déconnexion
    suivie d'une reconnexion, sur un second poste, ou avec deux fichiers du même nom, chaque
    fenêtre était abandonnée, sans un mot. Un document créé sans que personne regarde prend
    désormais un nom libre (le nom, puis l'instant) ; un nom tapé par l'étudiant lui est dit
    (`error.nameTaken`) ; et un refus de créer ne coûte plus jamais la fenêtre qui attendait ;
  - **ce qu'un compte avait mesuré pouvait partir sous le suivant.** Une fenêtre scellée
    pendant la déconnexion entrait en file après l'effacement. La déconnexion scelle, envoie,
    révoque puis efface sous le verrou de la file, et rien n'entre en file sans compte connecté ;
  - **complément Word : la file s'arrêtait pour de bon** dès qu'une fenêtre était scellée
    pendant la reprise d'un document (interblocage entre la reprise et le verrou de la file), à
    chaque ouverture ensuite. Et un fichier ouvert *avant* l'appairage, ou hors ligne, ouvrait
    un second dossier — de même dans LibreOffice : la reprise est redemandée avant toute création ;
  - **VS Code : deux fenêtres de l'éditeur s'effaçaient leurs mesures** (la file vivait dans un
    stockage que chaque fenêtre réécrit en entier — elle passe dans celui de l'espace de
    travail), **un fichier renommé créait un second document**, et **le panneau s'affichait sans
    ses styles**, sa propre politique de sécurité les refusant ;
  - **LibreOffice : deux vidages simultanés sautaient une fenêtre sur deux** (déconnexion
    pendant un rattrapage), et `http://0x08080808/` passait pour un hôte local ;
  - **comptage** : Entrée avec son indentation n'est plus un collage dans VS Code, un évènement
    à plusieurs curseurs ne fabrique plus un rythme impossible, Échap ou F5 ne soldent plus une
    sélection ni un trajet dans le navigateur, Maj+Inser ne compte plus deux révisions dans
    LibreOffice, et rien de ce qu'un geste a laissé en attente ne traverse plus la fin d'une
    session ;
  - **aller à la fin de son texte n'est plus compté comme y revenir** : cliquer dans son
    document pour reprendre où l'on en était ne lève plus ni saut ni reformulation dans VS Code,
    ni reformulation dans Word — la règle que tient déjà l'éditeur du moteur, portée là où le
    capteur connaît la position (`docs/mesures.md`, *Règles de comptage*) ;
  - **`offline` dit un moteur hors d'atteinte**, plus un moteur qui a répondu une erreur ; un
    renommage refusé n'est plus réessayé chaque minute ; aucun appel n'attend plus de 30 s ; un
    jeton remis par l'appairage n'est plus perdu si l'appel suivant échoue.

  `docs/moteur.md` (*Un nom déjà pris*, *File hors-ligne*), `docs/mesures.md` et la page de
  chaque agent le disent ; `make check` tient désormais la règle du nom chez les quatre.
  **Cassant** : la file de VS Code change de stockage, une file en attente n'est pas reprise.
  Phrases « Nouveautés » proposées :
  *« Corrige plusieurs cas où des mesures pouvaient être perdues (document de même nom,
  déconnexion, fichier renommé) et fiabilise la reprise d'un document. »* /
  *« Fixes several cases where measurements could be lost (same-named document, sign-out,
  renamed file) and makes resuming a document more reliable. »*

- **Les quatre agents comptent ce qui leur arrive, et l'envoient** (`browser`, `word`,
  `libreoffice`, `vscode` — à reprendre dans la section de chacun au prochain tag). Installations,
  mises à jour, démarrages, exceptions de leur propre code, refus et échecs réseau, files
  débordées : neuf compteurs, envoyés au plus toutes les 15 minutes une fois appairé, par
  `POST /api/plugins/telemetry` — des nombres, jamais un message d'erreur. Firefox demande
  l'accord de l'étudiant avant le premier envoi. `docs/moteur.md` (« Ce que l'agent dit de
  lui-même ») est le contrat, et `scripts/check-coherence.py` compare désormais le vocabulaire,
  la période et le plafond des quatre avec lui. Phrases « Nouveautés » proposées :
  *« Certimens envoie désormais quelques compteurs techniques anonymes (démarrages, erreurs) pour
  repérer plus vite une version défectueuse. Aucun contenu n'est envoyé. »* /
  *« Certimens now sends a few anonymous technical counters (starts, errors) to spot a faulty
  version sooner. No content is sent. »*

- **La documentation dit ce que le remaniement est devenu côté moteur.** Il se note désormais
  sur la **matière reprise** — le texte retiré du déjà-écrit ou inséré dedans, lu en caractères
  sur les portées du bloc `text` — et plus sur les gestes ; `counts.reformulations` et
  `counts.revisions` ne servent plus que de repli, sans poids, pour une rédaction sans portée, et
  `counts.corrections` n'y entre plus. Aucun agent ne change : le corps est le même, seule la
  lecture qu'en fait le moteur a bougé. `docs/mesures.md` (*Le texte lu*, *Ce que ça déplace*)
  et `docs/moteur.md` le disent, et ne citent plus le poids ×5 comme s'il tenait encore.

- **Il n'y a plus qu'un corps de mesure, et il ne se négocie pas.** Les agents envoyaient à la
  fois ce qu'ils avaient observé et les compteurs qu'ils en tiraient, tenaient chacun les
  seuils qui font d'un silence une pause ou une hésitation, et savaient se replier sur une forme
  plus ancienne devant un moteur qui ne les comprenait pas. Tout cela disparaît d'un coup, et
  c'est un **changement cassant** : le moteur et les quatre agents changent ensemble. Une
  fenêtre porte désormais son **déroulé** (`runs`), ce que seul le capteur sait classer
  (`counts`), le rythme (`flight`, `dwell`), le texte lu (`text`) et les cumuls de la séance
  (`sum`) — et **rien de ce qui s'en déduit** : le nombre de frappes, de collages, de caractères
  injectés, de restitutions, de pauses et d'hésitations est calculé par le moteur, à un seul
  endroit. Un capteur écrit chaque silence d'au moins une seconde à sa durée réelle et ne le
  classe plus ; un silence ne traverse jamais une séance, et **toute durée** — fenêtre, suites,
  silences, écarts entre frappes, appuis, temps de frappe — se lit sur l'horloge monotone,
  l'horloge murale ne servant plus qu'à dater. Dans le complément **Word**, un silence
  s'achève au premier événement de la différence tapée suivante, le temps de frappe repart de
  zéro avec une fenêtre de seuls déplacements reportée et ne dépasse jamais la durée de la
  fenêtre, et une fenêtre scellée en cours d'analyse annonce le texte de sa dernière
  différence. Dans l'extension **VS Code**, un bloc de plus de quinze caractères arrivé d'un
  coup — collage, extrait, complétion acceptée — part en suite `paste` et compte dans les
  cumuls. Dans l'extension **navigateur**, l'appui d'une touche se compte au relâchement, dans
  la fenêtre alors ouverte, et une fenêtre n'est marquée `offline` que si le moteur n'a pas
  répondu du tout. Il n'y a plus de numéro dans le corps, plus de repli, plus de mesures retirées
  par paliers pour un moteur plus ancien : un refus abandonne la fenêtre, et une fenêtre restée
  en file sous une forme antérieure est abandonnée elle aussi. Toujours des nombres et des
  catégories — aucune touche, aucun caractère, aucune empreinte du texte. La forme, champ par
  champ, est dans [`docs/moteur.md`](docs/moteur.md#le-corps-de-mesure) ; ce que chaque capteur
  compte, dans [`docs/mesures.md`](docs/mesures.md).

- **Extension navigateur : une hésitation n'est plus comptée deux fois autour d'un collage.**
  S'arrêter deux secondes, coller au clavier puis reprendre comptait une hésitation au
  raccourci, une seconde à la frappe suivante, et parfois une pause par-dessus. Le silence est
  maintenant lu une fois, entre deux frappes comptées, comme la pause l'était déjà.

- **Une pause de réflexion se compte entre deux frappes, plus à la reprise d'un clic ou d'un
  collage.** Les quatre agents comptaient une pause dès qu'une activité quelconque reprenait
  après un silence. Une fenêtre pouvait donc porter plus de pauses que de frappes — celle qui ne
  contient qu'un collage fait après un silence en est le cas ordinaire — et le moteur, qui tient
  cette inégalité pour impossible, signalait l'intégrité des mesures d'un étudiant qui n'avait
  fait que prendre sa souris. La pause tombe désormais quand la **frappe** reprend, et le
  silence passé à cliquer en reste une seule ([`docs/mesures.md`](docs/mesures.md)).

- **Reformuler une phrase est enfin compté comme un remaniement.** Les quatre agents
  distinguaient la coquille réparée sur-le-champ, le passage repris plus tard et la
  restructuration d'un bloc — mais le compteur du milieu ne se déclenchait pour ainsi dire
  jamais, et le travail de réécriture d'un étudiant se retrouvait dans la même case que ses
  fautes de frappe. La branche ne s'ouvrait que sur une séquence étroite : déplacer le curseur
  **aux flèches**, puis commencer par Retour arrière. Reprendre sa fin de phrase au raccourci
  d'effacement de mot, cliquer sur le mot à corriger plutôt que reculer de trente caractères, ou
  revenir insérer un mot sans rien supprimer, ou tenir la touche enfoncée sur une phrase entière
  passaient tous à côté — et le clic, lui, était compté comme une restructuration de bloc, à
  plusieurs fois le poids. Les trois cases ont désormais la même frontière chez les quatre, aux
  limites près de ce que chaque hôte laisse voir : réparer sur place ce qu'on vient de taper,
  revenir sur ce qui est écrit, et remanier un bloc entier. **Un geste compte une fois** —
  effacer un mot de vingt caractères est un remaniement, pas vingt, qu'on l'ait martelé, tenu ou
  retiré d'un raccourci —, une seule flèche reste un effleurement là où Début, Fin ou un saut
  de mot sont un trajet, et remplacer une sélection n'est jamais facturé deux fois. Ce qu'un
  étudiant fait en reprenant son texte est désormais visible pour ce que c'est
  ([`docs/mesures.md`](docs/mesures.md)).

- **Un document écrit dans deux éditeurs reste un seul document.** Un mémoire commencé dans Word
  et poursuivi dans LibreOffice Writer ouvrait jusqu'ici deux dossiers côté moteur : chaque agent
  ne reconnaissait que ses propres fichiers, et la moitié du travail manquait à chacune des deux
  copies que lisait l'enseignant. Le fichier porte désormais, dans ses propriétés personnalisées,
  le nom du document Certimens qu'il alimente — `CertimensEngineDocument`, écrit et relu à
  l'identique par les deux agents — et l'ouvrir dans l'autre éditeur **reprend ce document**,
  sans rien demander. Rien de ce qui est lu là n'est cru sur parole : la forme de l'identifiant
  est vérifiée avant qu'il n'entre dans une adresse, le moteur refuse un document qui n'est pas
  à ce compte — ce qui règle le fichier qu'un camarade envoie —, seul un étudiant reprend, un
  enseignant qui ouvre la copie qu'on lui a rendue ne mesurant jamais dedans, et une copie
  enregistrée sous un autre nom reçoit son propre dossier plutôt que celui de l'original. Côté
  **Word**, l'identité change de contenant pour que Writer la lise : les liens existants ne sont
  pas repris, un document déjà suivi reçoit une identité neuve et son dossier précédent reste tel
  quel ([`docs/complement-word.md`](docs/complement-word.md),
  [`docs/extension-libreoffice.md`](docs/extension-libreoffice.md)).

- **Chaque agent dit au moteur ce qu'il est et dans quelle version.** Un en-tête
  `X-Certimens-Agent: <type>/<version>` part désormais sur chaque appel des quatre agents, et le
  moteur le range à côté des mesures : l'enseignant qui lit une copie voit avec quel outil elle a
  été écrite — et, quand une copie a été commencée dans Word et finie dans un navigateur, il voit
  les deux. Cela ne prouve rien et ne cherche pas à le faire : les agents sont publics, l'en-tête
  se recopie. Ce qu'il apporte, c'est la précision qui manquait — jusqu'ici le moteur savait
  reconnaître « une extension de navigateur » sans jamais savoir laquelle, ni quelle version, ce
  qui rendait indécidable la seule question utile le jour où un build compte mal. Un numéro de
  version de logiciel, partagé par tous ceux qui l'ont installé : rien n'est recueilli du système
  ni de la machine. `make check` compare les quatre déclarations
  ([`docs/moteur.md`](docs/moteur.md)).

- **Se déconnecter met fin à ce que le jeton autorisait, et pas seulement au jeton.** Les quatre
  agents révoquaient le jeton puis réécrivaient la seule configuration : la carte des documents,
  les titres, la file et son curseur survivaient — et la mesure ne s'arrêtait pas, les capteurs
  ne consultant que la pause. Sur un poste partagé par deux étudiants, un poste d'établissement
  ou une machine passée de main en main, le compte suivant héritait donc de tout cela et envoyait
  les fenêtres du précédent **sous son propre porteur**, vers les documents du précédent, sans
  que ni l'un ni l'autre en soit averti ; et les quatre dictionnaires promettaient pourtant que
  la mesure s'arrête à la déconnexion. Désormais, la mesure appartient à une session : les
  fenêtres encore ouvertes sont scellées et envoyées pendant que le jeton qui les a mesurées est
  encore valable, puis tout ce qu'il autorisait est effacé — carte, titres, file, curseur et bail
  de drain du complément Word — et la suspension est remise à zéro, le choix d'un étudiant
  n'étant pas celui du suivant. Les sites ajoutés dans l'extension ne sont pas effacés : ce sont
  des permissions accordées par le navigateur, et les reprendre est un geste visible, distinct.
  S'appairer de nouveau sous un autre compte sans s'être déconnecté passe par le même effacement.
  Ce qui n'a pas pu partir avant la révocation est perdu, et c'est dit plutôt que contourné
  ([`docs/mesures.md`](docs/mesures.md)).

- **La révocation du jeton n'est plus annoncée quand elle n'a pas eu lieu.** Hors ligne, ou si le
  moteur refuse, le jeton — qui n'expire pas — reste bel et bien valable. Les agents affichaient
  malgré tout « le jeton d'accès a été révoqué ». Ils disent maintenant ce qui s'est passé, et
  renvoient l'étudiant vers son espace Certimens, seul endroit d'où le tuer.

- **Un identifiant trouvé dans un fichier n'est plus une preuve.** L'identifiant de document
  voyage dans le `.docx` et l'`.odt` : une simple copie du document de l'étudiant le porte, sans
  attaquant nulle part — un double gardé à côté de l'original, une version enregistrée sous un
  autre nom, un brouillon qu'un correcteur a renvoyé. Les agents **LibreOffice** et **Word**
  l'adoptaient tel quel et le résolvaient par une recherche nue : les frappes du second fichier
  étaient fusionnées dans le dossier du premier, le dossier renommé d'après le dernier fichier
  touché, et le bouton de dépôt y remplaçait le contenu par le mauvais fichier. Deux contrôles
  désormais, posés **avant** l'adoption, parce que le moteur ne voit jamais cette identité :
  la **forme**, qui écarte une valeur que l'agent n'aurait pas pu frapper — ce qui règle aussi
  une propriété vide ou d'un autre type, qui rendait le document définitivement non mesurable en
  silence — et le **lien**, qui refuse à un fichier l'entrée créée pour un autre. Le second
  fichier reçoit une identité neuve et retrouve l'invite de liaison que ce chemin sautait ; un
  renommage ou un déplacement rattache l'emplacement au lieu de scinder le dossier.

- **L'exclusion de fichiers de l'extension VS Code n'excluait rien.** Le motif était compilé par
  quatre remplacements successifs sur une même chaîne, et chaque passe réécrivait les
  métacaractères que la précédente venait d'émettre : les douze motifs livrés par défaut
  compilaient en une expression exigeant un deux-points dans le premier segment du chemin, donc
  aucun ne correspondait à rien. Dépendances, sortie de compilation, fichiers générés, fichiers
  minifiés et fichiers de verrou étaient mesurés, leurs chemins envoyés au moteur et un document
  créé pour chacun. La même compilation revenait en arrière sans borne : un motif posé par le
  `.vscode/settings.json` d'un dépôt cloné figeait **le fil de l'hôte d'extensions** — partagé
  par toutes les extensions de l'éditeur — pendant des minutes sur une seule frappe. Les motifs
  sont maintenant comparés segment par segment, pour un coût qui ne dépend plus de leur contenu ;
  le réglage est déclaré configuration restreinte, qu'un espace de travail non fiable ne peut pas
  poser ; et la décision est mise en cache par chemin au lieu d'être reprise à chaque évènement.
  **Les exclusions commencent donc à fonctionner** : un projet créera moins de documents côté
  moteur après la mise à jour qu'avant ([`docs/extension-vscode.md`](docs/extension-vscode.md)).

- **Une page mesurée ne peut plus forger les compteurs de sortie du document.** Le script de
  contenu tourne dans un monde isolé mais écoute le même `document` et la même `window` que la
  page : celle-ci peut émettre ces évènements elle-même. Les gestionnaires de comptage
  refusaient déjà un évènement que le navigateur n'a pas produit ; les quatre écouteurs de cycle
  de vie — visibilité, focus, perte de focus, départ de page — ne le vérifiaient pas, et une page
  pouvait porter `focus_losses` au nombre de son choix, sous le jeton de l'étudiant. Toute
  inscription d'écouteur passe désormais par un unique enregistreur qui pose la garde, pour qu'un
  écouteur ajouté plus tard ne puisse pas devenir l'exception.

- **Le capteur du navigateur démarre fermé.** Le drapeau de suspension est lu dans le stockage de
  l'extension, un aller-retour vers le processus du navigateur pendant que les écouteurs sont
  déjà posés. Il partait de « mesure » : une page chargée pendant une pause mesurait jusqu'à ce
  que la réponse arrive, et gardait ce qu'elle avait compté là, la correction assignant le
  drapeau sans sceller la fenêtre. Il part désormais fermé et n'ouvre qu'une fois la valeur
  connue — y compris si la lecture échoue, où la page restait auparavant mesurante pour toute sa
  vie.

- **Copier une phrase de son propre document et la recoller n'est plus une injection.** C'est le
  geste le plus banal qui soit — reprendre un intitulé, dupliquer une formule, déplacer un
  paragraphe — et deux agents sur quatre le comptaient comme du texte importé de l'extérieur. Le
  complément **Word** ne reçoit aucun événement de copie : il ne retenait que ce que la
  différence voyait disparaître, donc un Ctrl+C sans suppression ne laissait aucune trace. Il
  retient désormais le **bloc sélectionné**, ce qui ne peut excuser que du texte lu dans le
  document lui-même. L'extension **VS Code**, qui ne voit ni le presse-papiers ni le contenu de
  ce qu'une modification remplace, compare l'insertion au **document** : un texte qu'il
  contenait déjà ailleurs ne peut pas avoir été importé par le geste qui l'y met une seconde
  fois. Elle envoie donc `self_paste_chars_total` — le volume des restitutions — sans envoyer
  leur nombre, qu'elle ne sait toujours pas distinguer d'une complétion acceptée
  ([`docs/mesures.md`](docs/mesures.md)).

- **Une adresse de moteur en clair ne sort plus du bâtiment.** L'étudiant peut désigner un autre
  moteur que celui par défaut — un établissement qui héberge le sien — et cette adresse décide
  où part un jeton d'API **qui n'expire pas**. Les quatre agents acceptaient `http:` vers
  n'importe quel hôte : sur un moteur public joint en clair, le jeton traversait le réseau
  lisible, et un jeton lu une fois est un jeton gardé. Le refuser tout court aurait cassé le
  déploiement qui le justifie, un moteur servi sur l'intranet d'un établissement sans certificat
  ni nom public — la règle porte donc sur l'**hôte** : `http:` reste accepté vers la boucle
  locale, un nom à une seule étiquette, du `.local` et les plages privées, et `https:` est
  obligatoire partout ailleurs. Les fenêtres le disent au moment de la validation, les clients
  le redisent à chaque appel — ce qui couvre une adresse enregistrée avant la règle — et le
  motif est le même caractère pour caractère dans les quatre agents, ce que `make check` compare
  désormais ([`docs/moteur.md`](docs/moteur.md)).

- **Les jobs qui publient n'installent plus l'outillage de lint à côté des identifiants.** Les
  jobs qui déposent dans les boutiques, sur le Marketplace et sur GitHub Pages sont les seuls du
  dépôt à porter des secrets — clé du compte de service Chrome, secret JWT d'AMO, jeton du
  Marketplace. Ils faisaient `npm ci`, qui exécute le script d'installation de chacun des
  paquets de l'arbre, soit 477 pour l'agent navigateur, ESLint, Playwright et web-ext compris.
  Aucun n'en déclarait, mais rien ne le disait et Dependabot ouvre un PR groupé chaque lundi.
  Ces jobs installent désormais par `make -C <agent> install-publish`, sans exécuter aucun
  script, et un **lint de dépendances** compare le verrou à la liste des paquets autorisés à en
  avoir un : la propriété est tenue au lieu d'être heureuse
  ([`docs/publication.md`](docs/publication.md)).

- **Quatre durcissements que l'étudiant ne verra pas.** Le service worker de l'extension
  n'acceptait un message sans regarder d'où il venait : un script de contenu — qui tourne dans
  les pages que l'étudiant ajoute, donc potentiellement n'importe où — pouvait lui demander ce
  que seules ses fenêtres ont à demander, dont **ouvrir un appairage vers un autre moteur**, ce
  qui déplace le compte et tout ce qui se mesure avec. Rien sur le web ne l'atteignait, et c'est
  précisément ce qu'on vérifie une fois plutôt que de l'espérer. L'extension LibreOffice
  écrivait son jeton par un fichier temporaire au nom prévisible, que `O_CREAT` seul suit s'il
  est un lien et dont il ne corrige pas les droits — c'est `mkstemp` qui s'en charge désormais,
  et le `0600` à la création protège enfin quelque chose. Le journal d'un envoi refusé ne porte
  plus la fenêtre entière, dont l'identifiant est l'adresse complète de la page sur un site
  ajouté. Et le serveur de développement du complément Word n'écoute plus que la boucle locale.

- **Les quatre agents disent pourquoi ils ont vidé une fenêtre.** Une fenêtre de mesure n'est
  pas une rafale de frappe : c'est une période que l'agent a décidé de clore, et il la clôt
  pour quatre raisons qui ne disent pas la même chose de l'étudiant — il s'est arrêté de taper,
  le compteur a atteint son plafond, il a enregistré, il a quitté le document. Les agents le
  savaient et ne le disaient pas ; le moteur devait le deviner de la seule suite des fenêtres,
  et se trompait dans les deux sens : un `Ctrl+S` réflexe coupait une rafale en deux et
  ressemblait alors à quelqu'un qui ne s'arrête jamais, tandis qu'un aller-retour vers une
  seconde fenêtre ressemblait à un silence de réflexion. Chaque mesure porte désormais le mot
  qui le dit, dans un vocabulaire de six mots commun aux quatre
  ([`docs/mesures.md`](docs/mesures.md), [`docs/moteur.md`](docs/moteur.md)).

- **Une documentation d'installation, publiée et bilingue.** Rien dans ce dépôt ne disait à un
  étudiant — ni à l'établissement qui l'équipe — comment installer un agent : les pages de
  `docs/` sont écrites pour qui travaille sur le code. Le site publié à
  `certimens.github.io/plugins/` porte désormais une page par agent, en français et en anglais,
  avec le chemin ordinaire par la boutique et, replié en dessous, le chemin manuel : paquets de
  chaque version, déploiement par stratégie d'entreprise, et ce qu'il faut savoir avant
  d'équiper un parc. Les illustrations ne sont pas des captures : ce sont les fenêtres des
  agents, dans leur propre balisage et avec les phrases de leur propre dictionnaire — une clé
  renommée fait échouer le build plutôt que de laisser un écran faux en ligne. Les écrans des
  boutiques, eux, sont décrits en mots et jamais dessinés. Le site reprend l'habillage du site
  vitrine **en direct** : il est servi sur le même hôte, sa feuille de style est donc chargée
  telle qu'elle est publiée, et ces pages suivront ses évolutions sans que personne y revienne
  ([`docs/publication.md`](docs/publication.md)).

- **L'extension LibreOffice sait enfin qu'une version plus récente existe.** C'était le seul des
  quatre agents que personne ne mettait à jour : un navigateur met à jour ses extensions, le
  Marketplace les siennes, le volet Word est repris de son site à chaque ouverture — un `.oxt`
  installé, lui, ne savait rien, et le dépôt sur extensions.libreoffice.org n'y changeait rien,
  ce site étant un catalogue et non un service de mise à jour. L'extension dit désormais à
  LibreOffice où demander, et c'est le gestionnaire d'extensions qui compare, propose et
  installe : rien ne tourne chez l'étudiant pour ça, rien n'est à traduire, et les notes de la
  version sont à un lien. Le flux est écrit par la release et publié sur GitHub Pages, à côté du
  complément Word ([`docs/extension-libreoffice.md`](docs/extension-libreoffice.md),
  [`docs/publication.md`](docs/publication.md)).

- **Les quatre agents disent quand ils ont changé de version.** Une boutique installe une
  version nouvelle sans rien dire : l'étudiant retrouvait un bouton déplacé et n'avait nulle part
  où aller voir. Chaque agent annonce désormais une fois, dans sa propre fenêtre, la version qui
  tourne, avec un lien vers ce qu'elle change. Une installation neuve ne dit rien — elle n'a rien
  mis à jour — et la ligne ne se répète pas : la première fenêtre ouverte la dit, les suivantes
  se taisent ([`docs/extension-navigateur.md`](docs/extension-navigateur.md)).

- **L'établissement peut dire où ses étudiants rédigent**, et l'extension navigateur le propose.
  Aucun manifest ne nommera le Moodle de chaque établissement : l'étudiant devait taper
  l'adresse, et c'est là qu'il se trompait. L'école nomme désormais ses adresses une fois, depuis
  la page « Agents de mesure » de son espace, et chaque étudiant les retrouve dans les réglages
  de son extension, prêtes à accepter — elles voyagent avec le compte, donc sans un appel de
  plus. Cela **propose** et n'accorde rien : c'est le navigateur
  qui demande l'autorisation, une adresse à la fois, et l'étudiant reste libre de les refuser
  toutes comme d'ajouter une adresse que personne n'a proposée. Un moteur qui ne connaît pas
  encore la route ne propose rien, en silence ([`docs/moteur.md`](docs/moteur.md),
  [`docs/extension-navigateur.md`](docs/extension-navigateur.md)).

- **Les accents ne passent plus pour des déplacements.** Maintenir une lettre sur un Mac ouvre
  une palette d'accents, et les flèches qui la parcourent étaient comptées comme des sauts dans
  le document — pire, elles faisaient passer la correction suivante pour une reformulation
  différée, chez quelqu'un qui n'avait jamais quitté sa ligne. Une frappe prise par une
  composition (cette palette, un IME) compte toujours comme une frappe, mais rien d'autre n'en
  est lu. Et une touche morte — le `^` qui attend le `e` dont il fera `ê` — n'écrit rien par
  elle-même : elle est écartée comme une touche de modification, ce qui met enfin l'extension
  d'accord avec Word et VS Code, qui comptaient un caractère là où elle comptait deux frappes
  ([`docs/mesures.md`](docs/mesures.md)).

- **« Refaire » n'est plus compté comme une correction.** Ctrl/Cmd+Z annule, Ctrl/Cmd+**Maj**+Z
  remet ce qui avait été enlevé — l'inverse d'une correction. Les deux agents qui voient les
  touches les confondaient, ce qui gonflait les « corrections immédiates » de quiconque hésite à
  voix haute, et particulièrement sur un Mac où Cmd+Maj+Z *est* le raccourci de « refaire ». Au
  passage, la liste des touches de modification que l'extension écarte est complétée : elle ne
  nommait pas `Fn`, `Verr. Num` ni quelques autres, qui comptaient donc pour des frappes
  qu'elles n'ont jamais été ([`docs/mesures.md`](docs/mesures.md)).

- **Le capteur rend la main plus vite à l'étudiant qui écrit.** Quatre dépenses payées sur son
  propre fil ont disparu : le document n'est plus relu à chaque fenêtre mais au plus toutes les
  cinq secondes (c'était une mise en page synchrone de tout le panneau d'édition, plusieurs fois
  par minute) ; compter les caractères n'alloue plus un tableau par document ; un Ctrl+A/Ctrl+C
  sur une dissertation entière ne calcule plus ses empreintes dans le gestionnaire de l'événement ;
  et l'observateur du DOM n'est plus installé là où il n'avait rien à trouver — Word Online et
  Overleaf, les deux éditeurs qui remanient le plus leur page. Les empreintes sont désormais
  épinglées par des valeurs connues dans les quatre suites : le même texte doit donner le même
  nombre partout, sinon une restitution cesse d'être reconnue chez un agent, en silence.

- **Rattraper une journée hors ligne n'écrit plus la file à chaque fenêtre.** Entre deux envois,
  ce qui doit être écrit est « jusqu'où on est allé » — sans quoi une fenêtre repartirait — et
  c'était toute la file qui l'était : mesuré à 120 ms par écriture pour 5000 fenêtres côté
  LibreOffice, soit des minutes de disque et des gigaoctets écrits pour une seule reprise. Les
  quatre agents écrivent maintenant un curseur, et une reprise coupée en deux ne renvoie
  toujours rien deux fois.

- **Le jeton d'un étudiant ne suit plus une redirection hors du moteur.** L'agent LibreOffice
  parle par `urllib`, qui — contrairement au `fetch` des trois autres — recopie l'en-tête
  `Authorization` vers l'hôte d'arrivée, y compris en repassant de `https` à `http`. Ce jeton
  n'expire pas : celui qui fuit est gardé. La redirection est toujours suivie, le justificatif
  reste derrière. Par ailleurs, l'adresse que le moteur dit d'ouvrir pendant un appairage est
  désormais vérifiée à la lecture dans les quatre agents, avant d'atterrir dans un lien ou dans
  l'ouverture de navigateur de l'éditeur ([`SECURITY.md`](SECURITY.md)).

- **La période d'une fenêtre était transmise telle qu'elle sortait de la file**, et rien ne
  garantissait son ordre de clés. Le corps d'une mesure a une forme exacte, que le moteur
  accepte ou non : la mesure est construite à chaque envoi, donc dans l'ordre du code, mais la
  période venait du stockage de l'hôte, qui ne promet pas de rendre les clés dans l'ordre où on
  les a rangées — relue alphabétiquement, `{start, end}` devient `{end, start}`. Les quatre
  agents la **reconstruisent désormais clé par clé** au moment de l'envoi, et leurs suites le
  vérifient sur une file volontairement désordonnée ; le complément Word ne vérifiait aucun ordre
  de clés ([`docs/moteur.md`](docs/moteur.md)).

- **Trois agents se lancent dans leur hôte réel** (`make -C <agent> test-host`) : l'extension
  dépaquetée dans un vrai Chromium, l'extension VS Code dans un vrai VS Code à la version
  minimale qu'elle déclare, l'extension LibreOffice installée dans un vrai LibreOffice. Toutes
  les autres suites remplacent l'hôte par des doubles — `chrome.*`, `Office`, le module
  `vscode`, `uno` — ce qui leur permet de charger le fichier livré tel quel, et les empêche de
  voir la panne la plus bête et la plus coûteuse : celle où l'agent s'installe et ne fait rien.
  Un manifest refusé, un service worker qui jette au démarrage, une commande déclarée et jamais
  enregistrée, un `.oxt` que `unopkg` refuse : rien de tout cela n'échouait nulle part, et
  aucune boutique ne le relit. Chaque suite tourne dans un **conteneur jetable**, l'agent monté
  en lecture seule ; `make test-host-clean` rend la machine à son état d'avant. Hors de `make`,
  qui reste instantané et sans réseau, mais lancé **par la CI**, un job par agent : le dépôt est
  public et ses minutes de runner ne sont pas comptées, alors que « s'en souvenir avant chaque tag » est
  exactement ce qui se perd ([`docs/developpement.md`](docs/developpement.md)).
- **Un [`TESTING.md`](browser/TESTING.md) par agent** : ce qui reste à vérifier à la main, et
  pourquoi. Le DOM de Google Docs qui change sans prévenir, une fenêtre UNO illisible, le volet
  dans un vrai Word — ce qu'aucun hôte automatisé ne verra était jusqu'ici une connaissance
  orale. Le complément Word n'a que cette liste et n'aura jamais de `test-host` : Office.js ne
  s'exécute que dans Word, et le charger contre un faux Office.js reviendrait à remplacer l'hôte
  par un double.
- **Le vérificateur de types de TypeScript tourne sur les trois agents JavaScript**
  (`npm run lint:types`, donc `make lint`, donc la CI) : `checkJs`, `noEmit`, les types écrits en
  JSDoc là où ils servent. Aucun `.ts` livré, aucune transpilation, pas de bundler — le fichier
  vérifié reste le fichier livré, ce qui est la condition pour que les tests chargent le code de
  production tel quel. Il a trouvé, en arrivant : une balise `<meta>` lue comme un `Element`
  quelconque, deux tris de dates qui soustrayaient des objets `Date`, un gestionnaire Office
  rendant `undefined` là où Office attend une promesse, et `@types/vscode` à épingler à la
  version **minimale** déclarée par l'extension, sans quoi rien n'empêchait d'appeler une API
  absente de l'éditeur d'un étudiant ([`docs/developpement.md`](docs/developpement.md)).
- **Un agent, un tag, une version.** Un tag nomme son agent et ne construit, ne publie et ne
  version­ne que lui. Les quatre étaient versionnés ensemble : un tag redéposait les quatre
  paquets dans toutes les boutiques, y compris ceux dont pas une ligne n'avait changé, et chaque
  dépôt coûte une relecture (des jours, chez AMO et AppSource). Chaque build ne lit plus que ses
  propres tags et refuse bruyamment celui d'un autre agent
  ([`docs/publication.md`](docs/publication.md)).
- **Une release se lance d'un bouton**, *Actions › Release › Run workflow*, et **c'est le run
  qui pose le tag** — plus rien à faire sur le poste de qui publie. Le formulaire demande
  l'agent et laisse `dry_run` coché : lancé tel quel, il n'écrit qu'un **état des lieux** —
  pour chacun des quatre, son dernier tag, les commits qui ont touché *son paquet* depuis, les
  fichiers partagés qui en engagent plusieurs, et ce que ce journal lui consacre déjà. C'est la
  question qu'on se pose au moment de publier, « lequel des quatre a bougé ? », et à laquelle
  aucun agent ne peut répondre : il faudrait lire les trois autres et suivre les liens
  symboliques par lesquels `ui.css`, `i18n.js`, les polices et les icônes leur arrivent. Le run
  refuse de publier un agent dont le paquet n'a pas bougé depuis son dernier tag, une version
  qui n'avance pas, un tag déjà posé ou une section de journal manquante, et ne pose le tag
  qu'**après** une CI verte. Le tag poussé à la main reste accepté et déclenche le même workflow
  ([`docs/publication.md`](docs/publication.md)).
- **Les notes d'une release viennent de ce journal**, section par section — donc aussi les deux
  phrases bilingues que la boutique demande, qui ne sont plus à retrouver. La liste des commits
  dit ce que le dépôt a fait, mêle les cinq agents et ne se colle dans aucune fiche ; elle
  reste à un lien de distance.
- **`make check` compare les agents entre eux** — constantes communes, metrics envoyées,
  forme de leurs noms, adresse du moteur par défaut, fichiers partagés par lien symbolique — et
  c'est le cinquième job de la CI. Rien ne le faisait : une règle de mesure désynchronisée dans
  un seul agent passait tous les linters et tous les tests.
- **`make coverage` dans les trois agents JavaScript**, avec un plancher par agent. Seul l'agent
  Python en avait un.
- [`SECURITY.md`](SECURITY.md) (où signaler une faille, et ce qui n'en est pas une),
  [`CONTRIBUTING.md`](CONTRIBUTING.md) et ce journal.

- **VS Code : ce qu'un compte a mesuré reste à lui** (à reprendre dans la section de l'agent au
  prochain tag ; audit de sécurité de décembre 2026) :
  - un autre compte connecté dans une fenêtre arrête l'envoi en cours dans les autres, et termine
    les sessions des fichiers restés ouverts : des noms de fichiers et des fenêtres du premier
    pouvaient partir sous le second ;
  - une file que l'éditeur n'avait pas pu lire est vidée elle aussi, au plus tard au démarrage
    suivant ;
  - la suspension ne passe plus au compte suivant ;
  - un compte se reconnaît à son identifiant, et un compte sans e-mail n'est plus pris pour un
    autre ; l'identifiant du jeton est celui que le moteur rend avec lui, et non plus celui du
    plus récent de la liste ;
  - un appairage annulé, ou suivi d'une déconnexion, ne reconnecte plus personne, et le jeton
    remis entre-temps est révoqué ;
  - la déconnexion présente le jeton lui-même au moteur (`POST /api/auth/logout`) et ne l'annonce
    révoqué que sur son `204` ; un moteur plus ancien le révoque encore par son identifiant, et
    le jeton est alors essayé pour s'en assurer ;
  - un document que le moteur refuse n'arrête plus l'envoi des autres fichiers ;
  - aucun appel ne suit de redirection, les fichiers de la file sont lisibles par l'étudiant seul,
    l'extension n'expose plus rien aux autres extensions, et le `.vsix` ne contient que ce que
    `.vscodeignore` nomme, liste vérifiée par `make test` ;
  - la description de `certimens.exclude` dit quels motifs sont reconnus.

  Phrases « Nouveautés » proposées :
  *« Changer de compte arrête tout envoi en cours, un fichier refusé ne bloque plus les autres, et
  la déconnexion dit exactement si votre jeton a été révoqué. »* /
  *« Switching accounts stops any sending under way, one refused file no longer blocks the others,
  and signing out says exactly whether your token was revoked. »*

- **Navigateur : la déconnexion ne laisse rien, et dit vrai** (`browser` — à reprendre dans la
  section de l'agent au prochain tag ; audit de sécurité de décembre 2026) :
  - le journal du mode debug, l'appairage en cours et les documents déjà proposés sont effacés
    avec le reste ; un autre compte qui s'appaire sans déconnexion passe par le même effacement ;
  - un compte se reconnaît à son identifiant ; sans lui ni e-mail, il est traité comme un autre ;
  - la popup dit elle aussi quand le jeton n'a pas pu être révoqué, et « révoqué » n'est annoncé
    que sur le `204` du moteur (`POST /api/auth/logout`) ;
  - un code annulé, ou suivi d'une déconnexion, ne reconnecte plus personne ;
  - un document que le moteur refuse de créer est mis de côté et ne bloque plus les autres ; les
    fenêtres le disent, comme elles disent un enregistrement que le navigateur a refusé ;
  - une autorisation retirée dans les réglages du navigateur arrête la mesure du site, et une page
    rouverte par le bouton Précédent relit la suspension ;
  - le texte d'une page n'est plus envoyé si elle affiche un autre document que la popup ;
  - aucun appel au moteur ne suit de redirection : un établissement dont l'adresse redirige doit
    donner l'adresse finale.

  Phrases « Nouveautés » proposées :
  *« Un document refusé ne bloque plus l'envoi des autres, et la déconnexion efface tout ce qui
  appartenait au compte et dit si votre jeton a été révoqué. »* /
  *« A refused document no longer blocks the others, and signing out clears everything that
  belonged to the account and says whether your token was revoked. »*

## browser 1.0.0

Première version de l'**extension navigateur** — Chrome, Firefox, Safari, Edge, Opera.

### Ce qu'elle fait

- **Mesure la rédaction dans Google Docs, Word Online et Overleaf**, sans jamais envoyer une
  ligne de ce que l'étudiant écrit : seulement des compteurs (frappes, corrections,
  reformulations, pauses, cadence, collages). Chaque document ouvert devient un document
  Certimens, créé au premier envoi et retrouvé ensuite.
- **L'étudiant déclare lui-même les autres sites où il rédige** — le Moodle de son
  établissement, un Canvas, un wiki. Un clic depuis la page : l'extension propose *Mesurer cette
  page*, le navigateur demande l'autorisation **pour cette origine seule**, et la mesure démarre
  sans recharger. La page d'options porte la liste, pour la relire et en retirer. Demander
  l'accès au web entier une bonne fois aurait été plus simple et plus mauvais : une fenêtre de
  mesure se serait ouverte dans une webmail ou un forum privé.
- **Moodle et Canvas sont reconnus** sur un site ajouté : le document prend le titre du devoir
  plutôt que celui de la page, et c'est le champ du devoir qui est lu. La fenêtre dit laquelle a
  été reconnue avant que l'étudiant appuie.
- **Rendre sa copie**, de trois façons selon l'éditeur : export direct depuis Google Docs,
  fichier choisi sur Word Online et Overleaf, et **texte de la page** sur un site ajouté — un
  devoir « texte en ligne » n'a pas de fichier à déposer. L'envoi est toujours un clic, jamais
  autre chose, et le texte est demandé à la page à ce moment-là.
- **La connexion se fait par un code**, confirmé dans l'espace Certimens : aucun mot de passe
  n'est demandé, nulle part. L'extension garde un jeton, révocable depuis l'espace.
- **La mesure se suspend**, d'un bouton, et reste suspendue jusqu'à ce que l'étudiant la
  reprenne — même après un redémarrage du navigateur. Pendant ce temps, rien n'est compté.
- **Hors ligne, rien n'est perdu** : les mesures attendent dans une file et repartent chaque
  minute. Chaque fenêtre dit si elle a été écrite pendant une coupure.
- **Un mode debug** dans la page d'options montre, en clair, exactement ce qui part.

### Ce qu'elle ne fait pas, et c'est voulu

- Overleaf n'envoie pas le volume du document : CodeMirror ne rend que les lignes visibles, et
  un volume faux tromperait le moteur plus sûrement qu'une absence
  ([`docs/extension-navigateur.md`](docs/extension-navigateur.md)).
- Aucun texte, aucune touche, aucun caractère ne quitte le poste.

### Nouveautés des boutiques

> **Français** — Certimens mesure votre façon de rédiger dans Google Docs, Word Online et
> Overleaf, et sur les autres sites que vous ajoutez vous-même — le Moodle de votre
> établissement, par exemple — où vous pouvez aussi rendre votre copie. Aucun texte ne quitte
> votre ordinateur : seulement des compteurs.

> **English** — Certimens measures the way you write in Google Docs, Word Online and Overleaf,
> and on the other sites you add yourself — your institution's Moodle, for instance — where you
> can hand in your copy too. No text ever leaves your computer: counters only.

## word 1.0.0

Première version du **complément Word**, servi par GitHub Pages et installé depuis AppSource.

### Ce qu'il fait

- **Mesure la rédaction dans Word**, Desktop et Online, par comparaison du texte : Office ne
  livre pas les frappes, le complément regarde ce qui a changé. Une « frappe » y est un
  caractère inséré ou effacé.
- **Continue de mesurer quand le volet est fermé** : c'est tout l'intérêt du runtime partagé
  déclaré par le manifest. Un document déjà lié rouvre le complément tout seul à l'ouverture.
- **Rendre sa copie** : le `.docx` part depuis le volet, sur un devoir auquel l'étudiant est
  rattaché.
- **La connexion se fait par un code**, confirmé dans l'espace Certimens — aucun mot de passe.
- **La mesure se suspend**, et la suspension vaut pour tous les documents ouverts dans ce Word :
  c'est l'étudiant qui suspend, pas un fichier. Elle survit au redémarrage.
- **Plusieurs documents ouverts partagent une file** et un seul d'entre eux la vide à la fois,
  pour qu'une mesure ne parte pas deux fois.

### Ce qu'il ne fait pas, et c'est voulu

- Pas de cadence de frappe ni de sortie du document : Office ne les livre pas, et une cadence
  calculée sur ses événements serait fausse ([`docs/mesures.md`](docs/mesures.md)).
- Aucun texte ne quitte le poste : le complément ne garde la lecture précédente du document que
  le temps de la comparaison.

### Nouveautés des boutiques

> **Français** — Certimens mesure votre façon de rédiger directement dans Word, sur votre
> ordinateur comme en ligne, et vous permet de rendre votre copie sans quitter le document. La
> mesure continue même quand le volet est fermé. Aucun texte ne quitte votre ordinateur :
> seulement des compteurs.

> **English** — Certimens measures the way you write inside Word, on your computer as well as
> online, and lets you hand in your copy without leaving the document. Measurement carries on
> even when the pane is closed. No text ever leaves your computer: counters only.

## libreoffice 1.0.0

Première version de l'**extension LibreOffice Writer**, paquet `.oxt` en Python/UNO.

### Ce qu'elle fait

- **Mesure la rédaction dans Writer**, clavier et souris compris : c'est, avec l'extension
  navigateur, le seul agent qui voit les vraies frappes, donc la cadence et sa régularité.
- **Une fenêtre Certimens** par document, ouverte depuis le menu *Certimens* ou depuis la barre
  d'information qui propose de lier un document qui ne l'est pas encore.
- **La connexion se fait par un code**, confirmé dans l'espace Certimens — aucun mot de passe.
- **La mesure se suspend** et le reste jusqu'à une reprise explicite, même après un redémarrage
  de LibreOffice. Faute de bandeau permanent, c'est le message de la fenêtre qui porte l'état.
- **Hors ligne, rien n'est perdu** : les mesures attendent dans une file et repartent.
- **L'extension n'emporte que la bibliothèque standard** de Python : aucune dépendance à
  installer, rien à compiler.

### Ce qu'elle ne fait pas, et c'est voulu

- Une sélection **tracée à la souris** n'est pas détectée : le gestionnaire de clic de
  LibreOffice ne donne pas de coordonnées. Tout le reste est mesuré comme dans le navigateur.
- Aucun texte ne quitte le poste.

### Nouveautés des boutiques

> **Français** — Certimens mesure votre façon de rédiger directement dans LibreOffice Writer et
> vous permet de rendre votre copie depuis le document. Aucun texte ne quitte votre ordinateur :
> seulement des compteurs.

> **English** — Certimens measures the way you write inside LibreOffice Writer and lets you hand
> in your copy from the document. No text ever leaves your computer: counters only.

## vscode 1.0.0

Première version de l'**extension Visual Studio Code**, paquet `.vsix`.

### Ce qu'elle fait

- **Mesure la rédaction fichier par fichier** : dans un éditeur de code, le devoir n'est pas un
  document mais un projet, et chaque fichier a sa propre histoire. Un document Certimens par
  fichier.
- **Ignore ce qui n'est pas écrit par l'étudiant** — `node_modules`, `.git`, les dossiers de
  construction — par un réglage qu'il peut étendre (`certimens.exclude`). Sans lui, un projet
  ordinaire créerait des centaines de documents.
- **Un panneau et une barre d'état** qui disent en permanence ce qui est mesuré, ce qui attend
  d'être envoyé, et si la mesure est suspendue.
- **La connexion se fait par un code**, confirmé dans l'espace Certimens — aucun mot de passe —
  et le jeton vit dans le coffre de l'éditeur (`SecretStorage`), pas dans un fichier de
  configuration.
- **La mesure se suspend** et le reste jusqu'à une reprise explicite, même après un redémarrage
  de l'éditeur.

### Ce qu'elle ne fait pas, et c'est voulu

- Pas de **nombre** de collages ni de reconnaissance d'un texte recollé : l'API donne le texte
  inséré et la *longueur* de ce qu'il remplace, jamais son contenu, et une insertion faite d'un
  coup peut être un collage, un extrait de code ou une complétion acceptée. Les caractères sont
  comptés, le nombre de collages serait faux ([`docs/mesures.md`](docs/mesures.md)).
- Aucun code, aucun texte ne quitte le poste.

### Nouveautés des boutiques

> **Français** — Certimens mesure votre façon de rédiger dans Visual Studio Code, fichier par
> fichier, en ignorant ce que vous n'avez pas écrit. Aucun code et aucun texte ne quittent votre
> ordinateur : seulement des compteurs.

> **English** — Certimens measures the way you write in Visual Studio Code, file by file,
> ignoring what you did not write yourself. No code and no text ever leave your computer:
> counters only.

## jetbrains 1.0.0

Première version de l'**extension pour les IDE JetBrains** — IntelliJ IDEA, PyCharm, WebStorm,
PhpStorm, GoLand, CLion, Rider, RubyMine, RustRover, Android Studio —, paquet `.zip`, à partir
de la version 2025.3.

### Ce qu'elle fait

- **Mesure la rédaction fichier par fichier**, comme l'extension VS Code : un document
  Certimens par fichier du projet, créé à la première frappe réelle.
- **Distingue un collage d'une suggestion acceptée**, à toutes les versions de l'IDE : un bloc
  arrivé pendant un collage ou un glisser-déposer est un collage ; un bloc écrit par une
  commande de l'IDE — complétion, modèle de code, correction rapide, assistant — est une
  suggestion acceptée, ni frappe ni collage ; un bloc dont l'origine n'est pas connue reste un
  collage.
- **Compte la matière réécrite dans toutes les fenêtres** : l'IDE donne le texte qu'une
  modification retire, donc rien n'est suivi en mémoire.
- **Ignore ce qui n'est pas écrit par l'étudiant** — dépendances, sorties de compilation,
  fichiers générés, rechargements depuis le disque, modifications faites par l'IDE dans un
  fichier qui n'est pas affiché — et laisse exclure le fichier affiché.
- **Une fenêtre d'outils Certimens** : connexion, état de l'envoi, fichier mesuré, suspension,
  exclusion, déconnexion, signalement d'un problème. Les mêmes commandes dans *Outils ›
  Certimens*.
- **La connexion se fait par un code**, confirmé dans l'espace Certimens — aucun mot de passe —
  et le jeton vit dans le coffre de mots de passe de l'IDE, pas dans un fichier de réglages.
- **La mesure se suspend** et le reste jusqu'à une reprise explicite, même après un
  redémarrage de l'IDE. Hors ligne, les mesures attendent dans une file sur le disque.
- **Un compte n'hérite de rien du précédent** : ni sa suspension, ni sa file, ni ses documents.
- **La déconnexion ne dit le jeton révoqué que lorsque le moteur ne l'accepte plus** ; sinon, elle
  dit de le révoquer depuis l'espace Certimens.
- **Un fichier que l'espace Certimens refuse ne bloque pas les autres** : ses mesures attendent,
  les leurs partent.

### Ce qu'elle ne fait pas encore

- Pas de **rendu d'un devoir** depuis l'IDE : il se fait depuis l'espace Certimens.
- Un fichier **renommé** ouvre un second document ; les **notebooks** ne sont pas mesurés.
- Pas d'indicateur dans la barre d'état : l'état est dans la fenêtre d'outils.
- Aucun code, aucun texte ne quitte le poste.

### Nouveautés des boutiques

> **Français** — Certimens mesure votre façon d'écrire du code dans votre IDE JetBrains,
> fichier par fichier, en ignorant ce que vous n'avez pas écrit. Aucun code et aucun texte ne
> quittent votre ordinateur : seulement des compteurs.

> **English** — Certimens measures the way you write code in your JetBrains IDE, file by file,
> ignoring what you did not write yourself. No code and no text ever leave your computer:
> counters only.
