// What the .vsix would carry, asked of vsce itself (`vsce ls`), against the exact list.
//
// This folder is packaged as it is, with no intermediate copy: .vscodeignore alone decides. A
// file missing here breaks the extension at the student's; one too many is published.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const PACKAGED = [
    'LICENSE',
    'NOTICE',
    'README.md',
    'package.json',
    'package.nls.en.json',
    'package.nls.json',
    'src/engine.js',
    'src/extension.js',
    'src/i18n.js',
    'src/media/fonts/LICENSE',
    'src/media/fonts/plus-jakarta-sans-latin-400-normal.woff2',
    'src/media/fonts/plus-jakarta-sans-latin-600-normal.woff2',
    'src/media/fonts/plus-jakarta-sans-latin-700-normal.woff2',
    'src/media/fonts/plus-jakarta-sans-latin-800-normal.woff2',
    'src/media/icon128.png',
    'src/media/certimens-icons.woff',
    'src/media/shield.svg',
    'src/media/ui.css',
    'src/panel.js',
    'src/queue-file.js',
    'src/sensor.js',
    'src/statement.js',
];

test('the package holds what ships, and nothing else', () => {
    // The options of build.mjs that decide which files are looked at.
    const listed = execFileSync(process.execPath,
        ['node_modules/@vscode/vsce/vsce', 'ls', '--no-dependencies', '--follow-symlinks'], { cwd: root, encoding: 'utf8' });
    assert.deepEqual(listed.split('\n').filter(Boolean).sort(), [...PACKAGED].sort());
});
