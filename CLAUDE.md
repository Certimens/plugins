# Certimens — plugins

Les **agents de mesure** de Certimens : cinq implémentations d'un même capteur de rédaction.

Ce dépôt est **autonome**. Le moteur qui reçoit les mesures est développé à part, dans un dépôt
**privé** : rien ici ne doit supposer son chemin sur le disque, dépendre de ses fichiers, ni le
citer — ni son nom, ni ses chemins de code, ni ses pages de documentation. Ce dépôt-ci est
public : ce qu'on écrit du moteur se limite à ce que son **API** expose, et qu'un agent doit de
toute façon connaître. Quand une modification touche les deux côtés (ajouter une metric, changer
l'origine CORS autorisée), les skills le disent explicitement, sans nommer le fichier d'en
face.

| Dossier | Ce que c'est |
| --- | --- |
| `browser/` | extension navigateur MV3 (Google Docs, Word Online, Overleaf, plus les sites que l'étudiant ajoute) — Chrome, Firefox, Safari, Edge, Opera |
| `word/` | complément Office pour Word (Office.js, servi par GitHub Pages) |
| `libreoffice/` | extension Writer en Python/UNO, paquet `.oxt` |
| `vscode/` | extension Visual Studio Code, paquet `.vsix` — un document moteur par fichier du projet |
| `jetbrains/` | extension pour les IDE JetBrains (plateforme IntelliJ), en Kotlin, paquet `.zip` — un document moteur par fichier du projet |
| `scripts/` | tout ce qui n'est à aucun agent : la marque, le script qui régénère icônes et visuels, `check-coherence.py`, qui compare les cinq entre eux, et `changelog-section.py`, dont une release fait ses notes |
| `legacy/` | anciens agents de bureau, conservés pour référence — ne pas faire évoluer |

La documentation de référence vit dans **`docs/`** ([docs/README.md](docs/README.md) en est le
sommaire) : `mesures.md` (ce que comptent les agents), une page par agent, `langues.md`,
`moteur.md` (le contrat avec le moteur), `developpement.md` et `publication.md`. Le `README.md`
de la racine n'est qu'une porte d'entrée. Lire la page concernée avant d'intervenir, et la tenir
à jour dans le même commit que le code qu'elle décrit.

Ce qui est décidé par le moteur — types de metrics acceptés, origine CORS autorisée, familles de
client, calcul du score — se documente **côté moteur** ; `docs/moteur.md` dit seulement ce que
les agents en présentent. **Le dépôt du moteur n'est pas public : ne jamais le citer ici**, ni
son nom, ni ses chemins de fichiers, ni ses pages de documentation. On parle du « moteur » et de
son API, rien de plus.

## Skills à charger

- `mesures-redaction` — **sur toute modification d'un capteur, d'une constante de mesure ou
  d'une metric**, quel que soit le dossier : la définition est unique, les implémentations sont
  cinq.
- `extension-navigateur` — travail dans `browser/` : code, `build.mjs` ou configuration de lint.
- `complement-word` — travail dans `word/` ou sur le manifest Office.
- `extension-libreoffice` — travail dans `libreoffice/`.
- `extension-vscode` — travail dans `vscode/`.
- `jetbrains/` n'a pas encore de skill : lire [docs/extension-jetbrains.md](docs/extension-jetbrains.md)
  avant d'y travailler.
- `langues-interface` — **sur tout texte affiché à l'étudiant**, quel que soit l'agent :
  deux langues, une règle, cinq dictionnaires.
- `securite-agents` — **dès qu'on touche au jeton, à une URL, à un en-tête, à une permission ou
  à une chaîne venue du moteur** : ce qui protège l'étudiant tient dans cinq contextes
  d'exécution qui n'ont pas les mêmes défenses.
- `performance-capteurs` — **avant d'ajouter une lecture du document, une empreinte, un
  observateur ou un intervalle** : un capteur tourne sur le fil de l'étudiant pendant qu'il
  rédige.
- `depot-licence-boutiques` — **avant de commiter, de poser un tag, d'ajouter une dépendance ou
  de toucher à `LICENSE`/`NOTICE`**, et dès qu'un parcours visible par l'étudiant change : ce
  qui engage le dépôt au-delà du code, y compris les notes aux relecteurs des boutiques.

## Conventions

- **Commentaires de code en anglais ; documentation en français.** Les textes d'interface
  existent en **français et en anglais** : ils ne s'écrivent pas en dur, ils s'ajoutent au
  dictionnaire de l'agent (voir le skill `langues-interface`).
- Pas de bundler, pas de framework : des scripts classiques côté JavaScript, la bibliothèque
  standard seule côté Python. Les trois agents JavaScript passent quand même le **vérificateur de
  types** de TypeScript (`checkJs`, `noEmit`, types en JSDoc) : aucun `.ts` livré, aucune
  transpilation — le fichier vérifié est le fichier livré.
- **Un agent, un tag, une version.** La version vient de git — `<agent>-vX.Y.Z`, ou le dernier
  tag *de cet agent* + commit — et **ne s'incrémente jamais à la main** dans un manifest. Les
  cinq lignes de versions divergent : un agent qu'aucun commit n'a touché n'est pas redéposé
  dans ses boutiques, où chaque dépôt coûte une relecture. Un fichier partagé par lien
  symbolique touche trois agents, donc trois tags.
- Le dépôt est sous **AGPL-3.0-only** (`LICENSE`, `NOTICE`) : copyleft fort, clause réseau
  comprise — tout dérivé, y compris servi à distance, reste sous la même licence. Chaque agent
  y est lié et chaque paquet l'emporte ; un `package.json` nouveau déclare
  `"license": "AGPL-3.0-only"`. La licence ne concède **aucun droit sur la marque** (terme
  additionnel, clause 7(e)) : ne jamais l'écrire autrement. Ne jamais introduire une dépendance
  d'exécution dont la licence est incompatible avec l'AGPL.
- Aucun texte rédigé par l'étudiant ne quitte son poste : les agents n'envoient que des
  compteurs.
- **Chaque agent est un projet autonome**, et tous ont la même forme : `src/` (ce qui est
  livré, et rien d'autre), `tests/`, `store/` (une fiche par boutique), `dist/` (ignoré), son
  `Makefile`, son `TESTING.md` (ce qui reste à vérifier à la main, et pourquoi), et son
  outillage — `package.json` ou `requirements-dev.txt`, avec son verrou. Les versions y sont
  **exactes**, jamais des intervalles : elles disent ce qui a été vérifié, et `make update` est
  ce qui les relève.
  **Un paquet, c'est `src/` plus `LICENSE` et `NOTICE`** : un fichier posé à la racine d'un
  agent n'est, par construction, jamais livré.
- Les tests d'un agent remplacent son hôte par des doubles ; c'est ce qui leur permet de charger
  le fichier livré tel quel, et c'est leur plafond. Trois agents ont donc une seconde cible,
  **`make -C <agent> test-host`**, qui les lance dans un vrai Chromium, un vrai VS Code ou un
  vrai LibreOffice, chacun dans un **conteneur jetable** (`tests/host/Dockerfile`, agent monté
  en lecture seule). Hors de `make`, qui reste instantané et sans réseau, mais **pas hors de la
  CI** : un job par agent à hôte, derrière les tests unitaires du sien. Le complément Word n'en
  a pas — Office.js ne s'exécute que dans Word.
- **Chaque agent est écrit dans sa langue de bout en bout** : les trois agents JavaScript ont
  un `build.mjs`, celui en Python a un `build.py` et pas une ligne de Node, celui en Kotlin se
  construit par Gradle (JDK 21) et n'a ni Node ni Python.
- Un outil s'ajoute **dans le projet qui l'utilise**, jamais à la racine ; le `Makefile` de la
  racine ne fait que les parcourir, et c'est tout ce que lance la CI. Ne rien faire pointer
  d'un agent vers `../`, et laisser chaque agent ignorer ce qu'il produit dans son
  `.gitignore`.
- Ce que les agents partagent — `ui.css`, `ui.js`, `i18n.js`, `report.js`, les polices, les
  icônes et le bac à sable des tests — vit dans `browser/src/` et **arrive chez les autres par des liens
  symboliques**, versionnés comme tels : ne jamais en recopier le contenu. L'extension JetBrains
  n'en prend rien (son interface est en Swing) : elle ne partage que `LICENSE` et `NOTICE`.
- Dans les trois agents JavaScript, **les commandes sont déclarées dans `package.json`** et le
  `Makefile` ne fait que les appeler : une commande nouvelle s'ajoute comme script npm, pas
  comme recette make.
- Les linters couvrent cinq langages (JS, CSS, HTML, Python, shell), plus le contrôle de types
  des trois agents JavaScript, et leurs configurations sont commentées : **désactiver une règle,
  c'est écrire pourquoi** ([docs/developpement.md](docs/developpement.md)). La racine n'a ni
  outillage ni `package.json`.
- Ce qu'aucun agent ne peut voir — les cinq **comparés entre eux** — est tenu par `make check`
  et par lui seul. Une constante de mesure, une metric, la forme de son nom, l'adresse du moteur
  par défaut ou un fichier partagé qui diverge s'y voit ; le reste du dépôt ne le verrait pas.
- `SECURITY.md` dit où signaler une faille, `CONTRIBUTING.md` ce qu'on attend d'une
  contribution, `CHANGELOG.md` ce que chaque version a changé — et porte les deux phrases
  bilingues que les boutiques réclament pour leurs « Nouveautés ».

```bash
make install                # installe l'outillage de chaque projet (à faire une fois)
make update                 # relève les versions épinglées des cinq, puis relancer make
make                        # lint, tests, puis cohérence des cinq
make check                  # ce qui lie les cinq : constantes, metrics, noms, adresse du moteur, fichiers partagés
make build                  # chaque agent construit son paquet dans <agent>/dist/
make -C browser lint        # un seul agent : lint, test, build, publish…
make test-host              # les trois agents dans leur hôte réel, en conteneur (la CI le lance aussi)
make -C browser test-host   # un seul
make -C browser lint-amo    # validation AMO (après build)
make -C word lint-manifest  # validation Microsoft du manifest (après build, réseau requis)
make -C libreoffice test    # tests Python, sans LibreOffice
```
