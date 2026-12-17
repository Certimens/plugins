// ESLint for the browser extension.
//
// Classic scripts, not modules: the pages share globals instead of importing. popup.js and
// options.js use what constants.js, i18n.js, ui.js and pages.js declare, loaded before them in
// that order. The tables below say what each shared file declares, so the others may use it —
// and which scopes each one reaches: constants.js is the worker's as well, ui.js is the Word
// task pane's as well, report.js is the worker's and the pane's, pages.js belongs to these two
// pages alone.
//
// This agent is self-contained: it declares its own tooling and carries its own rules. The
// other JavaScript agents hold the same rule set: a change decided for one is applied in each.
import js from '@eslint/js';
import globals from 'globals';

// Declared by i18n.js, used by every page and by the service worker.
const i18nGlobals = {
    t: 'readonly',
    setLanguage: 'readonly',
    currentLanguage: 'readonly',
    normalizeLanguage: 'readonly',
    dateLocale: 'readonly',
    applyTranslations: 'readonly',
};

// Declared by constants.js, the one file loaded both by the service worker and by the pages.
const constantsGlobals = {
    DEFAULT_ENGINE_URL: 'readonly',
    GOOGLE_EXPORT_ORIGINS: 'readonly',
    RELEASE_NOTES_URL: 'readonly',
    engineUrlAllowed: 'readonly',
    faultOf: 'readonly',
    toBase64: 'readonly',
    TELEMETRY_MAX_FAULTS: 'readonly',
    TELEMETRY_MAX_FRAMES: 'readonly',
    FAULT_TYPE: 'readonly',
    FAULT_FILE: 'readonly',
    FAULT_FUNCTION: 'readonly',
};

// Declared by report.js, the problem report's block: loaded by the service worker and, through a
// symbolic link, by the Word task pane — nothing in there may touch `chrome.*` or the DOM.
// Declared by rules.js: what the worker and the Word task pane read of the engine's answers.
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

// Declared by ui.js, used by popup.js and options.js — and by the Word task pane, which links
// to the same file: nothing in there may touch `chrome.*`.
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
    updateSubmitButton: 'readonly',
    setText: 'readonly',
    instantOf: 'readonly',
    formatHour: 'readonly',
    formatSince: 'readonly',
    tokenWarning: 'readonly',
    showAccountNotices: 'readonly',
    syncLines: 'readonly',
    troubleLines: 'readonly',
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

// Declared by pages.js: what the popup and the options page share and the task pane must not
// have, because it reaches for `chrome.*`.
const pagesGlobals = {
    startLanguage: 'readonly',
    showUpdateIfNew: 'readonly',
    requestEngineAccess: 'readonly',
    openReport: 'readonly',
    showPairing: 'readonly',
    resumePairing: 'readonly',
    askForPairing: 'readonly',
    cancelPairing: 'readonly',
    signOut: 'readonly',
};

export default [
    { ignores: ['dist/'] },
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
        // Everything the extension ships. The tooling around it is Node, further down.
        files: ['src/**/*.js'],
        languageOptions: {
            sourceType: 'script',
            // importScripts: the Chrome service worker loads i18n.js with it (Firefox uses the
            // manifest's background.scripts instead).
            globals: { ...globals.browser, ...globals.webextensions, importScripts: 'readonly' },
        },
        // An agent catches what it cannot recover from and names the error; an unused `err` is
        // the rule there, not an oversight.
        rules: { 'no-unused-vars': ['error', { caughtErrors: 'none' }] },
    },
    {
        // These six declare what the pages and the worker use; they are the only files that may
        // leave a declaration apparently unused.
        files: ['src/ui.js', 'src/i18n.js', 'src/constants.js', 'src/pages.js', 'src/report.js', 'src/rules.js'],
        rules: { 'no-unused-vars': ['error', { vars: 'local', caughtErrors: 'none' }] },
    },
    { files: ['src/ui.js'], languageOptions: { globals: { ...i18nGlobals, ...constantsGlobals } } },
    { files: ['src/pages.js'], languageOptions: { globals: { ...i18nGlobals, ...uiGlobals, ...constantsGlobals } } },
    { files: ['src/report.js'], languageOptions: { globals: { ...constantsGlobals } } },
    { files: ['src/background.js'], languageOptions: { globals: { ...i18nGlobals, ...constantsGlobals, ...reportGlobals, ...rulesGlobals } } },
    {
        files: ['src/popup.js', 'src/options.js'],
        languageOptions: { globals: { ...constantsGlobals, ...uiGlobals, ...pagesGlobals, ...i18nGlobals } },
    },
    {
        // The build, the dependency lint and the tests are Node, not the extension.
        // check-install-scripts.mjs lives here and reaches the two other JavaScript agents
        // through a symbolic link, which is why they ignore it and this one lints it.
        files: ['build.mjs', 'check-install-scripts.mjs', 'tests/**/*.mjs'],
        languageOptions: { globals: globals.node },
    },
];
