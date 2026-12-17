// What the popup offers on a page the extension does not know (src/popup.js).
//
// The manifest names three editors. Everywhere else nothing is declared in advance: the student
// says "this is where I write" from the page itself, and the popup asks for permission for that
// single address. What is tested here is the filter — who the offer is made to, and above all
// who it is not made to.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, load } from './helpers/sandbox.mjs';

const INTERNALS = ['pageToOffer', 'offerToMeasure', 'showUpload', 'showLinked', 'render', 'current'];

// A page element, reduced to what the popup touches of it. One per identifier, so that a test
// can read what the popup displayed or hid.
function fakeElement() {
    const listeners = {};
    return {
        // What the popup wired to it, so that a test can press it.
        listeners,
        hidden: false,
        title: '',
        href: '',
        value: '',
        textContent: '',
        classList: { add() {}, remove() {}, toggle() {} },
        style: {},
        addEventListener(type, fn) {
            listeners[type] = fn;
        },
        removeEventListener() {},
        replaceChildren() {},
        setAttribute() {},
        removeAttribute() {},
        append() {},
        // A link the popup made and pressed itself: a download.
        clicked: 0,
        click() {
            this.clicked++;
        },
    };
}

/**
 * Loads the popup as it ships, with the globals its neighbours (ui.js, i18n.js) and the browser
 * give it. `tab` is the active tab — `url` is only present there because the student opened the
 * popup, and that gesture is what `activeTab` asks for.
 */
// `status` is what the service worker answers to CERTIMENS_STATUS and CERTIMENS_SEND_NOW (not
// connected by default: `render()` then stops right away). `confirms` is what the student answers
// when asked before a sign-out.
function popup({ tab = {}, sites = [], scripting = true, logout = { revoked: true },
    status = { configured: false, status: { state: 'idle' } }, confirms = true, pageText = null, page = 'popup', answers = {} } = {}) {
    const time = clock();
    const elements = new Map();
    const element = (id) => {
        if (!elements.has(id)) elements.set(id, fakeElement());
        return elements.get(id);
    };
    const requested = [];
    // Every message the popup sent the service worker.
    const sent = [];
    // What the popup handed ui.js to draw, call by call: the shared window is tested on its own
    // (ui.test.mjs), and what is read here is what the popup passes it.
    // `focus`: where the popup asked for the focus to go once what held it was hidden.
    const drawn = { sync: [], notices: [], received: [], confirmed: [], focus: [], messages: [], statementFor: [], statement: {}, created: [] };
    const globals = {
        Date: class extends Date {
            static now() {
                return time.now;
            }
        },
        setTimeout: () => 0,
        clearTimeout: () => {},
        setInterval: () => 0,
        clearInterval: () => {},
        document: { addEventListener() {}, getElementById: element, querySelectorAll: () => [], documentElement: {},
            createElement: (tag) => {
                const made = Object.assign(fakeElement(), { tag });
                drawn.created.push(made);
                return made;
            }, createTextNode: (text) => ({ textContent: text }) },
        window: { addEventListener() {}, close() {} },
        // Declared by constants.js, i18n.js, ui.js and pages.js, loaded before the popup in
        // the page — in that order, which is popup.html's.
        DEFAULT_ENGINE_URL: 'https://engine.test',
        GOOGLE_EXPORT_ORIGINS: ['https://docs.google.com/document/*'],
        $: element,
        t: (key) => key,
        setLanguage: () => {},
        applyTranslations: () => {},
        dateLocale: () => 'fr-FR',
        renderIconActions: () => {},
        showIcon: () => {},
        showAccount: () => {},
        showMessage: (text, ok) => drawn.messages.push([text, ok]),
        clearMessage: () => {},
        errorText: () => '',
        fillEngineUrl: () => {},
        engineUrlValue: () => 'https://engine.test',
        deadlinePassed: () => false,
        renderAssignments: () => {},
        updateSubmitButton: () => {},
        showSync: (view) => drawn.sync.push(view),
        showAccountNotices: (account) => drawn.notices.push(account),
        showReceived: (file) => drawn.received.push(file),
        keepFocus: (active, ...ids) => drawn.focus.push(ids),
        markInvalid: () => {},
        flagEngineUrl: () => {},
        // The statement's disclosure is ui.js's: what is kept here is what the popup hands it —
        // which assignment it stands for, and the two functions it wires.
        showStatementFor: (assignmentId) => drawn.statementFor.push(assignmentId),
        setAgentKind: (kind) => { drawn.agentKind = kind; },
        wireStatement: (loadStatement, openAttachment) => Object.assign(drawn.statement, { load: loadStatement, open: openAttachment }),
        attachmentRefusal: (res) => `refused:${res.status}`,
        atob: (text) => Buffer.from(text, 'base64').toString('binary'),
        Blob,
        Uint8Array,
        confirmLogout: (count) => {
            drawn.confirmed.push(count);
            return Promise.resolve(count > 0 ? confirms : true);
        },
        engineUrlAllowed: () => true,
        chrome: {
            // Not connected: `render()` stops right away, and the test calls what it wants.
            runtime: {
                sendMessage: (message) => {
                    sent.push(message);
                    // What a test makes the worker answer to one request, by its type.
                    if (answers[message.type]) return Promise.resolve(answers[message.type]);
                    return Promise.resolve(['CERTIMENS_SITES', 'CERTIMENS_REFRESH_SITES'].includes(message.type)
                        ? { ok: true, sites }
                        : { ok: true, ...(message.type === 'CERTIMENS_LOGOUT' ? logout
                            : message.type === 'CERTIMENS_UPLOAD_DOCX' ? { file: {} } : status) });
                },
                openOptionsPage: () => {},
                getManifest: () => ({ version: '0.0.0' }),
            },
            tabs: {
                query: () => Promise.resolve([tab]),
                sendMessage: (_tab, message) => (pageText && message.type === 'CERTIMENS_PAGE_TEXT'
                    ? Promise.resolve(pageText) : Promise.reject(new Error('no content script'))),
            },
            permissions: {
                request: ({ origins }) => {
                    requested.push(...origins);
                    return Promise.resolve(true);
                },
            },
            scripting: scripting ? { registerContentScripts: () => {}, executeScript: () => Promise.resolve() } : undefined,
            action: { setBadgeText: () => Promise.resolve() },
            i18n: { getUILanguage: () => 'fr-FR' },
            storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() } },
        },
        URL,
        toBase64: () => 'base64',
        tokenWarning: () => '',
        formatHour: () => '',
        formatSince: () => '',
        troubleLines: () => [],
        TextEncoder,
        btoa: (text) => Buffer.from(text, 'binary').toString('base64'),
    };
    // pages.js first, as popup.html and options.html load it.
    const files = [new URL('../src/pages.js', import.meta.url), new URL(`../src/${page}.js`, import.meta.url)];
    return { element, requested, sent, drawn, internals: load(files, { globals, expose: page === 'popup' ? INTERNALS : [] }) };
}

const MOODLE = { id: 7, url: 'https://moodle.mon-etablissement.fr/mod/assign/view.php?id=42' };

test('measuring a page the extension does not know', async (t) => {
    await t.test('any page is offered, for its origin alone', async () => {
        const { internals } = popup({ tab: MOODLE });

        const offer = await internals.pageToOffer();

        // The origin, and all its pages: narrower would break on the next page of the same
        // Moodle, wider would ask for a site the student did not name.
        assert.deepEqual({ ...offer }, {
            tabId: 7, match: 'https://moodle.mon-etablissement.fr/*', host: 'moodle.mon-etablissement.fr',
        });
    });

    await t.test('an editor already known is not', async () => {
        // Otherwise the popup would offer to add docs.google.com while its script starts up.
        for (const url of ['https://docs.google.com/document/d/AbC/edit',
            'https://www.overleaf.com/project/abc',
            'https://x-edit.officeapps.live.com/we/wordeditorframe.aspx',
            'https://contoso.cloud.microsoft/we/wordeditorframe.aspx']) {
            const { internals } = popup({ tab: { id: 1, url } });
            assert.equal(await internals.pageToOffer(), null, url);
        }
    });

    await t.test('an internal browser page is not', async () => {
        for (const url of ['chrome://extensions', 'about:debugging', 'file:///home/etudiant/memoire.html']) {
            const { internals } = popup({ tab: { id: 1, url } });
            assert.equal(await internals.pageToOffer(), null, url);
        }
    });

    await t.test('a site already added is no longer', async () => {
        const { internals } = popup({ tab: MOODLE, sites: ['https://moodle.mon-etablissement.fr/*'] });

        assert.equal(await internals.pageToOffer(), null);
    });

    await t.test('without the tab\'s address, nothing is offered', async () => {
        // `activeTab` only gives the address once the popup is open; before that, there is
        // nothing to offer, and above all nothing to guess.
        const { internals } = popup({ tab: { id: 1 } });

        assert.equal(await internals.pageToOffer(), null);
    });

    await t.test('a browser without dynamic registration offers nothing', async () => {
        // Taking the permission and then measuring nothing would be worse than offering
        // nothing.
        const { internals } = popup({ tab: MOODLE, scripting: false });

        assert.equal(await internals.pageToOffer(), null);
    });

    await t.test('the button only appears when there is something to offer', async () => {
        const { element, internals } = popup({ tab: MOODLE });

        await internals.offerToMeasure();

        assert.equal(element('measureHere').hidden, false);
        assert.match(element('measureHere').title, /measureHereTip/);
    });
});

test('handing in the copy, one control per editor', async (t) => {
    // Four editors, three ways of handing the document in — and it is the editor that says so,
    // not the popup. Two controls visible at once, or none, would be an editor added without
    // its hand-in mode.
    const CONTROLS = ['exportDocx', 'pickDocx', 'sendText'];

    const shown = ({ deposit, frozen = false, platform = null }) => {
        const { element, internals } = popup();
        internals.current.doc = { deposit, platform };
        internals.current.frozen = frozen;
        internals.showUpload({});
        return {
            visible: CONTROLS.filter((id) => !element(id).hidden),
            hint: element('uploadHint').textContent,
        };
    };

    await t.test('Google Docs: the export, and it alone', () => {
        assert.deepEqual(shown({ deposit: 'export' }).visible, ['exportDocx']);
    });

    await t.test('Word Online and Overleaf: picking a downloaded copy', () => {
        assert.deepEqual(shown({ deposit: 'pick' }).visible, ['pickDocx']);
    });

    await t.test('an added site: sending the page\'s text', () => {
        const { visible, hint } = shown({ deposit: 'text' });
        assert.deepEqual(visible, ['sendText']);
        // The sentence saying what goes out, right above the button that sends it.
        assert.match(hint, /doc\.textHint/);
    });

    await t.test('a recognised platform is named before the press', () => {
        // "This is indeed that page": the student must read it before sending what they wrote.
        assert.match(shown({ deposit: 'text', platform: 'Moodle' }).hint, /doc\.platform/);
    });

    await t.test('a frozen copy offers none of them', () => {
        // The deadline has passed: the engine would refuse the hand-in, and a button whose
        // refusal teaches nothing is no better than no button.
        assert.deepEqual(shown({ deposit: 'text', frozen: true }).visible, []);
    });

    await t.test('a closed document says so, and nothing else', () => {
        const { element, internals } = popup();
        internals.current.doc = { deposit: 'export', platform: null };
        const file = { id: 'engine-1', name: 'Mémoire' };
        internals.showLinked(file);
        assert.deepEqual([element('linkedAlert').hidden, element('closedAlert').hidden, element('exportDocx').hidden], [false, true, false]);
        internals.showLinked({ ...file, closed_at: '2026-12-20T10:00:00Z' });
        assert.deepEqual([element('linkedAlert').hidden, element('closedAlert').hidden, element('exportDocx').hidden], [true, false, true]);
        assert.equal(element('deadlineAlert').hidden, true);
        assert.equal(internals.current.frozen, true);
    });

    await t.test('an editor that says nothing falls back to picking a file', () => {
        // The fallback must never be "send the page's text": that would take content out of an
        // editor that asked for nothing.
        assert.deepEqual(shown({ deposit: undefined }).visible, ['pickDocx']);
    });
});

// "Signaler un problème": the popup only asks. The service worker builds the link — it holds the
// state the block describes, and the token beside it — and opens the tab.
test('the problem report is one request to the service worker', async () => {
    const { element, sent } = popup();

    assert.equal(typeof element('report').listeners.click, 'function', 'the link is wired');
    await element('report').listeners.click();

    assert.deepEqual(sent.filter((message) => message.type === 'CERTIMENS_REPORT').map((message) => ({ ...message })),
        [{ type: 'CERTIMENS_REPORT' }], 'one request, and nothing of the page in it');
});

// What the engine knew and the popup did not say (docs/moteur.md): the token's end date, the
// exemption, the queue and the delay the engine asked for. The worker names each field; the
// popup hands them to ui.js and never sees the configuration they come from.
test('the account and the queue, from the fields the worker names', async (t) => {
    const SIGNED_IN = {
        configured: true, status: { state: 'offline', reached: true, retryAt: 1_500_000 }, paused: false,
        queued: 3, queuedSince: 900_000, retryAt: 1_500_000, tokenExpiresInDays: 5, exempt: false,
        refused: null, storageFailed: false,
    };
    const types = (sent) => sent.map((message) => message.type);

    await t.test('the standing lines and the sending line are drawn from them', async () => {
        const { drawn, internals } = popup({ status: SIGNED_IN });
        await internals.render();
        assert.deepEqual({ ...drawn.notices.at(-1) }, { tokenDays: 5, exempt: false });
        assert.deepEqual({ ...drawn.sync.at(-1) },
            { state: 'offline', queued: 3, since: 900_000, retryAt: 1_500_000, paused: false, exempt: false, refused: null, storageFailed: false });
    });

    await t.test('nothing of them without a session the engine accepts', async () => {
        for (const status of [{ configured: false, status: { state: 'idle' } },
            { ...SIGNED_IN, status: { state: 'auth_error' } }]) {
            const { drawn, internals } = popup({ status });
            await internals.render();
            assert.equal(drawn.notices.at(-1), null);
            assert.equal(drawn.sync.at(-1), null);
        }
    });

    await t.test('"send now" is one request, and its answer is what is redrawn', async () => {
        const { element, sent, drawn } = popup({ status: SIGNED_IN });
        await Promise.resolve();
        const before = drawn.sync.length;
        await element('sendNow').listeners.click();
        assert.equal(types(sent).filter((type) => type === 'CERTIMENS_SEND_NOW').length, 1);
        assert.ok(drawn.sync.length > before, 'the line is drawn again');
        assert.equal(element('sendNow').disabled, false, 'and the button is given back');
    });

    await t.test('signing out with measurements waiting asks first, with the count of that moment', async () => {
        const { element, sent, drawn } = popup({ status: SIGNED_IN, confirms: false });
        await element('logout').listeners.click();
        assert.deepEqual(drawn.confirmed, [3]);
        assert.ok(types(sent).includes('CERTIMENS_STATUS'), 'the count is read at the click');
        assert.ok(!types(sent).includes('CERTIMENS_LOGOUT'), 'a "no" signs nobody out');
    });

    await t.test('a "yes" signs out', async () => {
        const { element, sent, drawn } = popup({ status: SIGNED_IN, confirms: true });
        await element('logout').listeners.click();
        assert.ok(types(sent).includes('CERTIMENS_LOGOUT'));
        // The button pressed leaves with the session: the focus is sent to the way back in,
        // rather than left to fall on the page.
        assert.deepEqual(drawn.focus.at(-1), ['pairStart', 'engineUrl']);
    });

    await t.test('and both windows say whether the token was revoked', async () => {
        for (const page of ['popup', 'options']) {
            for (const [logout, expected] of [[{ revoked: true }, ['account.loggedOut', true]], [{ revoked: false }, ['account.loggedOutLocal', false]]]) {
                const { element, drawn } = popup({ page, status: SIGNED_IN, logout });
                await new Promise((resolve) => setImmediate(resolve));
                await element('logout').listeners.click();
                assert.deepEqual(drawn.messages.at(-1), expected, page);
            }
        }
    });

    await t.test('a token the pairing replaced and that is still alive is said', async () => {
        const { drawn } = popup({ status: { configured: false, status: { state: 'idle' }, me: { email: 'a@b.fr' }, tokenLeft: true }, page: 'options' });
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(drawn.messages.at(-1), ['account.replacedLocal', false]);
    });

    await t.test('the text of a page that became another document is not sent', async () => {
        for (const [id, uploads] of [['site:one', 1], ['site:two', 0]]) {
            const { element, sent, internals } = popup({ status: SIGNED_IN, pageText: { id, text: 'Un mémoire' } });
            await new Promise((resolve) => setImmediate(resolve));
            internals.current.doc = { id: 'site:one', name: 'T', tabId: 1 };
            await element('sendText').listeners.click();
            assert.equal(types(sent).filter((type) => type === 'CERTIMENS_UPLOAD_DOCX').length, uploads);
        }
    });

    await t.test('asking for a code sends the focus to the link that names it', async () => {
        const pairing = { userCode: 'CDFH-JKMN', verificationUriComplete: 'https://engine.test/pair?code=CDFH-JKMN' };
        const { element, drawn } = popup({ status: { configured: false, status: { state: 'idle' }, pairing } });
        // The opening render first: it reads the pairing state too.
        await new Promise((resolve) => setImmediate(resolve));
        await element('login').listeners.submit({ preventDefault() {}, submitter: element('pairStart') });
        assert.equal(element('pairing').hidden, false);
        assert.equal(element('userCode').textContent, 'CDFH-JKMN');
        assert.equal(element('pairStart').hidden, true, 'the button pressed is hidden behind the code');
        assert.deepEqual(drawn.focus.at(-1), ['pairOpen']);
        await element('pairCancel').listeners.click();
        assert.deepEqual(drawn.focus.at(-1), ['pairStart'], 'and back to the button once cancelled');
    });

    await t.test('with nothing waiting, nothing is asked', async () => {
        const { element, sent, drawn } = popup({ status: { ...SIGNED_IN, queued: 0 } });
        await element('logout').listeners.click();
        assert.deepEqual(drawn.confirmed, [0], 'ui.js answers yes to a zero without showing anything');
        assert.ok(types(sent).includes('CERTIMENS_LOGOUT'));
    });

    await t.test('the linked document hands the engine\'s answer to the two lines that read it', () => {
        const { drawn, internals } = popup();
        const file = { id: 'engine-1', name: 'Mémoire', archived_at: '2026-11-02T09:00:00Z', recent_metrics: [] };
        internals.current.doc = { deposit: 'pick' };
        internals.showLinked(file);
        assert.equal(drawn.received.at(-1), file);
    });
});

test('the statement of the assignment a document answers', async (t) => {
    const FILE = { id: 'engine-1', name: 'Mémoire', assignment_id: 'assign-1', assignment_title: 'Dissertation' };

    await t.test('the disclosure stands for the assignment the document answers, or for none', async () => {
        const { internals, drawn } = popup();
        internals.showLinked(FILE);
        internals.showLinked({ id: 'engine-2', name: 'Brouillon' });
        assert.deepEqual(drawn.statementFor, ['assign-1', undefined]);
    });

    await t.test('it is read by the worker, by the identifier alone', async () => {
        const statement = { title: 'Dissertation', text: 'Rédigez.', attachments: [] };
        const { sent, drawn } = popup({ answers: { CERTIMENS_STATEMENT: { ok: true, statement } } });
        const res = await drawn.statement.load('assign-1');
        assert.deepEqual(res, { ok: true, statement });
        // The shared window is told whose it is: an exam is worded against the extension's own name.
        assert.equal(drawn.agentKind, 'browser');
        assert.deepEqual({ ...sent.find((message) => message.type === 'CERTIMENS_STATEMENT') }, { type: 'CERTIMENS_STATEMENT', assignmentId: 'assign-1' });
    });

    await t.test('a handout is saved as a file: a download, of a type no browser displays', async () => {
        const bytes = Buffer.from('%PDF-1.7 sujet');
        const { sent, drawn } = popup({ answers: { CERTIMENS_STATEMENT_ATTACHMENT: { ok: true, bytes: bytes.toString('base64') } } });
        await drawn.statement.open('assign-1', { id: 'att-1', name: 'sujet.pdf', size: bytes.length });
        assert.deepEqual({ ...sent.find((message) => message.type === 'CERTIMENS_STATEMENT_ATTACHMENT') },
            { type: 'CERTIMENS_STATEMENT_ATTACHMENT', assignmentId: 'assign-1', attachmentId: 'att-1' });
        const link = drawn.created.at(-1);
        assert.equal(link.tag, 'a');
        assert.equal(link.download, 'sujet.pdf');
        assert.match(link.href, /^blob:/);
        assert.equal(link.clicked, 1);
        const blob = await (await import('node:buffer')).resolveObjectURL(link.href);
        assert.equal(blob.type, 'application/octet-stream');
        assert.equal(Buffer.from(await blob.arrayBuffer()).toString(), '%PDF-1.7 sujet');
        assert.deepEqual(drawn.messages.at(-1), ['statement.attachmentSaved', true]);
        URL.revokeObjectURL(link.href);
    });

    await t.test('a handout the engine refuses downloads nothing, and says so', async () => {
        const { drawn } = popup({ answers: { CERTIMENS_STATEMENT_ATTACHMENT: { ok: false, status: 403, code: 'exam_not_started' } } });
        await drawn.statement.open('assign-1', { id: 'att-1', name: 'sujet.pdf', size: 12 });
        assert.equal(drawn.created.length, 0);
        assert.deepEqual(drawn.messages.at(-1), ['refused:403', false]);
    });
});
