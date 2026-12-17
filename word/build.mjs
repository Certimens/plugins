// Builds the Word add-in: dist/word/, the site published on GitHub Pages, and
// dist/word-localhost.xml, the same manifest pointing at https://localhost:3000 (make serve).
//
// Everything the add-in serves lives in src/: the site is that folder, plus the licence.
//
// The **manifest is installed on the student's machine** and freezes five URLs —
// taskpane.html and the four icons — so those keep a stable address, for ever: moving one of
// them would mean redeploying a manifest to everyone (AppSource review, or the tenant's
// admin), which is exactly what serving from Pages avoids.
//
// Every address is stable, and the cache is dealt with at run time rather than in the URLs:
// the site publishes **version.txt**, and an inline script at the top of the pane compares it
// with the build written into the page. A mismatch — or a throw while the files load — makes
// the pane re-fetch everything past the caches, once. The note in taskpane.html says why it
// has to be inline, and why the guard matters more than the feature.
//
// GitHub Pages does not let a repository set Cache-Control (everything is served max-age=600,
// and that cannot be changed), and Word keeps a cache of its own on top: the recovery is what
// replaces the header we cannot set.
// src/ui.css, src/ui.js, src/i18n.js, src/report.js, src/fonts/ and three of the icons are
// symbolic links into the browser extension — the agents share one stylesheet, one window and
// one dictionary. The copy
// below dereferences them, so the published site carries real files.
//
// Versions come from git, one tag per agent:
//   --release word-vX.Y.Z  the tag drives the manifest (used by the release workflow);
//   otherwise              the last word tag plus the current commit, e.g. 1.4.2-a9085f3.
// Office wants four numbers, and cannot carry the commit: the traceable label goes to
// dist/VERSION and to the landing page.
//
// Usage: node build.mjs [--release word-vX.Y.Z]

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'src');
const dist = join(here, 'dist');
const BASE_URL = baseUrl(process.env.WORD_BASE_URL || 'https://certimens.fr/plugins/word');
const DEV_URL = 'https://localhost:3000';

function fail(message) {
    console.error(message);
    process.exit(1);
}

// Where the site is served, pasted as it is into the manifest — an XML file every student
// installs. An https address made of a host and plain folders, and nothing that would mean
// something else there; the local one is written separately.
function baseUrl(value) {
    const url = value.replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~-]+)*$/.test(url)) {
        fail(`WORD_BASE_URL=${value}: expected an https address, https://host/folder.`);
    }
    return url;
}

// The site is src/, and the licence that has to travel with it. What is published is decided
// by where a file sits, not by a list of exceptions kept up to date by hand.
const ALSO_SHIPPED = ['LICENSE', 'NOTICE'];

// The site carries real files, never the links this folder is made of. cpSync is no help: even
// with dereference it recreates a nested link, with its target rewritten as an absolute path.
// statSync and copyFileSync both follow a link, so each entry lands as what it really is.
function copy(from, to) {
    if (statSync(from).isDirectory()) {
        mkdirSync(to, { recursive: true });
        for (const entry of readdirSync(from)) copy(join(from, entry), join(to, entry));
    } else {
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
    }
}

function git(...args) {
    try {
        return execFileSync('git', args, { cwd: here, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
        return ''; // not a git checkout, or no tag yet
    }
}

// This agent's release tags, and no others: a tag on another agent must not version this
// package, or its store would receive a number that jumped for someone else's reason.
const TAG_PREFIX = 'word-v';

// Strips the prefix from a release tag, and refuses another agent's. `v1.5.0` and `1.5.0` are
// accepted too: typed by hand, they can only mean this agent's build.
function versionOfTag(tag) {
    const owner = /^([a-z]+)-v/.exec(tag);
    if (owner && `${owner[1]}-v` !== TAG_PREFIX) {
        fail(`Tag ${tag}: that is agent ${owner[1]}'s tag, not this one's (expected: ${TAG_PREFIX}X.Y.Z).`);
    }
    return (tag.startsWith(TAG_PREFIX) ? tag.slice(TAG_PREFIX.length) : tag).replace(/^v/, '');
}

// A version as the pages and the manifest take it. It is pasted into the inline script of
// taskpane.html, and a tag may be called anything: whatever is not three numbers stops the build,
// whether it was given or found in the checkout.
function checkedVersion(version, tag) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`Tag ${tag}: version expected as ${TAG_PREFIX}X.Y.Z.`);
    return version;
}

function resolveVersion() {
    const index = process.argv.indexOf('--release');
    const tag = index === -1 ? '' : (process.argv[index + 1] || '');
    if (tag) {
        const version = checkedVersion(versionOfTag(tag), tag);
        return { version, label: version, tagged: true };
    }
    // No tag for this agent in the checkout: 0.0.0 says as much, and the label still carries
    // the commit. --match keeps the four other agents' tags out of the answer.
    const lastTag = git('describe', '--tags', '--abbrev=0', '--match', `${TAG_PREFIX}*`);
    const version = lastTag ? checkedVersion(versionOfTag(lastTag), lastTag) : '0.0.0';
    const commit = git('rev-parse', '--short', 'HEAD');
    return { version, label: commit ? `${version}-${commit}` : version, tagged: Boolean(lastTag) };
}

const { version, label, tagged } = resolveVersion();

// Office wants four numbers, and **refuses anything below 1.0** — its validator answers
// "manifest version too low". A checkout with no tag has no version to claim, so the four
// other agents build 0.0.0; here that would produce a manifest Microsoft rejects, and
// `make lint-manifest` would fail on every branch. The manifest therefore carries the lowest
// version Office accepts, while dist/VERSION keeps saying the truth, 0.0.0 and the commit.
// A real tag is never rewritten: tagging v0.x fails the validation, loudly, which is right —
// an add-in Office will publish has to be 1.0 or above.
const manifestVersion = tagged ? version : '1.0.0';
const manifest = (baseUrl) => readFileSync(join(source, 'manifest.xml'), 'utf8')
    .replaceAll('{{BASE_URL}}', baseUrl)
    .replaceAll('{{VERSION}}', `${manifestVersion}.0`);

rmSync(dist, { recursive: true, force: true });
const site = join(dist, 'word');
copy(source, site);
for (const file of ALSO_SHIPPED) copy(join(here, file), join(site, file));

writeFileSync(join(site, 'manifest.xml'), manifest(BASE_URL));
// The add-in names itself and its build to the engine on every call (`agentDeclaration`), and
// this is where the build is stamped in. A checkout keeps the placeholder, which the agent reads
// as "I do not know my own build" and sends its kind alone.
writeFileSync(join(site, 'agent.js'),
    readFileSync(join(source, 'agent.js'), 'utf8').replaceAll('{{VERSION}}', label));
// The build the pane compares with version.txt (its inline cache recovery), and the one it
// announces once after an update (`data-build`). No version goes into an asset's address: every
// address is stable, and the cache is dealt with at run time.
writeFileSync(join(site, 'taskpane.html'),
    readFileSync(join(source, 'taskpane.html'), 'utf8').replaceAll('{{VERSION}}', label));
// Landing page: GitHub Pages serves no directory listing, so the site's root needs one file.
writeFileSync(join(site, 'index.html'),
    readFileSync(join(source, 'index.html'), 'utf8').replaceAll('{{VERSION}}', label));
// What the pane compares itself against. Read with `cache: 'no-store'`, so it is always the
// build actually online.
writeFileSync(join(site, 'version.txt'), label + '\n');
writeFileSync(join(dist, 'word-localhost.xml'), manifest(DEV_URL));
writeFileSync(join(dist, 'VERSION'), label + '\n');
console.log(`word/dist/word/ (${label}, ${BASE_URL})`);
