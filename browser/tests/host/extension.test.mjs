// The extension in a **real Chromium**, unpacked as the store will serve it
// (`make test-host`).
//
// Every other test of this agent replaces `chrome.*` with objects of our own: they check our
// rules, and can say nothing about what only happens once installed — a manifest the browser
// refuses, a service worker that throws on startup, a page missing a `<script>` tag, a content
// script never injected. That is the class of failure where the extension installs and does
// nothing, and it is the one the store does not review.
//
// The page measured is **ours**, served at Overleaf's address through Playwright's
// interception: the manifest says `https://*.overleaf.com/project/*`, and that is the rule we
// want to see apply. Nothing here touches the real Overleaf, which would need an account and
// would change its DOM without warning — that DOM is still checked by hand (TESTING.md).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const UNPACKED = resolve(here, '..', '..', 'dist', 'chrome');

const PROJECT = 'https://www.overleaf.com/project/abcdef0123456789abcdef01';

// An editing page reduced to what the `overleaf` entry of EDITORS looks at: the identifier in
// the address, the project name, and the CodeMirror area where the student writes.
const FIXTURE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Mémoire de master - Overleaf</title></head>
<body>
  <header><span class="project-name">Mémoire de master</span></header>
  <div class="cm-editor"><div class="cm-content" contenteditable="true"></div></div>
</body></html>`;

// A site the student added, reduced to a page with something to write in. It is served at an
// address the manifest already holds a host permission for (the engine's own) but that no editor
// entry names: the sensor takes it for an added site, and the permission dialog — which needs a
// student's click — is not needed to register it. Two fields, because the caret is read in two
// ways: a textarea's selection, and a contenteditable's.
const SITE = 'https://monespace.certimens.fr/devoir';
const SITE_FIXTURE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Devoir</title>
<style>textarea, div { width: 600px; height: 120px; font: 16px monospace; }</style></head>
<body>
  <textarea id="copie"></textarea>
  <div id="riche" contenteditable="true"><p>Une phrase deja ecrite.</p></div>
</body></html>`;

// The browser, the extension loaded into it, and its service worker. The profile is
// throwaway: the extension keeps its state in chrome.storage, which lives with it.
async function browser() {
    const profile = await mkdtemp(join(tmpdir(), 'certimens-profile-'));
    const context = await chromium.launchPersistentContext(profile, {
        // An extension does not load in Chromium's historical headless mode: the container
        // brings the display (xvfb), and that is why it exists.
        headless: false,
        args: [
            `--disable-extensions-except=${UNPACKED}`,
            `--load-extension=${UNPACKED}`,
            // Chromium's sandbox demands privileges root does not have in a container; the
            // isolation, here, is the container itself.
            '--no-sandbox',
        ],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    return {
        context,
        worker,
        // The identifier Chromium gave the extension: it is in the worker's address.
        id: new URL(worker.url()).host,
        // After the worker was stopped, the one running now — woken by whatever needed it.
        // Playwright may hand back the same handle for it: what tells a restart is the worker's
        // own global scope, which a restart empties.
        async refreshWorker() {
            this.worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
        },
        async close() {
            await context.close();
            await rm(profile, { recursive: true, force: true });
        },
    };
}

// Opens a page of the extension and returns what the console spat out. A page that renders
// while throwing is a broken page: nothing else would say so.
async function open(context, url) {
    const problems = [];
    const page = await context.newPage();
    page.on('pageerror', (err) => problems.push(String(err)));
    page.on('console', (message) => {
        if (message.type() === 'error') problems.push(message.text());
    });
    await page.goto(url);
    return { page, problems };
}

// Nothing is counted, and nothing is queued, outside a session: the content scripts stop at
// `measuring()` without one, and the service worker refuses to queue a window that would belong
// to no account — it would be held for whichever student pairs next and sent under their bearer.
// A real pairing cannot happen here: it needs an engine, and a student confirming a code in
// front of a screen. The session is therefore written straight into the extension's storage,
// which is exactly where pairing leaves it.
//
// The address points at a port nothing answers: every send fails as "offline" and the windows
// stay in the queue, which is what these tests read. A token that reached a real engine is the
// one thing this suite must not hold.
const ENGINE_URL = 'http://127.0.0.1:9';

// Both fixtures are documents the engine already knows. An unknown one makes the extension open
// its popup to offer linking it — once, on the first page measured — and that popup takes the
// focus the departure test below is entirely about.
const ENGINE_IDS = {
    'overleaf:abcdef0123456789abcdef01': 4242,
    'overleaf:ffffffffffffffffffffffff': 4243,
    'site:monespace.certimens.fr/devoir': 4244,
};

async function signIn(chrome) {
    await chrome.worker.evaluate(async ([engineUrl, engineIds]) => {
        await chrome.storage.local.set({
            // Not a credential: it says a session exists, and it is what the content scripts
            // read before counting anything.
            signedIn: true,
            config: {
                engineUrl,
                email: 'etudiante@example.org',
                displayName: 'Étudiante',
                token: 'host-suite-token',
                tokenId: 'host-suite-token-id',
                language: 'fr',
            },
            engineIds,
            paused: false,
        });
    }, [ENGINE_URL, ENGINE_IDS]);
}

// The queue is the agent's own storage. Emptied before a test, it says exactly what that test
// produced: they all share one browser, and would otherwise read each other's windows.
async function clearQueue(chrome) {
    await chrome.worker.evaluate(() => chrome.storage.local.set({ queue: [], queueSent: 0 }));
}

async function queued(chrome) {
    return chrome.worker.evaluate(async () => {
        const { queue = [] } = await chrome.storage.local.get('queue');
        return queue;
    });
}

// A window goes out two seconds after the last keystroke; this waits past that, with margin for
// a container under load.
const SENT = 3500;

// What a queued window holds, read the way the engine reads it: the keystrokes, the pastes, the
// injected characters and the restitutions are worked out from its runs (docs/moteur.md), the
// rest is in `counts`. `volume` is undefined when the window carries no `text` block.
const KEYSTROKE_RUNS = ['type', 'erase', 'nav', 'other'];

function figures(item) {
    const { runs, counts, text } = item.window;
    const sizes = (kind) => runs.filter((run) => run[0] === kind).map((run) => run[1]);
    const sum = (list) => list.reduce((all, n) => all + n, 0);
    return {
        keystrokes: sum(runs.filter((run) => KEYSTROKE_RUNS.includes(run[0])).map((run) => run[1])),
        pastes: sizes('paste').length,
        injected: sum(sizes('paste').filter((n) => n > 15)),
        restitutions: sizes('self').length,
        corrections: counts.corrections,
        reformulations: counts.reformulations,
        revisions: counts.revisions,
        jumps: counts.jumps,
        exits: counts.exits,
        volume: text?.len,
    };
}

function total(windows, figure) {
    return windows.reduce((sum, item) => sum + (figures(item)[figure] || 0), 0);
}

// Runs `expression` in the sensor's own world — the content script's isolated world in `page`,
// which neither `page.evaluate` (the page's world) nor the worker can reach — through the
// DevTools protocol. Returns a function that evaluates and hands back the value.
async function isolatedWorld(chrome, page) {
    const cdp = await chrome.context.newCDPSession(page);
    const contexts = [];
    cdp.on('Runtime.executionContextCreated', ({ context }) => contexts.push(context));
    await cdp.send('Runtime.enable');
    const origin = `chrome-extension://${chrome.id}`;
    const world = contexts.find((context) => context.auxData?.type === 'isolated'
        && context.auxData?.isDefault === false && context.origin === origin)
        || contexts.find((context) => context.auxData?.type === 'isolated'
            && !String(context.name).startsWith('__playwright'));
    assert.ok(world, `no isolated world in the page (${contexts.map((c) => c.name || c.origin).join(', ')})`);
    return async (expression) => {
        const { result, exceptionDetails } = await cdp.send('Runtime.evaluate',
            { expression, contextId: world.id, awaitPromise: true, returnByValue: true });
        assert.ok(!exceptionDetails, exceptionDetails?.exception?.description || 'evaluation failed');
        return result.value;
    };
}

// A site added the way the options page leaves it: the address in the list, and the worker
// registering the content script for it once it sees the list change.
async function addSite(chrome, url) {
    const match = new URL(url).origin + '/*';
    await chrome.context.route(`${new URL(url).origin}/**`, (route) =>
        route.fulfill({ contentType: 'text/html; charset=utf-8', body: SITE_FIXTURE }));
    await chrome.worker.evaluate(async (site) => {
        await chrome.storage.local.set({ sites: [site] });
        for (let i = 0; i < 50; i++) {
            const scripts = await chrome.scripting.getRegisteredContentScripts();
            if (scripts.some((script) => script.matches.includes(site))) return;
            await new Promise((done) => setTimeout(done, 100));
        }
        throw new Error('the site script was never registered');
    }, match);
}

// Stops the extension's service worker, as the browser does after thirty seconds of idleness.
async function stopWorker(chrome, page) {
    const cdp = await chrome.context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await cdp.detach();
}

test('the extension in a real Chromium', async (t) => {
    const chrome = await browser();
    t.after(() => chrome.close());

    await t.test('the browser accepts the manifest and starts the service worker', () => {
        assert.match(chrome.id, /^[a-p]{32}$/, 'extension identifier expected');
    });

    await t.test('the popup renders, without throwing anything', async () => {
        const { page, problems } = await open(chrome.context, `chrome-extension://${chrome.id}/popup.html`);
        // Not paired: the login form is what must be there, translated.
        await page.waitForSelector('#login:not([hidden])');
        assert.deepEqual(problems, [], 'console errors in the popup');
        const label = await page.textContent('[data-i18n="pair.start"], #pairStart button, #login button');
        assert.ok(label && label.trim().length > 0, 'the login button has no text');
        await page.close();
    });

    await t.test('the options page renders, without throwing anything', async () => {
        const { page, problems } = await open(chrome.context, `chrome-extension://${chrome.id}/options.html`);
        await page.waitForSelector('#siteForm');
        assert.deepEqual(problems, [], 'console errors in the options page');
        await page.close();
    });

    // "Signaler un problème": the popup asks, the worker builds the link and opens the tab. What
    // only a real browser says is that `chrome.tabs.create` is allowed without the `tabs`
    // permission and that the fragment survives the trip. The engine's page is ours, served at
    // the default engine's address — nobody is signed in yet, so that is where the link goes.
    await t.test('the popup\'s problem report opens the help form, prefilled, in a tab', async () => {
        const form = 'https://monespace.certimens.fr/**';
        const served = (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Aide</title>' });
        await chrome.context.route(form, served);
        const { page, problems } = await open(chrome.context, `chrome-extension://${chrome.id}/popup.html`);
        await page.waitForSelector('#login:not([hidden])');
        const [tab] = await Promise.all([chrome.context.waitForEvent('page'), page.click('#report')]);
        await tab.waitForLoadState('domcontentloaded');
        const url = new URL(tab.url());
        assert.equal(url.origin + url.pathname, 'https://monespace.certimens.fr/');
        assert.match(url.hash, /^#report\?kind=problem&details=/);
        const details = new URLSearchParams(url.hash.slice(url.hash.indexOf('?') + 1)).get('details');
        const keys = details.split('\n').map((line) => line.slice(0, line.indexOf(':')));
        assert.deepEqual(keys, ['agent', 'host', 'os', 'language', 'engine', 'signed_in', 'paused', 'status',
            'queued', 'counters', 'at']);
        // The real browser names itself: Chromium's brands, not `unknown`.
        assert.match(details, /^host: (Chrome|Chromium) \d+$/m);
        assert.match(details, /^signed_in: no$/m);
        assert.deepEqual(problems, [], 'console errors in the popup');
        await tab.close();
        await page.close();
        await chrome.context.unroute(form, served);
    });

    await t.test('the sensor injects itself into a page the manifest names', async () => {
        await chrome.context.route('https://www.overleaf.com/project/**', (route) =>
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: FIXTURE }));
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.waitForSelector('.cm-content');

        // The service worker queries the tab: if the content script is not there, nobody
        // answers. That is the whole path — manifest rule, injection, messaging.
        const document = await chrome.worker.evaluate(async () => {
            const [tab] = await chrome.tabs.query({ url: 'https://www.overleaf.com/*' });
            return chrome.tabs.sendMessage(tab.id, { type: 'CERTIMENS_ACTIVE_DOC' });
        });
        assert.equal(document.id, 'overleaf:abcdef0123456789abcdef01');
        assert.equal(document.name, 'Mémoire de master');
        // Overleaf cannot export the copy: the student uploads a downloaded file.
        assert.equal(document.deposit, 'pick');
        await page.close();
    });

    // Everything above holds without a student: the manifest, the pages, the injection. Nothing
    // below does — this is where the extension starts measuring, and it only measures for
    // somebody. The three tests above are also the ones that need the signed-out popup, which is
    // why the session is opened here and not at the top.
    await signIn(chrome);

    // Leaving for another tab is the one thing no stub reproduces: it takes a real `blur` and a
    // `document.hasFocus()` that really turns false. Playwright keeps every page believing it is
    // focused — that is what makes clicks and typing deterministic — so this test is also the
    // place where that emulation has to be switched off, or the sensor is told nothing and the
    // departure is never counted.
    //
    // What it pins is the carry-over: the departure lands on the window open at that moment,
    // which holds nothing else (the typing window went out two seconds after the last
    // keystroke), and an empty window is not sent. The count therefore reaches the queue only
    // once the student writes again — so a student who leaves and never comes back is not
    // reported as having left.
    await t.test('leaving the document for another tab is counted', async () => {
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.keyboard.type('Premier jet du memoire.', { delay: 15 });
        await page.waitForTimeout(3500);

        const cdp = await chrome.context.newCDPSession(page);
        await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
        const elsewhere = await chrome.context.newPage();
        await elsewhere.goto('about:blank');
        await elsewhere.bringToFront();
        await page.waitForTimeout(500);
        await page.bringToFront();

        await page.click('.cm-content');
        await page.keyboard.type('Suite apres etre revenu.', { delay: 15 });
        await page.waitForTimeout(3500);

        const queued = await chrome.worker.evaluate(async () => {
            const { queue = [] } = await chrome.storage.local.get('queue');
            return queue;
        });
        const left = queued.filter((item) => figures(item).exits > 0);
        assert.ok(left.length > 0,
            `no window counts an exit (${queued.length} queued: ${
                queued.map((item) => figures(item).exits).join(', ')})`);
        await elsewhere.close();
        await page.close();
    });

    // A real copy and a real paste, through the system clipboard: the sensor reads the
    // selection inside the `copy` event and the text inside the `paste` event, and both are
    // refused unless the browser marks them trusted — which `dispatchEvent` never does. The
    // phrase is two words long on purpose: shorter than a shingle, which used to leave no
    // fingerprint at all, so moving it inside one's own document came back as an injection.
    await t.test('a phrase moved inside the document is not an injection', async () => {
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.keyboard.type('developpement durable', { delay: 15 });
        await page.keyboard.press('Shift+Home');
        await page.keyboard.press('Control+c');
        // The fingerprint is not computed inside the copy handler: hashing a whole dissertation
        // there would be felt under the student's own Ctrl+C, so it is pushed to the next turn
        // (`setTimeout(0)`). A human takes far longer than this to reach Ctrl+V; a test does not.
        await page.waitForTimeout(200);
        await page.keyboard.press('End');
        await page.keyboard.press('Control+v');
        await page.waitForTimeout(3500);

        const queued = await chrome.worker.evaluate(async () => {
            const { queue = [] } = await chrome.storage.local.get('queue');
            return queue;
        });
        const restitution = queued.filter((item) => figures(item).restitutions > 0);
        assert.ok(restitution.length > 0,
            `the paste was not recognised as the student's own text (${
                queued.map((i) => `paste=${figures(i).pastes} self=${figures(i).restitutions}`).join(' | ')})`);
        for (const item of queued) {
            assert.equal(figures(item).injected, 0,
                'one\'s own phrase, moved, counted as injected characters');
        }
        await page.close();
    });

    await t.test('what is really typed reaches the service worker', async () => {
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.keyboard.type('Dans ce memoire nous etudions la redaction.', { delay: 15 });
        // The window goes out on its own after 2 s without activity (IDLE_FLUSH_MS).
        await page.waitForTimeout(3500);

        const queued = await chrome.worker.evaluate(async () => {
            const { queue = [] } = await chrome.storage.local.get('queue');
            return queue;
        });
        const window = queued.find((item) => item.documentId === 'overleaf:abcdef0123456789abcdef01');
        assert.ok(window, `no window queued for this project (${queued.length} in all)`);
        assert.ok(figures(window).keystrokes > 10,
            `keystrokes counted: ${figures(window).keystrokes}`);
        // Overleaf sends no volume: CodeMirror only renders the visible lines, and a wrong
        // volume would mislead the engine. The absence is intended, a zero is not.
        assert.equal(figures(window).volume, undefined);
        // Nor any count of rewritten matter: what an erase key takes out cannot be read where
        // the editor virtualises its text, and an absent key says so where a zero would not.
        assert.equal('rewrites' in window.window.counts, false);
        await page.close();
    });

    // The question this answers: clicking around produces "navigation jump" in the console, yet
    // nothing reaches the engine until the student types. A window with neither keystroke nor
    // paste is not sent — its period would be the time spent reading, not writing — but its
    // counters are **not** cleared: they ride along with the next window that does carry
    // typing. Nothing is lost; it arrives attached to the writing it preceded.
    await t.test('clicks alone make no window, and are not lost either', async () => {
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.click('.cm-content');
        await page.waitForTimeout(SENT);
        assert.deepEqual(await queued(chrome), [], 'a window without a keystroke was sent');

        await page.keyboard.type('Enfin une phrase.', { delay: 15 });
        await page.waitForTimeout(SENT);
        const windows = await queued(chrome);
        assert.equal(windows.length, 1, 'one window expected for this typing');
        assert.ok(figures(windows[0]).jumps >= 2,
            `the clicks did not join the next window (${figures(windows[0]).jumps})`);
        await page.close();
    });

    // The three deletion boxes, told apart by what precedes them — the rule that is hardest to
    // produce by hand, and the one a reader of the counters is most likely to doubt.
    await t.test('a deletion after an arrow key is a deferred reformulation', async () => {
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.keyboard.type('une phrase a reprendre', { delay: 15 });
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Backspace');
        await page.waitForTimeout(SENT);

        const windows = await queued(chrome);
        // Two, and the first is not the deletion: the click that put the caret in the document
        // followed by typing is itself "going back, then writing". The second is the one under
        // test. That first click lands at the end of an empty field, which on a site the
        // student added is no jump at all (see below) — but this page is the Overleaf fixture,
        // and the `overleaf` entry declares the caret unreadable (CodeMirror leaves the lines
        // out of view unrendered), so the click is counted as it always was.
        assert.equal(total(windows, 'reformulations'), 2);
        assert.equal(total(windows, 'corrections'), 0,
            'the move before the deletion was not spent');
        assert.equal(total(windows, 'revisions'), 0);
        await page.close();
    });

    // A click into a word and its ending taken off is a local retouch, not a restructuring: the
    // revision is kept for a block — a dragged selection, a select-all — replaced or cut.
    await t.test('a deletion after a click is a deferred reformulation too', async () => {
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.keyboard.type('une phrase a reprendre', { delay: 15 });
        await page.click('.cm-content');
        await page.keyboard.press('Backspace');
        await page.waitForTimeout(SENT);

        const windows = await queued(chrome);
        // The opening click then typing, and the click then the deletion: see above. Both
        // clicks are counted on Overleaf, whose caret the sensor does not read.
        assert.equal(total(windows, 'reformulations'), 2);
        assert.equal(total(windows, 'revisions'), 0, 'a click selects nothing');
        assert.equal(total(windows, 'corrections'), 0);
        await page.close();
    });

    await t.test('text from elsewhere, pasted, is an injection', async () => {
        await clearQueue(chrome);
        await chrome.context.grantPermissions(['clipboard-read', 'clipboard-write'],
            { origin: 'https://www.overleaf.com' });
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.keyboard.type('Introduction.', { delay: 15 });
        await page.evaluate(() => navigator.clipboard.writeText(
            "L'intelligence artificielle transforme radicalement les methodes de travail."));
        await page.keyboard.press('Control+v');
        await page.waitForTimeout(SENT);

        const windows = await queued(chrome);
        assert.ok(total(windows, 'pastes') >= 1, 'the paste was not counted');
        assert.ok(total(windows, 'injected') > 50,
            `characters injected: ${total(windows, 'injected')}`);
        assert.equal(total(windows, 'restitutions'), 0,
            'foreign text was taken for the student\'s own');
        await page.close();
    });

    // The insertion probe (src/content.js), in the only place it can be tried: a real browser,
    // with real input events behind it. The three editors are out of reach from a container —
    // what each of them announces when a suggestion is accepted is an investigation done by hand
    // (TESTING.md) — but the plumbing under it is not, and an editor's silence must not turn out
    // to be ours.
    //
    // `insertText` is Chromium's own path for text that arrives without a key behind it, which
    // is the shape of an accepted completion. Two things are shown: that typing reaches the
    // probe at all, and that a block nobody typed is seen and sized. What the probe prints is a
    // count; the text itself never gets there.
    await t.test('the insertion probe hears what the keyboard did not type', async () => {
        await clearQueue(chrome);
        await chrome.worker.evaluate(() => chrome.storage.local.set({ debug: true }));
        const page = await chrome.context.newPage();
        const seen = [];
        page.on('console', (message) => {
            if (!message.text().includes('input probe')) return;
            // The arguments as debugLog handed them to console.log: the format string, then the
            // event, the inputType, the characters and the gap since the last keystroke.
            seen.push(Promise.all(message.args().map((arg) => arg.jsonValue().catch(() => null))));
        });
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await page.keyboard.type('Le cadre ', { delay: 15 });
        await page.keyboard.insertText('theorique de cette etude');
        await page.waitForTimeout(200);

        const probed = await Promise.all(seen);
        const chars = probed.map((args) => args[3]);
        assert.ok(chars.includes(1), `typing reached no probe line (${probed.length} lines)`);
        assert.ok(chars.includes(24),
            `a block inserted with no key behind it was not seen (${chars.join(', ')})`);
        assert.ok(!probed.flat().some((value) => String(value).includes('theorique')),
            'the inserted text reached the console');

        await chrome.worker.evaluate(() => chrome.storage.local.set({ debug: false }));
        // Closing the page seals the window the typing opened, and the service worker queues it
        // a moment later: left there, it would surface in the next test's queue as a window that
        // test never produced.
        await page.close();
        await new Promise((done) => setTimeout(done, 500));
        await clearQueue(chrome);
    });

    // Suspension travels from the service worker, which writes it to `chrome.storage.local`
    // and — that area being closed to content scripts in Chromium — tells every open tab by
    // message: no stub can show that this plumbing works.
    await t.test('suspended, nothing is counted; resumed, counting starts again', async () => {
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await chrome.worker.evaluate(() => chrome.storage.local.set({ paused: true }));
        await page.waitForTimeout(200);
        await page.keyboard.type('Rien de ceci ne doit etre compte.', { delay: 10 });
        await page.waitForTimeout(SENT);
        const duringPause = await queued(chrome);

        await chrome.worker.evaluate(() => chrome.storage.local.set({ paused: false }));
        await page.waitForTimeout(200);
        await page.keyboard.type('Et ceci doit l etre.', { delay: 10 });
        await page.waitForTimeout(SENT);
        const after = await queued(chrome);

        assert.deepEqual(duringPause, [], 'a suspended sensor still sent a window');
        assert.ok(total(after, 'keystrokes') > 5,
            `nothing counted after resuming (${total(after, 'keystrokes')})`);
        await page.close();
    });

    // The silent breakage this whole suite exists for: an editor renames the area the sensor
    // filters on, every keystroke is dropped, the document is still announced — because its
    // identifier comes from the address — and the agent looks healthy while counting nothing.
    // The page below is the fixture with its editing area taken out.
    await t.test('a page without its editing area says so instead of counting nothing', async () => {
        const mute = PROJECT.replace(/[0-9a-f]{24}$/, 'ffffffffffffffffffffffff');
        await chrome.context.route(mute, (route) => route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: FIXTURE.replace('<div class="cm-editor">', '<div class="editor-v2">'),
        }));
        const warnings = [];
        const page = await chrome.context.newPage();
        page.on('console', (message) => {
            if (message.type() === 'warning' && message.text().includes('Certimens')) {
                warnings.push(message.text());
            }
        });
        await page.goto(mute);
        await page.waitForTimeout(7000);   // EDITOR_AREA_GRACE_MS, and then some
        assert.ok(warnings.some((line) => line.includes('.cm-editor')),
            `nothing was said about the missing editing area (${warnings.join(' | ') || 'no warning'})`);
        await page.close();
    });

    // The token lives in `chrome.storage.local`, and a content script runs in the measured page's
    // renderer — on a site the student added, any page at all. The worker closes the area to
    // content scripts at start (`setAccessLevel`), and this reads it **from the sensor's own
    // isolated world**: the read must be refused, and the sensor must still have its state.
    await t.test('the token is out of the content script\'s reach', async () => {
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.waitForSelector('.cm-content');
        const sensorWorld = await isolatedWorld(chrome, page);
        const read = await sensorWorld(`(async () => {
            try {
                const value = await chrome.storage.local.get(null);
                return 'read ' + JSON.stringify(value);
            } catch (err) {
                return 'refused ' + err.message;
            }
        })()`);
        assert.match(read, /^refused /, 'a content script read chrome.storage.local');
        assert.ok(!read.includes('host-suite-token'), 'the token reached the content script');
        // What it is given instead: three booleans and the number of the account's session.
        const state = await sensorWorld(`chrome.runtime.sendMessage({ type: 'CERTIMENS_SENSOR_STATE' })
            .then((answer) => JSON.stringify(answer))`);
        assert.deepEqual(JSON.parse(state), { ok: true, debug: false, paused: false, signedIn: true, accountEpoch: 0 });
        // And it measures, which it would not do without them.
        await page.click('.cm-content');
        await page.keyboard.type('Toujours mesure.', { delay: 15 });
        await page.waitForTimeout(SENT);
        assert.ok(total(await queued(chrome), 'keystrokes') > 5, 'the sensor stopped measuring');
        await page.close();
    });

    // The rule of docs/mesures.md, "Aller à la fin de son texte n'est pas y revenir", where the
    // caret is readable — a site the student added — and with the browser's own event timing,
    // which no double reproduces: the keydown fires before the caret moves, and the move is
    // decided when the key comes back up.
    await t.test('on an added site, a move to the end of the text is not a jump', async () => {
        await addSite(chrome, SITE);
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(SITE);
        await page.waitForSelector('#copie');
        // The opening click lands in an empty field: at the end of its text. Not a jump.
        await page.click('#copie');
        await page.keyboard.type('Une phrase deja ecrite', { delay: 15 });
        // Three arrows back from the end. The first starts **at** the end: read on its keydown,
        // the caret would still be there and the arrow would be spared — counted, it says the
        // caret was read where the key left it.
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        // End: back where the writing is. No jump, and the trip of the arrows is spent.
        await page.keyboard.press('End');
        await page.keyboard.type(' et la suite', { delay: 15 });
        // A click in the empty part of the field, below the text, puts the caret at its end.
        await page.click('#copie', { position: { x: 580, y: 100 } });
        await page.keyboard.press('Backspace');
        await page.waitForTimeout(SENT);

        const windows = await queued(chrome);
        assert.equal(total(windows, 'jumps'), 3, 'only the three arrows are jumps');
        assert.equal(total(windows, 'reformulations'), 0, 'writing at the end is not reformulating');
        assert.equal(total(windows, 'corrections'), 1, 'erasing at the end is an immediate correction');
        // The gestures themselves are all in the runs.
        const runs = windows.flatMap((item) => item.window.runs);
        const sum = (kind) => runs.filter((run) => run[0] === kind).reduce((all, run) => all + run[1], 0);
        assert.equal(sum('nav'), 4, 'the four keys');
        assert.equal(sum('click'), 2, 'the two clicks');
        await page.close();
    });

    await t.test('on an added site, selecting back up from the end is still counted', async () => {
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(SITE);
        await page.waitForSelector('#riche');
        // Below the paragraph: the caret goes to the end of the contenteditable's text.
        await page.click('#riche', { position: { x: 580, y: 100 } });
        await page.keyboard.type(' Et une autre.', { delay: 15 });
        await page.keyboard.press('Shift+Home');
        await page.keyboard.type('Remplacee.', { delay: 15 });
        await page.waitForTimeout(SENT);

        const windows = await queued(chrome);
        assert.equal(total(windows, 'jumps'), 1, 'the click at the end is none, the selection is one');
        assert.equal(total(windows, 'reformulations'), 1, 'the selected span, replaced');
        await page.close();
    });

    // `counts.rewrites` (docs/mesures.md, "La matière réécrite") reads the text an erase key is
    // about to take out — at the caret, on the keydown, before the browser acts. The doubles of
    // the unit suite say what the sensor does with that character; only a browser says the
    // character is the right one, in a textarea's value as in a contenteditable's nodes.
    await t.test('on an added site, a word erased and replaced by another is rewritten matter', async () => {
        for (const field of ['#copie', '#riche']) {
            await clearQueue(chrome);
            const page = await chrome.context.newPage();
            await page.goto(SITE);
            await page.waitForSelector(field);
            await page.click(field, { position: { x: 580, y: 100 } });
            await page.keyboard.type(' Cependant', { delay: 15 });
            for (let i = 0; i < 9; i++) await page.keyboard.press('Backspace', { delay: 15 });
            await page.keyboard.type('Mais', { delay: 15 });
            // The caret leaves: the replacement is the four letters typed over the nine erased.
            await page.keyboard.press('Home');
            // The same word erased and typed again is a typo's repair, not another wording.
            await page.keyboard.press('End');
            for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace', { delay: 15 });
            await page.keyboard.type('Mais', { delay: 15 });
            await page.waitForTimeout(SENT);

            const windows = await queued(chrome);
            assert.ok(windows.length > 0 && windows.every((item) => 'rewrites' in item.window.counts), `${field}: the key, in every window`);
            assert.equal(windows.reduce((sum, item) => sum + item.window.counts.rewrites, 0), 9 + 4, field);
            await page.close();
        }
    });

    // A service worker is stopped whenever the browser likes, and a content script already in
    // a page outlives it. The suspension must still reach that page: written from one of our
    // windows while the worker is down, it wakes the worker, which tells the tab.
    await t.test('a sensor already running hears a suspension after the worker restarted', async () => {
        await clearQueue(chrome);
        const page = await chrome.context.newPage();
        await page.goto(PROJECT);
        await page.click('.cm-content');
        await chrome.worker.evaluate(() => { /** @type {any} */ (globalThis).certimensHostMarker = true; });
        await stopWorker(chrome, page);
        const options = await chrome.context.newPage();
        await options.goto(`chrome-extension://${chrome.id}/options.html`);
        await options.evaluate(() => chrome.storage.local.set({ paused: true }));
        await chrome.refreshWorker();
        assert.equal(await chrome.worker.evaluate(() => typeof /** @type {any} */ (globalThis).certimensHostMarker),
            'undefined', 'the worker was never stopped');
        await page.waitForTimeout(500);
        await page.bringToFront();
        await page.click('.cm-content');
        await page.keyboard.type('Rien de ceci ne doit etre compte.', { delay: 10 });
        await page.waitForTimeout(SENT);
        assert.deepEqual(await queued(chrome), [], 'a suspended sensor still sent a window');
        await options.evaluate(() => chrome.storage.local.set({ paused: false }));
        await options.close();
        await page.close();
    });

    // The negative of the injection test, and the one that matters for the student: the same
    // page served from an address the manifest does not name must be measured by nobody.
    await t.test('the sensor stays out of a page the manifest does not name', async () => {
        await chrome.context.route('https://example.org/**', (route) =>
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: FIXTURE }));
        const page = await chrome.context.newPage();
        await page.goto('https://example.org/project/abcdef0123456789abcdef01');
        await page.waitForSelector('.cm-content');
        const answer = await chrome.worker.evaluate(async () => {
            const [tab] = await chrome.tabs.query({ url: 'https://example.org/*' });
            try {
                return await chrome.tabs.sendMessage(tab.id, { type: 'CERTIMENS_ACTIVE_DOC' });
            } catch {
                return null;
            }
        });
        assert.ok(!answer, 'the sensor answered on a page the manifest does not name');
        await page.close();
    });
});
