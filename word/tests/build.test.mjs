// What the build refuses to paste into the pages it writes (build.mjs).
//
// A tag may be called anything, and the version read from it lands in an inline script; the
// address of the site lands in a manifest installed on every student's machine. Each refusal
// happens before dist/ is touched, so running these leaves a built site as it was.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUILD = fileURLToPath(new URL('../build.mjs', import.meta.url));
const build = (args = [], env = {}) => spawnSync(process.execPath, [BUILD, ...args],
    { env: { ...process.env, ...env }, encoding: 'utf8' });

test('a version is three numbers, whoever gives it', async (t) => {
    for (const tag of ['word-v1.2.0-rc1', 'word-v1.2', 'word-v1.2.3.4', "word-v1.2.3';alert(1)//", 'browser-v1.2.3']) {
        await t.test(`--release ${tag}`, () => {
            const { status, stderr } = build(['--release', tag]);
            assert.equal(status, 1);
            assert.match(stderr, /word-vX\.Y\.Z/);
        });
    }

    await t.test('found in the checkout', () => {
        const repo = mkdtempSync(join(tmpdir(), 'certimens-word-'));
        const env = {
            GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
            GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.test',
        };
        const git = (...args) => execFileSync('git', args, { cwd: repo, env: { ...process.env, ...env }, stdio: 'ignore' });
        try {
            git('init');
            git('commit', '--allow-empty', '-m', 'x');
            git('tag', "word-v1.0.0';alert(1);'");
            const { status, stderr } = build([], env);
            assert.equal(status, 1);
            assert.match(stderr, /version expected as word-vX\.Y\.Z/);
        } finally {
            rmSync(repo, { recursive: true, force: true });
        }
    });
});

test('the site is an https address and nothing else', () => {
    for (const url of ['http://certimens.fr/plugins/word', 'https://certimens.fr/"/><x', 'https://user@certimens.fr/word',
        'https://certimens.fr/word?a=1', 'javascript:alert(1)']) {
        const { status, stderr } = build([], { WORD_BASE_URL: url });
        assert.equal(status, 1, url);
        assert.match(stderr, /WORD_BASE_URL/);
    }
});
