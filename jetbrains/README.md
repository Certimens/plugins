# Certimens — Agent de rédaction pour les IDE JetBrains

Certimens atteste que le code rendu a bien été écrit par l'étudiant qui le rend. Ce plugin
mesure la **manière** dont chaque fichier du projet est écrit — rythme, pauses, corrections,
navigation, blocs insérés d'un coup — et transmet ces compteurs à l'espace Certimens de
l'établissement.

Un seul plugin pour toute la plateforme : IntelliJ IDEA, PyCharm, WebStorm, PhpStorm, GoLand,
CLion, Rider, RubyMine, RustRover, DataGrip, Android Studio. Il ne dépend d'aucun langage.
Version minimale : **2025.3**.

## Ce qui est envoyé

Des **compteurs, et rien d'autre**. Aucune touche, aucun caractère, aucune ligne de code ne
quitte votre poste : le capteur traduit chaque modification en catégories, puis l'oublie. Le
presse-papiers n'est jamais lu.

Le plugin compte aussi ce qui lui arrive à **lui** — installation, mise à jour, démarrage, ses
propres erreurs, les envois qui n'ont pas abouti et pourquoi (délai dépassé, nom introuvable,
certificat refusé…), les mesures que l'espace Certimens a refusées, une file d'attente qui
s'allonge ou une horloge du poste décalée de plus d'une minute, par tranches et jamais en
valeur exacte — et envoie ces nombres à l'espace Certimens
au plus toutes les quinze minutes, une fois connecté. L'envoi porte le jeton du plugin, que
l'espace Certimens vérifie puis retire avant de les garder : ils ne sont rattachés à aucun
compte. Ce sont des compteurs techniques, avec le nom et la version de l'IDE et la famille
du système (Windows, macOS, Linux), et rien d'autre : ni message d'erreur, ni nom de vos
fichiers, ni contenu — d'une erreur du plugin, seulement l'endroit de son propre code où elle
s'est produite.

Ce plugin **ne dépose pas** vos fichiers : le rendu d'un devoir se fait depuis votre espace
Certimens.

## Utilisation

1. Ouvrez la fenêtre d'outils **Certimens** (bord droit de l'IDE) et cliquez sur *Se
   connecter*. **Aucun mot de passe ne vous est demandé** : le plugin affiche un code court,
   vous le confirmez dans votre espace Certimens, et il reçoit un jeton révocable, conservé
   dans le coffre de mots de passe de l'IDE.
2. Écrivez. Chaque fichier du projet est mesuré séparément et apparaît comme un document
   distinct sur votre espace, créé dès la première frappe réelle.
3. La même fenêtre permet de **suspendre** la mesure, d'**exclure** le fichier affiché,
   d'envoyer tout de suite ce qui attend, et de vous déconnecter. Les quatre commandes sont
   aussi dans *Outils › Certimens*, avec **voir l'énoncé du devoir** : pour un fichier rendu
   sur un devoir, la fenêtre affiche ce qui vous est demandé, à côté de votre code.

Les dépendances, la sortie de compilation et les fichiers générés ne sont pas mesurés
(`node_modules`, `build`, `target`, `.venv`…).

Un souci ? *Signaler un problème* ouvre, dans votre navigateur, le formulaire d'aide de votre
espace Certimens, prérempli d'un court état technique — version, IDE, système, état de la
connexion, nombre de mesures en attente —, sans jeton, sans adresse e-mail, sans nom de
fichier ni contenu ; vous le lisez en entier et pouvez le retirer avant d'envoyer.

## Ce que cet agent mesure, et ce qu'il ne mesure pas

L'IDE ne livre pas les frappes : il signale ce qui change dans le document et où va le
curseur. Toutes les mesures en découlent.

Un bloc qui arrive d'un coup est compté comme un **collage** quand l'IDE exécute un collage ou
un glisser-déposer ; comme une **suggestion acceptée** — ni une frappe ni un collage — quand
c'est l'IDE qui l'écrit à votre demande : une complétion, un modèle de code, une correction
rapide, la proposition d'un assistant ; et comme un collage quand le plugin ne sait pas. Une
ligne que le fichier contenait déjà est une **duplication**, pas un apport.

Ne sont pas mesurés : la durée d'appui des touches, les copies, les déplacements au clavier
touche par touche (le plugin voit le curseur arriver, pas la touche), et les fichiers qui ne
sont pas dans un projet ouvert.

## Licence

Logiciel libre sous **AGPL-3.0-only** ; le code est publié sur
<https://github.com/certimens/plugins>. La licence porte sur le code et pas sur la marque
« Certimens » (voir `NOTICE`). Politique de confidentialité :
<https://certimens.fr/politique-de-confidentialite/>.
