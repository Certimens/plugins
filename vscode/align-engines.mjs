// Sets engines.vscode to the version of @types/vscode, so the two never disagree.
//
// The types describe the API of one editor release, and vsce refuses to package types newer
// than the minimum the manifest declares: raising one is raising the other. The types are the
// side that moves — `make update` and Dependabot both raise them to the latest — and this script
// makes the manifest follow (`npm run align:engines`, run by `make update`, and by hand on a
// Dependabot PR that raises the types). Raising the minimum drops the
// students whose editor is older: that is the accepted price of following the latest API.
//
// It reads and writes package.json only — package-lock.json does not record engines — and
// installs nothing, so it runs the same on a fresh checkout.

import { readFileSync, writeFileSync } from 'node:fs';

const file = 'package.json';
const text = readFileSync(file, 'utf8');
const manifest = JSON.parse(text);
const types = manifest.devDependencies?.['@types/vscode'];

// Versions are exact in this repository; anything else is not a version to copy into a manifest.
if (!/^\d+\.\d+\.\d+$/.test(types ?? '')) {
    console.error(`@types/vscode: exact X.Y.Z expected in ${file}, found ${JSON.stringify(types)}.`);
    process.exit(1);
}

const wanted = `^${types}`;
if (manifest.engines.vscode === wanted) {
    console.log(`engines.vscode already ${wanted}.`);
} else {
    console.log(`engines.vscode: ${manifest.engines.vscode} → ${wanted}`);
    manifest.engines.vscode = wanted;
    writeFileSync(file, JSON.stringify(manifest, null, 2) + (text.endsWith('\n') ? '\n' : ''));
}
