// ESLint for the Word add-in.
//
// Classic scripts, loaded in the order i18n.js, ui.js, report.js, agent.js, sensor.js,
// taskpane.js; each uses what the previous ones declare. src/i18n.js, src/ui.js and
// src/report.js are symbolic links into the browser extension, which lints them: they are
// ignored here.
//
// This agent is self-contained: it declares its own tooling and carries its own rules. The two
// other JavaScript agents hold the same rule set — a change decided for all three is applied in
// the three configurations.
import js from '@eslint/js';
import globals from 'globals';

// Declared by the linked i18n.js.
const i18nGlobals = {
    t: 'readonly',
    setLanguage: 'readonly',
    currentLanguage: 'readonly',
    normalizeLanguage: 'readonly',
    dateLocale: 'readonly',
    applyTranslations: 'readonly',
};

// Declared by the linked ui.js. What the extension's pages alone have — anything reaching for
// `chrome.*` — lives in its pages.js, which the pane does not load.
const uiGlobals = {
    $: 'readonly',
    renderIconActions: 'readonly',
    showIcon: 'readonly',
    showAccount: 'readonly',
    showMessage: 'readonly',
    showUpdateNotice: 'readonly',
    clearMessage: 'readonly',
    errorText: 'readonly',
    fillEngineUrl: 'readonly',
    engineUrlValue: 'readonly',
    deadlinePassed: 'readonly',
    formatDeadline: 'readonly',
    renderAssignments: 'readonly',
    assignmentOpen: 'readonly',
    assignmentLabel: 'readonly',
    updateSubmitButton: 'readonly',
    setText: 'readonly',
    instantOf: 'readonly',
    formatHour: 'readonly',
    formatSince: 'readonly',
    tokenWarning: 'readonly',
    showAccountNotices: 'readonly',
    syncLines: 'readonly',
    showSync: 'readonly',
    lastReceivedAt: 'readonly',
    showReceived: 'readonly',
    confirmLogout: 'readonly',
    keepFocus: 'readonly',
    markInvalid: 'readonly',
    flagEngineUrl: 'readonly',
    showStatementFor: 'readonly',
    wireStatement: 'readonly',
    attachmentRefusal: 'readonly',
    setAgentKind: 'readonly',
};

// Declared by the linked report.js: the problem report's block, shared with the extension's
// service worker.
// Declared by the linked rules.js: what the pane and the extension's worker read of the engine's
// answers.
const rulesGlobals = {
    TOKEN_EXPIRY_WARN_DAYS: 'readonly',
    RETRY_AFTER_MAX_MS: 'readonly',
    DAY_MS: 'readonly',
    STORED_FRAME: 'readonly',
    instantMs: 'readonly',
    retryAfterMs: 'readonly',
    stillWaiting: 'readonly',
    tokenExpiry: 'readonly',
    tokenDaysLeft: 'readonly',
    verificationUri: 'readonly',
    STATEMENT_ID: 'readonly',
    STATEMENT_MAX_BYTES: 'readonly',
    statementText: 'readonly',
    statementOf: 'readonly',
};

const reportGlobals = {
    REPORT_FRAGMENT: 'readonly',
    REPORT_KEYS: 'readonly',
    reportUrl: 'readonly',
    reportBlock: 'readonly',
    reportEngine: 'readonly',
    reportFlag: 'readonly',
    reportStatus: 'readonly',
    reportCounters: 'readonly',
    reportTime: 'readonly',
};

const officeGlobals = { Office: 'readonly', Word: 'readonly' };

// Declared by agent.js and sensor.js, used by the task pane.
const agentGlobals = {
    DEFAULT_ENGINE_URL: 'readonly', RELEASE_NOTES_URL: 'readonly',
    updatedVersion: 'readonly',
    getConfig: 'readonly', getState: 'readonly', onStatusChange: 'readonly', documentId: 'readonly',
    documentName: 'readonly', isWordOnline: 'readonly', trimUrl: 'readonly', noteTitle: 'readonly',
    engineUrlAllowed: 'readonly',
    startPairing: 'readonly', pollPairing: 'readonly', adoptToken: 'readonly', revokeToken: 'readonly',
    logout: 'readonly', createFileFor: 'readonly', docInfo: 'readonly',
    isPaused: 'readonly', setPaused: 'readonly', measuring: 'readonly', documentSource: 'readonly',
    listAssignments: 'readonly', readStatement: 'readonly', uploadDocx: 'readonly', submitDocument: 'readonly', enqueue: 'readonly',
    startAgent: 'readonly', startSensor: 'readonly', flush: 'readonly',
    startResume: 'readonly', stampEngineDocument: 'readonly',
    movedDocumentPending: 'readonly', movedDocumentQuestion: 'readonly', settleRelocation: 'readonly',
    onDocumentIdChange: 'readonly', followDocument: 'readonly',
    noteLaunch: 'readonly', countEvent: 'readonly', watchErrors: 'readonly', watchOtherPanes: 'readonly', isClosed: 'readonly', scheduleRead: 'readonly',
    reportLink: 'readonly',
    accountEpoch: 'readonly', onAccountChange: 'readonly',
    learnTokenExpiry: 'readonly', accountNotices: 'readonly', syncView: 'readonly', sendNow: 'readonly',
};

export default [
    // Symbolic links into the browser extension, where they are linted.
    { ignores: ['dist/', 'src/ui.js', 'src/i18n.js', 'src/report.js', 'src/rules.js', 'check-install-scripts.mjs'] },
    js.configs.recommended,
    {
        // What the recommended set leaves out and this code base already follows: the point is
        // that it keeps following it. No formatting rule — nothing reindents the agents.
        rules: {
            eqeqeq: ['error', 'smart'],
            'no-var': 'error',
            'prefer-const': 'error',
            'no-throw-literal': 'error',
            'no-else-return': 'error',
            'no-lonely-if': 'error',
            'object-shorthand': ['error', 'properties'],
        },
    },
    {
        // Everything the add-in serves. The tooling around it is Node, further down.
        files: ['src/**/*.js'],
        languageOptions: {
            sourceType: 'script',
            globals: { ...globals.browser, ...officeGlobals, ...uiGlobals, ...rulesGlobals, ...reportGlobals, ...agentGlobals, ...i18nGlobals },
        },
        rules: {
            'no-unused-vars': ['error', { caughtErrors: 'none' }],
            // the globals above are declared by these same files
            'no-redeclare': ['error', { builtinGlobals: false }],
        },
    },
    {
        // These two declare what the task pane uses.
        files: ['src/agent.js', 'src/sensor.js'],
        rules: { 'no-unused-vars': ['error', { vars: 'local', caughtErrors: 'none' }] },
    },
    {
        // The build, the local HTTPS server (make serve) and the tests are Node, not the pane.
        files: ['build.mjs', 'serve.mjs', 'tests/**/*.mjs'],
        languageOptions: { globals: globals.node },
    },
];
