# CI et publication

## Les workflows

- **CI** (`.github/workflows/ci.yml`) : **un job par projet** — chacun installe son outillage
  et appelle son propre `Makefile`, comme on le ferait en local, plus un job pour la
  documentation et la cohérence des cinq (`make check`, `make check-selftest`, `make site`)
  et un job pour les workflows eux-mêmes (`make lint-workflows` : actionlint et zizmor, aux
  versions épinglées dans ce job — voir [developpement.md](developpement.md)). Un agent qui
  casse ne masque pas les autres. Les zips du
  navigateur sont joints au run (artefact `extension`), comme le `.oxt` LibreOffice et le
  `.vsix` VS Code (artefacts `certimens-libreoffice` et `certimens-vscode`) et le `.zip` du plugin
  JetBrains (`certimens-jetbrains`). Le job **JetBrains** est le seul à installer un JDK (21)
  et Gradle (9.9.4), aux versions écrites dans le workflow — l'agent n'a pas de *wrapper* — ;
  il compile, lance les tests du cœur, construit le paquet puis le passe au *Plugin Verifier*
  contre l'IDE de compilation (`make -C jetbrains verify`, déjà téléchargé par le build), et
  n'a pas de job d'hôte. Un job macOS
  convertit le paquet Safari, compile l'app sans signature et joint le projet Xcode (artefact
  `safari-xcode`).
- **Dépendances** (`.github/dependabot.yml`) : Dependabot suit chaque lundi les paquets de
  l'outillage (npm et pip), les plugins Gradle et les actions des workflows (pour npm, mises à
  jour mineures et correctives groupées, majeures séparées). Chaque projet ayant son verrou, il
  y a un `package-ecosystem` par dossier. **Ses PR ne lancent pas la CI d'elles-mêmes** : on la
  lance en posant le label `ci` sur le PR (elle suit alors ses commits suivants), ou une fois
  par **Re-run all jobs** dans l'onglet *Checks* du PR. Quand il relève `@types/vscode`, `engines.vscode` doit suivre
  (vsce refuse des types plus récents que le minimum déclaré) : `npm run align:engines` dans
  `vscode/`. Côté LibreOffice, le suivi porte sur `requirements-dev.txt` (ruff) : le code
  livré, lui, n'a que la bibliothèque standard. Côté JetBrains (`gradle`), il porte sur les
  plugins Gradle et JUnit ; l'IDE contre lequel le plugin compile est son **minimum** déclaré
  et ne se relève qu'à la main, avec `sinceBuild`.
- **Pages** (`.github/workflows/pages.yml`) : publie le **site** à la demande, sans release ni
  tag (voir [complement-word.md](complement-word.md)), et c'est aussi ce que la release appelle.
  Lancé à la main, il **refuse toute autre branche que `main`**.
  Un seul déploiement à la fois (groupe de concurrence `github-pages`). Le run se termine par
  un **test de fumée** sur ce qu'il vient de déployer ([plus bas](#le-site-github-pages)). Ce que le site porte, et
  pourquoi un déploiement les porte tous les deux : [plus bas](#le-site-github-pages).
- **Les actions sont épinglées à un commit**, dans les trois workflows :
  `uses: actions/checkout@<sha> # v7.0.1`. Un tag d'action se déplace, un commit non ; le
  commentaire dit de quelle version il s'agit, et Dependabot relève les deux ensemble. Une
  action ajoutée s'écrit de la même façon (`git ls-remote --tags` donne le commit d'un tag) —
  `make lint-workflows` refuse l'autre forme. Chaque checkout porte aussi
  `persist-credentials: false` : rien, après lui, ne parle au dépôt par git, à l'exception du
  job qui pousse le tag d'une release. Les jobs qui portent des identifiants — ceux des
  boutiques, et le déploiement Pages, qui sert le code du volet Word — ne restaurent pas de
  cache npm ; dans la matrice des boutiques du navigateur, chaque job ne reçoit que les secrets
  de **sa** boutique. Les jobs d'hôte et le job Safari ont un plafond de trente minutes : un
  écran virtuel qui ne répond plus tiendrait sinon son runner six heures. Enfin Dependabot **attend sept jours** (`cooldown`) avant de
  proposer une version : une version retirée parce que compromise l'est en général en
  quelques jours. Les mises à jour de sécurité ne sont pas retenues.
- **Release** (`.github/workflows/release.yml`) : **lancé à la main**, *Actions › Release › Run
  workflow*. Il dit d'abord ce qu'il reste à publier, puis, pour l'agent choisi, relance la CI
  **pour cet agent seul**, pose et pousse son tag, crée la release et publie sur ses boutiques.
  La publication elle-même est une cible du `Makefile` de l'agent concerné — `make -C browser
  publish-chrome`, `make -C vscode publish`, `make -C jetbrains publish` — et le workflow ne fait que fournir les
  identifiants et sauter les boutiques non configurées. La même commande marche donc à la main.
  Un tag `<agent>-vX.Y.Z` poussé à la main déclenche le même workflow, qui reconnaît alors le
  tag déjà posé.

## Publier une version

**Un agent, un tag, une version.** Le préfixe du tag nomme l'agent, le reste donne la version, et
aucun manifest n'est à modifier à la main avant de le poser. **Le tag se pose depuis GitHub**,
dans le run qui publie : il n'y a rien à faire sur le poste de qui publie.

L'agent dans son hôte réel est vérifié par la CI, dans un job qui suit ses tests unitaires
([developpement.md](developpement.md#dans-lhôte-pour-de-vrai--make--c-agent-test-host)) : un tag
dont la CI est verte a donc déjà démarré dans un vrai Chromium, un vrai VS Code ou un vrai
LibreOffice. Ce qui reste avant de taguer est la liste de **`<agent>/TESTING.md`**, ce qui ne se
vérifie qu'à la main : le DOM des éditeurs, les fenêtres, les parcours avec un vrai compte. Pour
le complément Word, c'est la **seule** vérification dans l'hôte qui existe — Office.js ne
s'exécute que dans Word.

Reste **la section du journal**. Sortir de « Non publié » ce qui touche cet agent, en faire une
section `## <agent> <version>` dans [`CHANGELOG.md`](../CHANGELOG.md), y écrire les deux phrases
bilingues que la boutique demande, commiter. La release **échoue tout de suite** si la section
n'existe pas, avant de construire quoi que ce soit : une version sans notes se découvrirait
sinon une demi-heure plus tard, au moment de remplir la fiche de la boutique.

### Le bouton

*Actions › Release › Run workflow*, trois champs :

| Champ | Ce qu'il fait |
| --- | --- |
| **agent** | celui qu'on publie, ou **`report only`** (le défaut) : rien n'est publié, le run n'écrit qu'un rapport |
| **version** | `X.Y.Z`, ou **vide** — et c'est la section du journal qui n'a pas encore de tag qui la donne |
| **dry_run** | **coché par défaut** : tout est vérifié, rien n'est publié. Décocher est le geste qui publie |

Le rapport est dans le résumé du run (`scripts/release-plan.py`, lisible aussi en local avec
`python3 scripts/release-plan.py`). Il dit, pour chacun des cinq : son dernier tag, les
commits qui ont touché **son paquet** depuis — liens symboliques suivis, donc un `ui.css`
modifié se voit chez les trois agents qui le partagent —, ceux qui l'ont touché sans entrer dans
le paquet (tests, fiches de boutique), et ce que le journal lui consacre déjà. C'est la réponse
à « qu'est-ce qu'il reste à publier ? », et elle ne se devine pas : un agent ne voit pas les
quatre autres.

Avec un agent choisi, le run **refuse** et n'écrit rien si la version est mal formée, si son tag
existe déjà, si elle n'avance pas sur le dernier tag de cet agent, si le journal ne lui consacre
pas de section, ou si **aucun commit n'a touché le paquet** depuis le dernier tag — ce dépôt-là
ferait relire par ses boutiques un paquet qu'elles ont déjà. Si c'est voulu quand même (un
paquet refusé par une boutique, par exemple), le tag posé à la main reste accepté et déclenche
le même workflow.

**Une release part de `main`, et d'elle seule.** Le formulaire laisse choisir n'importe quelle
branche et le tag se pose sur le commit du run : `dry_run` décoché ailleurs que sur `main`, le
run refuse ; un tag poussé à la main sur un commit que `main` ne contient pas, aussi. Une
boutique ne reprend jamais une version — du code non fusionné n'a pas à y partir. Le dry run,
lui, reste ouvert à toutes les branches. Deux releases ne tournent pas en même temps : la
seconde attend la première.

Le tag à la main :

```bash
python3 scripts/changelog-section.py browser 1.5.0   # relire ce que la release publiera
git tag browser-v1.5.0                               # ou word-v…, libreoffice-v…, vscode-v…, jetbrains-v…
git push origin browser-v1.5.0
```

Dans les deux cas, le tag n'est posé qu'**après** une CI verte : un tag ne doit pas nommer un
paquet qui ne se construit pas, et une version grillée par un test rouge ne se repose pas. Le
tag poussé par le run ne relance pas ce workflow (GitHub ne redéclenche rien sur un push fait
avec le jeton du run) : la release continue dans le run qu'on regarde.

Les agents, alors quatre, étaient auparavant versionnés **ensemble** : un tag `vX.Y.Z` republiait les
quatre, y compris ceux dont pas une ligne n'avait bougé. Une boutique relit un paquet à chaque
dépôt — AMO et AppSource à la main, en quelques jours — et trois de ces quatre relectures
portaient sur un paquet identique au précédent. **Les versions des cinq divergent donc, et
c'est le but** : celle qu'affiche une boutique est celle du code qu'elle sert. Chaque build ne
lit que ses propres tags (`git describe --match`), et refuse bruyamment celui d'un autre agent.

Reste la contrepartie, à connaître : ce que les agents partagent, JetBrains excepté — `ui.css`, `ui.js`, `i18n.js`,
les polices, les icônes — vit dans `browser/src/` et arrive chez les autres par des liens
symboliques. **Un changement dans l'un de ces fichiers touche trois agents** et demande trois
tags. C'est précisément ce que le rapport nomme — le fichier partagé modifié, et les
agents qu'il engage — plutôt que de le laisser au réflexe de regarder le chemin du fichier avant
de choisir combien de tags poser.

Ensuite, le workflow de release :

1. crée une release GitHub `<agent>-vX.Y.Z` — intitulée du nom de l'agent, avec **pour notes la
   section que le journal lui consacre**, suivie d'un lien vers la comparaison depuis son tag
   précédent à lui — portant ses paquets et leurs empreintes dans `SHA256SUMS.txt` :
   - `browser` → `certimens-browser-X.Y.Z-{chrome,firefox,safari,safari-xcode}.zip`,
   - `word` → `certimens-word-X.Y.Z-manifest.xml`,
   - `libreoffice` → `certimens-libreoffice-X.Y.Z.oxt`,
   - `vscode` → `certimens-vscode-X.Y.Z.vsix`,
   - `jetbrains` → `certimens-jetbrains-X.Y.Z.zip` ;
2. `word-v…` publie le site : les étudiants ont la nouvelle version du complément à la
   prochaine ouverture de Word, sans repasser par AppSource tant que le manifest ne change pas ;
3. `libreoffice-v…` publie le site lui aussi, pour y écrire son **flux de mise à jour** — c'est
   ce qui prévient les extensions déjà installées ([extension-libreoffice.md](extension-libreoffice.md#mettre-à-jour-une-extension-déjà-installée)).
   Le `.oxt` reste à déposer à la main sur extensions.libreoffice.org, qui n'a pas d'API
   ([`libreoffice/store/`](../libreoffice/store/)), mais plus personne n'attend ce dépôt pour
   être à jour ;
4. `vscode-v…` publie sur le Visual Studio Marketplace si `VSCE_PAT` est configuré, et sur
   Open VSX si `OVSX_PAT` l'est — le même `.vsix`, deux jobs, chacun avec son seul jeton. Le
   Marketplace n'accepte que des versions `X.Y.Z` : un build de branche, versionné
   `X.Y.Z-commit`, n'est donc jamais publiable — c'est voulu ;
5. `jetbrains-v…` publie sur le JetBrains Marketplace si `JETBRAINS_MARKETPLACE_TOKEN` est
   configuré. Ce qui part est **le `.zip` que la CI a construit et testé**, celui de la release
   GitHub : l'envoi est un appel à l'API du Marketplace, sans JDK ni Gradle — la tâche
   `publishPlugin` reconstruirait le paquet à côté du jeton ;
6. `browser-v…` publie sur le Chrome Web Store, addons.mozilla.org et, s'ils sont configurés,
   Edge Add-ons et Opera Add-ons (`publish-browser-extension`), un job par store. Un store en
   échec ne bloque ni les autres ni la release GitHub : relancer son job seul (*Re-run failed
   jobs*).

La **cohérence des cinq** (`make check`) tourne à chaque release, y compris pour les quatre
agents qu'elle ne construit pas : c'est le seul contrôle qui les regarde ensemble, et le moment
de publier est le dernier où une divergence doit passer.

**Safari** reste manuel, depuis Xcode, à partir du `safari-xcode.zip` de la release de
l'extension navigateur, pour garder la version de son tag.

Le texte **« Nouveautés »** qu'aucune de ces étapes ne remplit se recopie de la release
elle-même : elle porte la section du journal, et donc les deux phrases à coller — en français et
en anglais, aucune boutique ne traduisant une fiche à partir du paquet. C'est la raison d'être de
ces notes-là : la liste des commits dit ce que le dépôt a fait, mêle les cinq agents, et ne se
colle nulle part. Elle reste à un lien de distance, pour qui la cherche.

Les boutiques relisent chaque version avant de la mettre en ligne : de quelques heures à
quelques jours.

## Le site GitHub Pages

Le dépôt publie **un** site, et trois choses y vivent :

| Adresse | À quoi ça sert | Qui l'écrit |
| --- | --- | --- |
| `/`, `/<agent>/`, `/en/`, `/en/<agent>/` | la documentation d'installation, en français et en anglais — ce que lit l'étudiant, et l'établissement qui déploie | `scripts/build-site.py` |
| `/word/` (les mêmes dossiers) | le complément Word lui-même — c'est le code que Word charge à chaque ouverture | le build de `word` |
| `/libreoffice/update.xml` | le flux que chaque `.oxt` installé interroge | `libreoffice/build.py` |

**Deux parties partagent un dossier, et c'est voulu.** La page de doc d'un agent est à l'adresse
de cet agent : `/word/` sert à la fois la page qui explique comment installer le complément et
le complément lui-même (`taskpane.html`, `manifest.xml`, les icônes…), et `/libreoffice/` sert la
page et le flux `update.xml`. Un seul nom est disputé, **`index.html`** — et la documentation le
gagne. Le complément n'en embarquait un que parce que GitHub Pages ne sert pas de listing de
dossier ; une page bilingue qui explique l'installation fait ce travail-là mieux.

C'est l'**ordre d'assemblage** qui rend ça sûr : les fichiers des agents d'abord, la
documentation par-dessus. Aucune des cinq adresses gelées dans un manifest installé
(`taskpane.html` et quatre icônes) ne porte ce nom, donc rien de ce qu'un manifest pointe n'est
jamais recouvert — et le workflow le **vérifie** après coup, fichier par fichier, avant de
déployer.

**Un déploiement remplace le site entier** : `actions/deploy-pages` ne connaît pas la mise à
jour partielle, et ce qui n'est pas dans l'artefact disparaît. Les deux parties appartenant à
deux agents aux versions distinctes, chaque déploiement — quel que soit l'agent qui le
déclenche — doit donc porter les deux. C'est tout l'objet de `pages.yml`, et la raison pour
laquelle rien d'autre dans le dépôt n'appelle `deploy-pages`.

D'où vient chaque partie dépend de qui déploie :

| Déclencheur | `/` | `/word/` | `/libreoffice/update.xml` |
| --- | --- | --- | --- |
| `workflow_dispatch`, depuis `main` seulement | `main` | **reconstruit au dernier tag `word-v*`**, sauf `word: branch` | le dernier tag `libreoffice-v*` |
| release de `word` | le commit du tag | le paquet du run, à son tag | le dernier tag `libreoffice-v*` |
| release de `libreoffice` | le commit du tag | **reconstruit au dernier tag `word-v*`** | le tag publié |

« Le dernier tag » est le plus haut **parmi ceux que `main` contient** : un tag se pousse sans
relecture, et ce qu'il désigne s'exécute chez tous les étudiants. Un tag posé sur un commit non
fusionné est ignoré, quel que soit son numéro.

La reconstruction est ce qui demande une explication. Le complément n'est pas un paquet, il est
**servi** : ce qui est en ligne est ce qui s'exécute, devant tous les étudiants, à la seconde où
c'est déployé. Publier la documentation — ou un flux LibreOffice — ne doit donc pas emporter au
passage le code Word de la branche. Le complément est reconstruit depuis un `git worktree` posé
sur son propre dernier tag : même source, même version, mêmes fichiers que le déploiement qui
l'avait publié. Un `git checkout -- word` ne suffirait pas — `ui.css`, `ui.js`, `i18n.js`, les
polices et les icônes sont des liens vers `browser/`, et on reconstruirait le complément du tag
autour des fichiers partagés d'aujourd'hui.

**Avant la première release, le site ne porte que la documentation.** Les deux autres parties
descendent de tags, et il n'y en a aucun : le complément est « reconstruit au dernier tag
`word-v*` », qui n'existe pas, et le flux refuse d'annoncer une version sans release derrière
elle — son `.oxt` serait un 404. Tant que rien n'est tagué, `…/plugins/word/taskpane.html` et
`…/plugins/libreoffice/update.xml` répondent donc 404, et c'est le comportement voulu, pas une
panne. Pour mettre le complément en ligne sans attendre une release, c'est `word=branch`
ci-dessous ; pour le flux, il faut la première release `libreoffice-v…`, qui écrit le flux et le
déploie dans le même run. Le site vérifie et le dit : un run qui déploie sans complément écrit
un avertissement nommant le 404 à venir.

**Après le déploiement, le run interroge le site** comme le font Word et LibreOffice : la page
d'accueil de la documentation ; quand le site porte le complément, `word/version.txt` —
**comparé à la version que ce run a déployée** —, `word/taskpane.html` et `word/manifest.xml` ;
quand il porte le flux, `libreoffice/update.xml`, puis l'adresse du `.oxt` que ce flux annonce
(un octet demandé, redirections suivies : c'est un fichier de release GitHub). Pages met un
moment à servir un déploiement et l'ancien site répond encore pendant ce temps : chaque demande
est réessayée pendant deux minutes, version comprise. Un échec fait échouer le job avec un
message qui **nomme l'adresse**. L'adresse de base est celle que rend `deploy-pages`, telle
quelle ; elle peut répondre par une redirection (le site est servi sous un domaine
personnalisé), que `curl` suit.

Publier un correctif Word sans release reste possible, mais se demande :

```bash
gh workflow run pages.yml --ref main                  # doc et flux ; le complément reste celui qui est publié
gh workflow run pages.yml --ref main -f word=branch   # …et le complément tel qu'il est sur main
```

Le correctif est donc **fusionné d'abord** : lancé depuis une autre branche, avec ou sans
`word=branch`, le run s'arrête à sa première étape en le disant.

## La documentation d'installation

`scripts/build-site.py` écrit les douze pages du site (une d'accueil et une par agent, en français
et en anglais) à partir de `scripts/site_content.py`, avec leur plan (`sitemap.xml`) ; chaque
page porte son adresse canonique, ses `hreflang` (`x-default` : le français) et ses balises
Open Graph, toutes absolues sur `SITE_URL`. `make site` les construit dans `dist/site`,
et la CI le lance à chaque run : c'est là que trois choses sont vérifiées, et nulle part ailleurs.

- **Les deux langues portent les mêmes pages, construites pareil**, jusqu'au nombre d'étapes
  d'une liste. Une page écrite dans une seule langue fait échouer le build ([langues.md](langues.md)).
- **Le balisage des textes est équilibré.** La prose porte du `<strong>`, du `<code>`, des liens,
  écrits à la main ; une balise laissée ouverte avale le reste de la page, et la racine n'a pas
  de linter HTML.
- **Toute classe qu'habille `scripts/site.css` est portée par une page.** La feuille ne tient que
  ce que le site vitrine ne couvre pas ; une règle survit facilement au balisage qu'elle habillait,
  et personne n'ose plus y toucher faute de savoir si elle sert encore. Ce contrôle voit des
  **noms, pas des formes** : un sélecteur dont toutes les classes existent mais dont l'imbrication
  ne se produit jamais passe au travers. Les débusquer demande de confronter chaque sélecteur aux
  pages construites avec un vrai moteur de sélecteurs, que ce script n'a pas à porter
  (bibliothèque standard, comme tous les builds ici) : c'est un audit à mener à la main quand la
  feuille a grossi, et `cheerio` est déjà dans `browser/node_modules`.

Les illustrations ne sont **pas des captures** : ce sont les fenêtres des agents, dans leur
propre balisage, avec la feuille de style que les agents livrent (`browser/src/ui.css`) et les
phrases lues dans leur dictionnaire (`browser/src/i18n.js`). Une clé renommée fait donc échouer
ce build au lieu de laisser un mensonge sur une page.

Les écrans **des boutiques et des éditeurs** — Chrome, Word, LibreOffice, VS Code, JetBrains —
ont longtemps été décrits en mots et **jamais dessinés**, au motif qu'une imitation de
l'interface d'un tiers mentait quelle que soit sa légende. La décision a changé deux fois, et la
seconde mérite d'être écrite. Chaque procédure d'installation porte un **schéma animé**
(`scripts/site_demos.py`) ; d'abord fait de formes neutres étiquetées avec les mots de la page,
il **reprend maintenant l'interface réelle** du produit : sa disposition (le ruban de Word et sa
fenêtre « Compléments Office », la page du Chrome Web Store et le menu Extensions à la pièce de
puzzle, la page du catalogue de LibreOffice, la bulle des téléchargements de Chrome puis la
fenêtre « Extensions » de LibreOffice, sa confirmation et son « Redémarrer maintenant », la barre
d'activité de VS Code, l'onglet Marketplace de la fenêtre « Paramètres » des IDE JetBrains), ses **libellés exacts** dans
la langue de la page et ses couleurs neutres de thème clair. La raison : l'étudiant trouve un
bouton parce qu'il est là où il le voit et qu'il dit ce qu'il dit, et un schéma qui ne
ressemblait à rien ne l'aidait pas à le trouver.

Ce qui reste interdit, et pourquoi le reste est permis :

- **Aucun logo ni icône d'un tiers.** Là où le produit montre sa marque, le dessin montre un carré
  neutre ; les quelques pictogrammes nécessaires (loupe, pièce de puzzle, roue dentée, punaise)
  sont tracés ici en formes simples. **Aucune image matricielle**, aucune capture : des formes
  plates disposées comme le produit les dispose. Les éléments Certimens — la plume, le volet de
  l'agent, la page « Autoriser un agent » de l'espace — gardent la charte Certimens, ce qui
  distingue l'agent de son hôte.
- **Les libellés sont vérifiés, pas devinés.** Ils sont dans `DEMOS` de
  `scripts/site_content.py`, lus dans les sources du produit ou sa documentation publique
  (fichiers d'interface de LibreOffice et leur traduction française, pages de son catalogue,
  fichiers de traduction de Chromium, aides et captures de Microsoft, pack de langue française de JetBrains, aide de VS
  Code) ; un libellé qui ne pourrait pas l'être porterait `# unconfirmed`, à relire dans le
  produit en français. JetBrains ne publie pas de traduction française : le seul pack français du
  Marketplace (plugin 24539) est celui d'un tiers, et c'est lui que suivent les libellés. Les étapes de la page disent **les mêmes mots** : une étape reformulée se
  reformule dans son schéma, et l'inverse. Les phrases de l'agent (« Se connecter », le code
  court) sont lues dans `browser/src/i18n.js`, comme pour les fenêtres.
- **La boutique est le chemin montré.** Chaque schéma installe depuis la boutique de l'agent ;
  un chemin par fichier ne reste que dans l'« installation manuelle » repliée en bas de la page,
  pour un parc ou un poste qu'aucune boutique ne sert. LibreOffice n'a pas de boutique dans sa
  propre fenêtre : « Obtenir des extensions supplémentaires en ligne… » ouvre le site, et la
  fenêtre « Additions », qui installerait, n'est sur aucun menu de Writer. Son schéma montre donc
  ce que fait l'étudiant : *Download latest* sur la page du catalogue (en anglais seulement), le
  fichier ouvert depuis les téléchargements, la confirmation de LibreOffice.
- **Ces interfaces changent sans prévenir** — LibreOffice a renommé son « Gestionnaire des
  extensions » en « Extensions… » en 7.6. Un schéma est donc relu quand un produit change, comme
  la page qu'il illustre.

Ce que ces schémas tiennent, et qui ne se relâche pas :

- **Le texte reste la source.** Chaque schéma suit sa liste d'étapes ; son `<desc>` redit ces
  étapes en mots (`role="img"`, `<title>`, `<desc>`), pour qui ne voit pas le dessin.
- **Aucun script, rien de chargé.** SVG en ligne — la police et la sélection de la page
  s'appliquent aux libellés — animé par des `@keyframes` CSS écrits dans son propre `<style>`.
- **L'image fixe est l'image finale**, l'agent installé. `prefers-reduced-motion: reduce` retire
  l'animation, et un bouton pause/lecture dans le coin bas droit du schéma, comme sur une
  vidéo, fait de même pour qui ne l'a pas réglé : une animation de plus de cinq secondes doit
  pouvoir s'arrêter (WCAG 2.2.2, RGAA 13.8). C'est une case à cocher native, nommée « Mettre
  l'animation en pause » et dessinée en icône : elle marche sans script, au clavier, et un lecteur
  d'écran annonce son état.
- **Lisible sur un téléphone.** Sous 600 px, la fenêtre entière serait illisible : le schéma
  s'agrandit 1,8 fois et suit le curseur d'une cible à l'autre, puis se pose sur le résultat —
  c'est aussi ce qu'il montre, fixe, quand l'animation est arrêtée.
- **Rien ne clignote** : un clic par seconde et demie au plus, une boucle de 10 à 13 s qui
  marque une pause sur l'image finale.

### Le style vient du site vitrine, en direct

**Le menu est la seule chose recopiée.** Un menu est du balisage, pas une feuille de style : il
n'y a pas moyen de le partager entre deux dépôts sans aller chercher du HTML à la construction.
Il vit donc dans `scripts/site_content.py`, et **il dérivera** — une entrée ajoutée au menu du
site vitrine est à ajouter là aussi, et rien ne le dira. Comparé pour la dernière fois le
23 décembre 2026 : mêmes entrées, et un nom de bascule de langue qui commence par ce qu'elle
affiche (« EN — Switch to English », WCAG 2.5.3).

Le site vitrine est servi à `/` et cette documentation à `/plugins/`, **sur le même hôte**
([`Certimens/certimens.github.io`][site-depot]) : sa feuille de style est donc à un lien absolu,
et chaque page la charge telle qu'elle est servie.

```html
<link rel="stylesheet" href="assets/ui.css">        <!-- les agents -->
<link rel="stylesheet" href="/assets/css/style.css"> <!-- le site vitrine, en direct -->
<noscript><link rel="stylesheet" href="/assets/css/noscript.css"></noscript> <!-- son menu, sans script -->
<link rel="stylesheet" href="assets/site.css">       <!-- nous, le dernier mot -->
```

**L'ordre est la conception.** La feuille du site vitrine passe après celle des agents, donc
elle gagne partout — ce qu'un document veut. Le mot-symbole, le logo du pied de page, l'en-tête,
le pied de page, les cartes et les boutons sont les siens, classe pour classe. Et comme c'est le
fichier vivant, **le jour où le site vitrine change, ces pages changent avec lui**. Rien n'est
recopié, rien n'est redistribué : c'est ce qui évite de faire entrer une feuille « tous droits
réservés » dans un dépôt AGPL, et ce qui rendait le sous-module inacceptable.

Ce que `scripts/site.css` ajoute, et c'est tout :

- ce qu'un site vitrine n'a pas — les étapes numérotées, la grille des agents, le chemin manuel
  replié, le code en ligne, le cadre des schémas animés et leur bouton pause/lecture ;
- rien pour la navigation : c'est **celle du site vitrine**, items pour items, avec une entrée
  « Plugins » en plus, son bouton burger et son script (`/assets/js/site.js`, même hôte) qui
  l'ouvre sous 980 px. C'est le seul script de la page, et il n'ajoute rien à l'origine : il
  tourne déjà sur chaque page que le site vitrine y sert ;
- la **réassertion des fenêtres**, à l'intérieur de `figure.window .frame` uniquement.

La fuite joue aussi **dans l'autre sens**, et c'est moins évident : `ui.css` apporte des
**graisses** que le site vitrine n'a pas (400 et 600, contre ses 500, 700 et 800), les deux
feuilles nomment la même famille, et le navigateur fusionne toutes les fontes. Un
`font-weight: 600` de leur feuille tombe donc ici sur une fonte qui n'existe pas sur leur propre
site — c'est ce qui rendait leur menu plus clair chez nous que chez eux, et `site.css` aligne
sur ce que le site vitrine **affiche** plutôt que sur ce qu'il écrit.

Même famille, troisième forme : les **variables**. Les deux feuilles posent leurs jetons sur
`:root`, et trois noms sont communs — `--text` et `--radius`, où les deux valeurs sont les mêmes,
et `--bg`, où elles ne le sont pas (`#f8fafc` pour `ui.css`, qui décrit le fond d'un panneau,
`#fff` pour le site vitrine). La seconde feuille gagne, **donc jusque dans les illustrations** :
une variable posée sur la racine traverse tout. `site.css` la remet sur `figure.window .frame`,
là où le cadre en a besoin. Le reste des deux palettes ne se croise pas : `--accent` et `--gold`,
`--divider` et `--line`, `--text-secondary` et `--muted` portent les mêmes couleurs sous des noms
différents, ce qui est la raison pour laquelle il n'y a qu'un seul conflit à traiter.

Et quatrième forme, la plus facile à écrire sans la voir : **le poids de nos propres sélecteurs
sur leurs composants**. `.agents a.card span` pesait plus lourd que `.card__icon` et que
`.card:hover .card__icon` — il habillait donc aussi le pictogramme, qui sortait gris sur le
disque ardoise là où le site vitrine le veut blanc, et restait gris sur le disque or là où il
passe à l'encre : les deux états paraissaient échangés. La règle porte maintenant un
`:not(.card__icon)`. C'est la règle générale à retenir : **ce qui est à eux reste habillé par
eux**, et ce qu'on écrit ici vise notre texte, nommément.

Ce dernier point est le prix à connaître. Les deux feuilles ne sont pas d'accord : le site
vitrine habille `.card`, `.btn`, `body`, `h1`, `p`, `a` ; `ui.css` habille les mêmes noms pour un
**panneau**. Les illustrations sont le balisage réel des agents, et rendues dans la typographie
du document elles montreraient à l'étudiant une fenêtre qui n'existe pas. La liste des règles
remises en place est volontairement courte, et c'est elle qu'on relit quand le site vitrine
bouge : une règle à eux sur une classe qu'`ui.css` emploie aussi atteindra l'intérieur du cadre,
et **rien dans le build ne peut le voir** — la feuille n'est pas ici. Ça se vérifie en ouvrant
une page.

Deux conséquences de plus, du même fait :

- une page construite par `make site` **ne se relit pas hors ligne** : la feuille vit sur l'hôte.
  Pour la voir, il faut la servir à côté du site vitrine, ou la regarder une fois déployée ;
- le site est épinglé en **thème clair** (`data-theme="light"`, l'échappatoire que `ui.css`
  documente), parce que le site vitrine n'a qu'un thème.

> **Le domaine est basculé.** Le `CNAME` du dépôt vitrine dit `certimens.fr`, et GitHub Pages
> l'applique à tous les sites du compte : `https://certimens.github.io/plugins/…` répond par une
> **redirection permanente** vers `https://certimens.fr/plugins/…` (constaté le 17 décembre
> 2026). Les liens de ces pages suivent tout seuls, puisqu'ils sont relatifs ou absolus sur
> l'hôte ; l'adresse canonique, les `hreflang` et le plan du site (`sitemap.xml`) sont écrits
> en `https://certimens.fr/plugins/` (`SITE_URL` de `scripts/site_content.py`). Le complément
> Word est construit sur la même adresse (`WORD_BASE_URL`, `https://certimens.fr/plugins/word`),
> et la mise à jour de LibreOffice aussi (`update.xml`) : aucune ne dépend de la redirection. Le
> volet s'ouvre donc sur l'origine `certimens.fr`, que le moteur autorise en CORS, et qu'il
> partage avec tout le site vitrine — un choix assumé, dont la conséquence est écrite dans
> [complement-word.md](complement-word.md).
>
> Le plan du site est à `/plugins/sitemap.xml` : la racine de l'hôte, et son `robots.txt`,
> appartiennent au site vitrine, qui doit le nommer (`Sitemap:`) pour qu'il soit lu.

[site-depot]: https://github.com/Certimens/certimens.github.io

Les adresses des fiches de boutique sont dans **une seule table**, en tête de
`scripts/site_content.py`. Tant qu'une fiche n'existe pas, la valeur est vide et la page nomme la
boutique sans lier vers rien : la remplir le jour de la mise en ligne est un changement d'une
ligne.

## Mise en place (une seule fois par boutique)

La **première** publication se fait à la main dans chaque store ; la CI ne sait que mettre à
jour une extension existante. Chaque fiche demande une adresse d'assistance : partout
`contact@certimens.fr`, avec `https://certimens.fr` comme site. Les paquets portent le nom et la
description dans les deux langues, mais **aucune boutique ne traduit la fiche à partir du
paquet** : chacune a un onglet par langue, à remplir à la main. **Les textes de chaque fiche
vivent chez l'agent concerné**, un dossier par boutique :
[`browser/store/`](../browser/store/), [`word/store/`](../word/store/),
[`libreoffice/store/`](../libreoffice/store/), [`vscode/store/`](../vscode/store/),
[`jetbrains/store/`](../jetbrains/store/). Ce qui suit
n'est que la mise en place des comptes et des identifiants.

### Chrome Web Store

1. Créer un compte développeur (frais uniques de 5 $) sur le
   [tableau de bord](https://chrome.google.com/webstore/devconsole).
2. Téléverser `browser/dist/chrome.zip`, remplir la fiche et soumettre — tout le contenu
   (description, capture, justification de chaque permission, données collectées) est dans
   [`browser/store/chrome/`](../browser/store/chrome/).
3. Relever l'**ID de l'extension** (32 lettres) et l'**ID d'éditeur** (*Compte* dans le tableau
   de bord).
4. Dans Google Cloud : activer la *Chrome Web Store API*, créer un compte de service et une clé
   JSON, puis ajouter l'e-mail du compte de service dans le tableau de bord du Chrome Web Store
   (*Compte* › accès à l'API).

### Firefox (addons.mozilla.org)

1. Créer un compte sur le [Developer Hub](https://addons.mozilla.org/developers/).
2. Soumettre `browser/dist/firefox.zip` (*Sur ce site*). L'ID `agent@certimens.fr` vient du
   manifest : il ne peut plus changer une fois publié.
3. Générer les clés d'API : *Tools › Manage API Keys* (JWT issuer et JWT secret).

### Edge Add-ons (facultatif)

1. Créer un compte dans le [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge)
   (gratuit), soumettre `browser/dist/chrome.zip`.
2. Relever le **Product ID**, puis *Publish API* : activer l'API v1.1, relever le **Client ID**
   et créer une **API key**.

### Opera Add-ons (facultatif)

Sans store dédié, Opera installe aussi les extensions du Chrome Web Store (*Install Chrome
Extensions*). Pour une fiche sur [addons.opera.com](https://addons.opera.com/developer/) :
soumettre `browser/dist/chrome.zip` avec l'image promotionnelle de
[`browser/store/opera/`](../browser/store/opera/), relever l'ID du paquet. Opera n'a pas d'API : la CI utilise le cookie `sessionid` du compte développeur, à
renouveler quand il expire.

### Visual Studio Marketplace

1. Créer une organisation sur [Azure DevOps](https://dev.azure.com) avec le compte Microsoft de
   Certimens, puis un **éditeur** (*publisher*) `certimens` sur le
   [portail Marketplace](https://marketplace.visualstudio.com/manage) — l'identifiant doit être
   celui du champ `publisher` de `vscode/package.json`, il ne change plus une fois publié.
2. Créer un **jeton d'accès personnel** (Azure DevOps › *User settings › Personal access
   tokens*) pour *All accessible organizations*, portée *Marketplace › Manage*, et l'enregistrer
   dans le secret `VSCE_PAT` de l'environnement `store-vscode-marketplace`.
3. Première publication à la main : `make -C vscode build && make -C vscode publish` (avec
   `VSCE_PAT` dans l'environnement). Les suivantes partent de la release.

La fiche, elle, **est le paquet** : le Marketplace lit tout dans `vscode/package.json` et
affiche `vscode/README.md` — ce qu'il faut y vérifier est dans
[`vscode/store/marketplace/`](../vscode/store/marketplace/).

### Open VSX

Le registre de VSCodium, Cursor, Gitpod et Theia, distinct de celui de Microsoft, gratuit, et
publié par la release comme le Marketplace (`make -C vscode publish-openvsx`, outil `ovsx`) :

1. Un compte sur [open-vsx.org](https://open-vsx.org) (connexion GitHub) et la signature de
   l'accord d'éditeur de l'Eclipse Foundation, demandée à la première connexion.
2. Un **jeton d'accès** (*Settings › Access Tokens*), enregistré dans le secret `OVSX_PAT` de
   l'environnement `store-openvsx`.
3. Une fois : l'espace de noms `certimens` — `npx ovsx create-namespace certimens -p <jeton>`
   depuis `vscode/` —, puis sa **revendication** auprès de l'Eclipse Foundation (un ticket),
   sans quoi la fiche porte « éditeur non vérifié ». La publication marche dès la création de
   l'espace de noms ; la revendication ne change que l'affichage.

Le détail est dans [`vscode/store/open-vsx/`](../vscode/store/open-vsx/).

### JetBrains Marketplace

1. Créer un compte JetBrains pour Certimens, puis une **organisation** (*vendor*) sur le
   [portail](https://plugins.jetbrains.com/) : c'est elle que la fiche affiche.
2. **Première soumission à la main** : `make -C jetbrains build RELEASE=jetbrains-v1.0.0`, puis
   *Upload plugin* avec `jetbrains/dist/certimens-jetbrains.zip`. Le formulaire demande la
   licence, l'adresse du code et la politique de confidentialité — les valeurs sont dans
   [`jetbrains/store/marketplace/`](../jetbrains/store/marketplace/). Chaque version est
   relue par JetBrains (un à deux jours ouvrés) ; l'identifiant `fr.certimens.jetbrains` ne
   change plus ensuite.
3. Créer un **jeton** (*My Tokens* sur le portail) et l'enregistrer dans le secret
   `JETBRAINS_MARKETPLACE_TOKEN`. Les versions suivantes partent de la release.
4. **Pas de signature d'éditeur.** Le Marketplace signe ce qu'il distribue ; la nôtre
   ([Plugin Signing](https://plugins.jetbrains.com/docs/intellij/plugin-signing.html)) est
   facultative, et l'outil qui l'appose est un plugin Gradle, à exécuter à côté de la clé. À
   reconsidérer le jour où les dépendances Gradle ont leurs empreintes (plus bas).

Avant la première soumission : `make -C jetbrains verify VERIFY_FLAGS=-PverifyRecommended` (la
CI ne vérifie que l'IDE minimum) et la liste de
[`jetbrains/TESTING.md`](../jetbrains/TESTING.md) — ce plugin n'a pas de test d'hôte dans la CI.

### Safari (App Store)

La fiche est celle d'une **application**, pas d'une extension :
[`browser/store/safari/`](../browser/store/safari/).

1. Adhérer à l'[Apple Developer Program](https://developer.apple.com/programs/) (99 $/an).
2. Sur un Mac : `make build && make -C browser safari`, ouvrir le projet Xcode, choisir
   l'équipe dans *Signing & Capabilities* des quatre cibles (app et extension, macOS et iOS).
3. *Product › Archive* pour chaque plateforme, puis *Distribute App › App Store Connect*.
4. Dans [App Store Connect](https://appstoreconnect.apple.com), remplir la fiche
   (confidentialité comprise) et soumettre. À chaque version, recommencer à l'étape 2.

### Word (AppSource)

1. Activer GitHub Pages sur le dépôt : *Settings › Pages › Source : GitHub Actions*. Sur un
   dépôt privé, Pages demande un plan GitHub payant (Team ou Enterprise).
2. Publier une première release (le site doit être en ligne pour la validation).
3. Créer un compte dans le [Partner Center](https://partner.microsoft.com/dashboard) (programme
   *Microsoft 365 et Copilot*, gratuit), nouvelle offre *Complément Office*, envoyer
   `certimens-word-X.Y.Z-manifest.xml` de la release.
4. Remplir la fiche avec [`word/store/appsource/`](../word/store/appsource/) — textes, logo et
   notes pour les testeurs — et donner un compte de test aux validateurs de Microsoft.

Une fois publié, seul un changement du manifest (nom, icônes, autorisations, adresses) repasse
par la validation ; le code, lui, est pris sur GitHub Pages à chaque ouverture.

## Secrets et variables GitHub

### Un environnement par boutique

**Les secrets des boutiques vivent dans des environnements GitHub, pas dans le dépôt.** Chaque
job qui publie déclare le sien — `store-chrome`, `store-firefox`, `store-edge`, `store-opera`,
`store-vscode-marketplace`, `store-openvsx`, `store-jetbrains-marketplace` — et ne voit que les
secrets de celui-là. Deux protections en découlent :

- **un relecteur obligatoire** : réglé sur l'environnement, il fait attendre la release, tag
  posé et release GitHub créée, jusqu'à ce qu'une personne approuve *Review deployments* —
  aucun identifiant n'est remis à un runner avant ce clic. Pour une release navigateur, les
  quatre boutiques s'approuvent d'un coup ;
- **la branche** : restreindre chaque environnement à la branche `main` (*Deployment branches
  and tags › Selected branches and tags › `main`*), elle-même protégée, empêche qu'un workflow
  modifié sur une autre branche n'y accède. **Pas une règle de tag** : la release se lance par
  le bouton, depuis `main`, et c'est le run qui pose le tag en chemin — la référence que GitHub
  compare à la règle est donc `refs/heads/main`, et une règle `*-v*` refuserait chaque
  publication.

Mise en place, une fois, *Settings › Environments › New environment*, pour chacun des sept :
*Required reviewers* (soi-même suffit : c'est le clic qui compte), la règle de branche ci-dessus,
puis ses secrets, **déplacés** depuis *Settings › Secrets and variables › Actions* et supprimés
là-bas — un secret laissé au niveau du dépôt reste lisible par tout job, environnement ou non.
Les **variables** (identifiants publics des fiches) peuvent rester au niveau du dépôt. Un
environnement absent est créé par le premier run, sans protection : rien ne casse avant la mise
en place, rien n'est protégé non plus.

| Environnement | Secrets |
| --- | --- |
| `store-chrome` | `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`, `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` |
| `store-firefox` | `FIREFOX_JWT_ISSUER`, `FIREFOX_JWT_SECRET` |
| `store-edge` | `EDGE_API_KEY` |
| `store-opera` | `OPERA_SESSION_ID` |
| `store-vscode-marketplace` | `VSCE_PAT` |
| `store-openvsx` | `OVSX_PAT` |
| `store-jetbrains-marketplace` | `JETBRAINS_MARKETPLACE_TOKEN` |

### Le site et les tags : deux protections de plus

Le site n'a pas de secret, et c'est pourtant le déploiement le plus sensible : `/word/` est le
code que Word charge chez chaque étudiant, et `update.xml` désigne le paquet que LibreOffice
propose d'installer. `pages.yml` ne retient que des tags que `main` contient, et refuse d'être
lancé à la main depuis une autre branche ; ce que le dépôt ne peut pas imposer lui-même se règle
une fois, dans GitHub :

- **OBLIGATOIRE : l'environnement `github-pages` limité à `main`** (*Settings › Environments ›
  github-pages › Deployment branches and tags › Selected branches and tags*, avec la branche
  `main` seule), et de préférence *Required reviewers*. Le refus écrit dans `pages.yml` **ne
  suffit pas** : une branche exécute sa propre copie du workflow, et peut en retirer l'étape.
  Sans ce réglage, quiconque peut pousser une branche peut remplacer le code que Word charge
  chez tous les étudiants. Avec lui, un tag poussé à la main ne déploie plus non plus : la
  release se lance par le bouton, depuis `main`.

  Pour vérifier : la page de l'environnement doit montrer *Selected branches and tags* et une
  seule règle, `main`. En ligne de commande, la première doit rendre
  `"custom_branch_policies": true`, la seconde `main` et rien d'autre :

  ```bash
  gh api repos/{owner}/{repo}/environments/github-pages --jq .deployment_branch_policy
  gh api repos/{owner}/{repo}/environments/github-pages/deployment-branch-policies --jq '.branch_policies[].name'
  ```

- **un *ruleset* de tags** (*Settings › Rules › Rulesets › New tag ruleset*), actif, sur
  `word-v*` et `libreoffice-v*` au moins, les trois autres préfixes de préférence aussi :
  *Restrict updates* et *Restrict deletions*, pour qu'un tag publié ne change plus de commit.
  *Restrict creations* est plus strict, mais le job *Lay the tag* pose le tag avec le jeton du
  run : à n'activer qu'après avoir vérifié, par une release, que GitHub Actions peut figurer
  dans la liste des exemptés, sinon plus aucune release ne pose son tag.

### Tous les secrets et variables

Les variables au niveau du dépôt (*Settings › Secrets and variables › Actions*), les secrets
dans l'environnement de leur boutique :

| Nom | Type | Valeur |
| --- | --- | --- |
| `CHROME_EXTENSION_ID` | variable | ID de l'extension sur le Chrome Web Store |
| `CHROME_PUBLISHER_ID` | variable | ID d'éditeur du Chrome Web Store |
| `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL` | secret | `client_email` de la clé JSON du compte de service |
| `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` | secret | `private_key` de la même clé |
| `FIREFOX_JWT_ISSUER` | secret | JWT issuer d'addons.mozilla.org |
| `FIREFOX_JWT_SECRET` | secret | JWT secret d'addons.mozilla.org |
| `EDGE_PRODUCT_ID` | variable | Product ID Edge Add-ons (vide : Edge ignoré) |
| `EDGE_CLIENT_ID` | variable | Client ID de la Publish API Edge |
| `EDGE_API_KEY` | secret | API key de la Publish API Edge |
| `OPERA_PACKAGE_ID` | variable | ID du paquet Opera (vide : Opera ignoré) |
| `OPERA_SESSION_ID` | secret | Cookie `sessionid` d'addons.opera.com |
| `VSCE_PAT` | secret | Jeton Azure DevOps du Visual Studio Marketplace |
| `OVSX_PAT` | secret | Jeton d'accès d'Open VSX (vide : Open VSX ignoré) |
| `JETBRAINS_MARKETPLACE_TOKEN` | secret | Jeton du JetBrains Marketplace (vide : Marketplace ignoré) |

### Ce que ces jobs installent, et pourquoi pas le reste

Les jobs du tableau ci-dessus sont les seuls du dépôt à porter des identifiants — ceux des
boutiques, ceux des deux registres VS Code, et le déploiement Pages, qui sert le volet Word à tous les
étudiants. Ils installent par **`make -C <agent> install-publish`**, jamais `make install` :
c'est le même verrou, mais `npm ci --ignore-scripts`.

La raison est que `npm ci` exécute le script d'installation de chaque paquet de l'arbre — 477
pour l'agent navigateur, tout l'outillage de lint et de test compris — dans le runner qui tient
la clé du compte de service Chrome et le secret JWT d'AMO. Aucun n'en déclare aujourd'hui, à
l'exception de `@vscode/vsce-sign`, dont le script télécharge un binaire servant à **vérifier**
des signatures : publier un `.vsix` déjà construit ne le fait jamais, donc le sauter ne coûte
rien ici.

**Le job JetBrains n'installe rien** : il télécharge le paquet de la CI et l'envoie avec `curl`.

### Ce qui n'a pas encore d'empreinte

Deux outillages de la CI sont à des versions exactes mais **sans empreintes vérifiées**. Aucun
ne tourne à côté d'un secret ; le premier construit tout de même un paquet publié.

- **Gradle** résout les plugins de build et l'IDE de compilation depuis Maven Central, le portail
  Gradle et le dépôt de JetBrains. Il manque `jetbrains/gradle/verification-metadata.xml`, à
  écrire depuis un poste qui a un JDK 21 et Gradle 9.9.4, puis à relire avant de le verser :

  ```bash
  cd jetbrains
  gradle --write-verification-metadata sha256 \
    :core:test verifyPluginProjectConfiguration buildPlugin verifyPlugin
  ```

  Gradle vérifie dès que le fichier existe. Il est à réécrire à chaque montée de version, y
  compris sur les PR de Dependabot, qui échoueront sans cela.
- **pip**, pour l'agent LibreOffice (ruff et coverage, jamais livrés). Il manque les empreintes
  dans `libreoffice/requirements-dev.txt`, à produire en ligne
  (`pip-compile --generate-hashes`, de pip-tools), et `--require-hashes` dans
  `libreoffice/Makefile`, dont la cible `update` devra les réécrire. zizmor les a déjà.

« Aucun aujourd'hui » n'est pas une garantie, et Dependabot ouvre un PR groupé chaque lundi. Ce
qui en fait une règle plutôt qu'un hasard est le lint de dépendances (`npm run lint:deps`,
[developpement.md](developpement.md)) : il compare le verrou à la liste des paquets autorisés à
exécuter du code en s'installant, et **échoue sur tout le reste**. Une dépendance nouvelle qui
en déclare un se lit donc avant d'atteindre ces jobs, et pas après.
