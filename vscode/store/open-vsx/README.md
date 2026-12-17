# Open VSX — fiche de l'extension

[Open VSX](https://open-vsx.org) est le registre ouvert qu'utilisent **VSCodium, Cursor,
Gitpod, Eclipse Theia** et les dérivés de VS Code qui n'ont pas accès au Marketplace de
Microsoft. Le paquet est le même : `dist/certimens-vscode.vsix`.

La publication est **faite par la release**, comme celle du Marketplace : le job *Publish to
openvsx* dépose le `.vsix` de la release avec `make -C vscode publish-openvsx` dès que le secret
`OVSX_PAT` de l'environnement `store-openvsx` est rempli. L'API d'Open VSX est gratuite ; seul
l'affichage d'éditeur *vérifié* demande une revendication auprès de l'Eclipse Foundation.

## Ce qu'il faut avant la première publication

1. Un compte Open VSX (connexion par GitHub ou Eclipse).
2. Un **espace de noms** `certimens`, créé avec `ovsx create-namespace certimens`. Il
   correspond au champ `publisher` de `package.json`, et doit être **revendiqué** auprès de
   l'Eclipse Foundation pour que l'éditeur apparaisse comme vérifié — sinon la fiche porte un
   avertissement « éditeur non vérifié ».
3. Un jeton d'accès (*Settings › Access Tokens*), enregistré dans le secret `OVSX_PAT` de
   l'environnement `store-openvsx` ([`docs/publication.md`](../../../docs/publication.md)).

À la main, si besoin (`ovsx` lit le jeton dans l'environnement, jamais sur la ligne de
commande) :

```bash
make -C vscode build
OVSX_PAT=… make -C vscode publish-openvsx
```

## Licence

Open VSX **refuse** un paquet sans licence. Ce n'est plus un obstacle : le dépôt est sous
**AGPL-3.0-only**, une licence libre reconnue, `package.json` porte l'identifiant SPDX, et le
`LICENSE` de la racine est lié dans ce dossier, donc vsce l'empaquette (`LICENSE.txt` dans le
`.vsix`).

## Fiche

Comme sur le Marketplace, Open VSX lit tout dans le paquet : `package.json` pour le nom, la
description, les catégories et l'icône, [`../../README.md`](../../README.md) pour la page. Il
n'y a pas de formulaire. Voir [`../marketplace/`](../marketplace/) pour ce que ces champs
contiennent et ce qu'il faut vérifier.
