"""What the documentation site says, in French and in English.

Prose, and nothing else: how a page is built is `build-site.py`'s business. The two languages
must hold the same pages, built the same way, down to the number of steps — the build refuses
otherwise, because a step written in one language alone is invisible to everyone who reads the
other.

The slugs are the agents' folder names (`browser`, `word`, `libreoffice`, `vscode`,
`jetbrains`) and are the same in both languages: they are what ties a French page to its English
twin, and what the `hreflang` links are built from.

**The store addresses are below, in one table.** Nothing is published yet — the first submission
to each store is made by hand (docs/publication.md) — so they are empty, and the pages then name
the store without linking to it. Filling one in is a one-line change, and the sentence around it
does not move.
"""

# Fill in as each listing goes live. An empty value is not a mistake: it is a listing that does
# not exist yet, and a page that links to nothing would be worse than a page that says where to
# look.
STORES = {
    'chrome': '',
    'firefox': '',
    'edge': '',
    'opera': '',
    'safari': '',
    'appsource': '',
    'libreoffice': '',
    'marketplace': '',
    'openvsx': '',
    'jetbrains': '',
}

# Where the site is read, as a search engine or a link preview must be told: canonical address,
# `hreflang` alternates, Open Graph and the sitemap are absolute, and this is their one root.
# `certimens.github.io/plugins/` answers with a 301 to it — the Pages site of the account has a
# custom domain, and every project site of the account follows it.
SITE_URL = 'https://certimens.fr/plugins/'

REPOSITORY = 'https://github.com/certimens/plugins'
RELEASES = REPOSITORY + '/releases'
# The address the add-in's build writes (its WORD_BASE_URL), quoted as the manifest names it.
WORD_MANIFEST = SITE_URL + 'word/manifest.xml'
# The manifest sits in the very folder the French page is served from, so it is linked rather
# than merely quoted. The href is root-absolute: it has to work from the English page too, on
# whichever host serves the page.
WORD_MANIFEST_LINK = (f'<a href="/plugins/word/manifest.xml"><code>{WORD_MANIFEST}</code></a>')


def store(key, label):
    """The store's name, linked once its listing exists."""
    url = STORES[key]
    return f'<a href="{url}">{label}</a>' if url else f'<strong>{label}</strong>'


# The furniture around the pages. The website's own header and footer are reused class for
# class — same host, so its stylesheet, its logo and its pages are all one link away — and these
# are the few strings that are ours.
NAV_LABEL = {'fr': 'Navigation principale', 'en': 'Main navigation'}
MENU_LABEL = {'fr': 'Ouvrir le menu', 'en': 'Open the menu'}
LOGIN = {'fr': 'Connexion', 'en': 'Sign in'}
SKIP = {'fr': 'Aller au contenu', 'en': 'Skip to content'}

# The website's own menu, item for item, with ours inserted before Contact. `None` as an address
# means **this** documentation's home page, which the build writes as a relative link.
#
# This is the one thing on the site that is copied rather than linked: a menu is markup, not a
# stylesheet, and there is no way to share it across two repositories without fetching HTML at
# build time. **It will drift**: an item added to the website's menu has to be added here too,
# and nothing will say so (docs/publication.md).
NAV_ITEMS = {
    'fr': [
        ('Notre approche', '/#expertise'),
        ('Plugins', None),
        ('Contact', '/contact/'),
    ],
    'en': [
        ('Our approach', '/en/#expertise'),
        ('Plugins', None),
        ('Contact', '/en/contact/'),
    ],
}

# Le panneau « Solutions » du site, repris ici à l'identique. Il était réduit à
# un lien plat : la barre se lisait presque comme celle du site, et c'est le
# « presque » qui se remarque quand on passe de l'une à l'autre. Le script du
# site (assets/js/site.js) gère le déroulé dès qu'il voit un `.nav-item`, donc
# il n'y a rien à ajouter côté comportement.
SOLUTIONS_LABEL = {'fr': 'Solutions', 'en': 'Solutions'}

_ICON = {
    'universities': '<path d="M3 21h18M4 21V10l8-5 8 5v11M9 21v-6h6v6" />',
    'teachers': '<rect x="2" y="4" width="20" height="13" rx="2" />'
                '<path d="M8 21h8M12 17v4M7 12l3-3 2.5 2.5L17 7" />',
    'students': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />'
                '<path d="m9 12 2 2 4-4" />',
    'it': '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />'
          '<path d="m9 12 2 2 4-4" />',
    'pilot': '<path d="M5 22V3M5 4h13l-2.5 4L18 12H5" />',
}

SOLUTIONS = {
    'fr': [
        ('/#certification', _ICON['universities'],
         'Universités & gouvernance', 'Protéger la valeur de vos diplômes'),
        ('/enseignants/', _ICON['teachers'],
         'Enseignants & correcteurs', 'La preuve arrive avec la copie'),
        ('/etudiants/', _ICON['students'],
         'Étudiants', 'Vos écrits restent les vôtres'),
        ('/dsi-dpo/', _ICON['it'],
         'DSI & DPO', 'Flux, hébergement, conservation'),
        ('/programme-pilote/', _ICON['pilot'],
         'Programme pilote universitaire',
         'Déployer Certimens sur une première épreuve'),
    ],
    'en': [
        ('/en/#certification', _ICON['universities'],
         'Universities & governance', 'Protect the value of your degrees'),
        ('/en/teachers/', _ICON['teachers'],
         'Teachers & markers', 'The proof arrives with the paper'),
        ('/en/students/', _ICON['students'],
         'Students', 'Your writing stays yours'),
        ('/en/it-dpo/', _ICON['it'],
         'IT & DPO', 'Data flows, hosting, retention'),
        ('/en/pilot-programme/', _ICON['pilot'],
         'University pilot programme',
         'Roll out Certimens on a first assessment'),
    ],
}

# L'appel à l'action de la barre, comme sur le site : « Connexion » et lui
# forment le bloc d'actions à droite de la navigation, et la ligne de deux
# boutons en bas du tiroir sur téléphone.
DEMO = {
    'fr': ('Demander une démo', '/contact/'),
    'en': ('Request a demo', '/en/contact/'),
}

# The word mark's accessible name, the website's own.
LOGO_LABEL = {'fr': 'Certimens — accueil', 'en': 'Certimens — home'}

# The language switch: what it shows, and its accessible name, worded in the language it leads
# to — as the website words it. The name starts with what is shown, so that somebody who speaks
# to their computer can say what they read (WCAG 2.5.3).
LANG_SWITCH = {
    'fr': ('EN', 'EN — Switch to English'),
    'en': ('FR', 'FR — Basculer en français'),
}

TAGLINE = {
    'fr': "La première infrastructure de certification de l'effort cognitif "
          "humain pour l'enseignement supérieur.",
    'en': 'The first certification infrastructure for human cognitive effort '
          'in higher education.',
}

# Where the word mark goes back to: the website's home, in the reader's language.
SITE_HOME = {'fr': '/', 'en': '/en/'}

# Le pied du site, colonne pour colonne. Comme le menu, c'est du balisage :
# il se recopie faute de pouvoir se partager entre deux dépôts, et il doit
# donc se relire ici quand le site change. Les adresses sont absolues parce
# que les deux sites partagent l'hôte — ce sont de vrais liens vers de vraies
# pages, et « Plugins » y ramène ici.
#
# La colonne qui listait les agents a disparu : elle n'existe pas sur
# le site, et c'était le seul écart visible entre les deux pieds. Les agents
# restent à un clic, par l'entrée « Plugins » de la deuxième colonne.
FOOTER = {
    'fr': [
        ('Solutions par profil', [
            ('Universités & gouvernance', '/#certification'),
            ('Enseignants & correcteurs', '/enseignants/'),
            ('Espace étudiants', '/etudiants/'),
            ('DSI & DPO', '/dsi-dpo/'),
            ('Programme pilote universitaire', '/programme-pilote/'),
        ]),
        ('Produit & approche', [
            ('Comment ça marche', '/#etapes'),
            ('Notre approche & le score Certimens', '/#expertise'),
            ('Méthode et limites', '/methode-et-limites/'),
            ('Certificat commenté', '/exemple-de-certificat/'),
            ('Quel outil pour quel devoir', '/quel-outil/'),
            ('Sécurité, DSI & architecture LTI', '/#securite'),
            ('Questions fréquentes', '/#faq'),
            ('Plugins', '/plugins/'),
            ('Connexion au tableau de bord', 'https://monespace.certimens.fr/'),
            ('Contact', '/contact/'),
        ]),
        ('Légal & conformité', [
            ('Mentions légales', '/mentions-legales/'),
            ('Politique de confidentialité & RGPD', '/politique-de-confidentialite/'),
            # The legal mention of the conformity level, where a reader looks for it: the
            # same link as the footer of every page of the site these pages are served with.
            ('Accessibilité : non conforme', '/accessibilite/'),
        ]),
    ],
    'en': [
        ('Solutions by profile', [
            ('Universities & governance', '/en/#certification'),
            ('Teachers & markers', '/en/teachers/'),
            ('Student space', '/en/students/'),
            ('IT & DPO', '/en/it-dpo/'),
            ('University pilot programme', '/en/pilot-programme/'),
        ]),
        ('Product & approach', [
            ('How it works', '/en/#steps'),
            ('Our approach & the Certimens score', '/en/#expertise'),
            ('Method and limits', '/en/method-and-limits/'),
            ('Annotated certificate', '/en/sample-certificate/'),
            ('Which tool for which assignment', '/en/which-tool/'),
            ('Security, IT & LTI architecture', '/en/#security'),
            ('FAQ', '/en/#faq'),
            ('Plugins', '/plugins/en/'),
            ('Sign in to the dashboard', 'https://monespace.certimens.fr/'),
            ('Contact', '/en/contact/'),
        ]),
        ('Legal & compliance', [
            ('Legal notice', '/en/legal-notice/'),
            ('Privacy policy & GDPR', '/en/privacy-policy/'),
            ('Accessibility: not compliant', '/en/accessibility/'),
        ]),
    ],
}


# The line under the hairline. The website says "tous droits réservés" there, which is true of
# the website and false of these five agents: they are AGPL, and the page that explains how to
# install them is the right place to say so.
BOTTOM = {
    'fr': '© 2026 Certimens – Hébergé en France, chez OVHcloud. '
          'Les agents de mesure sont libres, sous licence AGPL-3.0-only.',
    'en': '© 2026 Certimens – Hosted in France, at OVHcloud. '
          'The measurement agents are free software, under the AGPL-3.0-only.',
}

# Le lien de langue de la ligne du bas, que le site a et qui manquait ici.
BOTTOM_LINK = {'fr': 'English version', 'en': 'Version française'}

# One icon per agent, for the cards of the home page. They go in the website's own `.card__icon`
# — a slate disc that turns gold when the card is hovered — and they are **its own icons**: the
# same set it draws its "Analyse de la frappe", "Preuve d'effort" and "Label incorruptible" cards
# with, at the very coordinates it uses. Same 24 grid, same stroke, same full-bleed extent, so a
# card here weighs exactly what a card there weighs.
#
# That last point is the one that is easy to lose. These were first drawn by hand on the same
# grid, with the same attributes — and came out visibly lighter, because the shapes were inset a
# step (a window at `x="3" width="18"` against their `x="2" width="20"`, brackets spanning 4 to
# 20 against 2 to 22). The declared size was never the problem; the drawing inside it was.
#
# **None of them is a vendor's logo**, and that is deliberate: the Word, LibreOffice, VS Code and
# JetBrains marks belong to their owners, and a published page that wears them is making a claim
# about a relationship nobody granted. A window, a document, a pen, a pair of brackets and a
# prompt say which tool is meant without borrowing anything.
#
# `aria-hidden` sits on the wrapper rather than on the `<svg>`, as it does on the website: the
# whole subtree goes, and the card is named by its own heading.
#
# They are not translated, so they live here once rather than in each language's list.
ICON = (
    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">%s</svg>'
)

AGENT_ICONS = {
    # A browser window: its frame, its bar and the two tabs above it.
    'browser': ICON % '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 4v4"/>'
                      '<path d="M10 4v4"/><path d="M2 8h20"/>',
    # A text document, folded corner and two lines — the website's own file, which its
    # "Preuve d'effort" card wears with a check instead.
    'word': ICON % '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>'
                   '<path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    # A pen: Writer is where the document is written rather than read.
    'libreoffice': ICON % '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    # Brackets and a slash: code.
    'vscode': ICON % '<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>',
    # A prompt in a frame: a whole IDE rather than an editor, and not the brackets again.
    'jetbrains': ICON % '<rect x="2" y="2" width="20" height="20" rx="2"/><path d="m7 9 3 3-3 3"/>'
                        '<path d="M13 15h4"/>',
}

AGENTS_FR = [
    ('browser', 'Extension navigateur', 'Google Docs, Word Online, Overleaf, et les sites que votre établissement propose. Chrome, Firefox, Edge, Safari, Opera.'),
    ('word', 'Complément Word', 'Word pour Windows et Mac, et Word sur le web.'),
    ('libreoffice', 'Extension LibreOffice', 'LibreOffice Writer, sur Windows, macOS et Linux.'),
    ('vscode', 'Extension VS Code', "Un projet de code, fichier par fichier, dans l'éditeur."),
    ('jetbrains', 'Plugin JetBrains', 'IntelliJ IDEA, PyCharm, WebStorm et les autres IDE JetBrains, fichier par fichier.'),
]

AGENTS_EN = [
    ('browser', 'Browser extension', 'Google Docs, Word Online, Overleaf, and the sites your institution suggests. Chrome, Firefox, Edge, Safari, Opera.'),
    ('word', 'Word add-in', 'Word for Windows and Mac, and Word on the web.'),
    ('libreoffice', 'LibreOffice extension', 'LibreOffice Writer, on Windows, macOS and Linux.'),
    ('vscode', 'VS Code extension', 'A code project, file by file, inside the editor.'),
    ('jetbrains', 'JetBrains plugin', 'IntelliJ IDEA, PyCharm, WebStorm and the other JetBrains IDEs, file by file.'),
]

NO_PASSWORD_FR = ('Aucun agent Certimens ne vous demandera <strong>jamais</strong> de mot de passe. '
                  'La connexion se fait par un code court que l’agent affiche et que vous confirmez '
                  'dans votre espace Certimens. Un agent qui réclame un mot de passe n’est pas le nôtre.')
NO_PASSWORD_EN = ('No Certimens agent will <strong>ever</strong> ask you for a password. Signing in '
                  'goes through a short code the agent displays and that you confirm in your '
                  'Certimens space. An agent asking for a password is not one of ours.')

LOGOUT_FR = ('<strong>Se déconnecter avant de désinstaller.</strong> La déconnexion révoque le jeton '
             'd’accès sur le moteur ; désinstaller sans se déconnecter efface le jeton de votre poste '
             'mais le laisse valide. Vous pouvez aussi le révoquer à tout moment depuis votre espace '
             'Certimens.')
LOGOUT_EN = ('<strong>Log out before uninstalling.</strong> Logging out revokes the access token on '
             'the engine; uninstalling without logging out erases the token from your machine but '
             'leaves it valid. You can also revoke it at any time from your Certimens space.')


# The animated diagrams (scripts/site_demos.py): what each one is called, the steps it shows in
# words — its `<desc>`, read out where the drawing cannot be seen — and the labels written in it.
#
# **Every label is the one the product itself shows**, in the page's language: the drawing is
# there so that the student recognises the button, and a button is recognised by its word. They
# were read in each product's own sources or documentation — LibreOffice's interface files and
# their French translation, the pages of its extensions catalogue, Chromium's translation files, Microsoft's help pages and screenshots,
# the JetBrains French language pack, VS Code's help —; one that cannot be is marked
# `# unconfirmed`, to be checked in the product the next time somebody has it open in French.
# The page's steps say the same words: one reworded here is reworded there.
#
# The agent's own sentences — « Se connecter », its introduction, « Ouvrir mon espace Certimens »
# — are not here: the build reads them out of browser/src/i18n.js, like the static window
# illustrations. Nor are the words of the Certimens space's « authorize an agent » page, which
# is the same product: they are its own, written once below.
DEMO_STOP = {'fr': 'Mettre l’animation en pause', 'en': 'Pause the animation'}

DEMOS = {
    'fr': {
        'browser': {
            'title': 'Animation : installer l’extension depuis le Chrome Web Store',
            'desc': 'Exemple avec Chrome. Sur la page de Certimens dans le Chrome Web Store : clic sur '
                    '« Ajouter à Chrome ». Chrome demande « Installer "Certimens" ? » et liste ce que '
                    'l’extension peut faire : clic sur « Ajouter l’extension ». Clic ensuite sur le '
                    'menu Extensions, la pièce de puzzle à droite de la barre d’adresse, puis sur la '
                    'punaise à côté de Certimens : la plume dorée s’affiche dans la barre d’outils.',
            'tab': 'Certimens – Chrome Web Store', 'url': 'chromewebstore.google.com/detail/certimens',
            'store': 'Chrome Web Store', 'install': 'Ajouter à Chrome',
            # Chromium's own French strings (extensions/strings/extensions_strings_fr.xtb for the
            # title and the button, chrome/app/resources/generated_resources_fr.xtb for the
            # permission line): the title says « Installer », not « Ajouter », though the button
            # says « Ajouter l'extension ». The no-break spaces are Chrome's.
            'ask': 'Installer "Certimens"\u00a0?',
            'it_can': 'Cette extension Chrome peut\u00a0:',
            'permission': 'Lire et modifier vos données sur certains sites Web',
            'accept': 'Ajouter l’extension', 'cancel': 'Annuler', 'extensions': 'Extensions',
            'manage': 'Gérer les extensions',
        },
        'word': {
            'title': 'Animation : ajouter le complément dans Word',
            'desc': 'Dans Word, onglet Accueil : clic sur le bouton « Compléments », à droite du '
                    'ruban, puis sur « Plus de compléments ». La fenêtre « Compléments Office » '
                    's’ouvre sur l’onglet Store ; la recherche « Certimens » donne le complément : '
                    'clic sur « Ajouter ». Le volet Certimens s’ouvre à droite du document, avec son '
                    'bouton de connexion.',
            'doc': 'Document1 - Word',
            'tabs': ['Fichier', 'Accueil', 'Insertion', 'Dessin', 'Conception', 'Mise en page',
                     'Références', 'Publipostage', 'Révision', 'Affichage', 'Aide'],
            'groups': ['Presse-papiers', 'Police', 'Paragraphe', 'Styles'],
            'addins': 'Compléments', 'more': 'Plus de compléments', 'dialog': 'Compléments Office',
            # The tab names are Microsoft's French help (« onglet Store », « onglet Mes
            # compléments »); their order, Mes compléments first and Store last, is Microsoft's
            # own screenshot (office-js-docs-pr, docs/images/office-add-ins-admin-managed.png).
            'store_tab': 'STORE', 'mine_tab': 'MES COMPLÉMENTS',
            'add': 'Ajouter', 'tagline': 'Mesure la façon dont le document est rédigé.',
        },
        'libreoffice': {
            'title': 'Animation : installer l’extension LibreOffice depuis son catalogue',
            'desc': 'Exemple avec Chrome. Sur la page de Certimens du catalogue '
                    'extensions.libreoffice.org : clic sur « Download latest ». Dans la bulle des '
                    'téléchargements de Chrome, clic sur le fichier téléchargé : LibreOffice l’ouvre '
                    'dans sa fenêtre Extensions et demande confirmation, clic sur « OK ». Certimens '
                    'entre dans la liste ; clic sur « Fermer » : LibreOffice propose de redémarrer, '
                    'clic sur « Redémarrer maintenant ». Au redémarrage, un menu Certimens est apparu '
                    'entre « Outils » et « Fenêtre ».',
            # The catalogue's own words, read on its pages: it is in English only, /fr/ included.
            'tab': 'Certimens » Libreoffice Extensions',
            'url': 'extensions.libreoffice.org/fr/extensions/show/certimens',
            'site': 'LibreOffice Extensions', 'site_nav': ['Extensions', 'About', 'Donate', 'Login'],
            'download': 'Download latest', 'latest': 'latest release: X.Y.Z',
            'description': 'Description',
            'downloads_title': 'Historique des téléchargements récents',
            'downloads_footer': 'Historique complet des téléchargements',
            'doc': 'Sans nom 1 - LibreOffice Writer',
            'menus': ['Fichier', 'Édition', 'Affichage', 'Insertion', 'Format', 'Styles', 'Tableau',
                      'Formulaire', 'Outils', 'Fenêtre', 'Aide'],
            'tools': 'Outils', 'extensions_title': 'Extensions',
            # The extension's display name, as description.xml gives it and the dialogs quote it.
            'name': 'Certimens — Agent de rédaction',
            'search': 'Rechercher...', 'tagline': 'Mesure la façon dont le document est rédigé.',
            'ext_buttons': ['Options', 'Vérifier les mises à jour', 'Ajouter', 'Supprimer', 'Activer'],
            'close': 'Fermer', 'help': 'Aide',
            'get_more': 'Obtenir des extensions supplémentaires en ligne...',
            # desktop/messages.po (RID_STR_WARNING_INSTALL_EXTENSION) in a VCL warning box, whose
            # title is vcl/messages.po's SV_MSGBOX_WARNING (vcl/source/window/layout.cxx).
            'warning_title': 'Avertissement',
            'warning_text': ['Vous êtes sur le point d\'installer l\'extension « Certimens — Agent de rédaction ».',
                             'Cliquez sur « OK » pour procéder à l\'installation.',
                             'Cliquez sur « Annuler » pour arrêter l\'installation.'],
            'ok': 'OK', 'cancel': 'Annuler', 'restart_title': 'Redémarrer LibreOffice',
            'restart_text': 'LibreOffice doit être redémarré pour que l’extension fonctionne '
                            'correctement.',
            'restart_now': 'Redémarrer maintenant', 'restart_later': 'Redémarrer ultérieurement',
        },
        'vscode': {
            'title': 'Animation : installer l’extension dans VS Code',
            'desc': 'Dans VS Code : clic sur l’icône Extensions de la barre d’activité, à gauche '
                    '(Ctrl+Maj+X). La recherche « Certimens » donne l’extension : clic sur '
                    '« Installer » (« Install » dans VS Code en anglais). La plume Certimens apparaît '
                    'dans la barre d’activité ; un clic dessus ouvre la vue Certimens, avec son bouton '
                    'de connexion.',
            'menus': ['Fichier', 'Édition', 'Sélection', '…'], 'project': 'mon-projet',
            'view': 'Extensions', 'keys': 'Ctrl+Maj+X', 'view_title': 'EXTENSIONS',
            'explorer': 'EXPLORATEUR', 'install': 'Installer',
            'tagline': 'Mesure la rédaction du projet',
        },
        'jetbrains': {
            'title': 'Animation : installer le plugin dans un IDE JetBrains',
            'desc': 'Dans l’IDE, la fenêtre « Paramètres » est ouverte (Ctrl+Alt+S) : clic sur '
                    '« Plugins ». Dans l’onglet Marketplace, la recherche « Certimens » donne le '
                    'plugin : clic sur « Installer », puis sur « Redémarrer l’IDE ». Au redémarrage, '
                    'la plume Certimens est dans la barre d’outils de droite, et la fenêtre d’outils '
                    'Certimens est ouverte, avec son bouton de connexion.',
            'project': 'mon-projet', 'settings': 'Paramètres',
            # JetBrains ships no French pack of its own; these are the French Language Pack's
            # (plugin 24539, IdeBundle: plugins.configurable.install, ...restart.ide.button,
            # CommonBundle: title.settings), the only French one on the Marketplace.
            'install': 'Installer', 'restart': 'Redémarrer l’IDE',
            'cancel': 'Annuler', 'apply': 'Appliquer', 'tagline': 'Mesure la rédaction du projet',
        },
        # Shared by the five sign-in drawings; each agent below adds its name, as it gives it to
        # the Certimens space, which shows it in its question.
        'pairing': {
            'title': 'Animation : se connecter avec un code court',
            'desc': 'Dans l’agent : clic sur « Se connecter ». L’agent affiche un code court, '
                    'CDFH-JKMN dans cet exemple, et un bouton « Ouvrir mon espace Certimens » ; un '
                    'clic ouvre la page « Autoriser un agent » de votre espace, le code déjà rempli. '
                    'Clic sur « Continuer », puis sur « Oui, c’est mon agent ». L’agent affiche alors '
                    'le compte connecté. Aucun mot de passe n’est demandé.',
            'email': 'prenom.nom@univ.fr', 'continue': 'Continuer',
            'device_title': 'Autoriser un agent',
            'device_subtitle': 'Votre agent affiche un code. Saisissez-le ici pour qu’il puisse '
                               'mesurer votre rédaction.',
            'code_label': 'Code affiché par l’agent',
            'confirm_q': 'Autoriser « {client} » à travailler avec votre compte Certimens ?',
            'warning': 'Ne confirmez un code que si votre propre agent vous l’affiche à l’instant. '
                       'Personne ne doit jamais vous demander ce code.',
            'approve': 'Oui, c’est mon agent', 'deny': 'Non, je n’ai rien lancé',
            'approved': 'Votre agent est autorisé. Vous pouvez retourner sur votre document : il se '
                        'connectera tout seul.',
        },
        'pairing-browser': {
            'client': 'Extension navigateur',
            'desc': 'Clic sur la plume, puis sur « Se connecter ». L’extension affiche un code court, '
                    'CDFH-JKMN dans cet exemple, et ouvre dans un nouvel onglet la page « Autoriser un '
                    'agent » de votre espace, le code déjà rempli. Clic sur « Continuer », puis sur '
                    '« Oui, c’est mon agent ». L’extension affiche alors le compte connecté. Aucun mot '
                    'de passe n’est demandé.',
        },
        'pairing-word': {'client': 'Complément Word'},
        'pairing-libreoffice': {'client': 'Extension LibreOffice'},
        'pairing-vscode': {'client': 'Extension VS Code'},
        'pairing-jetbrains': {'client': 'Plugin JetBrains'},
    },
    'en': {
        'browser': {
            'title': 'Animation: installing the extension from the Chrome Web Store',
            'desc': 'Chrome as the example. On Certimens’s page in the Chrome Web Store: click “Add '
                    'to Chrome”. Chrome asks “Add "Certimens"?” and lists what the extension can do: '
                    'click “Add extension”. Then click the Extensions menu, the puzzle piece right of '
                    'the address bar, and the pin beside Certimens: the gold nib shows in the '
                    'toolbar.',
            'tab': 'Certimens – Chrome Web Store', 'url': 'chromewebstore.google.com/detail/certimens',
            'store': 'Chrome Web Store', 'install': 'Add to Chrome', 'ask': 'Add "Certimens"?',
            'it_can': 'It can:', 'permission': 'Read and change your data on a number of websites',
            'accept': 'Add extension', 'cancel': 'Cancel', 'extensions': 'Extensions',
            'manage': 'Manage extensions',
        },
        'word': {
            'title': 'Animation: adding the add-in in Word',
            'desc': 'In Word, Home tab: click the “Add-ins” button at the right of the ribbon, then '
                    '“More Add-ins”. The “Office Add-ins” window opens on its Store tab; searching '
                    'for “Certimens” finds the add-in: click “Add”. The Certimens pane opens on the '
                    'right of the document, with its sign-in button.',
            'doc': 'Document1 - Word',
            'tabs': ['File', 'Home', 'Insert', 'Draw', 'Design', 'Layout', 'References', 'Mailings',
                     'Review', 'View', 'Help'],
            'groups': ['Clipboard', 'Font', 'Paragraph', 'Styles'],
            'addins': 'Add-ins', 'more': 'More Add-ins', 'dialog': 'Office Add-ins',
            'store_tab': 'STORE', 'mine_tab': 'MY ADD-INS',
            'add': 'Add', 'tagline': 'Measures how the document is written.',
        },
        'libreoffice': {
            'title': 'Animation: installing the LibreOffice extension from its catalogue',
            'desc': 'Chrome as the example. On Certimens’s page in the extensions.libreoffice.org '
                    'catalogue: click “Download latest”. In Chrome’s downloads bubble, click the '
                    'downloaded file: LibreOffice opens it in its Extensions window and asks for '
                    'confirmation, click “OK”. Certimens joins the list; click “Close”: LibreOffice '
                    'offers to restart, click “Restart Now”. After the restart, a Certimens menu sits '
                    'between “Tools” and “Window”.',
            'tab': 'Certimens » Libreoffice Extensions',
            'url': 'extensions.libreoffice.org/en/extensions/show/certimens',
            'site': 'LibreOffice Extensions', 'site_nav': ['Extensions', 'About', 'Donate', 'Login'],
            'download': 'Download latest', 'latest': 'latest release: X.Y.Z',
            'description': 'Description',
            'downloads_title': 'Recent download history', 'downloads_footer': 'Full download history',
            'doc': 'Untitled 1 - LibreOffice Writer',
            'menus': ['File', 'Edit', 'View', 'Insert', 'Format', 'Styles', 'Table', 'Form', 'Tools',
                      'Window', 'Help'],
            'tools': 'Tools', 'extensions_title': 'Extensions', 'name': 'Certimens — Writing Agent',
            'search': 'Search...', 'tagline': 'Measures how the document is written.',
            'ext_buttons': ['Options', 'Check for Updates', 'Add', 'Remove', 'Enable'],
            'close': 'Close', 'help': 'Help', 'get_more': 'Get more extensions online...',
            'warning_title': 'Warning',
            'warning_text': ['You are about to install the extension \'Certimens — Writing Agent\'.',
                             'Click \'OK\' to proceed with the installation.',
                             'Click \'Cancel\' to stop the installation.'],
            'ok': 'OK', 'cancel': 'Cancel', 'restart_title': 'Restart LibreOffice',
            'restart_text': 'For the extension to work properly, LibreOffice must be restarted.',
            'restart_now': 'Restart Now', 'restart_later': 'Restart Later',
        },
        'vscode': {
            'title': 'Animation: installing the extension in VS Code',
            'desc': 'In VS Code: click the Extensions icon in the activity bar, on the left '
                    '(Ctrl+Shift+X). Searching for “Certimens” finds the extension: click “Install”. '
                    'The Certimens nib appears in the activity bar; clicking it opens the '
                    'Certimens view, with its sign-in button.',
            'menus': ['File', 'Edit', 'Selection', 'View', '…'], 'project': 'my-project',
            'view': 'Extensions', 'keys': 'Ctrl+Shift+X', 'view_title': 'EXTENSIONS',
            'explorer': 'EXPLORER', 'install': 'Install', 'tagline': 'Measures how the project is written',
        },
        'jetbrains': {
            'title': 'Animation: installing the plugin in a JetBrains IDE',
            'desc': 'In the IDE, the “Settings” window is open (Ctrl+Alt+S): click “Plugins”. In the '
                    'Marketplace tab, searching for “Certimens” finds the plugin: click “Install”, '
                    'then “Restart IDE”. After the restart, the Certimens nib is in the right-hand '
                    'tool bar and the Certimens tool window is open, with its sign-in button.',
            'project': 'my-project', 'settings': 'Settings', 'install': 'Install',
            'restart': 'Restart IDE', 'cancel': 'Cancel', 'apply': 'Apply',
            'tagline': 'Measures how the project is written',
        },
        'pairing': {
            'title': 'Animation: signing in with a short code',
            'desc': 'In the agent: click “Log in”. The agent displays a short code, CDFH-JKMN in this '
                    'example, and an “Open my Certimens space” button; a click opens your space’s '
                    '“Authorize an Agent” page, the code already filled in. Click “Continue”, then '
                    '“Yes, that is my Agent”. The agent then shows the signed-in account. No password '
                    'is asked for.',
            'email': 'first.last@univ.ac.uk', 'continue': 'Continue',
            'device_title': 'Authorize an Agent',
            'device_subtitle': 'Your Agent is showing a code. Type it here to let it measure your '
                               'writing.',
            'code_label': 'Code shown by the Agent',
            'confirm_q': 'Allow “{client}” to work with your Certimens account?',
            'warning': 'Only confirm a code your own Agent is showing you right now. Nobody should '
                       'ever ask you for this code.',
            'approve': 'Yes, that is my Agent', 'deny': 'No, I did not start this',
            'approved': 'Your Agent is authorized. You can go back to your document — it will '
                        'connect on its own.',
        },
        'pairing-browser': {
            'client': 'Browser extension',
            'desc': 'Click the nib, then “Log in”. The extension displays a short code, CDFH-JKMN '
                    'in this example, and opens your space’s “Authorize an Agent” page in a new tab, '
                    'the code already filled in. Click “Continue”, then “Yes, that is my Agent”. The '
                    'extension then shows the signed-in account. No password is asked for.',
        },
        'pairing-word': {'client': 'Word add-in'},
        'pairing-libreoffice': {'client': 'LibreOffice extension'},
        'pairing-vscode': {'client': 'VS Code extension'},
        'pairing-jetbrains': {'client': 'JetBrains plugin'},
    },
}

# --- FRENCH ---------------------------------------------------------------------------------

PAGES_FR = {
    '': {
        'title': 'Installer Certimens',
        'description': "Certimens mesure comment un document a été rédigé. L'agent s'installe dans l'outil où vous écrivez : choisissez le vôtre.",
        'blocks': [
            ('p', 'Un agent Certimens compte la façon dont vous écrivez — rythme de frappe, pauses, '
                  'corrections, collages, déplacements dans le document — et envoie ces compteurs à '
                  'votre espace Certimens. Votre enseignant y voit que le travail a bien été rédigé, '
                  'et non collé depuis ailleurs.'),
            ('note', 'info', '<strong>Aucun texte que vous écrivez ne quitte votre poste.</strong> '
                             'Les agents n’envoient que des compteurs. Le seul moment où un document '
                             'part, c’est quand vous cliquez vous-même sur « rendre ».'),
            ('h2', 'Choisissez votre outil'),
            ('agents', AGENTS_FR),
            ('h2', 'Ce qu’il vous faut'),
            ('steps', [
                'Un <strong>compte Certimens</strong>, fourni par votre établissement.',
                'L’agent qui correspond à l’outil dans lequel vous rédigez.',
                'Rien d’autre : l’adresse du serveur est déjà celle qu’il faut.',
            ]),
            ('note', 'info', NO_PASSWORD_FR),
            ('h2', 'Vous équipez un établissement ?'),
            ('p', 'Chaque agent s’installe depuis sa boutique. Chaque page porte, repliée en bas, une '
                  '<strong>installation manuelle</strong> : le déploiement sur un parc, depuis la '
                  'boutique quand elle le permet, et le paquet de chaque version pour un poste qu’aucune '
                  'boutique ne sert. Les cinq agents sont libres, sous licence '
                  f'AGPL-3.0, et leur code est <a href="{REPOSITORY}">public</a>.'),
            ('p', 'Un établissement qui héberge son propre serveur Certimens saisit son adresse une '
                  'fois, dans les paramètres avancés de la fenêtre de connexion. Ils ne s’ouvrent '
                  'd’eux-mêmes que si l’adresse enregistrée n’est pas celle par défaut : un étudiant '
                  'n’a donc rien à y faire. Dans les IDE JetBrains, le champ <em>Adresse du '
                  'moteur</em> est affiché au-dessus du bouton de connexion, déjà rempli.'),
            ('figure', 'advanced', 'Les paramètres avancés de la fenêtre de connexion, dans l’extension '
                                   'navigateur, le complément Word, LibreOffice et VS Code.'),
        ],
    },

    'browser': {
        'title': 'Extension navigateur',
        'description': 'Pour rédiger dans Google Docs, Word Online ou Overleaf — et sur les sites que votre établissement propose.',
        'blocks': [
            ('h2', 'Ce que l’extension mesure'),
            ('p', 'Elle mesure la rédaction dans <strong>Google Docs</strong>, <strong>Word Online</strong> '
                  'et <strong>Overleaf</strong>, ainsi que sur les adresses que votre établissement '
                  'propose ou que vous ajoutez vous-même — le Moodle de votre école, par exemple. '
                  'Partout ailleurs, elle ne fait rien.'),
            ('h2', 'Installer depuis la boutique'),
            ('steps', [
                f'Ouvrez la boutique de votre navigateur : {store("chrome", "Chrome Web Store")}, '
                f'{store("firefox", "Firefox Browser Add-ons")}, {store("edge", "Edge Add-ons")}, '
                f'{store("opera", "Opera Add-ons")} ou, pour Safari, {store("safari", "l’App Store")}.',
                'Cherchez <strong>Certimens</strong> et lancez l’installation.',
                'Acceptez les autorisations demandées : elles couvrent les trois éditeurs ci-dessus '
                'et l’adresse de votre espace Certimens, rien de plus.',
                'Épinglez la plume dorée dans la barre d’outils : c’est par là que tout passe. Dans Chrome, Edge '
                'et Firefox, ouvrez le menu <em>Extensions</em> (la pièce de puzzle à droite de la barre '
                'd’adresse) et épinglez Certimens. Dans Safari, cochez Certimens dans <em>Safari › Réglages '
                '› Extensions</em> : son bouton s’ajoute à la barre d’outils.',
            ]),
            ('demo', 'browser'),
            ('h2', 'Se connecter'),
            ('steps', [
                'Cliquez sur la plume, puis sur <em>Se connecter</em>.',
                'L’extension affiche un <strong>code court</strong> et ouvre votre espace Certimens '
                'dans un nouvel onglet.',
                'Connectez-vous à votre espace si ce n’est pas déjà fait. La page <em>Autoriser un agent</em> '
                'porte déjà le code : vérifiez qu’il est celui de l’extension, puis cliquez sur '
                '<em>Continuer</em> et <em>Oui, c’est mon agent</em>.',
                'Revenez à l’onglet de votre document : l’extension s’est connectée toute seule.',
            ]),
            ('demo', 'pairing-browser'),
            ('figure', 'pairing', 'Ce que l’extension affiche pendant que vous confirmez le code.'),
            ('note', 'info', NO_PASSWORD_FR),
            ('h2', 'Vérifier que la mesure tourne'),
            ('p', 'Ouvrez un document dans Google Docs, écrivez quelques lignes, puis cliquez sur '
                  'la plume. La fenêtre doit afficher le document suivi et <em>Mesures à jour</em>. Si '
                  'elle dit que des mesures sont en attente, c’est que le serveur n’a pas répondu : '
                  'rien n’est perdu, elles repartiront toutes seules.'),
            ('h2', 'Lire l’énoncé du devoir'),
            ('p', 'Pour un document rendu sur un devoir, l’agent montre l’énoncé sans vous faire quitter votre outil : le titre, l’échéance, ce que l’enseignant demande et les pièces jointes. Cliquez sur la plume, puis sur <em>Voir l’énoncé</em> : il se déplie dans la fenêtre de l’extension. Une pièce jointe se télécharge. Une épreuve que l’enseignant n’a pas encore lancée dit « L’épreuve n’a pas encore commencé. ». Pour une épreuve, l’énoncé dit aussi si elle peut s’écrire avec cet outil, d’après ceux que l’enseignant a autorisés.'),
            ('h2', 'Les adresses de votre établissement'),
            ('p', 'Si votre école a déclaré où ses étudiants rédigent, ces adresses apparaissent dans '
                  'les réglages de l’extension, prêtes à être acceptées. Elles sont <em>proposées</em> : '
                  'c’est votre navigateur qui demande l’autorisation, une adresse à la fois, et vous '
                  'pouvez les refuser toutes comme en ajouter une que personne n’a proposée.'),
            ('h2', 'Mises à jour'),
            ('p', 'Votre navigateur met l’extension à jour tout seul, en silence. La prochaine fois que '
                  'vous ouvrirez sa fenêtre, elle vous dira une fois quelle version elle est devenue, '
                  'avec un lien vers ce qui a changé.'),
            ('advanced', 'Installation manuelle (avancé)', [
                ('p', 'Seulement pour un poste qui n’a accès à aucune boutique : un parc s’équipe depuis '
                      'la boutique, par la stratégie d’entreprise du navigateur (ci-dessous). '
                      f'Chaque version publie ses paquets sur la <a href="{RELEASES}">page des '
                      'releases</a>.'),
                ('steps', [
                    'Téléchargez le paquet de votre navigateur : <code>…-chrome.zip</code>, '
                    '<code>…-firefox.zip</code> ou <code>…-safari.zip</code>, et décompressez-le.',
                    'Chrome, Edge, Opera, Brave, Vivaldi : <code>chrome://extensions</code>, activez le '
                    '<em>mode développeur</em>, puis <em>Charger l’extension non empaquetée</em> et '
                    'désignez le dossier décompressé.',
                    'Firefox : <code>about:debugging</code> → <em>Ce Firefox</em> → <em>Charger un '
                    'module temporaire</em>, et désignez le <code>manifest.json</code>.',
                    'Safari : le paquet se convertit en application avec Xcode, sur un Mac.',
                ]),
                ('note', 'warning', 'Une extension chargée ainsi <strong>n’est pas mise à jour</strong>, '
                                    'Chrome affiche un avertissement à chaque démarrage, et Firefox '
                                    'l’oublie en se fermant. Pour équiper un parc, passez par la '
                                    '<strong>stratégie d’entreprise</strong> du navigateur, qui installe '
                                    'depuis la boutique sans demander à l’utilisateur.'),
            ]),
            ('h2', 'Se déconnecter, désinstaller'),
            ('p', LOGOUT_FR),
        ],
    },

    'word': {
        'title': 'Complément Word',
        'description': 'Pour rédiger dans Word sur Windows, sur Mac, ou dans Word sur le web.',
        'blocks': [
            ('h2', 'Ce que le complément mesure'),
            ('p', 'Il mesure la rédaction dans <strong>Word pour Microsoft 365</strong> (Windows et Mac) '
                  'et dans <strong>Word sur le web</strong>. Word ne livre pas les frappes à un '
                  'complément : la mesure se fait en comparant le texte à lui-même, et les compteurs '
                  'sont donc un peu moins fins qu’ailleurs. Word 2016 et 2019 ne sont pas gérés.'),
            ('h2', 'Installer depuis la boutique'),
            ('steps', [
                'Dans Word : <em>Accueil › Compléments › Plus de compléments</em>.',
                f'Dans la fenêtre <em>Compléments Office</em>, onglet <em>Store</em>, cherchez <strong>Certimens</strong> '
                f'({store("appsource", "la boutique Office")}) et cliquez sur <em>Ajouter</em>.',
                'Le volet Certimens s’ouvre sur le côté droit du document.',
            ]),
            ('demo', 'word'),
            ('note', 'info', 'Si votre établissement gère les postes, le complément peut déjà être '
                             'déployé : il apparaît alors dans <em>Mes compléments</em> sans rien '
                             'installer.'),
            ('h2', 'Se connecter'),
            ('steps', [
                'Dans le volet, cliquez sur <em>Se connecter</em>.',
                'Le volet affiche un <strong>code court</strong> et un lien vers votre espace Certimens.',
                'Dans la page <em>Autoriser un agent</em> de votre espace, le code est déjà saisi : cliquez '
                'sur <em>Continuer</em> et <em>Oui, c’est mon agent</em>, puis revenez à Word.',
                'Le volet se connecte tout seul et affiche votre nom.',
            ]),
            ('demo', 'pairing-word'),
            ('figure', 'pairing', 'Ce que le volet affiche pendant que vous confirmez le code.'),
            ('note', 'info', NO_PASSWORD_FR),
            ('h2', 'Vérifier que la mesure tourne'),
            ('p', 'Écrivez quelques lignes, puis regardez le volet : il doit nommer le document suivi et '
                  'dire que les mesures sont à jour. <strong>Vous pouvez fermer le volet</strong> : la '
                  'mesure continue tant que le document est ouvert.'),
            ('h2', 'Lire l’énoncé du devoir'),
            ('p', 'Pour un document rendu sur un devoir, l’agent montre l’énoncé sans vous faire quitter votre outil : le titre, l’échéance, ce que l’enseignant demande et les pièces jointes. Dans le volet, dépliez <em>Voir l’énoncé</em>. Les pièces jointes y sont nommées ; elles s’ouvrent depuis votre espace Certimens. Une épreuve que l’enseignant n’a pas encore lancée dit « L’épreuve n’a pas encore commencé. ». Pour une épreuve, l’énoncé dit aussi si elle peut s’écrire avec cet outil, d’après ceux que l’enseignant a autorisés.'),
            ('h2', 'Sur Word pour le web'),
            ('p', 'Si vous avez aussi l’extension navigateur, les deux mesurent la même rédaction et '
                  'l’activité est comptée deux fois. Le volet vous le rappelle : n’en gardez qu’un seul '
                  'des deux.'),
            ('h2', 'Mises à jour'),
            ('p', 'Il n’y a rien à faire : le complément est servi depuis son site et se recharge tout '
                  'seul à la prochaine ouverture du volet. Il vous dira une fois quelle version il est '
                  'devenu.'),
            ('advanced', 'Installation manuelle (avancé)', [
                ('p', 'Pour équiper un parc, le complément se déploie depuis la boutique : '
                      '<em>Centre d’administration Microsoft 365 › Paramètres › Applications intégrées › '
                      'Compléments › Déployer un complément</em>, option <em>Office Store</em>, puis '
                      'Certimens. Les mises à jour suivent alors toutes seules.'),
                ('p', 'Seulement si la boutique est fermée dans votre organisation : le complément n’est '
                      'pas un fichier à installer, c’est un site, et son manifest ne contient que des '
                      'adresses.'),
                ('steps', [
                    f'Le manifest est à l’adresse {WORD_MANIFEST_LINK}.',
                    'Dans le même assistant <em>Déployer un complément</em>, choisissez de charger un '
                    'complément personnalisé et donnez l’adresse du manifest ou le fichier enregistré.',
                ]),
                ('note', 'warning', 'Ne redéployez un manifest que s’il a vraiment changé : le code, lui, '
                                    'est repris du site à chaque ouverture. Un manifest déployé sur un '
                                    'parc ne se remplace pas en un clic.'),
            ]),
            ('h2', 'Se déconnecter, désinstaller'),
            ('p', LOGOUT_FR),
        ],
    },

    'libreoffice': {
        'title': 'Extension LibreOffice',
        'description': 'Pour rédiger dans LibreOffice Writer, sur Windows, macOS ou Linux.',
        'blocks': [
            ('h2', 'Ce que l’extension mesure'),
            ('p', 'Elle mesure la rédaction dans <strong>LibreOffice Writer</strong>, à partir de la '
                  'version 7.0. Writer laisse une extension écouter le clavier et la souris : les '
                  'compteurs y sont aussi fins que dans le navigateur. Sous Linux, le paquet '
                  '<code>libreoffice-script-provider-python</code> de votre distribution est nécessaire.'),
            ('h2', 'Installer depuis le catalogue'),
            ('steps', [
                f'Sur la page de Certimens du catalogue {store("libreoffice", "extensions.libreoffice.org")}, '
                'cliquez sur <em>Download latest</em> (le catalogue n’existe qu’en anglais).',
                'Ouvrez le fichier téléchargé, depuis les téléchargements du navigateur ou d’un '
                'double-clic : LibreOffice l’ouvre dans sa fenêtre <em>Extensions</em> et demande '
                'confirmation. Cliquez sur <em>OK</em>.',
                'Cliquez sur <em>Fermer</em>, puis sur <em>Redémarrer maintenant</em> : un menu '
                '<strong>Certimens</strong> apparaît dans Writer, entre <em>Outils</em> et <em>Fenêtre</em>.',
            ]),
            ('demo', 'libreoffice'),
            ('note', 'info', 'LibreOffice n’a pas de boutique dans sa propre fenêtre : son catalogue est '
                             'un site, qui fournit le fichier, et c’est LibreOffice qui l’installe. Si le '
                             'fichier ne s’ouvre pas dans LibreOffice, passez par <em>Outils › '
                             'Extensions… › Ajouter</em> et désignez-le.'),
            ('h2', 'Se connecter'),
            ('steps', [
                'Menu <strong>Certimens</strong> → la fenêtre de connexion s’ouvre.',
                'Elle affiche un <strong>code court</strong> et l’adresse de votre espace Certimens.',
                'Dans la page <em>Autoriser un agent</em> de votre espace, le code est déjà saisi : cliquez '
                'sur <em>Continuer</em> et <em>Oui, c’est mon agent</em>.',
                'La fenêtre se referme sur votre nom : vous êtes connecté.',
            ]),
            ('demo', 'pairing-libreoffice'),
            ('figure', 'pairing', 'Ce que la fenêtre affiche pendant que vous confirmez le code.'),
            ('note', 'info', NO_PASSWORD_FR),
            ('h2', 'Vérifier que la mesure tourne'),
            ('p', 'Un document qui n’est pas encore associé affiche un bandeau en haut de Writer, avec un '
                  'bouton <em>Associer…</em>. Une fois associé, écrivez quelques lignes puis rouvrez le '
                  'menu Certimens : la fenêtre nomme le document suivi.'),
            ('h2', 'Lire l’énoncé du devoir'),
            ('p', 'Pour un document rendu sur un devoir, l’agent montre l’énoncé sans vous faire quitter votre outil : le titre, l’échéance, ce que l’enseignant demande et les pièces jointes. Dans la fenêtre Certimens, <em>Voir l’énoncé</em> l’ouvre dans une fenêtre qui reste à côté du document pendant que vous écrivez. Une pièce jointe s’ouvre dans la visionneuse de votre système. Une épreuve que l’enseignant n’a pas encore lancée dit « L’épreuve n’a pas encore commencé. ». Pour une épreuve, l’énoncé dit aussi si elle peut s’écrire avec cet outil, d’après ceux que l’enseignant a autorisés.'),
            ('h2', 'Mises à jour'),
            ('p', 'LibreOffice s’en charge : <em>Outils › Extensions… › Vérifier les mises '
                  'à jour</em> propose la version la plus récente et l’installe. La vérification '
                  'périodique de LibreOffice regarde aussi les extensions installées.'),
            ('advanced', 'Installation manuelle (avancé)', [
                ('p', 'Pour équiper un parc, ou un poste sans accès au catalogue : le catalogue ne sait '
                      'installer que pour l’utilisateur qui ouvre le fichier. Le même <code>.oxt</code> '
                      f'est sur la <a href="{RELEASES}">page des releases</a>.'),
                ('steps', [
                    'Téléchargez <code>certimens-libreoffice-X.Y.Z.oxt</code> depuis le catalogue ou la release.',
                    'Pour un parc : <code>unopkg add --shared certimens-libreoffice-X.Y.Z.oxt</code> '
                    'installe l’extension pour tous les utilisateurs de la machine, avec les droits '
                    'd’administration.',
                    'Pour un seul utilisateur, en ligne de commande : <code>unopkg add '
                    'certimens-libreoffice-X.Y.Z.oxt</code>, puis redémarrez LibreOffice.',
                ]),
                ('note', 'info', 'Quelle que soit la façon dont elle a été installée, l’extension sait '
                                 'ensuite se mettre à jour toute seule : elle interroge son propre flux '
                                 'de mise à jour, pas le catalogue.'),
            ]),
            ('h2', 'Se déconnecter, désinstaller'),
            ('p', LOGOUT_FR),
        ],
    },

    'vscode': {
        'title': 'Extension VS Code',
        'description': 'Pour un travail rendu sous forme de code : l’extension mesure le projet fichier par fichier.',
        'blocks': [
            ('h2', 'Ce que l’extension mesure'),
            ('p', 'Elle mesure la rédaction <strong>fichier par fichier</strong> dans un projet ouvert '
                  'sous Visual Studio Code 1.90 ou plus récent. Les dépendances, la sortie de '
                  'compilation et les fichiers générés sont ignorés, et un fichier n’existe côté '
                  'Certimens que lorsque vous y avez réellement écrit.'),
            ('h2', 'Installer depuis le Marketplace'),
            ('steps', [
                'Dans VS Code, ouvrez la vue <em>Extensions</em> (<code>Ctrl+Maj+X</code>, '
                '<code>Cmd+Maj+X</code> sur Mac).',
                f'Cherchez <strong>Certimens</strong> dans {store("marketplace", "le Marketplace")} et '
                'cliquez sur <em>Installer</em> (<em>Install</em> si VS Code est en anglais).',
                'La plume Certimens apparaît dans la barre d’activité, à gauche.',
            ]),
            ('demo', 'vscode'),
            ('note', 'info', 'VSCodium, Cursor, Gitpod et les autres éditeurs servis par '
                             f'{store("openvsx", "Open VSX")} trouvent l’extension de la même façon, '
                             'dans leur propre vue Extensions.'),
            ('note', 'info', 'En une commande : <code>code --install-extension certimens.certimens</code>.'),
            ('h2', 'Se connecter'),
            ('steps', [
                'Ouvrez le panneau Certimens, ou lancez <em>Certimens : se connecter</em> depuis la '
                'palette de commandes.',
                'Le panneau affiche un <strong>code court</strong> et un lien vers votre espace.',
                'Dans la page <em>Autoriser un agent</em> de votre espace, le code est déjà saisi : cliquez '
                'sur <em>Continuer</em> et <em>Oui, c’est mon agent</em>.',
                'Le panneau affiche votre nom, et la barre d’état indique les fichiers mesurés.',
            ]),
            ('demo', 'pairing-vscode'),
            ('figure', 'pairing', 'Ce que le panneau affiche pendant que vous confirmez le code.'),
            ('note', 'info', NO_PASSWORD_FR),
            ('h2', 'Vérifier que la mesure tourne'),
            ('p', 'Écrivez dans un fichier du projet, puis regardez la barre d’état en bas : elle compte '
                  'les fichiers mesurés. Le jeton d’accès est conservé dans le coffre de l’éditeur, '
                  'jamais dans <code>settings.json</code> — il ne part donc ni dans un dépôt git ni dans '
                  'la synchronisation des réglages.'),
            ('h2', 'Lire l’énoncé du devoir'),
            ('p', 'Pour un document rendu sur un devoir, l’agent montre l’énoncé sans vous faire quitter votre outil : le titre, l’échéance, ce que l’enseignant demande et les pièces jointes. La commande <em>Certimens : voir l’énoncé du devoir</em> l’ouvre en lecture seule à côté du fichier, sans lui prendre le clavier. Une pièce jointe s’ouvre dans la visionneuse de votre système. Une épreuve que l’enseignant n’a pas encore lancée dit « L’épreuve n’a pas encore commencé. ». Pour une épreuve, l’énoncé dit aussi si elle peut s’écrire avec cet outil, d’après ceux que l’enseignant a autorisés.'),
            ('h2', 'Mises à jour'),
            ('p', 'VS Code met l’extension à jour tout seul. Le panneau vous dira une fois quelle version '
                  'elle est devenue, avec un lien vers ce qui a changé.'),
            ('advanced', 'Installation manuelle (avancé)', [
                ('p', 'Seulement pour un poste qui n’a accès ni au Marketplace ni à Open VSX.'),
                ('steps', [
                    f'Téléchargez <code>certimens-vscode-X.Y.Z.vsix</code> depuis la '
                    f'<a href="{RELEASES}">page des releases</a>.',
                    'Dans VS Code : vue <em>Extensions</em> → menu <em>…</em> → <em>Install from '
                    'VSIX…</em>, puis désignez le fichier.',
                    'En ligne de commande : <code>code --install-extension '
                    'certimens-vscode-X.Y.Z.vsix</code>.',
                ]),
                ('note', 'warning', 'Une extension installée depuis un <code>.vsix</code> '
                                    '<strong>n’est pas mise à jour</strong> : il faudra réinstaller le '
                                    'fichier suivant à la main.'),
            ]),
            ('h2', 'Se déconnecter, désinstaller'),
            ('p', LOGOUT_FR),
        ],
    },
    'jetbrains': {
        'title': 'Plugin JetBrains',
        'description': 'Pour un travail rendu sous forme de code dans IntelliJ IDEA, PyCharm, WebStorm ou un autre IDE JetBrains : le plugin mesure le projet fichier par fichier.',
        'blocks': [
            ('h2', 'Ce que le plugin mesure'),
            ('p', 'Il mesure la rédaction <strong>fichier par fichier</strong> dans un projet ouvert '
                  'sous un IDE JetBrains 2025.3 ou plus récent : IntelliJ IDEA, PyCharm, WebStorm, '
                  'PhpStorm, GoLand, CLion, Rider, RubyMine, RustRover, Android Studio… Un seul plugin '
                  'pour tous, quel que soit le langage. Les dépendances, la sortie de compilation et '
                  'les fichiers générés sont ignorés, et un fichier n’existe côté Certimens que '
                  'lorsque vous y avez réellement écrit.'),
            ('h2', 'Installer depuis le Marketplace'),
            ('steps', [
                'Dans l’IDE, ouvrez <em>Paramètres › Plugins</em> (<em>Settings</em> si l’IDE est en anglais ; '
                '<code>Ctrl+Alt+S</code>, '
                '<code>Cmd+,</code> sur Mac), onglet <em>Marketplace</em>.',
                f'Cherchez <strong>Certimens</strong> dans {store("jetbrains", "le JetBrains Marketplace")} '
                'et cliquez sur <em>Installer</em> (<em>Install</em>).',
                'Cliquez sur <em>Redémarrer l’IDE</em> (<em>Restart IDE</em>) s’il le propose : la plume '
                'Certimens apparaît dans la barre d’outils du bord droit, et ouvre la fenêtre d’outils '
                '<strong>Certimens</strong>.',
            ]),
            ('demo', 'jetbrains'),
            ('h2', 'Se connecter'),
            ('steps', [
                'Ouvrez la fenêtre d’outils Certimens et cliquez sur <em>Se connecter</em>.',
                'La fenêtre affiche un <strong>code court</strong> et un bouton vers votre espace.',
                'Dans la page <em>Autoriser un agent</em> de votre espace, le code est déjà saisi : cliquez '
                'sur <em>Continuer</em> et <em>Oui, c’est mon agent</em>.',
                'La fenêtre affiche votre nom, et le fichier ouvert avec son état de mesure.',
            ]),
            ('demo', 'pairing-jetbrains'),
            ('note', 'info', NO_PASSWORD_FR),
            ('h2', 'Vérifier que la mesure tourne'),
            ('p', 'Écrivez dans un fichier du projet, puis regardez la fenêtre d’outils Certimens : elle '
                  'dit si le fichier affiché est mesuré et ce qui attend d’être envoyé. Le jeton '
                  'd’accès est conservé dans le coffre de mots de passe de l’IDE, jamais dans un '
                  'fichier de réglages. Les commandes du plugin sont aussi dans <em>Outils › '
                  'Certimens</em>.'),
            ('h2', 'Lire l’énoncé du devoir'),
            ('p', 'Pour un document rendu sur un devoir, l’agent montre l’énoncé sans vous faire quitter votre outil : le titre, l’échéance, ce que l’enseignant demande et les pièces jointes. <em>Outils › Certimens › voir l’énoncé du devoir</em> l’affiche dans la fenêtre d’outils. Les pièces jointes y sont nommées ; elles s’ouvrent depuis votre espace Certimens. Une épreuve que l’enseignant n’a pas encore lancée dit « L’épreuve n’a pas encore commencé. ». Pour une épreuve, l’énoncé dit aussi si elle peut s’écrire avec cet outil, d’après ceux que l’enseignant a autorisés.'),
            ('h2', 'Mises à jour'),
            ('p', 'L’IDE propose les nouvelles versions du plugin, comme pour ses autres plugins. Une '
                  'notification vous dira une fois quelle version il est devenu, avec un lien vers ce '
                  'qui a changé.'),
            ('advanced', 'Installation manuelle (avancé)', [
                ('p', 'Seulement pour un poste qui n’a pas accès au Marketplace.'),
                ('steps', [
                    f'Téléchargez <code>certimens-jetbrains-X.Y.Z.zip</code> depuis la '
                    f'<a href="{RELEASES}">page des releases</a>, sans le décompresser.',
                    'Dans l’IDE : <em>Paramètres › Plugins</em> → menu ⚙ → <em>Installer le plugin à '
                    'partir du disque</em> (<em>Install Plugin from Disk</em>), puis désignez le fichier.',
                    'Redémarrez l’IDE s’il le demande.',
                ]),
            ]),
            ('h2', 'Se déconnecter, désinstaller'),
            ('p', LOGOUT_FR),
        ],
    },
}


# --- ENGLISH --------------------------------------------------------------------------------

PAGES_EN = {
    '': {
        'title': 'Install Certimens',
        'description': 'Certimens measures how a document was written. The agent goes into the tool you write in: pick yours.',
        'blocks': [
            ('p', 'A Certimens agent counts the way you write — typing rhythm, pauses, corrections, '
                  'pastes, movements through the document — and sends those counters to your Certimens '
                  'space. Your teacher sees there that the work was really written, and not pasted in '
                  'from somewhere else.'),
            ('note', 'info', '<strong>None of the text you write ever leaves your machine.</strong> '
                             'The agents send counters and nothing else. The only moment a document '
                             'goes out is when you click “hand in” yourself.'),
            ('h2', 'Pick your tool'),
            ('agents', AGENTS_EN),
            ('h2', 'What you need'),
            ('steps', [
                'A <strong>Certimens account</strong>, provided by your institution.',
                'The agent matching the tool you write in.',
                'Nothing else: the server address is already the right one.',
            ]),
            ('note', 'info', NO_PASSWORD_EN),
            ('h2', 'Equipping an institution?'),
            ('p', 'Every agent installs from its store. Every page carries a <strong>manual '
                  'installation</strong>, folded away at the bottom: deploying to a fleet, from the store '
                  'where it allows it, and each version’s package for a machine no store serves. The five agents are free software under the '
                  f'AGPL-3.0, and their code is <a href="{REPOSITORY}">public</a>.'),
            ('p', 'An institution hosting its own Certimens server enters its address once, in the '
                  'advanced settings of the sign-in window. They only open by themselves when the '
                  'stored address is not the default one: a student has nothing to do there. In the '
                  'JetBrains IDEs, the <em>Engine address</em> field is shown above the sign-in '
                  'button, already filled in.'),
            ('figure', 'advanced', 'The advanced settings of the sign-in window, in the browser '
                                   'extension, the Word add-in, LibreOffice and VS Code.'),
        ],
    },

    'browser': {
        'title': 'Browser extension',
        'description': 'For writing in Google Docs, Word Online or Overleaf — and on the sites your institution suggests.',
        'blocks': [
            ('h2', 'What the extension measures'),
            ('p', 'It measures writing in <strong>Google Docs</strong>, <strong>Word Online</strong> and '
                  '<strong>Overleaf</strong>, as well as on the addresses your institution suggests or '
                  'that you add yourself — your school’s Moodle, for instance. Everywhere else, it does '
                  'nothing.'),
            ('h2', 'Install from the store'),
            ('steps', [
                f'Open your browser’s store: {store("chrome", "Chrome Web Store")}, '
                f'{store("firefox", "Firefox Browser Add-ons")}, {store("edge", "Edge Add-ons")}, '
                f'{store("opera", "Opera Add-ons")} or, for Safari, {store("safari", "the App Store")}.',
                'Search for <strong>Certimens</strong> and install it.',
                'Accept the permissions it asks for: they cover the three editors above and the address '
                'of your Certimens space, and nothing more.',
                'Pin the gold nib to the toolbar: everything goes through it. In Chrome, Edge and Firefox, '
                'open the <em>Extensions</em> menu (the puzzle piece right of the address bar) and pin '
                'Certimens. In Safari, tick Certimens in <em>Safari › Settings › Extensions</em>: its '
                'button joins the toolbar.',
            ]),
            ('demo', 'browser'),
            ('h2', 'Sign in'),
            ('steps', [
                'Click the nib, then <em>Log in</em>.',
                'The extension displays a <strong>short code</strong> and opens your Certimens space in '
                'a new tab.',
                'Sign in to your space if you are not already. The <em>Authorize an Agent</em> page already '
                'holds the code: check it is the extension’s, then click <em>Continue</em> and <em>Yes, '
                'that is my Agent</em>.',
                'Go back to your document’s tab: the extension has signed in on its own.',
            ]),
            ('demo', 'pairing-browser'),
            ('figure', 'pairing', 'What the extension shows while you confirm the code.'),
            ('note', 'info', NO_PASSWORD_EN),
            ('h2', 'Check that measurement is running'),
            ('p', 'Open a document in Google Docs, write a few lines, then click the nib. The window '
                  'should name the document being tracked and say <em>Measurements up to date</em>. If '
                  'it says measurements are waiting, the server did not answer: nothing is lost, they '
                  'will go out on their own.'),
            ('h2', 'Read the assignment’s instructions'),
            ('p', 'For a document handed in on an assignment, the agent shows the instructions without making you leave your tool: the title, the deadline, what the teacher asks for and the attachments. Click the nib, then <em>View the instructions</em>: they unfold in the extension’s window. An attachment is downloaded. An exam the teacher has not started yet says “The exam has not started yet.” For an exam, the instructions also say whether it can be written with this tool, from those the teacher allowed.'),
            ('h2', 'Your institution’s addresses'),
            ('p', 'If your school has declared where its students write, those addresses appear in the '
                  'extension’s settings, ready to be accepted. They are <em>suggested</em>: your browser '
                  'is what asks for permission, one address at a time, and you can refuse them all as '
                  'well as add one nobody suggested.'),
            ('h2', 'Updates'),
            ('p', 'Your browser updates the extension on its own, silently. The next time you open its '
                  'window, it will tell you once which version it has become, with a link to what '
                  'changed.'),
            ('advanced', 'Manual installation (advanced)', [
                ('p', 'Only for a machine that can reach no store: a fleet is equipped from the store, '
                      'through the browser’s enterprise policy (below). Every '
                      f'version publishes its packages on the <a href="{RELEASES}">releases page</a>.'),
                ('steps', [
                    'Download your browser’s package: <code>…-chrome.zip</code>, '
                    '<code>…-firefox.zip</code> or <code>…-safari.zip</code>, and unzip it.',
                    'Chrome, Edge, Opera, Brave, Vivaldi: <code>chrome://extensions</code>, turn on '
                    '<em>developer mode</em>, then <em>Load unpacked</em> and point at the unzipped '
                    'folder.',
                    'Firefox: <code>about:debugging</code> → <em>This Firefox</em> → <em>Load Temporary '
                    'Add-on</em>, and point at <code>manifest.json</code>.',
                    'Safari: the package is turned into an application with Xcode, on a Mac.',
                ]),
                ('note', 'warning', 'An extension loaded this way <strong>is not updated</strong>, Chrome '
                                    'shows a warning at every start, and Firefox forgets it on exit. To '
                                    'equip a fleet, go through the browser’s <strong>enterprise '
                                    'policy</strong>, which installs from the store without asking the '
                                    'user.'),
            ]),
            ('h2', 'Log out, uninstall'),
            ('p', LOGOUT_EN),
        ],
    },

    'word': {
        'title': 'Word add-in',
        'description': 'For writing in Word on Windows, on Mac, or in Word on the web.',
        'blocks': [
            ('h2', 'What the add-in measures'),
            ('p', 'It measures writing in <strong>Word for Microsoft 365</strong> (Windows and Mac) and '
                  'in <strong>Word on the web</strong>. Word does not hand keystrokes to an add-in: '
                  'measurement works by comparing the text with itself, so the counters are a little '
                  'coarser than elsewhere. Word 2016 and 2019 are not supported.'),
            ('h2', 'Install from the store'),
            ('steps', [
                'In Word: <em>Home › Add-ins › More Add-ins</em>.',
                f'In the <em>Office Add-ins</em> window, <em>Store</em> tab, search for <strong>Certimens</strong> '
                f'({store("appsource", "the Office store")}) and click <em>Add</em>.',
                'The Certimens pane opens on the right-hand side of the document.',
            ]),
            ('demo', 'word'),
            ('note', 'info', 'If your institution manages the machines, the add-in may already be '
                             'deployed: it then appears under <em>My Add-ins</em> with nothing to '
                             'install.'),
            ('h2', 'Sign in'),
            ('steps', [
                'In the pane, click <em>Log in</em>.',
                'The pane displays a <strong>short code</strong> and a link to your Certimens space.',
                'On your space’s <em>Authorize an Agent</em> page the code is already filled in: click '
                '<em>Continue</em> and <em>Yes, that is my Agent</em>, then come back to Word.',
                'The pane signs in on its own and shows your name.',
            ]),
            ('demo', 'pairing-word'),
            ('figure', 'pairing', 'What the pane shows while you confirm the code.'),
            ('note', 'info', NO_PASSWORD_EN),
            ('h2', 'Check that measurement is running'),
            ('p', 'Write a few lines, then look at the pane: it should name the document being tracked '
                  'and say the measurements are up to date. <strong>You can close the pane</strong>: '
                  'measurement carries on as long as the document is open.'),
            ('h2', 'Read the assignment’s instructions'),
            ('p', 'For a document handed in on an assignment, the agent shows the instructions without making you leave your tool: the title, the deadline, what the teacher asks for and the attachments. In the pane, unfold <em>View the instructions</em>. Attachments are named there; they open from your Certimens space. An exam the teacher has not started yet says “The exam has not started yet.” For an exam, the instructions also say whether it can be written with this tool, from those the teacher allowed.'),
            ('h2', 'On Word for the web'),
            ('p', 'If you also have the browser extension, both measure the same writing and the '
                  'activity is counted twice. The pane reminds you: keep only one of the two.'),
            ('h2', 'Updates'),
            ('p', 'There is nothing to do: the add-in is served from its site and reloads itself the next '
                  'time the pane opens. It will tell you once which version it has become.'),
            ('advanced', 'Manual installation (advanced)', [
                ('p', 'To equip a fleet, the add-in is deployed from the store: <em>Microsoft 365 admin '
                      'center › Settings › Integrated apps › Add-ins › Deploy Add-in</em>, option '
                      '<em>Office Store</em>, then Certimens. Updates then follow on their own.'),
                ('p', 'Only if the store is shut in your organisation: the add-in is not a file to '
                      'install, it is a site, and its manifest holds nothing but addresses.'),
                ('steps', [
                    f'The manifest lives at {WORD_MANIFEST_LINK}.',
                    'In the same <em>Deploy Add-in</em> wizard, choose to upload a custom add-in and give '
                    'the manifest’s address or the saved file.',
                ]),
                ('note', 'warning', 'Only redeploy a manifest when it has really changed: the code itself '
                                    'is taken from the site at every opening. A manifest deployed to a '
                                    'fleet is not replaced in one click.'),
            ]),
            ('h2', 'Log out, uninstall'),
            ('p', LOGOUT_EN),
        ],
    },

    'libreoffice': {
        'title': 'LibreOffice extension',
        'description': 'For writing in LibreOffice Writer, on Windows, macOS or Linux.',
        'blocks': [
            ('h2', 'What the extension measures'),
            ('p', 'It measures writing in <strong>LibreOffice Writer</strong>, from version 7.0 onwards. '
                  'Writer lets an extension listen to the keyboard and the mouse, so the counters are as '
                  'fine-grained as in the browser. On Linux, your distribution’s '
                  '<code>libreoffice-script-provider-python</code> package is required.'),
            ('h2', 'Install from the catalogue'),
            ('steps', [
                f'On Certimens’s page in the {store("libreoffice", "extensions.libreoffice.org")} '
                'catalogue, click <em>Download latest</em>.',
                'Open the downloaded file, from the browser’s downloads or with a double-click: '
                'LibreOffice opens it in its <em>Extensions</em> window and asks for confirmation. '
                'Click <em>OK</em>.',
                'Click <em>Close</em>, then <em>Restart Now</em>: a <strong>Certimens</strong> menu appears '
                'in Writer, between <em>Tools</em> and <em>Window</em>.',
            ]),
            ('demo', 'libreoffice'),
            ('note', 'info', 'LibreOffice has no store inside its own window: its catalogue is a website, '
                             'which serves the file, and LibreOffice installs it. If the file does not '
                             'open in LibreOffice, use <em>Tools › Extensions… › Add</em> and point at it.'),
            ('h2', 'Sign in'),
            ('steps', [
                '<strong>Certimens</strong> menu → the sign-in window opens.',
                'It displays a <strong>short code</strong> and the address of your Certimens space.',
                'On your space’s <em>Authorize an Agent</em> page the code is already filled in: click '
                '<em>Continue</em> and <em>Yes, that is my Agent</em>.',
                'The window closes on your name: you are signed in.',
            ]),
            ('demo', 'pairing-libreoffice'),
            ('figure', 'pairing', 'What the window shows while you confirm the code.'),
            ('note', 'info', NO_PASSWORD_EN),
            ('h2', 'Check that measurement is running'),
            ('p', 'A document that is not linked yet shows a bar at the top of Writer, with a '
                  '<em>Link…</em> button. Once it is linked, write a few lines then open the Certimens '
                  'menu again: the window names the document being tracked.'),
            ('h2', 'Read the assignment’s instructions'),
            ('p', 'For a document handed in on an assignment, the agent shows the instructions without making you leave your tool: the title, the deadline, what the teacher asks for and the attachments. In the Certimens window, <em>View the instructions</em> opens them in a window that stays beside the document while you write. An attachment opens in your system’s viewer. An exam the teacher has not started yet says “The exam has not started yet.” For an exam, the instructions also say whether it can be written with this tool, from those the teacher allowed.'),
            ('h2', 'Updates'),
            ('p', 'LibreOffice takes care of it: <em>Tools › Extensions… › Check for Updates</em> '
                  'offers the most recent version and installs it. LibreOffice’s periodic check looks at '
                  'installed extensions too.'),
            ('advanced', 'Manual installation (advanced)', [
                ('p', 'To equip a fleet, or a machine with no access to the catalogue: the catalogue only '
                      'installs for the user who opens the file. The same <code>.oxt</code> is on the '
                      f'<a href="{RELEASES}">releases page</a>.'),
                ('steps', [
                    'Download <code>certimens-libreoffice-X.Y.Z.oxt</code> from the catalogue or the release.',
                    'For a fleet: <code>unopkg add --shared certimens-libreoffice-X.Y.Z.oxt</code> installs '
                    'the extension for every user of the machine, with administrator rights.',
                    'For a single user, from the command line: <code>unopkg add '
                    'certimens-libreoffice-X.Y.Z.oxt</code>, then restart LibreOffice.',
                ]),
                ('note', 'info', 'However it was installed, the extension then knows how to update '
                                 'itself: it asks its own update feed, not the catalogue.'),
            ]),
            ('h2', 'Log out, uninstall'),
            ('p', LOGOUT_EN),
        ],
    },

    'vscode': {
        'title': 'VS Code extension',
        'description': 'For work handed in as code: the extension measures the project file by file.',
        'blocks': [
            ('h2', 'What the extension measures'),
            ('p', 'It measures writing <strong>file by file</strong> in a project opened under Visual '
                  'Studio Code 1.90 or newer. Dependencies, build output and generated files are '
                  'ignored, and a file only exists on the Certimens side once you have actually written '
                  'in it.'),
            ('h2', 'Install from the Marketplace'),
            ('steps', [
                'In VS Code, open the <em>Extensions</em> view (<code>Ctrl+Shift+X</code>, '
                '<code>Cmd+Shift+X</code> on Mac).',
                f'Search for <strong>Certimens</strong> in {store("marketplace", "the Marketplace")} and '
                'click <em>Install</em>.',
                'The Certimens nib appears in the activity bar, on the left.',
            ]),
            ('demo', 'vscode'),
            ('note', 'info', 'VSCodium, Cursor, Gitpod and the other editors served by '
                             f'{store("openvsx", "Open VSX")} find the extension the same way, in their '
                             'own Extensions view.'),
            ('note', 'info', 'In one command: <code>code --install-extension certimens.certimens</code>.'),
            ('h2', 'Sign in'),
            ('steps', [
                'Open the Certimens panel, or run <em>Certimens: log in</em> from the command palette.',
                'The panel displays a <strong>short code</strong> and a link to your space.',
                'On your space’s <em>Authorize an Agent</em> page the code is already filled in: click '
                '<em>Continue</em> and <em>Yes, that is my Agent</em>.',
                'The panel shows your name, and the status bar reports the files being measured.',
            ]),
            ('demo', 'pairing-vscode'),
            ('figure', 'pairing', 'What the panel shows while you confirm the code.'),
            ('note', 'info', NO_PASSWORD_EN),
            ('h2', 'Check that measurement is running'),
            ('p', 'Write in a file of the project, then look at the status bar at the bottom: it counts '
                  'the files being measured. The access token is kept in the editor’s secret storage, '
                  'never in <code>settings.json</code> — so it goes neither into a git repository nor '
                  'into settings sync.'),
            ('h2', 'Read the assignment’s instructions'),
            ('p', 'For a document handed in on an assignment, the agent shows the instructions without making you leave your tool: the title, the deadline, what the teacher asks for and the attachments. The command <em>Certimens: view the assignment’s instructions</em> opens them read-only beside the file, without taking the keyboard from it. An attachment opens in your system’s viewer. An exam the teacher has not started yet says “The exam has not started yet.” For an exam, the instructions also say whether it can be written with this tool, from those the teacher allowed.'),
            ('h2', 'Updates'),
            ('p', 'VS Code updates the extension on its own. The panel will tell you once which version '
                  'it has become, with a link to what changed.'),
            ('advanced', 'Manual installation (advanced)', [
                ('p', 'Only for a machine that can reach neither the Marketplace nor Open VSX.'),
                ('steps', [
                    f'Download <code>certimens-vscode-X.Y.Z.vsix</code> from the '
                    f'<a href="{RELEASES}">releases page</a>.',
                    'In VS Code: <em>Extensions</em> view → <em>…</em> menu → <em>Install from VSIX…</em>, '
                    'then point at the file.',
                    'From the command line: <code>code --install-extension '
                    'certimens-vscode-X.Y.Z.vsix</code>.',
                ]),
                ('note', 'warning', 'An extension installed from a <code>.vsix</code> <strong>is not '
                                    'updated</strong>: the next file will have to be installed by hand.'),
            ]),
            ('h2', 'Log out, uninstall'),
            ('p', LOGOUT_EN),
        ],
    },
    'jetbrains': {
        'title': 'JetBrains plugin',
        'description': 'For work handed in as code in IntelliJ IDEA, PyCharm, WebStorm or another JetBrains IDE: the plugin measures the project file by file.',
        'blocks': [
            ('h2', 'What the plugin measures'),
            ('p', 'It measures writing <strong>file by file</strong> in a project opened under a '
                  'JetBrains IDE 2025.3 or newer: IntelliJ IDEA, PyCharm, WebStorm, PhpStorm, GoLand, '
                  'CLion, Rider, RubyMine, RustRover, Android Studio… One plugin for all of them, '
                  'whatever the language. Dependencies, build output and generated files are ignored, '
                  'and a file only exists on the Certimens side once you have actually written in it.'),
            ('h2', 'Install from the Marketplace'),
            ('steps', [
                'In the IDE, open <em>Settings › Plugins</em> (<code>Ctrl+Alt+S</code>, '
                '<code>Cmd+,</code> on Mac), <em>Marketplace</em> tab.',
                f'Search for <strong>Certimens</strong> in {store("jetbrains", "the JetBrains Marketplace")} '
                'and click <em>Install</em>.',
                'Click <em>Restart IDE</em> if it offers to: the Certimens nib appears in the tool bar on '
                'the right edge, and opens the <strong>Certimens</strong> tool window.',
            ]),
            ('demo', 'jetbrains'),
            ('h2', 'Sign in'),
            ('steps', [
                'Open the Certimens tool window and click <em>Log in</em>.',
                'The window displays a <strong>short code</strong> and a button to your space.',
                'On your space’s <em>Authorize an Agent</em> page the code is already filled in: click '
                '<em>Continue</em> and <em>Yes, that is my Agent</em>.',
                'The window shows your name, and the open file with its measurement state.',
            ]),
            ('demo', 'pairing-jetbrains'),
            ('note', 'info', NO_PASSWORD_EN),
            ('h2', 'Check that measurement is running'),
            ('p', 'Write in a file of the project, then look at the Certimens tool window: it says '
                  'whether the file in front is measured and what is waiting to be sent. The access '
                  'token is kept in the IDE’s password safe, never in a settings file. The plugin’s '
                  'commands are also under <em>Tools › Certimens</em>.'),
            ('h2', 'Read the assignment’s instructions'),
            ('p', 'For a document handed in on an assignment, the agent shows the instructions without making you leave your tool: the title, the deadline, what the teacher asks for and the attachments. <em>Tools › Certimens › view the assignment’s instructions</em> shows them in the tool window. Attachments are named there; they open from your Certimens space. An exam the teacher has not started yet says “The exam has not started yet.” For an exam, the instructions also say whether it can be written with this tool, from those the teacher allowed.'),
            ('h2', 'Updates'),
            ('p', 'The IDE offers new versions of the plugin, as it does for its other plugins. A '
                  'notification will tell you once which version it has become, with a link to what '
                  'changed.'),
            ('advanced', 'Manual installation (advanced)', [
                ('p', 'Only for a machine without access to the Marketplace.'),
                ('steps', [
                    f'Download <code>certimens-jetbrains-X.Y.Z.zip</code> from the '
                    f'<a href="{RELEASES}">releases page</a>, without unzipping it.',
                    'In the IDE: <em>Settings › Plugins</em> → ⚙ menu → <em>Install Plugin from '
                    'Disk</em>, then point at the file.',
                    'Restart the IDE if it asks you to.',
                ]),
            ]),
            ('h2', 'Log out, uninstall'),
            ('p', LOGOUT_EN),
        ],
    },
}


CONTENT = {
    language: {
        'pages': pages,
        'bottom': BOTTOM[language],
        'bottom_link': BOTTOM_LINK[language],
        'footer': FOOTER[language],
        'demo': DEMO[language],
        'demos': DEMOS[language],
        'demo_stop': DEMO_STOP[language],
        'lang_switch': LANG_SWITCH[language],
        'logo_label': LOGO_LABEL[language],
        'login': LOGIN[language],
        'menu': MENU_LABEL[language],
        'nav': NAV_LABEL[language],
        'nav_items': NAV_ITEMS[language],
        'solutions': SOLUTIONS[language],
        'solutions_label': SOLUTIONS_LABEL[language],
        'site_home': SITE_HOME[language],
        'skip': SKIP[language],
        'tagline': TAGLINE[language],
    }
    for language, pages in (('fr', PAGES_FR), ('en', PAGES_EN))
}
