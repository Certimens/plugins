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
    'syncLines', 'showSync', 'lastReceivedAt', 'showReceived', 'confirmLogout'];

// An element, reduced to what ui.js does with one. `writes` counts the times its text was set:
// a status line rewritten with the sentence it already holds is read out again.
function fakeElement(page) {
    let text = '';
    const el = {
        hidden: false,
        children: [],
        writes: 0,
        onclick: null,
        onkeydown: null,
        get textContent() {
            return text;
        },
        set textContent(value) {
            text = String(value);
            el.writes++;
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

function ui({ language = 'fr' } = {}) {
    const page = { focused: null };
    const elements = new Map();
    const element = (id) => {
        if (!elements.has(id)) elements.set(id, fakeElement(page));
        return elements.get(id);
    };
    const globals = {
        ...officeGlobals(clock()),
        document: { getElementById: element, createElement: () => fakeElement(page) },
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
