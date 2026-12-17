# Certimens — Agent de rédaction pour VS Code

Certimens atteste que le code rendu a bien été écrit par l'étudiant qui le rend. L'extension
mesure la **manière** dont chaque fichier du projet est écrit — rythme, pauses, corrections,
navigation, injections — et transmet ces compteurs à l'espace Certimens de l'établissement.

## Ce qui est envoyé

Des **compteurs, et rien d'autre**. Aucune touche, aucun caractère, aucune ligne de code ne quitte
votre poste pendant la mesure : le capteur traduit chaque modification en catégories, puis les
oublie.

L'extension compte aussi ce qui lui arrive à **elle** — installation, mise à jour, démarrage, ses
propres erreurs, les envois qui n'ont pas abouti — et envoie ces nombres à l'espace Certimens au
plus toutes les quinze minutes, une fois connectée. Ce sont des compteurs techniques et rien
d'autre : ni message d'erreur, ni contenu, seulement l'endroit du code de l'extension où une
erreur s'est produite (fichier et ligne de l'extension, jamais un chemin du poste), le nom et la
version de l'éditeur et la famille du système (Windows, macOS, Linux). Ils partent avec le
jeton de l'extension, que l'espace vérifie puis retire avant de les enregistrer : il les
additionne par version de l'extension sans les rattacher à votre compte ni à votre
établissement.

Une seule commande envoie votre texte, et seulement quand vous la lancez : **Certimens : rendre ce
fichier**, qui dépose le fichier ouvert sur votre espace et le rattache à un devoir.

## Utilisation

1. **Certimens : se connecter** (palette de commandes) ou le panneau Certimens dans la barre
   d'activité — **aucun mot de passe ne vous est demandé** : l'extension affiche un code court,
   vous le confirmez dans votre espace Certimens, et elle reçoit un jeton révocable.
2. Écrivez. Chaque fichier du projet est mesuré séparément et apparaît comme un document distinct
   sur votre espace, créé dès la première frappe réelle.
3. **Certimens : rendre ce fichier** quand le travail est prêt.
4. **Certimens : voir l'énoncé du devoir** affiche, à côté du fichier rendu, ce qui vous est
   demandé — et propose d'ouvrir ses pièces jointes.

Les dépendances, la sortie de compilation et les fichiers générés ne sont pas mesurés ; la liste
est modifiable par le réglage `certimens.exclude`.

Un souci ? **Certimens : signaler un problème** (palette), le lien au pied du panneau ou le bouton
des notifications d'erreur ouvrent, dans votre navigateur, le formulaire d'aide de votre espace
Certimens. Il est prérempli d'un court état technique — version, éditeur, système, état de la
connexion, nombre de mesures en attente —, sans jeton, sans adresse e-mail, sans nom de fichier
ni contenu ; vous le lisez en entier et pouvez le retirer avant d'envoyer.

## Ce que cet agent mesure, et ce qu'il ne mesure pas

VS Code ne livre pas les frappes : il signale ce qui change dans le document et d'où vient le
curseur. Toutes les mesures du produit en découlent.

Un bloc qui arrive d'un coup peut être un collage ou une suggestion acceptée — une complétion
d'IntelliSense, la proposition d'un assistant, un extrait de code. L'éditeur prévient l'extension de chaque collage et de chaque glisser-déposer avant de
l'appliquer, sans qu'elle lise ce qui est collé : un bloc annoncé est compté comme un collage,
un bloc qui ne l'a pas été comme une **suggestion acceptée**, qui n'est ni une frappe ni un
collage. Dans un navigateur, avec un mode Vim ou Neovim, ou le réglage `editor.pasteAs.enabled` désactivé, l'extension ne peut pas faire la différence : tout
bloc y est compté comme un collage.

## Télémétrie

L'extension compte ce qui lui arrive — démarrages, erreurs de son propre code, appels restés
sans réponse, fenêtres refusées par le moteur — et envoie ces seuls nombres au moteur auquel vous
êtes connecté, jamais un texte, un nom de fichier ni un chemin. Elle suit le réglage de
télémétrie de l'éditeur (`telemetry.telemetryLevel`) : à `off`, elle ne compte ni n'envoie rien.

---

Code source, documentation et autres agents (navigateur, Word, LibreOffice, JetBrains) :
<https://github.com/Certimens/plugins>. Questions : contact@certimens.fr
