# Ce qui reste à vérifier à la main — plugin JetBrains

Ce fichier est à la racine de l'agent : il n'est jamais livré dans le `.zip` (seuls `src/`,
`LICENSE` et `NOTICE` le sont).

## Ce qui est déjà tenu par les tests

| Commande | Ce qu'elle voit |
| --- | --- |
| `make test` | le **cœur**, sans IDE (`tests/kotlin`, JUnit) : le capteur (frappes, blocs, duplications, suggestions, déplacements, silences, temps effectif, rythme, départs, matière réécrite, sessions, portée du texte — les cas de la suite VS Code, sous les mêmes noms), l'envoi au moteur (ordre des clés du corps, file, `offline`, paquets de 64, refus abandonnés, nom déjà pris, document recréé, `Retry-After`, appairage annulé ou interrompu, changement de compte, révocation réellement constatée, document refusé mis de côté), le client HTTP contre une vraie prise réseau locale (réponse interrompue, réponse sans fin), la règle d'adresse du moteur, les compteurs de l'agent (corps Faro, frames, contexte de l'hôte, codes de retour, jeton du plugin sans en-tête d'agent, 401 sans déconnexion, `error.rate_limited` et `error.not_json`, cause d'un échec réseau, `window.rejected.*` par la table des codes, relevés de la file et de l'horloge une fois par envoi, `exam_time_over` reformulé), le lien de signalement, le fichier de file (ligne déchirée, curseur, compactage), les droits du dossier et des fichiers, le JSON, les deux dictionnaires (mêmes clés, mêmes variables), les motifs et les fichiers exclus, et le corps de référence `tests/fixtures/body.json` rejoué octet pour octet, où une épreuve s'écrit d'après la liste de l'enseignant (`exam.agents`) et les trois refus d'une épreuve qui retient la copie (dits, jamais comptés), l'énoncé du devoir (`StatementTest` : la description convertie en texte sur les cas communs aux cinq agents, la page affichée, les trois lectures et ce que répond le moteur) |
| `make lint` | les deux modules compilent contre IntelliJ IDEA 2025.3.6.3, et la configuration du plugin est celle que la plateforme attend |
| `make verify` | le *Plugin Verifier* de JetBrains, contre l'IDE de compilation (IntelliJ IDEA 2025.3.6.3, le minimum déclaré) : une API absente, interne, dépréciée ou expérimentale dans le bytecode du paquet. Il ne lance pas le plugin. `VERIFY_FLAGS=-PverifyRecommended` : contre les IDE recommandés, téléchargés |
| `make check` (racine) | les constantes, les sortes de suites, les clés de `counts`, la table des raisons de fermeture, la règle `http`, la déclaration d'agent : les mêmes que dans les quatre autres agents |

**Ce que ces tests ne voient pas : le comportement de `src/ide`.** La couche qui branche le cœur
sur l'IDE compile, mais n'a aucun test automatique — il n'y a pas encore de test d'hôte (`make test-host` le dit et ne
fait rien). Tout ce qui suit se vérifie dans un IDE réel : `make dev` en ouvre un, jetable,
avec le plugin.

## À faire à la main

### Avant la première release — ce que personne n'a encore vu tourner

Fait le 17 décembre 2026, dans un conteneur `gradle:9.9.4-jdk21` : `make test` passe (140
tests), `make lint` compile les deux modules contre IntelliJ IDEA 2025.3.6.3 sans autre
avertissement que la dépréciation du niveau de langage 2.2, et `make build` produit le paquet
(deux jars, `LICENSE` et `NOTICE` dedans, pas de bibliothèque Kotlin embarquée). Rien n'a encore
été **lancé** dans un IDE. **Le code a changé depuis, sans être recompilé** (23 et 29 décembre 2026) : les
deux premières cases sont à refaire, la CI le fait à chaque push. Le 31 décembre 2026, le cœur
seul a été recompilé et ses 192 tests passent, hors de Gradle
([extension-jetbrains.md](../docs/extension-jetbrains.md#ce-qui-na-pas-encore-tourné)) ;
`src/ide`, non. Avant toute publication :

- [ ] `make lint` passe ; `make build` produit `dist/certimens-jetbrains.zip`.
- [ ] `make verify` ne signale aucune API manquante, dépréciée ou interne contre IntelliJ IDEA
      2025.3.6.3 (*Compatible*, le 17 décembre 2026 ; la CI le relance à chaque fois).
- [ ] `make verify VERIFY_FLAGS=-PverifyRecommended`, contre les IDE recommandés : pas encore
      lancé, il en télécharge plusieurs, de plus d'un gigaoctet chacun.
- [ ] Le `.zip` installé **depuis le disque** (*Settings › Plugins › ⚙ › Install Plugin from
      Disk*) dans IntelliJ IDEA **2025.3** et dans la dernière version : la fenêtre d'outils
      Certimens apparaît, avec son icône, et *Outils › Certimens* liste cinq commandes dans
      la langue de l'IDE.
- [ ] Le même `.zip` dans **PyCharm** et **WebStorm** au moins : le plugin ne dépend que de la
      plateforme.

### Avant chaque release

- [ ] **L'appairage complet** avec un vrai compte : *Se connecter*, le code, la confirmation
      dans l'espace Certimens, le retour. Fermer l'IDE, le rouvrir : la session tient (c'est le
      coffre de mots de passe de l'IDE — trousseau du système, KeePass intégré, ou « ne pas
      enregistrer », auquel cas la session ne survit pas au redémarrage, et c'est attendu).
- [ ] **Écrire** dans un fichier du projet : un document est créé côté moteur au nom
      `<dossier>/<chemin relatif>`, les fenêtres arrivent deux secondes après l'arrêt.
- [ ] **Coller** (Ctrl+V, clic milieu sous Linux, *Coller depuis l'historique*, glisser-déposer
      d'un texte depuis une autre application) → `["paste", n]`. Le glisser-déposer est le cas
      le moins sûr : il repose sur le nom d'une classe d'évènement et d'un groupe de commandes.
- [ ] **Accepter une complétion** de plus de 15 caractères (Tab et Entrée), **un modèle de
      code** (`sout`, `main`), **une correction rapide** (Alt+Entrée), **une complétion en
      ligne** d'un assistant → `["suggest", n]`, jamais `paste`, et aucune correction comptée
      pour le préfixe remplacé.
- [ ] **Annuler / rétablir** → `["other", 1]` et `["undo", 1]` pour l'annulation, sans rejouer
      le texte restauré.
- [ ] **Dupliquer une ligne** (Ctrl+D) de plus de 15 caractères → `["self", n]`.
- [ ] **Plusieurs curseurs** : une lettre tapée à trois curseurs → trois frappes, un seul
      temps de vol.
- [ ] **Se déplacer** : flèches et Fin/Début → `move` ; clic → `click` ; une sélection à la
      souris ne produit **qu'un** `click`, au relâchement ; *Aller à la déclaration* n'écrit
      aucune suite.
- [ ] **Quitter l'IDE** (Alt+Tab) en cours de frappe → fenêtre `away`, `exits: 1` ; revenir et
      coller → `back_chars`. L'IDE enregistre en perdant le focus : vérifier que la fenêtre
      part bien en `away` et non en `save`.
- [ ] **Recharger depuis le disque**, changer de branche git, *Reformater le code*, renommer
      un symbole utilisé dans un autre fichier : rien n'est compté dans les fichiers qui ne
      sont pas au premier plan, et un rechargement complet ne compte rien non plus.
- [ ] **Suspendre / reprendre**, **exclure / mesurer de nouveau** le fichier affiché (un
      fichier de `build/` : la notification nomme le motif), **Envoyer maintenant**.
- [ ] **Hors ligne** : couper le réseau, écrire, fermer l'IDE, le rouvrir, rétablir le réseau —
      les fenêtres partent en paquets, marquées `offline`. Le fichier de file est
      `<config de l'IDE>/certimens/queue.jsonl`.
- [ ] **Fermer l'IDE pendant que le moteur ne répond pas** (un moteur qui accepte la connexion
      et se tait), deux fichiers modifiés ouverts : l'IDE se ferme sans attendre, et les
      fenêtres des deux fichiers sont dans `queue.jsonl` ; elles partent au démarrage suivant.
- [ ] **La cause d'un échec réseau** : une adresse de moteur qui ne se résout pas, un port
      fermé, un certificat auto-signé — `state.json` compte `network.dns`, `network.refused`,
      `network.tls` à côté de `network.failure`. C'est le client HTTP du JDK qui enveloppe la
      cause, et l'enveloppe n'est pas un contrat : seuls les tests du cœur la simulent.
- [ ] **Derrière un proxy** configuré dans l'IDE : les envois passent.
- [ ] **Se déconnecter** avec des mesures en attente : la question est posée ; le jeton
      disparaît de l'espace Certimens. Réseau coupé : la phrase dit que la révocation n'est pas
      confirmée.
- [ ] **Changer de compte** après avoir suspendu : le second compte n'est pas suspendu.
- [ ] **Deux IDE du même poste**, deux comptes (IntelliJ et PyCharm, coffre du système) : chacun
      envoie sous le sien, et la déconnexion de l'un ne touche pas l'autre.
- [ ] **Deux projets ouverts** dont l'un contient l'autre : exclure un fichier depuis l'un, le
      voir exclu depuis l'autre, le remettre.
- [ ] **Un fichier au nom piégé** (`<b>a&b.py`) exclu puis remis : la notification affiche le nom
      tel quel.
- [ ] **Au clavier seul** : le curseur dans le champ *Adresse du moteur*, attendre deux
      minutes en tapant — le champ garde le clavier. Connecté, le focus sur un bouton de la
      fenêtre d'outils : écrire dans un fichier depuis une autre fenêtre de l'IDE ne le lui
      retire pas. À refaire avec un lecteur d'écran.
- [ ] **Signaler un problème** : le lien s'ouvre, le bloc ne contient ni jeton, ni e-mail, ni
      chemin.
- [ ] **En anglais** : compte en anglais → fenêtre d'outils en anglais ; IDE en anglais →
      commandes du menu en anglais.
- [ ] **Désinstaller sans redémarrer** (plugin dynamique) : aucune exception dans le journal de
      l'IDE, la frappe continue.
- [ ] **Un gros fichier** (plusieurs mégaoctets) : aucune saccade à la frappe — le texte est lu
      à chaque fenêtre scellée et à chaque bloc inséré.

### L'énoncé du devoir — jamais vu dans un IDE

Écrit le 31 décembre 2026 sans que `src/ide` ait été compilé. Avec un fichier rendu sur un
devoir depuis l'espace Certimens :

- [ ] *Outils › Certimens › voir l'énoncé du devoir* : la fenêtre d'outils se montre, dit
      « Chargement de l'énoncé… », puis affiche le titre, l'échéance, la description **en
      texte** (aucune balise, les listes en lignes à tiret) et les pièces jointes par nom et
      taille. L'éditeur garde le clavier.
- [ ] Une description avec `<script>`, un lien et `&lt;b&gt;` : rien n'est interprété, le lien
      montre son adresse entre parenthèses, `<b>` se lit en toutes lettres.
- [ ] Avec des pièces jointes : la phrase qui renvoie à l'espace Certimens, et *Ouvrir le devoir
      dans Certimens* ouvre la page du devoir dans le navigateur.
- [ ] Un fichier jamais écrit (sans document Certimens), puis un fichier rendu sur aucun devoir :
      « Ce document ne répond à aucun devoir. », et la fenêtre ne garde rien.
- [ ] **Une épreuve dont l'enseignant a autorisé le plugin** (`jetbrains` dans les outils de
      l'épreuve) : l'énoncé dit « Cette épreuve peut s'écrire ici. » puis
      « Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant. » Retiré de la liste,
      l'énoncé dit « Cette épreuve s'écrit dans l'éditeur Certimens. Écrire ici sera
      signalé à votre enseignant. » — ou nomme les autres outils autorisés.
- [ ] Une épreuve que l'enseignant n'a pas lancée : « L'épreuve n'a pas encore commencé. ».
      Un devoir dont la date de début est à venir : « Cet énoncé n'est pas disponible… ».
- [ ] *Masquer l'énoncé* le retire ; changer de fichier le cache, y revenir le remontre ; se
      déconnecter l'efface.
- [ ] Au clavier et au lecteur d'écran : l'énoncé est une zone de texte en lecture seule,
      atteinte par Tab et lue en entier ; un redessin de la fenêtre ne renvoie pas le focus
      ailleurs.

### Ce qui n'est pas fait

- Les pièces jointes d'un énoncé ne s'ouvrent pas depuis l'IDE : elles sont nommées, et la
  fenêtre renvoie à l'espace Certimens.
- Pas de rendu d'un devoir depuis l'IDE, pas de suivi des renommages (un fichier renommé ouvre
  un second document côté moteur), pas de notebooks, pas de widget dans la barre d'état.
- Pas de test d'hôte automatisé.
