// The window the popup, the options page and the Word task pane share (src/ui.js) — the part of
// it that says what the engine knew and no agent showed: the token's end date, the exemption from
// measurement, the queue and the delay the engine asked for, and what it holds of the document.
//
// Loaded with the real dictionary in front, as every page does: what is pinned here is the
// sentence the student reads, and above all the cases where there must be none. Everything these
// functions are handed comes from a server whose address the student may change.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, load, officeGlobals } from './helpers/sandbox.mjs';

const EXPOSE = ['t', 'setLanguage', 'instantOf', 'formatHour', 'formatSince', 'tokenWarning', 'showAccountNotices',
    'syncLines', 'showSync', 'lastReceivedAt', 'showReceived', 'confirmLogout',
    'showMessage', 'clearMessage', 'keepFocus', 'markInvalid', 'flagEngineUrl',
    'assignmentOpen', 'assignmentLabel', 'renderAssignments',
    'formatSize', 'statementNotice', 'showStatementFor', 'wireStatement', 'attachmentRefusal',
    'setAgentKind', 'examTools', 'examNotice', 'errorText'];

// An element, reduced to what ui.js does with one. `writes` counts the times its text was set:
// a status line rewritten with the sentence it already holds is read out again.
function fakeElement(page, id = '') {
    let text = '';
    const el = {
        id,
        hidden: false,
        children: [],
        writes: 0,
        onclick: null,
        onkeydown: null,
        // What a screen reader is told of the element, and in which order: `log` keeps every
        // write, attribute or text, as it happened.
        attributes: {},
        log: [],
        listeners: {},
        classes: new Set(),
        classList: { toggle: (name, on) => (on ? el.classes.add(name) : el.classes.delete(name)) },
        setAttribute(name, value) {
            el.attributes[name] = String(value);
            el.log.push(`${name}=${value}`);
        },
        removeAttribute(name) {
            delete el.attributes[name];
        },
        addEventListener(type, fn) {
            el.listeners[type] = fn;
        },
        // No tree here: an element is "inside something hidden" when it is hidden itself.
        closest: (selector) => (selector === '[hidden]' && el.hidden ? el : null),
        get textContent() {
            return text;
        },
        set textContent(value) {
            text = String(value);
            el.writes++;
            el.log.push(`text=${text}`);
        },
        replaceChildren(...children) {
            el.children = children;
            el.writes++;
        },
        focus() {
            page.focused = el;
        },
    };
    return el;
}

// `absent`: ids the page does not have — getElementById answers null for them, as it does.
function ui({ language = 'fr', absent = [] } = {}) {
    // `holdsKeyboard`: whether this window has the focus at all (document.hasFocus).
    const page = { focused: null, holdsKeyboard: true };
    const elements = new Map();
    const element = (id) => {
        if (absent.includes(id)) return null;
        if (!elements.has(id)) elements.set(id, fakeElement(page, id));
        return elements.get(id);
    };
    const globals = {
        ...officeGlobals(clock()),
        document: { getElementById: element, createElement: () => fakeElement(page), hasFocus: () => page.holdsKeyboard },
    };
    const internals = load([new URL('../src/i18n.js', import.meta.url), new URL('../src/ui.js', import.meta.url)],
        { globals, expose: EXPOSE });
    internals.setLanguage(language);
    return { internals, element, page };
}

const hour = (at, locale = 'fr-FR') => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
// Midday, so that "today" does not depend on the zone the tests run in.
const NOW = new Date(2026, 11, 10, 12, 0, 0).getTime();
const MINUTE = 60 * 1000;

test('ui.js runs in a task pane too: nothing of one host alone', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8')
        .split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    assert.ok(!/\bchrome\.|\bOffice\.|\bWord\./.test(source));
    assert.ok(!/innerHTML|insertAdjacentHTML/.test(source), 'what the engine sends is text, never markup');
});

test('the token about to expire', async (t) => {
    await t.test('a number of days, then today and tomorrow in their own words', () => {
        const { internals } = ui();
        assert.match(internals.tokenWarning(14), /expire dans 14 jours/);
        assert.match(internals.tokenWarning(2), /expire dans 2 jours/);
        assert.match(internals.tokenWarning(1), /aujourd'hui ou demain/);
        assert.match(internals.tokenWarning(0), /aujourd'hui ou demain/);
    });

    await t.test('nothing to say is nothing said', () => {
        const { internals } = ui();
        for (const days of [null, undefined, -1, 3.5, '3', NaN]) assert.equal(internals.tokenWarning(days), '', String(days));
    });

    await t.test('in English for an English account', () => {
        const { internals } = ui({ language: 'en' });
        assert.match(internals.tokenWarning(5), /expires in 5 days/);
    });

    await t.test('the line stays as long as it is true, and goes when it is not', () => {
        const { internals, element } = ui();
        internals.showAccountNotices({ tokenDays: 5, exempt: false });
        assert.match(element('tokenAlert').textContent, /5 jours/);
        assert.equal(element('exemptAlert').textContent, '');
        const writes = element('tokenAlert').writes;
        internals.showAccountNotices({ tokenDays: 5, exempt: false });
        assert.equal(element('tokenAlert').writes, writes, 'a status line is not rewritten with what it says');
        // Paired again: the new token is not about to expire.
        internals.showAccountNotices({ tokenDays: null, exempt: false });
        assert.equal(element('tokenAlert').textContent, '');
        internals.showAccountNotices(null);
        assert.equal(element('tokenAlert').textContent, '');
    });
});

test('an account exempt from measurement', async (t) => {
    await t.test('says so, for as long as the engine does', () => {
        const { internals, element } = ui();
        internals.showAccountNotices({ tokenDays: null, exempt: true });
        assert.match(element('exemptAlert').textContent, /dispensé de mesure : rien n'est envoyé/);
        internals.showAccountNotices({ tokenDays: null, exempt: false });
        assert.equal(element('exemptAlert').textContent, '');
    });

    await t.test('and never reads "up to date", whatever the sending state', () => {
        const { internals } = ui();
        for (const state of ['synced', 'idle', 'offline']) {
            const { lines, canSend } = internals.syncLines({ state, queued: 2, since: NOW - MINUTE, exempt: true }, NOW);
            assert.deepEqual([...lines], [], state);
            assert.equal(canSend, false);
        }
    });
});

test('the queue made visible', async (t) => {
    await t.test('how many wait, and since when: an hour of today', () => {
        const { internals } = ui();
        const since = NOW - 20 * MINUTE;
        const { lines, canSend } = internals.syncLines({ state: 'idle', queued: 3, since }, NOW);
        assert.deepEqual([...lines], [`Mesures en attente : 3, depuis ${hour(since)}`]);
        assert.equal(canSend, true);
    });

    await t.test('a date and an hour once it is no longer today', () => {
        const { internals } = ui();
        const since = NOW - 26 * 60 * MINUTE;
        const text = internals.formatSince(since, NOW);
        assert.equal(text, new Date(since).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
        assert.notEqual(text, hour(since));
    });

    await t.test('"send now" only when something waits', () => {
        const { internals, element } = ui();
        internals.showSync({ state: 'synced', queued: 0 }, NOW);
        assert.equal(element('sendNow').hidden, true);
        assert.deepEqual(element('sync').children.map((line) => line.textContent), ['Mesures à jour.']);
        internals.showSync({ state: 'offline', queued: 1, since: NOW - MINUTE }, NOW);
        assert.equal(element('sendNow').hidden, false);
    });

    await t.test('an engine out of reach: the state, then the count — said once', () => {
        const { internals } = ui();
        const since = NOW - 5 * MINUTE;
        const { lines } = internals.syncLines({ state: 'offline', queued: 4, since }, NOW);
        assert.equal(lines.length, 2);
        assert.match(lines[0], /Moteur injoignable/);
        assert.equal(lines[1], `Mesures en attente : 4, depuis ${hour(since)}`);
        assert.equal(lines.join(' ').match(/en attente/g).length, 1);
    });

    await t.test('a head whose instant cannot be read keeps the count and drops the "since"', () => {
        const { internals } = ui();
        for (const since of [null, undefined, 0, -5, NaN, 'hier']) {
            const { lines, canSend } = internals.syncLines({ state: 'idle', queued: 2, since }, NOW);
            assert.deepEqual([...lines], ['2 mesure(s) en attente.'], String(since));
            assert.equal(canSend, true);
        }
    });

    await t.test('suspended: what was measured before still leaves, and can be sent now', () => {
        const { internals } = ui();
        const { lines, canSend } = internals.syncLines({ state: 'offline', queued: 2, since: NOW - MINUTE, paused: true }, NOW);
        assert.equal(lines.length, 1);
        assert.match(lines[0], /d’avant la pause/);
        assert.equal(canSend, true);
    });

    await t.test('a refused document and a measurement that could not be kept are said', () => {
        const { internals } = ui();
        const refused = { count: 1, message: 'no' };
        for (const paused of [false, true]) {
            const { lines } = internals.syncLines({ state: 'synced', queued: 2, since: NOW - MINUTE, paused, refused }, NOW);
            assert.match(lines.at(-1), /refuse de créer : 1 \(no\)/);
        }
        const { lines } = internals.syncLines({ state: 'synced', queued: 0, storageFailed: true }, NOW);
        assert.equal(lines.length, 1, 'never "up to date" beside it');
        assert.match(lines[0], /pas pu enregistrer/);
    });

    await t.test('the line is drawn again only when it says something else', () => {
        const { internals, element } = ui();
        const view = { state: 'offline', queued: 1, since: NOW - MINUTE };
        internals.showSync(view, NOW);
        const writes = element('sync').writes;
        internals.showSync({ ...view }, NOW);
        assert.equal(element('sync').writes, writes);
        internals.showSync({ ...view, queued: 2 }, NOW);
        assert.equal(element('sync').writes, writes + 1);
    });

    await t.test('nobody signed in draws nothing', () => {
        const { internals, element } = ui();
        internals.showSync(null, NOW);
        assert.equal(element('sendNow').hidden, true);
        assert.deepEqual(element('sync').children, []);
    });
});

test('a delay the engine asked for', async (t) => {
    await t.test('the line says a retry is scheduled, and when', () => {
        const { internals } = ui();
        const retryAt = NOW + 7 * MINUTE;
        const since = NOW - MINUTE;
        const { lines, canSend } = internals.syncLines({ state: 'offline', queued: 1, since, retryAt }, NOW);
        assert.deepEqual([...lines], [`Certimens demande d'attendre : nouvel essai à ${hour(retryAt)}.`,
            `Mesures en attente : 1, depuis ${hour(since)}`]);
        assert.equal(canSend, true, 'a person may still ask');
    });

    await t.test('a delay that has gone by is not announced', () => {
        const { internals } = ui();
        const { lines } = internals.syncLines({ state: 'offline', queued: 0, retryAt: NOW - 1 }, NOW);
        assert.ok(!lines.join(' ').includes('nouvel essai'));
    });
});

test('what the engine received of the document', async (t) => {
    await t.test('the latest valid end among the points, wherever it sits in the list', () => {
        const { internals } = ui();
        const last = internals.lastReceivedAt({ recent_metrics: [
            { start: '2026-12-10T08:00:00Z', end: '2026-12-10T08:00:05Z', type: 'keystrokes', value: 3 },
            { start: '2026-12-10T09:00:00Z', end: '2026-12-10T09:00:05.250Z', type: 'keystrokes', value: 2 },
            // Half past nine there is half past eight here: the offset is read, not the digits.
            { start: '2026-12-10T09:30:00Z', end: '2026-12-10T09:30:05+01:00', type: 'keystrokes', value: 1 },
        ] });
        assert.equal(last, Date.parse('2026-12-10T09:00:05.250Z'));
    });

    await t.test('absent, empty or unreadable: no line, never "none"', () => {
        const { internals, element } = ui();
        const unreadable = [undefined, null, {}, { recent_metrics: null }, { recent_metrics: [] },
            { recent_metrics: 'yesterday' }, { recent_metrics: { end: '2026-12-10T08:00:05Z' } },
            { recent_metrics: [null, 7, 'x', {}, { end: 1765353605000 }, { end: 'soon' }, { end: '2026' }, { end: '1.5' }] }];
        for (const file of unreadable) {
            assert.equal(internals.lastReceivedAt(file), null, JSON.stringify(file));
            internals.showReceived(file);
            assert.equal(element('lastReceived').hidden, true);
            assert.equal(element('lastReceived').textContent, '');
        }
    });

    await t.test('one readable point among unreadable ones is enough', () => {
        const { internals } = ui();
        assert.equal(internals.lastReceivedAt({ recent_metrics: [{ end: 'x' }, { end: '2026-12-10T08:00:05Z' }, null] }),
            Date.parse('2026-12-10T08:00:05Z'));
    });

    await t.test('the line gives a local date and hour', () => {
        const { internals, element } = ui();
        internals.showReceived({ recent_metrics: [{ end: '2026-12-10T08:00:05Z' }] });
        assert.equal(element('lastReceived').hidden, false);
        assert.equal(element('lastReceived').textContent, 'Dernière mesure reçue par Certimens : '
            + new Date('2026-12-10T08:00:05Z').toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }));
    });

    await t.test('an archived document says so, on a date and on nothing else', () => {
        const { internals, element } = ui();
        internals.showReceived({ archived_at: '2026-11-02T09:00:00Z' });
        assert.equal(element('archived').textContent, 'Ce document est archivé dans votre espace Certimens.');
        for (const archived of [undefined, null, '', true, 1, 'yes', '2026', {}]) {
            internals.showReceived({ archived_at: archived });
            assert.equal(element('archived').textContent, '', JSON.stringify(archived));
        }
    });
});

test('signing out with measurements still waiting', async (t) => {
    await t.test('nothing waiting: yes at once, and nothing shown', async () => {
        const { internals, element } = ui();
        element('logoutConfirm').hidden = true;
        assert.equal(await internals.confirmLogout(0), true);
        assert.equal(element('logoutConfirm').hidden, true);
    });

    await t.test('the question states the number, and focus goes to the answer that keeps everything', async () => {
        const { internals, element, page } = ui();
        element('logoutConfirm').hidden = true;
        const answer = internals.confirmLogout(3);
        assert.equal(element('logoutConfirm').hidden, false);
        assert.match(element('logoutConfirmText').textContent, /^Mesures pas encore envoyées : 3\. Elles seront perdues/);
        assert.equal(page.focused, element('logoutNo'));
        element('logoutYes').onclick();
        assert.equal(await answer, true);
        assert.equal(element('logoutConfirm').hidden, true);
        assert.equal(page.focused, element('logout'), 'focus goes back where it came from');
    });

    await t.test('"cancel" and Escape both answer no', async () => {
        const { internals, element } = ui();
        const first = internals.confirmLogout(1);
        element('logoutNo').onclick();
        assert.equal(await first, false);
        const second = internals.confirmLogout(1);
        element('logoutConfirm').onkeydown({ key: 'Enter' });
        assert.equal(element('logoutConfirm').hidden, false, 'another key is not an answer');
        element('logoutConfirm').onkeydown({ key: 'Escape' });
        assert.equal(await second, false);
    });

    await t.test('asked again while the question is up, the first asking is answered no', async () => {
        const { internals, element } = ui();
        const first = internals.confirmLogout(1);
        const second = internals.confirmLogout(2);
        assert.equal(await first, false);
        assert.match(element('logoutConfirmText').textContent, / : 2\./);
        element('logoutYes').onclick();
        assert.equal(await second, true);
    });
});

// --- WHAT A SCREEN READER AND A KEYBOARD ARE OWED ---
//
// None of this shows on a screenshot, which is why it is pinned here: a message nobody reads
// out, a focus dropped on the page when the button that held it is hidden, a refusal that names
// no field. What a real screen reader then says is TESTING.md's to check by ear.

test('a message is said, not only shown', async (t) => {
    await t.test('a success waits its turn, a failure interrupts — decided before the text is written', () => {
        const { internals, element } = ui();
        internals.showMessage('Document créé.', true);
        assert.deepEqual(element('message').log.slice(-2), ['aria-live=polite', 'text=Document créé.']);
        assert.ok(element('message').classes.has('ok'));
        internals.showMessage('Moteur injoignable.', false);
        assert.deepEqual(element('message').log.slice(-2), ['aria-live=assertive', 'text=Moteur injoignable.']);
        assert.ok(element('message').classes.has('error') && !element('message').classes.has('ok'));
    });

    await t.test('the pages carry the region from the start, and it is never display: none', async () => {
        const { readFileSync } = await import('node:fs');
        const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
        for (const page of ['../src/popup.html', '../src/options.html', '../../word/src/taskpane.html']) {
            const html = read(page);
            assert.match(html, /<div id="message" class="alert[^"]*" aria-live="polite" aria-atomic="true"><\/div>/, page);
            assert.match(html, /<html lang="fr">/, `${page}: a language before any script has run`);
            assert.match(html, /<title data-i18n="page\.title">[^<]+<\/title>/, `${page}: a title, translated with the page`);
            assert.match(html, /<main[ >]/, `${page}: one landmark for the content`);
            // Every field is named: a <label for>, or a label that holds it.
            for (const [, id] of html.matchAll(/<(?:input|select)[^>]*\bid="(\w+)"/g)) {
                const named = html.includes(`<label for="${id}"`)
                    || new RegExp(`<label[^>]*>(?:(?!</label>)[^])*id="${id}"`).test(html);
                assert.ok(named, `${page}: #${id} has no label`);
            }
            assert.doesNotMatch(html, /<input[^>]*type="file"[^>]*\shidden[\s>]/, `${page}: a hidden file input cannot be reached by keyboard`);
        }
        // An empty alert shrinks instead of leaving the accessibility tree: a live region that
        // comes back along with its text is not read out.
        const css = read('../src/ui.css');
        const empty = css.slice(css.indexOf('.alert:empty {'), css.indexOf('}', css.indexOf('.alert:empty {')));
        assert.ok(empty.length > 0 && !/display:\s*none/.test(empty));
        assert.match(css, /@media \(forced-colors: active\)/, 'the contrast themes get their borders back');
    });
});

test('the focus follows what replaced the control that held it', async (t) => {
    await t.test('to the first candidate on screen', () => {
        const { internals, element, page } = ui();
        element('pairStart').hidden = true;
        element('pairOpen').hidden = true;
        internals.keepFocus(element('pairStart'), 'pairOpen', 'pause');
        assert.equal(page.focused, element('pause'));
    });

    await t.test('nothing moves when the control is still there', () => {
        const { internals, element, page } = ui();
        internals.keepFocus(element('submit'), 'assignment');
        assert.equal(page.focused, null);
    });

    await t.test('nor when the window does not hold the keyboard: the student is typing elsewhere', () => {
        const { internals, element, page } = ui();
        element('pairCancel').hidden = true;
        page.holdsKeyboard = false;
        internals.keepFocus(element('pairCancel'), 'pairStart');
        assert.equal(page.focused, null, 'a pane never pulls the caret out of the document');
    });

    await t.test('nor when nothing held it, or when a candidate is not on this page', () => {
        const { internals, element, page } = ui({ absent: ['uploadDocx'] });
        internals.keepFocus(null, 'pairStart');
        internals.keepFocus({}, 'pairStart');
        assert.equal(page.focused, null);
        element('createBtn').hidden = true;
        internals.keepFocus(element('createBtn'), 'uploadDocx', 'open');
        assert.equal(page.focused, element('open'));
    });
});

test('a refusal names its field', async (t) => {
    await t.test('marked, described by the message, and cleared at the next keystroke', () => {
        const { internals, element } = ui({ absent: ['siteUrlHelp'] });
        const input = element('siteUrl');
        internals.markInvalid(input);
        assert.equal(input.attributes['aria-invalid'], 'true');
        assert.equal(input.attributes['aria-describedby'], 'message');
        input.listeners.input();
        assert.deepEqual(input.attributes, {});
    });

    await t.test('a field with a standing help keeps it, before and after', () => {
        const { internals, element } = ui();
        const input = element('engineUrl');
        internals.markInvalid(input);
        assert.equal(input.attributes['aria-describedby'], 'engineUrlHelp message');
        internals.markInvalid(input, false);
        assert.deepEqual(input.attributes, { 'aria-describedby': 'engineUrlHelp' });
    });

    await t.test('the engine address is behind a disclosure: opened, marked and focused', () => {
        const { internals, element, page } = ui();
        element('advanced').open = false;
        internals.flagEngineUrl();
        assert.equal(element('advanced').open, true);
        assert.equal(element('engineUrl').attributes['aria-invalid'], 'true');
        assert.equal(page.focused, element('engineUrl'));
    });
});

// The picker: which assignment can still be handed in, and what each line says. The test's
// clock is in 1970: a deadline in 1969 has passed, one in 2030 has not.
test('the assignment picker', async (t) => {
    const PAST = '1969-12-31T00:00:00Z';
    const FUTURE = '2030-01-01T00:00:00Z';

    await t.test('two doors: the deadline, and mine_can_hand_in — compared with false', () => {
        const { internals } = ui();
        assert.equal(internals.assignmentOpen({ deadline: FUTURE }), true, 'a field absent closes nothing');
        assert.equal(internals.assignmentOpen({ deadline: FUTURE, mine_can_hand_in: true }), true);
        assert.equal(internals.assignmentOpen({ deadline: FUTURE, mine_can_hand_in: false }), false);
        assert.equal(internals.assignmentOpen({ deadline: FUTURE, mine_can_hand_in: null }), true);
        assert.equal(internals.assignmentOpen({ deadline: PAST, mine_can_hand_in: true }), false);
    });

    await t.test('overdue first, then closed, then a timed exam, then the plain due date', () => {
        const { internals } = ui();
        const label = (a) => internals.assignmentLabel({ title: 'Mémoire', ...a });
        assert.match(label({ deadline: PAST, mine_can_hand_in: false, exam_minutes: 90 }), /échéance passée/);
        assert.equal(label({ deadline: FUTURE, mine_can_hand_in: false, exam_minutes: 90 }), 'Mémoire — fermé, rendu impossible');
        assert.match(label({ deadline: FUTURE, exam_minutes: 90 }), /^Mémoire — examen de 90 min, à passer dans l’éditeur Certimens/);
        assert.match(label({ deadline: FUTURE, exam_minutes: null }), /^Mémoire \(avant le /);
        // No deadline: no date — never the epoch read off `null`.
        assert.equal(label({ deadline: null }), 'Mémoire');
        assert.equal(label({ deadline: null, exam_minutes: 90 }), 'Mémoire — examen de 90 min, à passer dans l’éditeur Certimens');
        assert.equal(label({ deadline: null, mine_can_hand_in: false }), 'Mémoire — fermé, rendu impossible');
        assert.equal(internals.assignmentOpen({ deadline: null }), true);
        const english = ui({ language: 'en' }).internals;
        assert.equal(english.assignmentLabel({ title: 'Essay', deadline: null, exam_minutes: 45 }), 'Essay — 45-minute exam, to sit in the Certimens editor');
        assert.match(english.assignmentLabel({ title: 'Essay', deadline: FUTURE, exam_minutes: 45 }), /^Essay — 45-minute exam/);
    });

    await t.test('an exam says where it is written: here when the teacher allowed this tool', () => {
        const { internals } = ui();
        const label = (exam, deadline = null) => internals.assignmentLabel({ title: 'Partiel', deadline, exam_minutes: 90, exam });
        // The popup is the browser extension's.
        assert.equal(label({ agents: ['webapp', 'browser'] }), 'Partiel — examen de 90 min, peut s’écrire ici');
        assert.match(label({ agents: ['browser'] }, FUTURE), /^Partiel — examen de 90 min, peut s’écrire ici \(avant le /);
        // Not on the list, no list, or rules of another shape: the Certimens editor.
        for (const exam of [{ agents: ['webapp', 'word'] }, { agents: ['webapp'] }, null, undefined, {}, { agents: 'browser' }, 'browser']) {
            assert.equal(label(exam), 'Partiel — examen de 90 min, à passer dans l’éditeur Certimens', JSON.stringify(exam));
        }
        // The Word pane reads the same list against its own name.
        internals.setAgentKind('word');
        assert.equal(label({ agents: ['webapp', 'word'] }), 'Partiel — examen de 90 min, peut s’écrire ici');
        assert.equal(label({ agents: ['webapp', 'browser'] }), 'Partiel — examen de 90 min, à passer dans l’éditeur Certimens');
        // Work that is not an exam is not worded as one, whatever it carries.
        assert.equal(internals.assignmentLabel({ title: 'TP', deadline: null, exam: { agents: ['word'] } }), 'TP');
        const english = ui({ language: 'en' }).internals;
        assert.equal(english.assignmentLabel({ title: 'Midterm', deadline: null, exam_minutes: 60, exam: { agents: ['browser'] } }),
            'Midterm — 60-minute exam, can be written here');
    });

    await t.test('what a student is told of an exam before writing it in this tool', () => {
        const { internals } = ui();
        const here = 'Cette épreuve peut s’écrire ici. Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant.';
        const editor = 'Cette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant.';
        assert.equal(internals.examNotice(['webapp', 'browser']), here);
        // The default the engine reads when the rules were never set, and whatever is no list.
        for (const agents of [['webapp'], null, undefined, [], 'browser', ['excel']]) assert.equal(internals.examNotice(agents), editor, JSON.stringify(agents));
        // Other tools allowed: named as the Certimens space names them, in a fixed order.
        assert.equal(internals.examNotice(['jetbrains', 'vscode', 'webapp']),
            'Cette épreuve s’écrit avec : Éditeur Certimens, Extension VS Code, Plugin JetBrains. Écrire ici sera signalé à votre enseignant.');
        assert.equal(internals.examNotice(['word', 'libreoffice']),
            'Cette épreuve s’écrit avec : Complément Word, Extension LibreOffice Writer. Écrire ici sera signalé à votre enseignant.');
        // Word does not see the student leave the document, and says so.
        internals.setAgentKind('word');
        assert.equal(internals.examNotice(['webapp', 'word']),
            'Cette épreuve peut s’écrire ici. Les collages sont mesurés et montrés à votre enseignant ; les sorties ne sont pas mesurées.');
        assert.equal(internals.examNotice(['browser']),
            'Cette épreuve s’écrit avec : Extension de navigateur. Écrire ici sera signalé à votre enseignant.');
        const english = ui({ language: 'en' }).internals;
        assert.equal(english.examNotice(['browser']), 'This exam can be written here. Leaving the document and pasting are measured, and shown to your teacher.');
        assert.equal(english.examNotice(null), 'This exam must be written in the Certimens editor. Writing here will be flagged to your teacher.');
        assert.equal(english.examNotice(['word', 'webapp']), 'This exam must be written with: Certimens editor, Word add-in. Writing here will be flagged to your teacher.');
        english.setAgentKind('word');
        assert.equal(english.examNotice(['word']), 'This exam can be written here. Pastes are measured and shown to your teacher; exits are not measured.');
    });

    await t.test('the three states of an exam that hold a copy each have a plain sentence', () => {
        const { internals } = ui();
        const said = (code, message) => internals.errorText({ ok: false, status: 403, code, message });
        assert.equal(said('exam_locked', internals.t('error.examLocked')), 'Votre copie est verrouillée : votre enseignant doit la débloquer.');
        assert.equal(said('exam_paused', internals.t('error.examPaused')), 'L’épreuve est en pause.');
        assert.equal(said('exam_not_started', internals.t('error.examNotStarted')), 'L’épreuve n’a pas encore commencé.');
        const english = ui({ language: 'en' }).internals;
        assert.equal(english.t('error.examLocked'), 'your copy is locked: your teacher has to unlock it');
        assert.equal(english.t('error.examPaused'), 'the exam is paused');
        assert.equal(english.t('error.examNotStarted'), 'the exam has not started yet');
    });

    await t.test('a closed assignment stays listed and cannot be picked — unless it is the one answered', () => {
        const { internals, element } = ui();
        internals.renderAssignments([
            { id: 'open', title: 'A', deadline: FUTURE },
            { id: 'closed', title: 'B', deadline: FUTURE, mine_can_hand_in: false },
            { id: 'exam', title: 'C', deadline: FUTURE, exam_minutes: 60 },
            { id: 'answered', title: 'D', deadline: FUTURE, mine_can_hand_in: false },
        ], { engineId: 'engine-1', assignmentId: 'answered', frozen: false });
        const options = Object.fromEntries(element('assignment').children.slice(1).map((o) => [o.value, o.disabled]));
        assert.deepEqual(options, { open: false, closed: true, exam: false, answered: false });
    });

    await t.test('sorted by deadline, the ones without a deadline last', () => {
        const { internals, element } = ui();
        internals.renderAssignments([
            { id: 'none', title: 'Sans date', deadline: null },
            { id: 'late', title: 'B', deadline: '2031-01-01T00:00:00Z' },
            { id: 'soon', title: 'A', deadline: FUTURE },
            { id: 'also-none', title: 'Sans date non plus' },
        ], { engineId: 'engine-1', assignmentId: null, frozen: false });
        assert.deepEqual(element('assignment').children.slice(1).map((o) => o.value), ['soon', 'late', 'none', 'also-none']);
    });
});

test('the statement of the assignment', async (t) => {
    const STATEMENT = {
        title: 'Dissertation', deadline: '2026-12-18T17:00:00.000Z', examMinutes: null, examAgents: null, waiting: false,
        text: 'Rédigez deux parties.\n\n- Un\n- Deux',
        attachments: [{ id: 'att-1', name: 'sujet.pdf', size: 1536 }, { id: 'att-2', name: 'corpus.zip', size: null }],
    };
    // Every text the disclosure holds, in reading order.
    const texts = (el) => [el.textContent, ...el.children.flatMap(texts)].filter(Boolean);
    const find = (el, test) => (test(el) ? [el] : []).concat(el.children.flatMap((child) => find(child, test)));

    // Opens the disclosure on `assignmentId` and waits for what the host answered to be drawn.
    async function opened(view, res, { assignmentId = 'assign-1', open, where } = {}) {
        const asked = [];
        view.internals.wireStatement((id) => {
            asked.push(id);
            return Promise.resolve(res);
        }, open, where);
        view.internals.showStatementFor(assignmentId);
        view.element('statement').open = true;
        await view.element('statement').listeners.toggle();
        return asked;
    }

    await t.test('a document that answers no assignment shows nothing', () => {
        const view = ui();
        view.internals.showStatementFor(null);
        assert.equal(view.element('statement').hidden, true);
        view.internals.showStatementFor('assign-1');
        assert.equal(view.element('statement').hidden, false);
    });

    await t.test('opened: the title, the deadline, the text as text, the handouts by name and size', async () => {
        const view = ui();
        const asked = await opened(view, { ok: true, statement: STATEMENT }, { open: () => {} });
        assert.deepEqual(asked, ['assign-1']);
        assert.equal(view.element('statementNotice').textContent, '');
        const due = new Date(STATEMENT.deadline).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
        assert.deepEqual(texts(view.element('statementBody')), [
            'Dissertation', `À rendre avant le ${due}`, 'Rédigez deux parties.\n\n- Un\n- Deux',
            'Pièces jointes', 'sujet.pdf (2 Kio)', 'corpus.zip',
        ]);
        // The text scrolls in its box: a keyboard reaches it, and a screen reader is told what it is.
        const [text] = find(view.element('statementBody'), (el) => el.className === 'statement-text');
        assert.equal(text.tabIndex, 0);
        assert.equal(text.attributes['aria-label'], 'Énoncé');
    });

    await t.test('a timed exam says so, in the interface\'s language', async () => {
        const view = ui({ language: 'en' });
        await opened(view, { ok: true, statement: { ...STATEMENT, deadline: '', examMinutes: 90 } });
        assert.ok(texts(view.element('statementBody')).includes('90-minute exam'));
        assert.ok(texts(view.element('statementBody')).includes('Handouts'));
        assert.ok(texts(view.element('statementBody')).includes('sujet.pdf (2 KiB)'));
    });

    await t.test('an exam says, under its facts, whether it may be written in this tool', async () => {
        const view = ui();
        await opened(view, { ok: true, statement: { ...STATEMENT, examMinutes: 90, examAgents: ['webapp', 'browser'] } });
        const shown = texts(view.element('statementBody'));
        assert.equal(shown[2], 'Cette épreuve peut s’écrire ici. Quitter le document et coller un texte sont mesurés, et montrés à votre enseignant.');
        const elsewhere = ui();
        await opened(elsewhere, { ok: true, statement: { ...STATEMENT, examMinutes: 90 } });
        assert.equal(texts(elsewhere.element('statementBody'))[2], 'Cette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant.');
        // Work that is not an exam says nothing of it, whatever list it carries.
        const plain = ui();
        await opened(plain, { ok: true, statement: { ...STATEMENT, examAgents: ['browser'] } });
        assert.equal(texts(plain.element('statementBody')).some((text) => /épreuve/.test(text)), false);
    });

    await t.test('the exam has not started: said, instead of an empty statement', async () => {
        const view = ui();
        await opened(view, { ok: true, statement: { ...STATEMENT, text: '', attachments: [], waiting: true, examMinutes: 60 } });
        assert.equal(view.element('statementNotice').textContent, 'L’épreuve n’a pas encore commencé.');
    });

    await t.test('nothing written and nothing attached: said too', async () => {
        const view = ui();
        await opened(view, { ok: true, statement: { ...STATEMENT, text: '', attachments: [] } });
        assert.equal(view.element('statementNotice').textContent, 'Ce devoir n’a pas d’énoncé rédigé.');
        // Handouts alone are a statement.
        const other = ui();
        await opened(other, { ok: true, statement: { ...STATEMENT, text: '' } });
        assert.equal(other.element('statementNotice').textContent, '');
    });

    await t.test('a 404, a 403 and a failure each have their sentence, and draw nothing', async () => {
        for (const [res, sentence] of [
            [{ ok: false, status: 404, message: 'not found' }, /^Cet énoncé n’est pas disponible/],
            [{ ok: false, status: 403, code: 'agent_scope_forbidden', message: 'forbidden' }, /^L’énoncé ne peut pas être lu d’ici/],
            [{ ok: false, status: 0, message: '' }, /^Énoncé non chargé : Moteur injoignable/],
            [{ ok: false, status: 500, message: 'boom' }, /^Énoncé non chargé : Boom\.$/],
        ]) {
            const view = ui();
            await opened(view, res);
            assert.match(view.element('statementNotice').textContent, sentence);
            assert.deepEqual(view.element('statementBody').children, []);
        }
    });

    await t.test('a handout is a button where the host can open it, and opens that one', async () => {
        const view = ui();
        const pressed = [];
        await opened(view, { ok: true, statement: STATEMENT }, { open: (assignmentId, attachment) => pressed.push([assignmentId, attachment.id]) });
        const buttons = find(view.element('statementBody'), (el) => typeof el.listeners.click === 'function');
        assert.equal(buttons.length, 2);
        await buttons[1].listeners.click();
        assert.deepEqual(pressed, [['assign-1', 'att-2']]);
        assert.equal(buttons[1].disabled, false, 'and can be pressed again');
    });

    await t.test('where it cannot, the handouts are named and the window says where they open', async () => {
        const view = ui();
        await opened(view, { ok: true, statement: STATEMENT }, { where: (id) => `https://engine.test/assignments/${id}` });
        assert.equal(find(view.element('statementBody'), (el) => typeof el.listeners.click === 'function').length, 0);
        const lines = texts(view.element('statementBody'));
        assert.ok(lines.includes('Les pièces jointes s’ouvrent depuis le devoir, dans votre espace Certimens.'));
        const [link] = find(view.element('statementBody'), (el) => !!el.href);
        assert.equal(link.href, 'https://engine.test/assignments/assign-1');
        assert.equal(link.rel, 'noopener');
    });

    await t.test('closed, it asks nothing; reopened, it asks again', async () => {
        const view = ui();
        const asked = await opened(view, { ok: true, statement: STATEMENT });
        view.element('statement').open = false;
        await view.element('statement').listeners.toggle();
        view.element('statement').open = true;
        await view.element('statement').listeners.toggle();
        assert.deepEqual(asked, ['assign-1', 'assign-1']);
    });

    await t.test('the same assignment redrawn leaves it open; another closes it and empties it', async () => {
        const view = ui();
        await opened(view, { ok: true, statement: STATEMENT });
        view.internals.showStatementFor('assign-1');
        assert.equal(view.element('statement').open, true);
        assert.ok(view.element('statementBody').children.length > 0);
        view.internals.showStatementFor('assign-2');
        assert.equal(view.element('statement').open, false);
        assert.deepEqual(view.element('statementBody').children, []);
    });

    await t.test('an answer that lands after the window moved on is not drawn', async () => {
        const view = ui();
        let answer;
        view.internals.wireStatement(() => new Promise((resolve) => { answer = resolve; }));
        view.internals.showStatementFor('assign-1');
        view.element('statement').open = true;
        const drawing = view.element('statement').listeners.toggle();
        assert.equal(view.element('statementNotice').textContent, 'Chargement de l’énoncé…');
        view.internals.showStatementFor('assign-2');
        answer({ ok: true, statement: STATEMENT });
        await drawing;
        assert.deepEqual(view.element('statementBody').children, []);
    });

    await t.test('a host that throws is a failure said, not a disclosure stuck loading', async () => {
        const view = ui();
        view.internals.wireStatement(() => Promise.reject(new Error('port closed')));
        view.internals.showStatementFor('assign-1');
        view.element('statement').open = true;
        await view.element('statement').listeners.toggle();
        assert.match(view.element('statementNotice').textContent, /^Énoncé non chargé : Moteur injoignable \(port closed\)/);
    });

    await t.test('a handout refused: the exam not started has its own words', () => {
        const { internals } = ui();
        assert.equal(internals.attachmentRefusal({ ok: false, status: 403, code: 'exam_not_started' }), 'L’épreuve n’a pas encore commencé.');
        assert.match(internals.attachmentRefusal({ ok: false, status: 500, message: 'boom' }), /^Pièce jointe non ouverte : Boom\.$/);
    });

    await t.test('sizes, in the units of the Certimens space', () => {
        const { internals } = ui();
        assert.equal(internals.formatSize(0), '0 o');
        assert.equal(internals.formatSize(1023), '1\u202f023 o');
        assert.equal(internals.formatSize(2048), '2 Kio');
        assert.equal(internals.formatSize(15 * 1024 * 1024), '15 Mio');
        assert.equal(internals.formatSize(1.25 * 1024 * 1024), '1,3 Mio');
    });
});
