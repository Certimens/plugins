// Certimens — VS Code extension, interface languages (the counterpart of browser/i18n.js).
//
// Two languages and one rule, the engine's own: a tag
// starting with "en" gives English, everything else French. French is the default because the
// product is sold to French higher education — an unknown locale lands there rather than in a
// language the student's school does not use.
//
// Where the language comes from, in order: the Certimens account (the student sets it once in
// their space and it arrives with the login), then the editor's own display language, then
// French. The keys match browser/i18n.js wherever the string is the same one.
//
// What is declared in package.json — the extension's name, its commands, its settings — is
// translated by the editor instead, from package.nls.json (French, the fallback) and
// package.nls.en.json: those strings are read before any code of ours runs.

const DEFAULT_LANGUAGE = 'fr';

const MESSAGES = {
    fr: {
        'pair.intro': 'Connectez votre agent à votre espace Certimens. Aucun mot de passe ne vous sera demandé ici.',
        'pair.submit': 'Se connecter',
        'pair.open': 'Ouvrir mon espace Certimens',
        'pair.waiting': "En attente de votre confirmation. Revenez ici une fois le code validé.",
        'pair.cancel': 'Annuler',
        'pair.expired': "Ce code a expiré. Reconnectez-vous pour en obtenir un nouveau.",
        'pair.denied': "Cette demande a été refusée depuis votre espace Certimens. Reconnectez-vous si c'était bien vous.",
        'notify.pairCode': 'Certimens : saisissez le code {code} dans votre espace pour autoriser cette extension.',
        'notify.pairConnected': 'Certimens : connecté en tant que {email}.',
        'pair.clientVscode': 'Extension VS Code',
        'login.advanced': 'Paramètres avancés',
        'login.engineUrl': 'Adresse du moteur',
        'login.engineUrlHelp': "À ne changer que si votre établissement héberge son propre moteur.",
        'account.connected': 'Connecté :',
        'account.logout': 'Se déconnecter',
        'account.logoutTip': 'Se déconnecter — le jeton d’accès est révoqué sur le moteur ; la mesure s’arrête jusqu’à la prochaine connexion.',
        // The same nine sentences in the five agents (browser/i18n.js holds the reference).
        'account.tokenExpires': "Votre connexion à Certimens expire dans {days} jours : reconnectez-vous pour que la mesure ne s'interrompe pas.",
        'account.tokenExpiresSoon': "Votre connexion à Certimens expire aujourd'hui ou demain : reconnectez-vous pour que la mesure ne s'interrompe pas.",
        'account.exempt': "Votre compte est dispensé de mesure : rien n'est envoyé à Certimens.",
        'account.logoutPending': "Mesures pas encore envoyées : {count}. Elles seront perdues. Se déconnecter quand même ?",
        'sync.waitingSince': 'Mesures en attente : {count}, depuis {since}',
        'sync.sendNow': 'Envoyer maintenant',
        'sync.retryAt': "Certimens demande d'attendre : nouvel essai à {time}.",
        'doc.lastReceived': 'Dernière mesure reçue par Certimens : {date}',
        'doc.closed': 'Document clôturé : la mesure s’est arrêtée, et rien de plus n’y est envoyé. C’est définitif.',
        'doc.archived': 'Ce document est archivé dans votre espace Certimens.',
        // The shared sentences are plurals; a single window waiting has its own, here.
        'logout.done': 'Certimens : déconnecté, le jeton a été révoqué.',
        'logout.none': "Certimens : aucun compte n'est connecté sur ce poste.",
        'logout.doneLocal': 'Certimens : déconnecté sur ce poste. Le moteur n’a pas confirmé la révocation du jeton, qui peut rester valable. À révoquer depuis votre espace Certimens.',
        'notify.replacedAlive': 'Certimens : le moteur n’a pas confirmé la révocation du jeton de la connexion précédente, qui peut rester valable. À révoquer depuis votre espace Certimens.',

        // Said once, after an update the Marketplace installed without saying so.
        'update.installed': 'Certimens a été mis à jour en version {version}.',
        'update.notes': 'Voir les nouveautés',

        'error.credentials': 'Accès refusé ou révoqué — reconnectez-vous.',
        'error.prefix': 'Certimens : {message}',
        'error.noEditor': 'ouvrez le fichier à rendre',
        'error.notMeasured': "ce fichier n'est pas mesuré (hors projet, ou exclu)",
        'error.notebookSubmit': "un notebook est mesuré, mais ne se rend pas encore depuis l'éditeur — déposez-le depuis votre espace Certimens",
        'error.noToken': 'aucun jeton : connectez-vous à Certimens',
        'error.engineUrlInsecure': "Adresse du moteur refusée : en http, votre jeton voyagerait en clair. Utilisez https, ou une adresse de réseau local.",
        // Shared word for word with browser/i18n.js: the same refusal must read the same from
        // one agent to the next (tests/i18n.test.mjs holds the two dictionaries to it).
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
        'error.accountChanged': 'le compte connecté a changé entre-temps — recommencez',
        'error.networkError': 'erreur réseau',
        'error.engineUnreachable': 'Moteur injoignable ({message}).',

        // bar.* is the status bar and notify.* the toasts: both say what the popup and the
        // task pane say, but with the editor's icons and the product's name in front, so they
        // are their own strings rather than a reuse of the shared ones.
        'bar.paused': '$(debug-pause) Certimens : mesure suspendue',
        'bar.pausedTip': 'La mesure est suspendue. Ouvrez le panneau Certimens pour la reprendre.',
        'bar.offline': '$(certimens-nib) Certimens : hors ligne',
        'bar.offlineTip': 'Connectez-vous pour mesurer votre rédaction.',
        'bar.queued': '$(sync) Certimens : {count} en attente',
        'bar.exempt': '$(certimens-nib) Certimens : dispensé de mesure',
        // The file in front is not measured, and why — one text and one tooltip per reason.
        'bar.closed': '$(lock) Certimens : document clôturé',
        'bar.excluded': '$(circle-slash) Certimens : fichier exclu',
        'bar.excludedTip': 'Ce fichier est exclu de la mesure par le réglage certimens.exclude. Commande « Certimens : exclure ce fichier de la mesure, ou le mesurer de nouveau » pour y revenir.',
        'bar.outside': '$(circle-slash) Certimens : hors projet',
        'bar.outsideTip': "Ce fichier n'est dans aucun dossier ouvert : il n'est pas mesuré. Ouvrez le dossier de votre projet pour qu'il le soit.",
        'bar.untitled': '$(circle-slash) Certimens : fichier non enregistré',
        'bar.untitledTip': "Ce fichier n'a pas encore de nom : il n'est pas mesuré. Enregistrez-le dans votre projet pour qu'il le soit.",
        'bar.notFile': '$(circle-slash) Certimens : non mesuré',
        'bar.notFileTip': "Ce qui est affiché n'est pas un fichier de votre projet (comparaison, sortie, fichier virtuel) : ce n'est pas mesuré.",
        'bar.notebookSource': '$(circle-slash) Certimens : texte brut non mesuré',
        'bar.notebookSourceTip': "Ce fichier est aussi ouvert comme notebook : c'est le notebook qui est mesuré, pas son texte brut.",
        'bar.measuring': '$(certimens-nib) Certimens : {count} fichier',
        'bar.measuringPlural': '$(certimens-nib) Certimens : {count} fichiers',
        'bar.measuringTip': 'Mesure active. Cliquez pour ouvrir le panneau Certimens.',

        'panel.notConnected': 'Non connecté.',
        'panel.authRefused': 'Accès refusé — reconnectez-vous.',
        'panel.queued': '{count} mesure en attente d’envoi.',
        'panel.queuedPlural': '{count} mesures en attente d’envoi.',
        'panel.synced': 'Mesures synchronisées.',
        'panel.pausedQueued': '{count} mesure d’avant la pause encore à envoyer.',
        'panel.pausedQueuedPlural': '{count} mesures d’avant la pause encore à envoyer.',
        'panel.openFile': 'Fichier ouvert',
        'panel.linked': 'Document Certimens associé : les mesures y sont envoyées.',
        'panel.unlinked': 'Aucun document Certimens : il sera créé dès que vous écrirez.',
        'panel.submit': 'Rendre ce fichier…',
        'panel.noFile': 'Ouvrez un fichier de votre projet : chaque fichier est mesuré séparément.',
        'panel.measured': 'Mesuré dans cette session',
        'panel.measuredNone': 'Aucun pour l’instant.',
        'panel.pausedAlert': 'Mesure suspendue : rien n’est mesuré tant que vous ne la reprenez pas.',
        // Opens the engine's help form, prefilled (docs/moteur.md, « Signaler un problème »).
        'panel.report': 'Signaler un problème',

        'pause.suspend': 'Suspendre la mesure',
        'pause.suspendTip': 'Suspendre la mesure — plus rien n’est compté jusqu’à ce que vous la repreniez, même après un redémarrage.',
        'pause.resumeTip': 'Reprendre la mesure — les fenêtres de mesure repartent aussitôt.',
        'pause.resume': 'Reprendre la mesure',
        'notify.paused': 'Certimens : mesure suspendue. Rien n’est mesuré tant que vous ne la reprenez pas.',
        'notify.resumed': 'Certimens : mesure reprise.',
        'notify.excluded': "Certimens : {name} n'est plus mesuré.",
        'notify.included': 'Certimens : {name} est de nouveau mesuré.',
        'notify.excludedByPattern': "Certimens : {name} est exclu par le motif « {pattern} » du réglage certimens.exclude, et non par une entrée à son nom. Modifiez ce réglage pour le mesurer.",
        'notify.excludeUntrusted': "Certimens : cet espace de travail n'est pas approuvé, son réglage certimens.exclude est ignoré. Approuvez-le, ou modifiez vos réglages utilisateur.",
        'notify.excludeNoFile': "Certimens : aucun fichier de votre projet n'est affiché — rien à exclure.",
        // The button of an error notification: the same form as the panel's link.
        'notify.report': 'Signaler un problème',

        'submit.assignmentTitle': 'Certimens — rattacher à un devoir',
        // The same lines as the picker in the other agents: the editor puts the title
        // inside the label rather than beside it, so the whole label comes from the dictionary.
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
        'submit.sent': 'Certimens : {name} envoyé.',
        'submit.sentNoAssignment': 'Certimens : {name} envoyé, sans devoir.',
        'notify.submitted': 'Certimens : {name} rendu pour « {assignment} ».',

        // The statement of the assignment a file answers, shown in a read-only document. The
        // same sentences as the other agents'.
        'panel.statement': 'Voir l’énoncé',
        'statement.title': 'Énoncé',
        'statement.deadline': 'À rendre avant le {date}',
        'statement.exam': 'Épreuve de {minutes} min',
        'statement.waiting': 'L’épreuve n’a pas encore commencé.',
        'statement.unavailable': 'Cet énoncé n’est pas disponible : le devoir n’a pas encore commencé, ou n’existe plus.',
        'statement.refused': 'L’énoncé ne peut pas être lu d’ici : ouvrez le devoir dans votre espace Certimens.',
        'statement.empty': 'Ce devoir n’a pas d’énoncé rédigé.',
        'statement.attachments': 'Pièces jointes',
        'statement.attachment': '{name} ({size})',
        'statement.tooLarge': 'pièce jointe trop volumineuse',
        'statement.none': 'Ce document ne répond à aucun devoir.',
        'statement.attachmentType': '« {name} » ne s’ouvre pas d’ici : ce type de pièce jointe est disponible dans votre espace Certimens.',
        'statement.openAttachment': 'Ouvrir une pièce jointe…',
        'statement.pickAttachment': 'Certimens — pièces jointes de « {title} »',
        'notify.statementAttachments': 'Certimens : cet énoncé a des pièces jointes ({count}).',
        'size.b': '{n} o',
        'size.kib': '{n} Kio',
        'size.mib': '{n} Mio',
    },
    en: {
        'pair.intro': 'Connect your agent to your Certimens space. No password is ever asked for here.',
        'pair.submit': 'Log in',
        'pair.open': 'Open my Certimens space',
        'pair.waiting': 'Waiting for your confirmation. Come back here once the code is approved.',
        'pair.cancel': 'Cancel',
        'pair.expired': 'This code expired. Log in again to get a new one.',
        'pair.denied': 'This request was refused from your Certimens space. Log in again if it really was you.',
        'notify.pairCode': 'Certimens: type the code {code} into your space to authorize this extension.',
        'notify.pairConnected': 'Certimens: signed in as {email}.',
        'pair.clientVscode': 'VS Code extension',
        'login.advanced': 'Advanced settings',
        'login.engineUrl': 'Engine address',
        'login.engineUrlHelp': 'Only change this if your institution hosts its own engine.',
        'account.connected': 'Logged in:',
        'account.logout': 'Log out',
        'account.logoutTip': 'Log out — the access token is revoked on the engine; measurement stops until you log in again.',
        'account.tokenExpires': 'Your Certimens sign-in expires in {days} days: sign in again so measuring is not interrupted.',
        'account.tokenExpiresSoon': 'Your Certimens sign-in expires today or tomorrow: sign in again so measuring is not interrupted.',
        'account.exempt': 'Your account is exempt from measurement: nothing is sent to Certimens.',
        'account.logoutPending': 'Measurements not sent yet: {count}. They will be lost. Sign out anyway?',
        'sync.waitingSince': 'Measurements waiting: {count}, since {since}',
        'sync.sendNow': 'Send now',
        'sync.retryAt': 'Certimens asked to wait: next attempt at {time}.',
        'doc.lastReceived': 'Last measurement received by Certimens: {date}',
        'doc.closed': 'Document closed: measurement has stopped, and nothing more is sent to it. This is final.',
        'doc.archived': 'This document is archived in your Certimens space.',
        'logout.done': 'Certimens: logged out, the token has been revoked.',
        'logout.none': 'Certimens: no account is signed in on this machine.',
        'logout.doneLocal': 'Certimens: logged out on this machine. The engine did not confirm that the token was revoked: it may still be valid. Revoke it from your Certimens space.',
        'notify.replacedAlive': 'Certimens: the engine did not confirm that the token of the previous sign-in was revoked: it may still be valid. Revoke it from your Certimens space.',

        'update.installed': 'Certimens has been updated to version {version}.',
        'update.notes': "See what's new",

        'error.credentials': 'Access refused or revoked — log in again.',
        'error.prefix': 'Certimens: {message}',
        'error.noEditor': 'open the file you want to submit',
        'error.notMeasured': 'this file is not measured (outside the project, or excluded)',
        'error.notebookSubmit': 'a notebook is measured, but cannot be submitted from the editor yet — hand it in from your Certimens space',
        'error.noToken': 'no token: log in to Certimens',
        'error.engineUrlInsecure': 'Engine address refused: over http your token would travel in the clear. Use https, or a local network address.',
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
        'error.accountChanged': 'the signed-in account changed in the meantime — start again',
        'error.networkError': 'network error',
        'error.engineUnreachable': 'Engine unreachable ({message}).',

        'bar.paused': '$(debug-pause) Certimens: measurement paused',
        'bar.pausedTip': 'Measurement is paused. Open the Certimens panel to resume it.',
        'bar.offline': '$(certimens-nib) Certimens: offline',
        'bar.offlineTip': 'Log in to have your writing measured.',
        'bar.queued': '$(sync) Certimens: {count} waiting',
        'bar.exempt': '$(certimens-nib) Certimens: exempt from measurement',
        'bar.closed': '$(lock) Certimens: document closed',
        'bar.excluded': '$(circle-slash) Certimens: file excluded',
        'bar.excludedTip': 'This file is excluded from measuring by the certimens.exclude setting. Run “Certimens: exclude this file from measuring, or measure it again” to bring it back.',
        'bar.outside': '$(circle-slash) Certimens: outside the project',
        'bar.outsideTip': 'This file is in no open folder: it is not measured. Open your project folder to have it measured.',
        'bar.untitled': '$(circle-slash) Certimens: unsaved file',
        'bar.untitledTip': 'This file has no name yet: it is not measured. Save it in your project to have it measured.',
        'bar.notFile': '$(circle-slash) Certimens: not measured',
        'bar.notFileTip': 'What is shown is not a file of your project (a comparison, an output, a virtual file): it is not measured.',
        'bar.notebookSource': '$(circle-slash) Certimens: raw text not measured',
        'bar.notebookSourceTip': 'This file is also open as a notebook: the notebook is what is measured, not its raw text.',
        'bar.measuring': '$(certimens-nib) Certimens: {count} file',
        'bar.measuringPlural': '$(certimens-nib) Certimens: {count} files',
        'bar.measuringTip': 'Measuring. Click to open the Certimens panel.',

        'panel.notConnected': 'Not logged in.',
        'panel.authRefused': 'Access refused — log in again.',
        'panel.queued': '{count} measurement waiting to be sent.',
        'panel.queuedPlural': '{count} measurements waiting to be sent.',
        'panel.synced': 'Measurements synchronised.',
        'panel.pausedQueued': '{count} measurement from before the pause still to send.',
        'panel.pausedQueuedPlural': '{count} measurements from before the pause still to send.',
        'panel.openFile': 'Open file',
        'panel.linked': 'Linked to a Certimens document: measurements are sent to it.',
        'panel.unlinked': 'No Certimens document: one is created as soon as you write.',
        'panel.submit': 'Submit this file…',
        'panel.noFile': 'Open a file of your project: each file is measured separately.',
        'panel.measured': 'Measured in this session',
        'panel.measuredNone': 'None so far.',
        'panel.pausedAlert': 'Measurement paused: nothing is measured until you resume it.',
        'panel.report': 'Report a problem',

        'pause.suspend': 'Pause measurement',
        'pause.suspendTip': 'Pause measurement — nothing is counted until you resume it, even after a restart.',
        'pause.resumeTip': 'Resume measurement — measurement windows start again straight away.',
        'pause.resume': 'Resume measurement',
        'notify.paused': 'Certimens: measurement paused. Nothing is measured until you resume it.',
        'notify.resumed': 'Certimens: measurement resumed.',
        'notify.excluded': 'Certimens: {name} is no longer measured.',
        'notify.included': 'Certimens: {name} is measured again.',
        'notify.excludedByPattern': 'Certimens: {name} is excluded by the pattern “{pattern}” of the certimens.exclude setting, not by an entry of its own. Edit that setting to measure it.',
        'notify.excludeUntrusted': 'Certimens: this workspace is not trusted, so its certimens.exclude setting is ignored. Trust it, or edit your user settings.',
        'notify.excludeNoFile': 'Certimens: no file of your project is shown — nothing to exclude.',
        'notify.report': 'Report a problem',

        'submit.assignmentTitle': 'Certimens — attach to an assignment',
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
        'submit.sent': 'Certimens: {name} sent.',
        'submit.sentNoAssignment': 'Certimens: {name} sent, with no assignment.',
        'notify.submitted': 'Certimens: {name} submitted for “{assignment}”.',

        'panel.statement': 'View the instructions',
        'statement.title': 'Instructions',
        'statement.deadline': 'Due {date}',
        'statement.exam': '{minutes}-minute exam',
        'statement.waiting': 'The exam has not started yet.',
        'statement.unavailable': 'These instructions are not available: the assignment has not started yet, or no longer exists.',
        'statement.refused': 'The instructions cannot be read from here: open the assignment in your Certimens space.',
        'statement.empty': 'This assignment has no written instructions.',
        'statement.attachments': 'Handouts',
        'statement.attachment': '{name} ({size})',
        'statement.tooLarge': 'handout too large',
        'statement.none': 'This document answers no assignment.',
        'statement.attachmentType': '“{name}” does not open from here: this type of handout is available in your Certimens space.',
        'statement.openAttachment': 'Open a handout…',
        'statement.pickAttachment': 'Certimens — handouts of “{title}”',
        'notify.statementAttachments': 'Certimens: these instructions come with handouts ({count}).',
        'size.b': '{n} B',
        'size.kib': '{n} KiB',
        'size.mib': '{n} MiB',
    },
};

let language = DEFAULT_LANGUAGE;

function normalizeLanguage(tag) {
    return String(tag || '').toLowerCase().startsWith('en') ? 'en' : DEFAULT_LANGUAGE;
}

function setLanguage(account, host) {
    language = normalizeLanguage(account || host || DEFAULT_LANGUAGE);
    return language;
}

function currentLanguage() {
    return language;
}

function dateLocale() {
    return language === 'en' ? 'en-GB' : 'fr-FR';
}

// t('notify.submitted', { name, assignment }) — placeholders are {name}. An unknown key returns
// itself rather than an empty string: a missing translation must be visible, not silent.
function t(key, vars) {
    const text = MESSAGES[language][key] || MESSAGES[DEFAULT_LANGUAGE][key] || key;
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}

// French and English agree on where the plural starts, which is the only reason one helper can
// serve both: a count of 0 or 1 takes the singular key, anything else the "…Plural" one.
function plural(key, count, vars) {
    return t(count > 1 ? `${key}Plural` : key, { count, ...vars });
}

// A sentence on its way to a notification. The editor reads `[label](address)` there as a link,
// `command:` addresses included, and part of what these sentences carry is not ours: an
// assignment's title, a refusal worded by the engine, a file's name. A character of no width
// between the two halves leaves the text as it reads and takes the link out of it.
function plain(text) {
    return String(text).replace(/\]\(/g, ']\u200b(');
}

module.exports = { t, plural, plain, setLanguage, currentLanguage, normalizeLanguage, dateLocale, MESSAGES };
