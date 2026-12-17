# Signaler une vulnérabilité

Ce dépôt contient cinq agents installés sur le poste d'un étudiant — le cinquième, le plugin
JetBrains, n'est pas encore publié —, qui détiennent un **jeton
d'API** valable 180 jours et observent la rédaction d'un document. Un défaut y a des conséquences
qui ne se rattrapent pas par une mise à jour de serveur : les paquets sont distribués par des
boutiques, et un étudiant met des semaines à les mettre à jour.

## Où signaler

- **De préférence** : *Security* › *Report a vulnerability* sur ce dépôt (signalement privé
  GitHub). Le rapport reste invisible jusqu'au correctif.
- **Sinon** : **contact@certimens.fr**, en écrivant « sécurité » dans l'objet.

Merci de laisser **90 jours** avant toute divulgation publique, et de ne pas ouvrir d'issue
publique : une issue décrit la faille à tous ceux qui ont déjà l'agent installé.

Nous accusons réception sous **5 jours ouvrés** et disons, dans le même message, si le
signalement est retenu et sous quel délai. Il n'y a pas de programme de prime.

## Ce qui est couvert

Les cinq agents de ce dépôt : extension navigateur, complément Word, extension LibreOffice,
extension VS Code, plugin JetBrains (pas encore publié) — et leur chaîne de publication (les
workflows de `.github/`, qui portent les identifiants des boutiques).

Le **moteur** qui reçoit les mesures est développé séparément et n'est pas dans ce dépôt. Un
signalement qui le concerne lui est transmis : écrivez à la même adresse, il n'y a pas d'autre
démarche à faire.

## Ce qui nous intéresse en premier

Par ordre de gravité, les six promesses que ces agents tiennent et qu'une faille casserait :

1. **Aucun texte de l'étudiant ne quitte son poste**, hors dépôt explicite de document. Tout
   chemin par lequel du contenu, une touche ou une empreinte lisible partirait vers le moteur,
   un journal ou un tiers.
2. **Le jeton d'API ne fuit pas.** Il est conservé dans `chrome.storage.local`, le `localStorage`
   du volet Office, `certimens.json`, le **SecretStorage** de VS Code et le coffre de mots de
   passe de l'IDE JetBrains (`PasswordSafe`). Tout chemin qui
   l'exposerait à une page, à un fichier synchronisé (`settings.json`), à un journal ou à une
   webview nous intéresse. Il vaut 180 jours et le moteur ne l'accepte que sur les routes d'un
   agent ([docs/moteur.md](docs/moteur.md)) : un jeton qui fuit reste un jeton gardé des mois, et
   c'est ce qui fait de ce point le second et non le dernier.

   Deux limites que nous connaissons et qu'il est inutile de nous signaler : le volet Word est
   servi sur une origine **partagée** — `certimens.fr`, le domaine du site vitrine, qui sert aussi
   ce site et les autres dépôts Pages du compte —, et il
   est le seul agent dont la fenêtre n'a pas de Content Security Policy. Les deux sont inscrites
   dans [`word/TESTING.md`](word/TESTING.md), avec ce qu'il faut faire et pourquoi ce n'est pas
   encore fait. En revanche, **tout autre chemin vers ce `localStorage` nous intéresse.**
3. **Aucun code distant.** Les agents n'embarquent que leur propre code ; tout ce qui
   ressemblerait à un chargement de script, à un `eval` ou à une dépendance d'exécution
   inattendue est un défaut, y compris dans un paquet publié.
4. **La suspension est réelle.** Un agent qui mesurerait en se disant suspendu, ou qui
   reprendrait tout seul, trompe l'étudiant sur ce qui est observé. Un agent qui ne sait pas
   encore s'il est suspendu ne mesure pas.
5. **La mesure appartient à une session.** Se déconnecter arrête la mesure et met fin à ce que
   le jeton révoqué autorisait sur ce poste : rien de ce qu'un compte a mesuré ne doit partir
   sous le porteur d'un autre, ni atterrir dans l'espace d'un autre
   ([mesures.md](docs/mesures.md)).
6. **Une identité portée par un fichier n'est pas une preuve.** L'identifiant de document voyage
   dans le `.docx` ou l'`.odt` : les agents ne l'adoptent que s'il a la forme qu'ils frappent
   eux-mêmes, et qu'aucun autre fichier n'est déjà lié au document Certimens qu'il désigne.

## Ce qui n'en est pas une

- **Rejouer ce qu'envoie un agent.** Les agents sont livrés en clair : tout ce qu'ils présentent
  au moteur, un tiers peut le recopier. Ce n'est pas un secret, c'est un aveu assumé — ce que
  présente un agent sert à rendre une contrefaçon *visible*, pas à prouver son identité, et le
  moteur signale un envoi qui ne ressemble à aucun agent connu.
- **Un jeton d'API de longue durée** (180 jours, limité aux routes d'un agent). C'est un choix :
  un agent travaille sans surveillance. Il est révocable depuis l'espace Certimens et par l'agent lui-même à la déconnexion. Cette
  révocation-là est **au mieux tentée** : hors ligne, ou si le moteur refuse, le jeton reste
  valable et l'agent le dit à l'étudiant plutôt que d'annoncer une révocation qui n'a pas eu
  lieu — l'espace Certimens reste alors le seul endroit d'où le tuer.
- **Contourner la mesure** (écrire ailleurs, suspendre, désinstaller). La mesure n'est pas une
  surveillance qu'on cherche à rendre inéluctable : un trou reste lisible côté moteur, dans la
  part du document qu'aucune mesure n'explique.
