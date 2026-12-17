"""Interface languages of the LibreOffice agent (the counterpart of browser/i18n.js).

Two languages and one rule, the engine's own: a tag
starting with "en" gives English, everything else French. French is the default because the
product is sold to French higher education — an unknown locale lands there rather than in a
language the student's school does not use.

Where the language comes from, in order: the Certimens account (the student sets it once in
their space and it arrives with the login), then LibreOffice's own interface language, then
French. The keys are those of browser/i18n.js wherever the string is the same one: a message
shown by two agents must read the same in both.
"""

DEFAULT_LANGUAGE = 'fr'

MESSAGES = {
    'fr': {
        'window.login': 'Certimens — Connexion',
        'pair.intro': "Connectez votre agent à votre espace Certimens. Aucun mot de passe ne vous sera demandé ici.",
        'pair.submit': 'Se connecter',
        'pair.asking': 'Connexion…',
        'pair.showCode': 'Saisissez ce code dans votre espace Certimens.',
        # The label of the field that holds the code: what a screen reader says before the code.
        'pair.codeLabel': 'Code à saisir dans votre espace Certimens',
        'pair.waitingAt': "Ouvrez {url} et saisissez ce code. Cette fenêtre se ferme toute seule une fois validé.",
        'pair.expired': "Ce code a expiré. Reconnectez-vous pour en obtenir un nouveau.",
        'pair.denied': "Cette demande a été refusée depuis votre espace Certimens. Reconnectez-vous si c'était bien vous.",
        'pair.clientWriter': 'Extension LibreOffice',
        'login.advanced': 'Paramètres avancés',
        'login.engineUrl': 'Adresse du moteur',
        'login.engineUrlHelp': "À ne changer que si votre établissement héberge son propre moteur.",
        'account.connectedAs': 'Connecté : {name}',
        'account.logout': 'Se déconnecter',
        'account.logoutTip': 'Se déconnecter — le jeton d’accès est révoqué sur le moteur ; la mesure s’arrête jusqu’à la prochaine connexion.',
        'account.loggedOutLocal': 'Déconnecté sur ce poste. Le jeton n’a pas pu être révoqué et reste valable. À révoquer depuis votre espace Certimens.',
        'account.loggedOutUnwritten': ('Le profil LibreOffice n’a pas pu être modifié : cette session peut revenir au prochain démarrage. '
                                       'Libérez de l’espace ou rétablissez les droits du dossier, puis déconnectez-vous de nouveau.'),
        'account.loggingOut': 'Déconnexion…',
        # Asked before a sign-out that would lose windows still waiting to be sent.
        'account.logoutPending': ('Mesures pas encore envoyées : {count}. Elles seront perdues. '
                                  'Se déconnecter quand même ?'),
        # The two lines that stay on the Certimens window for as long as they are true.
        'account.tokenExpires': ('Votre connexion à Certimens expire dans {days} jours : reconnectez-vous pour que '
                                 'la mesure ne s\'interrompe pas.'),
        'account.tokenExpiresSoon': ('Votre connexion à Certimens expire aujourd\'hui ou demain : reconnectez-vous '
                                     'pour que la mesure ne s\'interrompe pas.'),
        'account.exempt': 'Votre compte est dispensé de mesure : rien n\'est envoyé à Certimens.',

        # The queue, said where the student can see it.
        'sync.waitingSince': 'Mesures en attente : {count}, depuis {since}',
        'sync.sendNow': 'Envoyer maintenant',
        # A UNO button has no icon to explain it: this is its hover text, and this agent's own.
        'sync.sendNowTipWriter': ('Envoyer maintenant — tente tout de suite l’envoi des mesures en attente, sans '
                                  'attendre le prochain essai automatique.'),
        'sync.retryAt': 'Certimens demande d\'attendre : nouvel essai à {time}.',
        'sync.documentsRefused': ('Documents que le moteur refuse de créer : {count} ({message}). '
                                  'Leurs mesures sont gardées ici ; celles des autres documents partent.'),

        # Said once, after LibreOffice has installed a new version of the extension.
        'update.installed': 'Certimens a été mis à jour en version {version}.',
        'update.notes': 'Voir les nouveautés',
        'common.close': 'Fermer',
        'common.loading': 'Chargement…',

        'error.credentials': 'Accès refusé ou révoqué — reconnectez-vous.',
        'error.engineUnreachable': 'Moteur injoignable ({message}).',
        'error.networkError': 'erreur réseau',
        'error.engineUrlInsecure': "Adresse du moteur refusée : en http, votre jeton voyagerait en clair. Utilisez https, ou une adresse de réseau local.",
        'error.unknown': 'erreur inconnue',
        'error.unexpected': 'Erreur : {message}',
        # A pairing the profile could not keep: nobody is signed in, and the token is revoked.
        'error.stateUnwritten': ('le profil LibreOffice n’a pas pu être modifié : la connexion n’a pas été enregistrée. '
                                 'Libérez de l’espace ou rétablissez les droits du dossier, puis reconnectez-vous'),
        # Wording shared with browser/i18n.js, key for key: tests/test_i18n.py holds the two
        # dictionaries to it, so that the same refusal reads the same from one agent to the next.
        'error.noFile': "créez d'abord son document Certimens",
        'error.tooLarge': 'document trop volumineux (18 Mo maximum)',
        'error.notEnrolled': "vous n'êtes pas rattaché à ce devoir",
        'error.deadlinePassed': "l'échéance de ce devoir est passée — demandez à l'enseignant de la repousser",
        'error.examTimeOver': "le temps de cet examen est écoulé : la copie ne peut plus changer",
        'error.examLocked': 'votre copie est verrouillée : votre enseignant doit la débloquer',
        'error.examPaused': 'l’épreuve est en pause',
        'error.examNotStarted': 'l’épreuve n’a pas encore commencé',
        'error.documentClosed': 'ce document est clôturé : il ne reçoit plus ni envoi ni mesure',
        'error.nameTaken': 'un de vos documents Certimens porte déjà ce nom — choisissez-en un autre',

        'doc.unlinked': "Ce document n'a pas encore de document Certimens.",
        'doc.name': 'Nom du document',
        'doc.create': 'Créer le document',
        'doc.creating': 'Création du document…',
        'doc.linked': 'Document Certimens associé : les mesures y sont envoyées.',
        'doc.openInCertimens': 'Ouvrir dans Certimens',
        'statement.title': 'Énoncé',
        'statement.view': 'Voir l’énoncé',
        'statement.loading': 'Chargement de l’énoncé…',
        'statement.deadline': 'À rendre avant le {date}',
        'statement.exam': 'Épreuve de {minutes} min',
        'statement.waiting': 'L’épreuve n’a pas encore commencé.',
        'statement.unavailable': 'Cet énoncé n’est pas disponible : le devoir n’a pas encore commencé, ou n’existe plus.',
        'statement.refused': 'L’énoncé ne peut pas être lu d’ici : ouvrez le devoir dans votre espace Certimens.',
        'statement.empty': 'Ce devoir n’a pas d’énoncé rédigé.',
        'statement.failed': 'Énoncé non chargé : {message}',
        'statement.attachments': 'Pièces jointes',
        'statement.attachment': '{name} ({size})',
        'statement.attachmentFailed': 'Pièce jointe non ouverte : {message}',
        'statement.tooLarge': 'pièce jointe trop volumineuse',
        'statement.attachmentType': '« {name} » ne s’ouvre pas d’ici : ce type de pièce jointe est disponible dans votre espace Certimens.',
        'statement.openSelected': 'Ouvrir la pièce jointe',
        'statement.dateFormat': '%d/%m/%Y à %H:%M',
        'size.b': '{n} o',
        'size.kib': '{n} Kio',
        'size.mib': '{n} Mio',
        'doc.submittedTo': 'Rendu sur : {title}',
        'doc.notSubmitted': 'Pas encore rendu sur un devoir.',
        'doc.alreadyUploaded': 'Un document est déjà envoyé : un nouvel envoi le remplace.',
        'doc.deadlinePassed': 'Échéance passée : la copie rendue ne change plus. La mesure, elle, continue — et tout rouvre si l’enseignant repousse l’échéance.',
        'doc.gone': "Le document Certimens associé n'existe plus : recréez-le.",
        # What the engine's own read of the document says: no request is made for these.
        'doc.lastReceived': 'Dernière mesure reçue par Certimens : {date}',
        'doc.closed': 'Document clôturé : la mesure s’est arrêtée, et rien de plus n’y est envoyé. C’est définitif.',
        'doc.archived': 'Ce document est archivé dans votre espace Certimens.',
        'doc.submit': 'Rendre sur ce devoir',
        'doc.changeAssignment': 'Changer de devoir',

        'assignment.fallbackTitle': 'Devoir',
        'assignment.choose': '— Choisir un devoir —',
        'assignment.none': "— Aucun devoir pour l'instant —",
        'assignment.dateFormat': '%d/%m',
        'assignment.due': '{title} (avant le {date})',
        'assignment.overdue': '{title} — échéance passée le {date}, rendu impossible',
        'assignment.closed': '{title} — fermé, rendu impossible',
        'assignment.exam': '{title} — examen de {minutes} min, à passer dans l’éditeur Certimens (avant le {date})',
        'assignment.examNoDate': '{title} — examen de {minutes} min, à passer dans l’éditeur Certimens',
        'assignment.examHere': '{title} — examen de {minutes} min, peut s’écrire ici (avant le {date})',
        'assignment.examHereNoDate': '{title} — examen de {minutes} min, peut s’écrire ici',
        'exam.here': 'Cette épreuve peut s’écrire ici. Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant.',
        'exam.elsewhere': 'Cette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant.',
        'exam.elsewhereTools': 'Cette épreuve s’écrit avec : {tools}. Écrire ici sera signalé à votre enseignant.',
        'tool.webapp': 'Éditeur Certimens',
        'tool.browser': 'Extension de navigateur',
        'tool.word': 'Complément Word',
        'tool.libreoffice': 'Extension LibreOffice Writer',
        'tool.vscode': 'Extension VS Code',
        'tool.jetbrains': 'Plugin JetBrains',
        'assignment.required': 'Choisissez un devoir.',

        'submit.refused': 'Rendu impossible : {message}.',
        'submit.busy': 'Rendu en cours…',
        'submit.done': 'Document rendu.',
        'create.existed': 'Ce document était déjà enregistré.',
        'create.created': 'Document créé.',

        'upload.send': 'Envoyer le document',
        'upload.pick': 'Choisir un fichier .docx…',
        'upload.pickTitle': 'Choisir le document .docx à envoyer',
        'upload.pickFilter': 'Document Word (.docx)',
        'upload.notDocxReason': "ce fichier n'est pas un document .docx",
        'upload.exportFailed': ('Export automatique impossible ({message}). Enregistrez le document en .docx, '
                                'puis choisissez-le ci-dessous.'),
        'upload.busy': 'Envoi du document…',
        'upload.doneWithSize': 'Document envoyé ({size} Ko).',

        'pause.suspend': 'Suspendre la mesure',
        'pause.suspendTip': 'Suspendre la mesure — plus rien n’est compté jusqu’à ce que vous la repreniez, même après un redémarrage.',
        'pause.resumeTip': 'Reprendre la mesure — les fenêtres de mesure repartent aussitôt.',
        'pause.resume': 'Reprendre la mesure',
        'pause.paused': ('Mesure suspendue. Elle le reste jusqu’à ce que vous la repreniez, '
                         'même après un redémarrage.'),
        'pause.resumed': 'Mesure reprise.',

        # « Signaler un problème »: the engine's help form, opened in the browser (docs/moteur.md).
        'report.problem': 'Signaler un problème',
        # The browser agent's report.problemTip names the browser and Word: this one names LibreOffice.
        'report.problemTipWriter': ('Signaler un problème — ouvre le formulaire d’aide de votre espace Certimens dans votre '
                                    'navigateur, prérempli avec l’état de l’agent : sa version, celle de LibreOffice, la '
                                    'synchronisation. Aucun texte, aucun document. Vous relisez tout avant d’envoyer.'),

        'infobar.unlinked': "Ce document n'est pas encore associé à votre espace Certimens.",
        'infobar.resumed': 'Ce fichier reprend votre document Certimens « {name} ».',
        'infobar.link': 'Associer…',
    },
    'en': {
        'window.login': 'Certimens — Log in',
        'pair.intro': 'Connect your agent to your Certimens space. No password is ever asked for here.',
        'pair.submit': 'Log in',
        'pair.asking': 'Connecting…',
        'pair.showCode': 'Type this code into your Certimens space.',
        'pair.codeLabel': 'Code to type into your Certimens space',
        'pair.waitingAt': 'Open {url} and type this code. This window closes on its own once it is approved.',
        'pair.expired': 'This code expired. Log in again to get a new one.',
        'pair.denied': 'This request was refused from your Certimens space. Log in again if it really was you.',
        'pair.clientWriter': 'LibreOffice extension',
        'login.advanced': 'Advanced settings',
        'login.engineUrl': 'Engine address',
        'login.engineUrlHelp': 'Only change this if your institution hosts its own engine.',
        'account.connectedAs': 'Logged in: {name}',
        'account.logout': 'Log out',
        'account.logoutTip': 'Log out — the access token is revoked on the engine; measurement stops until you log in again.',
        'account.loggedOutLocal': 'Logged out on this machine. The token could not be revoked and is still valid. Revoke it from your Certimens space.',
        'account.loggedOutUnwritten': ('The LibreOffice profile could not be changed: this session may come back at the next start. '
                                       'Free some space or restore the folder’s permissions, then log out again.'),
        'account.loggingOut': 'Logging out…',
        'account.logoutPending': ('Measurements not sent yet: {count}. They will be lost. '
                                  'Sign out anyway?'),
        'account.tokenExpires': ('Your Certimens sign-in expires in {days} days: sign in again so measuring is '
                                 'not interrupted.'),
        'account.tokenExpiresSoon': ('Your Certimens sign-in expires today or tomorrow: sign in again so measuring '
                                     'is not interrupted.'),
        'account.exempt': 'Your account is exempt from measurement: nothing is sent to Certimens.',

        'sync.waitingSince': 'Measurements waiting: {count}, since {since}',
        'sync.sendNow': 'Send now',
        'sync.sendNowTipWriter': ('Send now — tries to send the waiting measurements straight away, without '
                                  'waiting for the next automatic attempt.'),
        'sync.retryAt': 'Certimens asked to wait: next attempt at {time}.',
        'sync.documentsRefused': ('Documents the engine refuses to create: {count} ({message}). '
                                  'Their measurements are kept here; those of the other documents are sent.'),

        'update.installed': 'Certimens has been updated to version {version}.',
        'update.notes': "See what's new",
        'common.close': 'Close',
        'common.loading': 'Loading…',

        'error.credentials': 'Access refused or revoked — log in again.',
        'error.engineUnreachable': 'Engine unreachable ({message}).',
        'error.networkError': 'network error',
        'error.engineUrlInsecure': 'Engine address refused: over http your token would travel in the clear. Use https, or a local network address.',
        'error.unknown': 'unknown error',
        'error.unexpected': 'Error: {message}',
        'error.stateUnwritten': ('the LibreOffice profile could not be changed: the sign-in was not saved. '
                                 'Free some space or restore the folder’s permissions, then log in again'),
        'error.noFile': 'create its Certimens document first',
        'error.tooLarge': 'document too large (18 MB maximum)',
        'error.notEnrolled': 'you are not enrolled in this assignment',
        'error.deadlinePassed': 'this assignment’s deadline has passed — ask your teacher to push it',
        'error.examTimeOver': 'this exam’s time has run out: the copy can no longer change',
        'error.examLocked': 'your copy is locked: your teacher has to unlock it',
        'error.examPaused': 'the exam is paused',
        'error.examNotStarted': 'the exam has not started yet',
        'error.documentClosed': 'this document is closed: it takes no more uploads or measurements',
        'error.nameTaken': 'one of your Certimens documents already has this name — choose another',

        'doc.unlinked': 'This document has no Certimens document yet.',
        'doc.name': 'Document name',
        'doc.create': 'Create the document',
        'doc.creating': 'Creating the document…',
        'doc.linked': 'Linked to a Certimens document: measurements are sent to it.',
        'doc.openInCertimens': 'Open in Certimens',
        'statement.title': 'Instructions',
        'statement.view': 'View the instructions',
        'statement.loading': 'Loading the instructions…',
        'statement.deadline': 'Due {date}',
        'statement.exam': '{minutes}-minute exam',
        'statement.waiting': 'The exam has not started yet.',
        'statement.unavailable': 'These instructions are not available: the assignment has not started yet, or no longer exists.',
        'statement.refused': 'The instructions cannot be read from here: open the assignment in your Certimens space.',
        'statement.empty': 'This assignment has no written instructions.',
        'statement.failed': 'Instructions not loaded: {message}',
        'statement.attachments': 'Handouts',
        'statement.attachment': '{name} ({size})',
        'statement.attachmentFailed': 'Handout not opened: {message}',
        'statement.tooLarge': 'handout too large',
        'statement.attachmentType': '“{name}” does not open from here: this type of handout is available in your Certimens space.',
        'statement.openSelected': 'Open the handout',
        'statement.dateFormat': '%d %b %Y, %H:%M',
        'size.b': '{n} B',
        'size.kib': '{n} KiB',
        'size.mib': '{n} MiB',
        'doc.submittedTo': 'Submitted to: {title}',
        'doc.notSubmitted': 'Not submitted to an assignment yet.',
        'doc.alreadyUploaded': 'A document has already been sent: sending another replaces it.',
        'doc.deadlinePassed': 'Deadline passed: the copy handed in no longer changes. Measurement goes on — and everything reopens if the teacher pushes the deadline.',
        'doc.gone': 'The linked Certimens document no longer exists: create it again.',
        'doc.lastReceived': 'Last measurement received by Certimens: {date}',
        'doc.closed': 'Document closed: measurement has stopped, and nothing more is sent to it. This is final.',
        'doc.archived': 'This document is archived in your Certimens space.',
        'doc.submit': 'Submit to this assignment',
        'doc.changeAssignment': 'Change assignment',

        'assignment.fallbackTitle': 'Assignment',
        'assignment.choose': '— Choose an assignment —',
        'assignment.none': '— No assignment yet —',
        'assignment.dateFormat': '%d %b',
        'assignment.due': '{title} (due {date})',
        'assignment.overdue': '{title} — deadline passed on {date}, cannot submit',
        'assignment.closed': '{title} — closed, cannot submit',
        'assignment.exam': '{title} — {minutes}-minute exam, to sit in the Certimens editor (due {date})',
        'assignment.examNoDate': '{title} — {minutes}-minute exam, to sit in the Certimens editor',
        'assignment.examHere': '{title} — {minutes}-minute exam, can be written here (due {date})',
        'assignment.examHereNoDate': '{title} — {minutes}-minute exam, can be written here',
        'exam.here': 'This exam can be written here. Leaving the document and pasting are measured, and shown to your teacher.',
        'exam.elsewhere': 'This exam must be written in the Certimens editor. Writing here will be flagged to your teacher.',
        'exam.elsewhereTools': 'This exam must be written with: {tools}. Writing here will be flagged to your teacher.',
        'tool.webapp': 'Certimens editor',
        'tool.browser': 'Browser extension',
        'tool.word': 'Word add-in',
        'tool.libreoffice': 'LibreOffice Writer extension',
        'tool.vscode': 'VS Code extension',
        'tool.jetbrains': 'JetBrains plugin',
        'assignment.required': 'Choose an assignment.',

        'submit.refused': 'Submission refused: {message}.',
        'submit.busy': 'Submitting…',
        'submit.done': 'Document submitted.',
        'create.existed': 'This document was already registered.',
        'create.created': 'Document created.',

        'upload.send': 'Send the document',
        'upload.pick': 'Choose a .docx file…',
        'upload.pickTitle': 'Choose the .docx document to send',
        'upload.pickFilter': 'Word document (.docx)',
        'upload.notDocxReason': 'this file is not a .docx document',
        'upload.exportFailed': ('Automatic export failed ({message}). Save the document as .docx, '
                                'then choose it below.'),
        'upload.busy': 'Sending the document…',
        'upload.doneWithSize': 'Document sent ({size} KB).',

        'pause.suspend': 'Pause measurement',
        'pause.suspendTip': 'Pause measurement — nothing is counted until you resume it, even after a restart.',
        'pause.resumeTip': 'Resume measurement — measurement windows start again straight away.',
        'pause.resume': 'Resume measurement',
        'pause.paused': ('Measurement paused. It stays paused until you resume it, '
                         'even after a restart.'),
        'pause.resumed': 'Measurement resumed.',

        'report.problem': 'Report a problem',
        'report.problemTipWriter': ('Report a problem — opens the help form of your Certimens space in your browser, '
                                    'prefilled with the agent’s state: its version, LibreOffice’s, the synchronisation. '
                                    'No text, no document. You review it all before sending.'),

        'infobar.unlinked': 'This document is not linked to your Certimens space yet.',
        'infobar.resumed': 'This file carries on your Certimens document “{name}”.',
        'infobar.link': 'Link…',
    },
}

_language = DEFAULT_LANGUAGE


def normalize_language(tag):
    return 'en' if str(tag or '').lower().startswith('en') else DEFAULT_LANGUAGE


def set_language(account, host=None):
    """account: the Certimens account's language, empty until the student logs in.
    host: LibreOffice's own interface language."""
    global _language
    _language = normalize_language(account or host or DEFAULT_LANGUAGE)
    return _language


def language():
    return _language


def office_language(ctx):
    """LibreOffice's interface language (its ooLocale setting), or '' when it cannot be read — in
    which case the default applies, as everywhere else. Imported lazily so this module stays
    testable without LibreOffice, like the rest of the agent."""
    try:
        from com.sun.star.beans import PropertyValue
        nodepath = PropertyValue()
        nodepath.Name = 'nodepath'
        nodepath.Value = '/org.openoffice.Setup/L10N'
        provider = ctx.ServiceManager.createInstanceWithContext(
            'com.sun.star.configuration.ConfigurationProvider', ctx)
        node = provider.createInstanceWithArguments(
            'com.sun.star.configuration.ConfigurationAccess', (nodepath,))
        return node.getByName('ooLocale') or ''
    except Exception:
        return ''


def t(key, **values):
    """t('doc.submittedTo', title=…) — placeholders are {name}. An unknown key returns itself
    rather than an empty string: a missing translation must be visible, not silent."""
    text = MESSAGES[_language].get(key) or MESSAGES[DEFAULT_LANGUAGE].get(key) or key
    return text.format(**values) if values else text
