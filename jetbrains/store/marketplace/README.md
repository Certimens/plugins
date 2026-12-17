# JetBrains Marketplace — fiche du plugin

Comme pour VS Code, **l'essentiel de la fiche est dans le paquet** : le Marketplace lit
`plugin.xml` (nom, éditeur, description, versions compatibles) et l'icône
`META-INF/pluginIcon.svg`. Le reste — licence, catégories, captures, confidentialité — se
remplit une fois dans le formulaire du [portail](https://plugins.jetbrains.com/), à la
première soumission, qui est **manuelle** (dépôt du `.zip`), comme pour chaque boutique.

Publication ensuite : `make -C jetbrains publish`, avec `JETBRAINS_MARKETPLACE_TOKEN` dans
l'environnement, qui envoie le `dist/certimens-jetbrains.zip` déjà construit ; la release s'en
charge à chaque tag, avec celui de la CI (`docs/publication.md`).

## Ce que le Marketplace lit dans le paquet

| Élément | Valeur | Remarque |
| --- | --- | --- |
| `<id>` | `fr.certimens.jetbrains` | **ne change plus** après la première soumission |
| `<name>` | `Certimens` | |
| `<vendor>` | Certimens, `https://certimens.fr` | |
| `<description>` | en anglais d'abord, un paragraphe en français | le Marketplace exige une description qui commence en anglais ; elle doit se lire seule |
| `<version>` | imposée par le tag git | écrite par le build, jamais à la main |
| `since-build` | `253` (2025.3) | pas de `until-build` : le plugin n'utilise que des API stables |
| `<depends>` | `com.intellij.modules.platform` | un seul plugin pour tous les IDE |
| icône | `src/ide/resources/META-INF/pluginIcon.svg` | 40 × 40 |

## À remplir dans le formulaire

| Champ | Valeur |
| --- | --- |
| Licence | **AGPL-3.0-only** — <https://github.com/certimens/plugins/blob/main/LICENSE> |
| Code source | <https://github.com/certimens/plugins> |
| Catégorie (*tags*) | Education |
| Politique de confidentialité | <https://certimens.fr/politique-de-confidentialite/> |
| Canal | *Stable* |

Le Marketplace demande si le plugin collecte des données personnelles : **oui**, et la réponse
est celle de [docs/mesures.md](https://github.com/certimens/plugins/blob/main/docs/mesures.md) —
des compteurs sur la manière d'écrire, rattachés au compte de l'étudiant, jamais le texte. S'y
ajoutent des **compteurs de fonctionnement du plugin** (installation, mise à jour, démarrages,
erreurs, échecs réseau et leur cause, mesures refusées, file d'attente et décalage d'horloge par
tranches — des nombres et l'endroit du code publié qui a échoué, jamais un message
ni un texte — avec le nom et la version de l'IDE et la famille du système), envoyés au plus toutes
les quinze minutes **avec le jeton** du plugin, que le moteur vérifie puis retire avant de les
écrire — ou, avant toute connexion, **sans jeton** ni aucun identifiant d'installation ou de
machine : il les additionne par version, et ce qu'il garde n'est pas rattaché au compte
([docs/moteur.md](https://github.com/certimens/plugins/blob/main/docs/moteur.md), *Ce que l'agent
dit de lui-même*).

## Signature

Le Marketplace signe lui-même ce qu'il distribue. Le paquet n'est pas signé en plus par
l'éditeur : c'est facultatif, et l'outil qui signe est un plugin Gradle, qu'il faudrait exécuter
à côté de la clé et du jeton (`docs/publication.md`).

## Vérifications avant publication

- `make -C jetbrains build` passe, et le `.zip` contient un dossier `lib/` de **deux jars** (le
  plugin et son cœur) : un troisième serait une dépendance d'exécution, et le plugin n'en a
  aucune — ni bibliothèque standard Kotlin, que l'IDE fournit.
- `make -C jetbrains verify` : aucune API interne, aucune API absente d'une version déclarée.
- `LICENSE` et `NOTICE` sont dans le jar du plugin.
- [`../../TESTING.md`](../../TESTING.md) a été déroulé.

## Licence

**AGPL-3.0-only**. La licence porte sur le code et **pas sur la marque** « Certimens » (terme
additionnel, clause 7(e)) ; c'est dit dans `NOTICE`, qui voyage avec le paquet. Un fork publié
sur le Marketplace doit, lui aussi, publier son code sous la même licence, sous un autre nom et
un autre identifiant.
