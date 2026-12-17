# Certimens — Agents de rédaction

Les **agents de mesure** de Certimens : cinq implémentations d'un même capteur, qui observent
la **manière** dont un document est écrit — rythme, pauses, corrections, navigation, injections —
et poussent des compteurs au moteur Certimens (`POST /api/documents/:id/metrics`), authentifiés par
un jeton d'API obtenu par **appairage** — un code court confirmé dans l'espace Certimens de
l'étudiant — et conservé à la place d'un mot de passe, qui n'est jamais demandé.

**Aucun texte, aucune touche n'est enregistré** : seulement des compteurs par fenêtre de mesure.
Seul un envoi explicite de document, à la demande de l'étudiant, fait sortir du contenu de son
poste — le fichier qu'il rend, ou, sur un site qu'il a lui-même ajouté, le texte qu'il vient d'y
écrire.

| Agent | Où il mesure | Paquet |
| --- | --- | --- |
| [`browser/`](docs/extension-navigateur.md) | Google Docs, Word Online, Overleaf, + les sites ajoutés par l'étudiant | MV3 — Chrome, Firefox, Safari, Edge, Opera |
| [`word/`](docs/complement-word.md) | Word (Windows, Mac, web) | complément Office servi par GitHub Pages |
| [`libreoffice/`](docs/extension-libreoffice.md) | LibreOffice Writer | `.oxt` (Python / UNO) |
| [`vscode/`](docs/extension-vscode.md) | Visual Studio Code, fichier par fichier | `.vsix` |
| [`jetbrains/`](docs/extension-jetbrains.md) | les IDE JetBrains (IntelliJ IDEA, PyCharm, WebStorm…), fichier par fichier | `.zip` (Kotlin, plateforme IntelliJ) |

Les cinq dossiers ont la même forme : `src/` (ce qui est livré), `tests/`, `store/` (une
fiche par boutique), et l'outillage de l'agent autour. Le reste du dépôt : `scripts/` (ce qui
n'appartient à aucun agent — la marque, les icônes, la cohérence des cinq, les notes d'une
release) et `legacy/` (anciens agents de bureau, conservés pour référence — ne pas faire
évoluer).

Au-delà du code : [`CONTRIBUTING.md`](CONTRIBUTING.md) (ce qu'on attend d'une contribution),
[`SECURITY.md`](SECURITY.md) (où signaler une faille — pas dans une issue),
[`CHANGELOG.md`](CHANGELOG.md) (ce que chaque version a changé).

## Documentation

Tout est dans **[`docs/`](docs/README.md)** :

| Document | Contenu |
| --- | --- |
| [docs/mesures.md](docs/mesures.md) | Ce que comptent les agents : fenêtres, constantes, règles, metrics, suspension |
| [docs/extension-navigateur.md](docs/extension-navigateur.md) | L'extension navigateur |
| [docs/complement-word.md](docs/complement-word.md) | Le complément Word |
| [docs/extension-libreoffice.md](docs/extension-libreoffice.md) | L'extension LibreOffice |
| [docs/extension-vscode.md](docs/extension-vscode.md) | L'extension VS Code |
| [docs/extension-jetbrains.md](docs/extension-jetbrains.md) | Le plugin JetBrains |
| [docs/langues.md](docs/langues.md) | Français et anglais dans les cinq agents |
| [docs/moteur.md](docs/moteur.md) | Le contrat avec le moteur : endpoints, jeton, CORS, familles de client |
| [docs/developpement.md](docs/developpement.md) | Commandes, tests, versions, charte graphique |
| [docs/publication.md](docs/publication.md) | CI, releases, boutiques |

La documentation se met à jour **dans le même commit** que le code qu'elle décrit.

## Démarrage rapide

```bash
make install              # installe l'outillage de chaque projet (à faire une fois)
make                      # lint, tests, puis cohérence des cinq
make build                # chaque agent construit son paquet dans <agent>/dist/
```

Le dépôt contient **cinq projets autonomes**, un par agent : chacun déclare son outillage et
porte son `Makefile`, ses linters, ses tests et son build — `make -C word lint`,
`make -C libreoffice test`, `make -C browser build`… `make` à la racine les parcourt tous, et
n'a rien d'autre à lui. Dans les trois agents JavaScript, `npm run` liste aussi tout ce que
l'agent sait faire ([docs/developpement.md](docs/developpement.md)).

Charger un agent dans son hôte : voir sa page ci-dessus. Pour travailler contre un moteur local,
ouvrir les **paramètres avancés** du formulaire de connexion — c'est là que vit l'adresse du
moteur — et y saisir `http://localhost:8080`.

Publier : *Actions › Release › Run workflow*, qui dit d'abord ce qu'il reste à publier — quel
agent a bougé depuis son dernier tag, ce que le journal lui consacre déjà — puis pose le tag
`<agent>-vX.Y.Z` lui-même et publie. **C'est le tag qui donne la version**, rien ne s'incrémente
à la main dans un manifest, et chaque agent suit sa propre ligne de versions : un agent qui n'a
pas bougé n'est pas redéposé dans ses boutiques pour rien
([docs/publication.md](docs/publication.md)).

## Et le moteur ?

Ce dépôt est **autonome** : il se lit, se teste et se construit seul. Le moteur qui reçoit les
mesures, calcule le score et sert l'espace web est développé à part et n'est pas public — rien
ici n'y renvoie. Ce qu'un agent attend de lui passe entièrement par son API, décrite du point de
vue des agents dans [docs/moteur.md](docs/moteur.md).

## Licence

**GNU Affero General Public License v3** — voir [LICENSE](LICENSE) et [NOTICE](NOTICE). Le code
des cinq agents se lit, se modifie et se redistribue librement, y compris pour un usage
commercial — à une condition : **tout dérivé reste libre sous la même licence**.

Trois précisions :

- **Copyleft réseau** : une version modifiée d'un agent, distribuée ou simplement mise à
  disposition d'utilisateurs à travers un réseau, doit publier son code source complet sous
  AGPL-3.0 (clauses 5 et 13). Un agent dérivé ne peut pas devenir un produit fermé.
- La licence porte sur **le code, pas sur la marque** (terme additionnel, clause 7(e)) : elle ne
  concède aucun droit sur le nom « Certimens » ni sur l'écu doré. Un dérivé se distribue sous un
  autre nom.
- Les polices **Plus Jakarta Sans**, livrées dans les paquets, sont sous SIL Open Font License
  1.1 : leur licence les accompagne dans [`browser/src/fonts/LICENSE`](browser/src/fonts/LICENSE).

Chaque agent porte un lien vers ce `LICENSE`, et chaque paquet l'emporte : l'extension, le
`.oxt`, le `.vsix` et le site du complément Word en contiennent une copie réelle.
