#!/usr/bin/env python3
"""What checks the checker: `check-coherence.py`, run over a tree broken on purpose.

`make check` is made of regular expressions read over five code bases in three languages. That
kind of check fails in one direction only: an expression that no longer matches — a constant
moved to another file, a helper renamed, a table reworded — does not raise, it finds nothing,
and "nothing diverges" is exactly what the script prints when all is well. The day it goes
blind it goes green.

So this proves, check by check, that it still sees. What the script reads is copied into a
temporary folder — the two documentation pages, the five agents, the licence files, symlinks
kept as symlinks, and none of what an agent installs or builds (`node_modules`, `dist`,
`.venv`). The script must pass there untouched. Then **one thing at a time** is broken in the
copy — a constant in one sensor, a kind of run misspelt, a shared link turned into a copy — and
the script must refuse the copy *and name the problem*: a mutation it lets through is a hole in
`check-coherence.py`, to be fixed there, not here.

The real tree is never written to: every mutation happens in the copy, and is undone before the
next one.

Two things follow from how the mutations are written:

- each one is a regular expression over a real source file, and **a mutation that no longer
  applies fails** (`nothing to mutate`). That is on purpose: a mutation that silently did
  nothing would leave the script passing for the wrong reason, which is the failure this file
  exists to rule out. When a source legitimately changes shape, the mutation is rewritten;
- a mutation is only satisfied by a message **the untouched copy did not already produce**. The
  tree may be red for a reason of its own while somebody works in it (`test_untouched_copy`
  says so, and that is `make check` failing, not this file); the mutations stay meaningful
  on top of that.

    python3 scripts/test-check-coherence.py      # or: make check-selftest, at the root

`COHERENCE_ROOT=<folder>` takes the copy from another tree than the one this file lives in.
Standard library only, like the script it tests.

What is **not** mutated here, and why:

- a kind of run or a flush trigger that reaches its call through a variable (`addRun(kind, …)`
  with `kind` computed elsewhere): the script reads literals at the sites where a kind is
  named, and so does this file. No regular expression follows a value;
- the accepted gaps that are wrong *in the script itself* (`RUN_GAPS` naming a word that is not
  a documented kind): the mutation would be of `check-coherence.py`, which is not in the copy;
- a file copied from `browser/` **under another name**: the script recognises a copy by its
  name and its bytes, and a renamed copy has neither. The named links (`SHARED_LINKS`) are what
  holds the files that matter;
- what the engine itself accepts (`WIRE_FLUSH_REASONS`, `AGENT_KINDS`, the telemetry limits of
  the script): those are the script's own constants, compared here only from the agents' side.
"""

import contextlib
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
SCRIPT = HERE / 'check-coherence.py'
SOURCE = pathlib.Path(os.environ.get('COHERENCE_ROOT') or HERE.parent).resolve()

# What the script reads: two pages of documentation, the licence files the agents link to, and
# the five agents.
COPIED_FILES = ('docs/mesures.md', 'docs/moteur.md', 'LICENSE', 'NOTICE')
COPIED_TREES = ('browser', 'word', 'vscode', 'libreoffice', 'jetbrains')
# What an agent installs, builds or caches — the names its own .gitignore holds. None of it is
# read by the script, and node_modules alone is hundreds of megabytes.
NOT_COPIED = shutil.ignore_patterns('node_modules', 'dist', '.venv', '.vscode-test', '__pycache__',
                                    '.ruff_cache', '.coverage', 'build', '.gradle', '.kotlin',
                                    '.intellijPlatform')

MESURES = 'docs/mesures.md'
MOTEUR = 'docs/moteur.md'
B_SENSOR = 'browser/src/content.js'
B_CLIENT = 'browser/src/background.js'
B_CONSTANTS = 'browser/src/constants.js'
B_REPORT = 'browser/src/report.js'
W_SENSOR = 'word/src/sensor.js'
W_CLIENT = 'word/src/agent.js'
V_SENSOR = 'vscode/src/sensor.js'
V_CLIENT = 'vscode/src/engine.js'
L_SENSOR = 'libreoffice/src/pythonpath/certimens_agent/measure.py'
L_CLIENT = 'libreoffice/src/pythonpath/certimens_agent/engine.py'
L_HOST = 'libreoffice/src/pythonpath/certimens_agent/sensor.py'
J_SENSOR = 'jetbrains/src/core/kotlin/fr/certimens/jetbrains/core/Sensor.kt'
J_CLIENT = 'jetbrains/src/core/kotlin/fr/certimens/jetbrains/core/Engine.kt'
J_HOST = 'jetbrains/src/ide/kotlin/fr/certimens/jetbrains/ide/CertimensService.kt'


# --- the mutations -------------------------------------------------------------------------
#
# A mutation is a function of the copy's root. Each of the builders below returns one.

def sub(relative, pattern, replacement, flags=re.MULTILINE):
    """Rewrites the first match of `pattern` in a file. No match is an error, never a no-op."""
    def mutate(root):
        path = root / relative
        text = path.read_text(encoding='utf-8')
        mutated, count = re.subn(pattern, replacement, text, count=1, flags=flags)
        if not count or mutated == text:
            raise AssertionError(f'nothing to mutate: {pattern!r} matches nothing in {relative} — the source '
                                 f'has changed shape, and this mutation is to be rewritten')
        path.write_text(mutated, encoding='utf-8')
    mutate.touches = [relative]
    return mutate


def everywhere(relative, literal, replacement):
    """Rewrites every occurrence of a literal in a file."""
    def mutate(root):
        path = root / relative
        text = path.read_text(encoding='utf-8')
        if literal not in text:
            raise AssertionError(f'nothing to mutate: {literal!r} is not in {relative}')
        path.write_text(text.replace(literal, replacement), encoding='utf-8')
    mutate.touches = [relative]
    return mutate


def append(relative, text):
    """Adds lines at the end of a file: a site the script must read, written the way one would be."""
    def mutate(root):
        with (root / relative).open('a', encoding='utf-8') as handle:
            handle.write('\n' + text + '\n')
    mutate.touches = [relative]
    return mutate


def relink(relative, target):
    """Points a symlink somewhere else — or creates one."""
    def mutate(root):
        path = root / relative
        if path.is_symlink():
            path.unlink()
        path.symlink_to(target)
    mutate.touches = [relative]
    return mutate


def materialise(relative, drift=None):
    """Replaces a symlink by a copy of what it points at — byte-identical, or drifted by a line."""
    def mutate(root):
        path = root / relative
        if not path.is_symlink():
            raise AssertionError(f'nothing to mutate: {relative} is not a symlink')
        target = path.resolve()
        path.unlink()
        if target.is_dir():
            shutil.copytree(target, path)
        else:
            shutil.copyfile(target, path)
            if drift is not None:
                with path.open('a', encoding='utf-8') as handle:
                    handle.write(drift)
    mutate.touches = [relative]
    return mutate


def copy_file(source, relative):
    """Drops a byte-identical copy of one file of the tree at another place of the tree."""
    def mutate(root):
        shutil.copyfile(root / source, root / relative)
    mutate.touches = [relative]
    return mutate


class Mutation(unittest.TestCase):
    """The copy, the script run over it, and what every test below asserts."""

    maxDiff = None

    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory(prefix='certimens-coherence-')
        cls.root = pathlib.Path(cls._tmp.name).resolve()
        for relative in COPIED_FILES:
            (cls.root / relative).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(SOURCE / relative, cls.root / relative, follow_symlinks=False)
        for relative in COPIED_TREES:
            # symlinks=True: a link is copied as a link. They are relative, so they still point
            # into the copy — which is the whole point, since the links are part of what is checked.
            shutil.copytree(SOURCE / relative, cls.root / relative, symlinks=True, ignore=NOT_COPIED)
        cls.baseline_code, cls.baseline = cls.check()

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    @classmethod
    def check(cls):
        """Runs the script over the copy. Returns its exit code and everything it printed."""
        done = subprocess.run([sys.executable, str(SCRIPT)], env=dict(os.environ, COHERENCE_ROOT=str(cls.root)),
                              capture_output=True, text=True, check=False)
        return done.returncode, done.stdout + done.stderr

    @contextlib.contextmanager
    def broken(self, *mutations):
        """The copy with these mutations applied, put back as it was on the way out."""
        saved = []
        try:
            for mutate in mutations:
                for relative in mutate.touches:
                    path = self.root / relative
                    if path.is_symlink():
                        saved.append((path, 'link', os.readlink(path)))
                    elif path.is_file():
                        saved.append((path, 'file', path.read_bytes()))
                    elif path.exists():
                        raise AssertionError(f'{relative} is a real directory: this file only restores files and links')
                    else:
                        saved.append((path, 'absent', None))
                mutate(self.root)
            yield
        finally:
            for path, kind, content in reversed(saved):
                if path.is_dir() and not path.is_symlink():
                    shutil.rmtree(path)
                elif path.is_symlink() or path.exists():
                    path.unlink()
                if kind == 'link':
                    path.symlink_to(content)
                elif kind == 'file':
                    path.write_bytes(content)

    def refuses(self, mutations, *named, silent=()):
        """The script fails on the mutated copy and names each of `named` — and none of `silent`.

        `named` are fragments of the lines the script prints. Each must be new: a fragment the
        untouched copy already produced proves nothing about the mutation.
        """
        if callable(mutations):
            mutations = [mutations]
        with self.broken(*mutations):
            code, output = self.check()
        self.assertNotEqual(code, 0, 'check-coherence.py PASSED on a tree broken on purpose — that is a hole '
                                     f'in the script, not in this test.\n{output}')
        for fragment in named:
            self.assertNotIn(fragment, self.baseline,
                             'the untouched copy already says this: the mutation proves nothing')
            self.assertIn(fragment, output, 'check-coherence.py failed, but without naming the problem')
        for fragment in silent:
            self.assertNotIn(fragment, output)

    def accepts(self, *mutations):
        """The script says nothing new about a variation that is allowed."""
        with self.broken(*mutations):
            _code, output = self.check()
        self.assertEqual(output, self.baseline)


class Untouched(Mutation):
    def test_untouched_copy(self):
        """The copy passes as it is. Red here is `make check` being red, not this file."""
        self.assertEqual(self.baseline_code, 0, f'check-coherence.py fails on an unmodified copy of {SOURCE}:\n'
                                                f'{self.baseline}')

    def test_the_copy_is_restored(self):
        """A mutation leaves nothing behind: the next one starts from the same tree."""
        with self.broken(sub(W_SENSOR, r'^const IDLE_FLUSH_MS = \d+', 'const IDLE_FLUSH_MS = 1'),
                         materialise('word/src/fonts'), relink('vscode/src/media/ghost.css', 'nowhere.css')):
            self.assertNotEqual(self.check()[1], self.baseline)
        self.assertEqual(self.check()[1], self.baseline)
        self.assertTrue((self.root / 'word/src/fonts').is_symlink())
        self.assertFalse((self.root / 'vscode/src/media/ghost.css').is_symlink())


class Check1Constants(Mutation):
    """1. The shared constants have one value, units included, and it is the documentation's."""

    def test_a_constant_changed_in_one_sensor(self):
        self.refuses(sub(W_SENSOR, r'^const IDLE_FLUSH_MS = \d+', 'const IDLE_FLUSH_MS = 3000'),
                     'word: IDLE_FLUSH_MS = 3000 instead of 2')
        self.refuses(sub(B_SENSOR, r'^const FLUSH_KEYSTROKES = \d+', 'const FLUSH_KEYSTROKES = 250'),
                     'navigateur: FLUSH_KEYSTROKES = 250 instead of 200')
        self.refuses(sub(V_SENSOR, r'^const TIMELINE_MAX_RUNS = \d+', 'const TIMELINE_MAX_RUNS = 1024'),
                     'vscode: TIMELINE_MAX_RUNS = 1024 instead of 512')

    def test_a_constant_changed_in_the_other_unit(self):
        # Seconds in Python, milliseconds everywhere else: the comparison crosses the unit.
        self.refuses(sub(L_SENSOR, r'^IDLE_FLUSH_S = [\d.]+', 'IDLE_FLUSH_S = 3.0'),
                     'libreoffice: IDLE_FLUSH_S = 3 instead of 2')
        self.refuses(sub(L_SENSOR, r'^GAP_MIN_MS = \d+', 'GAP_MIN_MS = 1500'),
                     'libreoffice: GAP_MIN_MS = 1500 instead of 1')

    def test_a_constant_that_left_a_sensor(self):
        self.refuses(sub(V_SENSOR, r'^const FLUSH_KEYSTROKES =', 'const KEYSTROKES_PER_WINDOW ='),
                     'vscode: FLUSH_KEYSTROKES', 'is missing from vscode/src/sensor.js')

    def test_a_constant_the_documentation_does_not_know(self):
        self.refuses(append(W_SENSOR, 'const IDLE_GRACE_MS = 250;'),
                     'word: IDLE_GRACE_MS looks like a shared constant')

    def test_the_documentation_changed_alone(self):
        self.refuses(sub(MESURES, r'^\| `FLUSH_KEYSTROKES` \| 200 \|', '| `FLUSH_KEYSTROKES` | 250 |'),
                     'navigateur: FLUSH_KEYSTROKES = 200 instead of 250',
                     'libreoffice: FLUSH_KEYSTROKES = 200 instead of 250')

    def test_the_documentation_says_two_values(self):
        self.refuses(sub(MESURES, r'^(\| `FLUSH_KEYSTROKES` \| 200 \|.*\n)',
                         r'\1| `FLUSH_KEYSTROKES` | 300 | twice |\n'),
                     'FLUSH_KEYSTROKES appears twice there with two values')

    def test_the_documentation_lost_its_table(self):
        self.refuses(sub(MESURES, r'^## Constantes communes$', '## Constantes'),
                     'tables "Constantes communes"')


class Check2Vocabulary(Mutation):
    """2. The kinds of run and the keys of `counts` are the documented ones, less the named gaps."""

    def test_a_kind_misspelt_where_it_is_assigned(self):
        self.refuses(sub(B_SENSOR, r"\bkind = 'erase'", "kind = 'erased'"),
                     'navigateur: writes runs of kind "erased"')
        self.refuses(sub(L_SENSOR, r"^RUN_UNDO = 'undo'", "RUN_UNDO = 'undone'"),
                     'libreoffice: writes runs of kind "undone"')

    def test_a_kind_misspelt_where_it_is_passed(self):
        self.refuses(sub(B_SENSOR, r"\baddRun\('undo'", "addRun('undone'"),
                     'navigateur: writes runs of kind "undone"')
        self.refuses(sub(B_SENSOR, r"\baddLooseRun\('click'", "addLooseRun('clic'"),
                     'navigateur: writes runs of kind "clic"')
        self.refuses(sub(V_SENSOR, r"this\.run\('suggest'", "this.run('suggestion'"),
                     'vscode: writes runs of kind "suggestion"')

    def test_a_kind_misspelt_where_a_keystroke_is_counted(self):
        # Found by this file: both passed. The keystroke runs of two sensors are named as an
        # argument of `countKeystroke(s)`, and behind a ternary whose condition holds `===` —
        # two sites the script did not read, so `'erased'` went out with nothing said.
        self.refuses(sub(V_SENSOR, r"(\.countKeystrokes\([^()\n]*, )'erase'\)", r"\1'erased')"),
                     'vscode: writes runs of kind "erased"')
        self.refuses(sub(B_SENSOR, r"\bcountKeystroke\(now, 'type'", "countKeystroke(now, 'typed'"),
                     'navigateur: writes runs of kind "typed"')
        self.refuses(sub(B_SENSOR, r"^(\s+let kind = .*=== .*\? )'type' : 'other';", r"\1'type' : 'others';"),
                     'navigateur: writes runs of kind "others"')
        self.refuses(sub(B_SENSOR, r"^(\s+let kind = .*=== .*\? )'type' : 'other';", r"\1'typing' : 'other';"),
                     'navigateur: writes runs of kind "typing"')

    def test_a_kind_misspelt_at_the_head_of_a_run(self):
        self.refuses(sub(B_SENSOR, r"\['gap', ", "['gaps', "),
                     'navigateur: writes runs of kind "gaps"')

    def test_a_kind_misspelt_in_the_other_forms_a_sensor_may_use(self):
        # None of the sensors writes these forms today; the script reads them, so they are
        # written here the way a sensor would.
        self.refuses(append(W_SENSOR, "function mutated(held) { let kind; kind = held ? 'other' : 'typed'; }"),
                     'word: writes runs of kind "typed"')
        self.refuses(append(W_SENSOR, "function mutated(held) { let kind; kind = held ? 'othered' : 'type'; }"),
                     'word: writes runs of kind "othered"')
        self.refuses(append(V_SENSOR, "const mutated = { kind: 'pasted', n: 1 };"),
                     'vscode: writes runs of kind "pasted"')

    def test_a_kind_an_agent_stopped_writing(self):
        self.refuses(everywhere(L_SENSOR, "'undo'", "'other'"),
                     'libreoffice: writes no "undo" run')

    def test_a_gap_that_has_closed(self):
        self.refuses(append(W_SENSOR, "function mutated() { addRun('nav', 1); }"),
                     'word: writes "nav" runs, which the accepted gaps say it cannot')

    def test_a_kind_the_documentation_dropped(self):
        self.refuses(sub(MESURES, r'^\| `undo` \|', '| `undone` |'),
                     'navigateur: writes runs of kind "undo"')

    def test_a_count_renamed_in_one_agent(self):
        self.refuses(sub(B_SENSOR, r'^(\s+)corrections: done\.', r'\1correction: done.'),
                     'navigateur: fills counts.correction,', 'navigateur: does not fill counts.corrections')
        self.refuses(sub(L_SENSOR, r"^(\s+)'jumps': done\.", r"\1'jump': done."),
                     'libreoffice: fills counts.jump,', 'libreoffice: does not fill counts.jumps')
        self.refuses(sub(W_SENSOR, r'^(\s+)revisions: done\.', r'\1revised: done.'),
                     'word: fills counts.revised,', 'word: does not fill counts.revisions')

    def test_a_count_renamed_where_it_is_added_afterwards(self):
        self.refuses(sub(V_SENSOR, r'\.counts\.rewrites = ', '.counts.rewritten = '),
                     'vscode: fills counts.rewritten,', 'vscode: does not fill counts.rewrites')
        self.refuses(sub(L_SENSOR, r"counts\['rewrites'\] = ", "counts['rewritten'] = "),
                     'libreoffice: fills counts.rewritten,', 'libreoffice: does not fill counts.rewrites')

    def test_a_count_an_agent_cannot_measure(self):
        self.refuses(sub(W_SENSOR, r'^(\s+)counts: \{\n', r'\1counts: {\n\1    exits: 0,\n'),
                     'word: fills counts.exits, which the accepted gaps say is absent')

    def test_a_sensor_without_counts(self):
        self.refuses([sub(V_SENSOR, r'\bcounts: \{', 'tallies: {'),
                      sub(V_SENSOR, r'\.counts\.rewrites = ', '.tallies.rewrites = ')],
                     'vscode: no `counts` block found')


class Check3SharedFiles(Mutation):
    """3. What the four share arrives through symlinks, never through a copy."""

    def test_a_link_replaced_by_an_identical_copy(self):
        self.refuses(materialise('word/src/ui.js'),
                     'word/src/ui.js is not a symlink',
                     'word/src/ui.js is a copy of browser/src/ui.js')
        self.refuses(materialise('vscode/src/media/ui.css'),
                     'vscode/src/media/ui.css is not a symlink',
                     'vscode/src/media/ui.css is a copy of browser/src/ui.css')

    def test_a_link_replaced_by_a_copy_that_drifted(self):
        # The case that matters: nothing is byte-identical any more, and only the name of the
        # link says it was ever one.
        self.refuses(materialise('word/src/ui.js', drift='// one line more\n'),
                     'word/src/ui.js is not a symlink',
                     silent=['word/src/ui.js is a copy of'])
        self.refuses(materialise('word/src/i18n.js', drift='// one line more\n'),
                     'word/src/i18n.js is not a symlink')
        self.refuses(materialise('vscode/check-install-scripts.mjs', drift='// one line more\n'),
                     'vscode/check-install-scripts.mjs is not a symlink')

    def test_a_linked_folder_replaced_by_a_real_one(self):
        self.refuses(materialise('word/src/fonts'), 'word/src/fonts is not a symlink')
        self.refuses(materialise('vscode/tests/helpers'), 'vscode/tests/helpers is not a symlink')

    def test_a_licence_replaced_by_a_copy(self):
        self.refuses(materialise('libreoffice/LICENSE'), 'libreoffice/LICENSE is not a symlink')
        self.refuses(materialise('browser/NOTICE', drift='\n'), 'browser/NOTICE is not a symlink')

    def test_a_link_pointing_at_the_wrong_file(self):
        self.refuses(relink('word/src/ui.css', '../../browser/src/ui.js'),
                     'word/src/ui.css points at ../../browser/src/ui.js, not at browser/src/ui.css')
        self.refuses(relink('libreoffice/src/icons/icon128.png', '../../../browser/src/icons/icon32.png'),
                     'libreoffice/src/icons/icon128.png points at')

    def test_the_shared_rules_replaced_by_a_copy(self):
        self.refuses(materialise('word/src/rules.js', drift='// one line more\n'),
                     'word/src/rules.js is not a symlink')

    def test_the_flat_credit_of_the_effective_time_moved_in_one_agent(self):
        for sensor, agent in ((B_SENSOR, 'navigateur'), (W_SENSOR, 'word'), (V_SENSOR, 'vscode'),
                              (L_SENSOR, 'libreoffice'), (J_SENSOR, 'jetbrains')):
            self.refuses(sub(sensor, r'(ACTIVE_GAP_FLAT_MS\s*=\s*)250', r'\g<1>300'),
                         f'{agent}: ACTIVE_GAP_FLAT_MS = 300 instead of 0.25')

    def test_a_broken_link(self):
        self.refuses(relink('word/src/report.js', '../../browser/src/gone.js'),
                     'word/src/report.js is a broken link')

    def test_a_copy_nothing_names(self):
        self.refuses(copy_file('browser/src/ui.css', 'libreoffice/src/ui.css'),
                     'libreoffice/src/ui.css is a copy of browser/src/ui.css')

    def test_a_link_nothing_names(self):
        # Found by this file: a new link was held by nothing until it was listed.
        self.refuses(relink('vscode/src/media/report.js', '../../../browser/src/report.js'),
                     'vscode/src/media/report.js is a symlink that SHARED_LINKS')


class Check4EngineAddress(Mutation):
    """4. The default engine address — and the release notes' — is the same in the five clients."""

    def test_the_engine_address_changed_in_one_agent(self):
        for client in (B_CONSTANTS, W_CLIENT, V_CLIENT, L_CLIENT):
            with self.subTest(client=client):
                self.refuses(sub(client, r"^((?:const )?DEFAULT_ENGINE_URL = ')[^']+'", r"\1https://engine.example'"),
                             'default engine address: https://engine.example')

    def test_the_release_notes_address_changed_in_one_agent(self):
        self.refuses(sub(L_CLIENT, r"^(RELEASE_NOTES_URL = ')[^']+'", r"\1https://notes.example'"),
                     'release notes address: ')

    def test_the_engine_address_moved_out_of_a_client(self):
        self.refuses(sub(W_CLIENT, r'^const DEFAULT_ENGINE_URL =', 'const ENGINE_URL ='),
                     'word: DEFAULT_ENGINE_URL not found in word/src/agent.js')


class Check5FlushReasons(Mutation):
    """5. Every trigger an agent flushes on is translated into the vocabulary of `why`."""

    def test_a_why_outside_the_vocabulary(self):
        self.refuses(sub(B_SENSOR, r"^(\s+)blur: 'away'", r"\1blur: 'gone'"),
                     'navigateur: translates "blur" into "gone"')
        self.refuses(sub(L_SENSOR, r"^(\s+'?idle'?: )'idle'", r"\1'quiet'"),
                     'libreoffice: translates "idle" into "quiet"')

    def test_a_trigger_the_table_does_not_translate(self):
        self.refuses(sub(W_SENSOR, r"\bflush\('volume'\)", "flush('full')"),
                     'word: flushes on "full" and its WIRE_FLUSH_REASONS does not translate it')
        self.refuses(sub(L_HOST, r"self\.flush\('blur'\)", "self.flush('left')"),
                     'libreoffice: flushes on "left"')
        # Raised from the interface, not from the sensor: the same table has to know it.
        self.refuses(sub('word/src/taskpane.js', r"\bflush\('logout'\)", "flush('signout')"),
                     'word: flushes on "signout"')
        self.refuses(sub('vscode/src/extension.js', r"\.flushAll\('pause'\)", ".flushAll('suspend')"),
                     'vscode: flushes on "suspend"')

    def test_a_trigger_armed_through_a_timer(self):
        self.refuses(append(L_HOST, "def mutated(self):\n    return threading.Timer(2.0, self.flush, ('later',))"),
                     'libreoffice: flushes on "later"')

    def test_a_translation_of_a_trigger_that_no_longer_exists(self):
        self.refuses(sub(V_SENSOR, r'^(const WIRE_FLUSH_REASONS = \{\n)', r"\1    ghost: 'end',\n"),
                     'vscode: translates "ghost", which appears nowhere else')

    def test_a_sensor_without_its_table(self):
        self.refuses(sub(W_SENSOR, r'^const WIRE_FLUSH_REASONS = \{', 'const FLUSH_REASONS = {'),
                     'word: WIRE_FLUSH_REASONS is missing from word/src/sensor.js')

    def test_the_documentation_changed_alone(self):
        self.refuses(sub(MESURES, r'^\| `away` \|', '| `gone` |'),
                     'docs/mesures.md: the vocabulary of "Pourquoi la fenêtre s\'est fermée"')


class Check6WhereTheTokenTravels(Mutation):
    """6. The hosts a plain `http:` engine address may name are the same five times."""

    def test_the_rule_widened_in_one_agent(self):
        for client in (B_CONSTANTS, W_CLIENT, V_CLIENT, L_CLIENT):
            with self.subTest(client=client):
                self.refuses(sub(client, r'^((?:const )?LOCAL_ENGINE_HOST = .*?)\|::1\|', r'\1|::1|.+\\.example|'),
                             'the hosts an http engine address may name differ')

    def test_the_rule_moved_out_of_a_client(self):
        self.refuses(sub(V_CLIENT, r'^const LOCAL_ENGINE_HOST =', 'const LOCAL_HOST ='),
                     'vscode: LOCAL_ENGINE_HOST not found')

    def test_the_shape_of_an_engine_document_id(self):
        # The same kind of rule, held by the same check: the one value read out of a file or a
        # message before it is put into an API path.
        self.refuses(sub(W_CLIENT, r'^(const ENGINE_ID = .*)\{1,64\}', r'\1{1,128}'),
                     'the shape an engine document id may have differs')
        self.refuses(sub(L_CLIENT, r'^(ENGINE_ID = .*)A-Za-z0-9_-', r'\1A-Za-z0-9_./-'),
                     'the shape an engine document id may have differs')

    def test_the_properties_a_document_carries(self):
        self.refuses(sub(L_HOST, r"^DOCUMENT_ID_PROPERTY = '[^']+'", "DOCUMENT_ID_PROPERTY = 'CertimensId'"),
                     'the property a file keeps its identity in differs')
        self.refuses(sub(W_CLIENT, r"^const ENGINE_DOCUMENT_PROPERTY = '[^']+'",
                         "const ENGINE_DOCUMENT_PROPERTY = 'CertimensDocument'"),
                     'the property a file names its engine document in differs')

    def test_how_an_agent_names_itself(self):
        self.refuses(sub(V_CLIENT, r"^const AGENT_HEADER = '[^']+'", "const AGENT_HEADER = 'X-Agent'"),
                     'the header an agent names itself in differs')
        self.refuses(sub(L_CLIENT, r'^AGENT_VERSION_MAX = \d+', 'AGENT_VERSION_MAX = 64'),
                     'the length a declared build may reach differs')
        self.refuses(sub(B_CLIENT, r"^const AGENT_KIND = 'browser'", "const AGENT_KIND = 'chrome'"),
                     'navigateur: declares itself "chrome"')
        self.refuses(sub(V_CLIENT, r"^const AGENT_KIND = 'vscode'", "const AGENT_KIND = 'word'"),
                     '"word" is declared by several agents')

    def test_the_name_of_a_document(self):
        self.refuses(sub(V_CLIENT, r'^const DOCUMENT_NAME_MAX = \d+', 'const DOCUMENT_NAME_MAX = 200'),
                     'vscode: cuts a document name at 200')
        self.refuses(everywhere(L_CLIENT, 'document_name_taken', 'name_taken'),
                     'libreoffice: does not take a free name on "document_name_taken"')


class Check7ProtocolNumbers(Mutation):
    """7. The edges of the histograms, the size of a batch, the ceiling of `kept`."""

    def test_the_size_of_a_batch_changed_in_one_agent(self):
        for client in (B_CLIENT, W_CLIENT, V_CLIENT, L_CLIENT):
            with self.subTest(client=client):
                self.refuses(sub(client, r'^((?:const )?BATCH_MAX_WINDOWS = )\d+', r'\g<1>32'),
                             'BATCH_MAX_WINDOWS = 32 instead of 64')

    def test_a_histogram_edge_changed_in_one_agent(self):
        self.refuses(sub(V_SENSOR, r'^(const FLIGHT_BINS_MS = \[.*?)\b130\b', r'\g<1>120'),
                     'vscode: FLIGHT_BINS_MS = [0, 20, 40, 60, 80, 100, 120,')
        self.refuses(sub(B_SENSOR, r'^(const DWELL_BINS_MS = \[.*?)\b300\b', r'\g<1>350'),
                     'navigateur: DWELL_BINS_MS = [')
        self.refuses(sub(L_SENSOR, r'^(FLIGHT_BINS_MS = \(.*?)\b650\b', r'\g<1>700'),
                     'libreoffice: FLIGHT_BINS_MS = [')

    def test_a_histogram_edge_dropped_in_one_agent(self):
        self.refuses(sub(L_SENSOR, r'^(DWELL_BINS_MS = \(.*?), 300\)', r'\1)'),
                     'libreoffice: DWELL_BINS_MS = [')

    def test_a_histogram_an_agent_cannot_fill(self):
        self.refuses(append(W_SENSOR, 'const FLIGHT_BINS_MS = [0, 20, 40];'),
                     'word: declares FLIGHT_BINS_MS, which the accepted gaps say it cannot')

    def test_a_histogram_that_left_a_sensor(self):
        self.refuses(sub(B_SENSOR, r'^const FLIGHT_BINS_MS =', 'const FLIGHT_EDGES_MS ='),
                     'navigateur: FLIGHT_BINS_MS is missing')

    def test_the_kept_ceiling_raised_in_one_agent(self):
        self.refuses(sub(W_SENSOR, r'^const TEXT_KEPT_MAX_WORDS = \d+', 'const TEXT_KEPT_MAX_WORDS = 4000'),
                     'word: TEXT_KEPT_MAX_WORDS = 4000, above the ceiling')

    def test_the_kept_ceiling_lowered_is_allowed(self):
        # A sensor may stop sooner than the protocol does — the comparison runs on the student's
        # thread. The self-test is not "everything fails".
        self.accepts(sub(V_SENSOR, r'^const TEXT_KEPT_MAX_WORDS = \d+', 'const TEXT_KEPT_MAX_WORDS = 500'))

    def test_the_documentation_changed_alone(self):
        self.refuses(sub(MESURES, r'^(\| `BATCH_MAX_WINDOWS` \| )64', r'\g<1>128'),
                     'navigateur: BATCH_MAX_WINDOWS = 64 instead of 128')


class Check8Unseen(Mutation):
    """8. What a sensor cannot see is declared by the agent that cannot, and by no other."""

    def test_the_agent_that_cannot_see_stops_saying_so(self):
        self.refuses(sub(W_CLIENT, r"^const UNSEEN = \['hesitations'\]", 'const UNSEEN = []'),
                     'word: declares unseen = []')

    def test_an_agent_that_sees_says_it_does_not(self):
        self.refuses(append(V_CLIENT, "const UNSEEN = ['hesitations'];"),
                     "vscode: declares unseen = ['hesitations']")
        self.refuses(append(L_CLIENT, "def mutated(body):\n    body['unseen'] = []\n    return body"),
                     'libreoffice: sends `unseen` although it has nothing to declare')


class Check9Telemetry(Mutation):
    """9. The five agents count the same events, flush as often, cap as high as documented, and
    send to the same two doors."""

    def test_an_event_renamed_in_one_agent(self):
        for agent, client in (('navigateur', B_CLIENT), ('word', W_CLIENT), ('vscode', V_CLIENT),
                              ('libreoffice', L_CLIENT)):
            with self.subTest(agent=agent):
                self.refuses(sub(client, r"(TELEMETRY_EVENTS = [^;=]*?)'queue\.dropped'", r"\1'queue.lost'",
                                 flags=re.DOTALL),
                             f'{agent}: TELEMETRY_EVENTS is ')

    def test_an_event_dropped_in_one_agent(self):
        self.refuses(sub(W_CLIENT, r"(TELEMETRY_EVENTS = [^;=]*?)'started',\s*", r'\1', flags=re.DOTALL),
                     'word: TELEMETRY_EVENTS is ')

    def test_an_event_with_digits_and_underscores(self):
        # `queue.backlog_10`, `clock.ahead_5m`: a name the reading expressions did not allow would
        # be skipped on both sides at once, and the two lists would agree by both missing it.
        self.refuses(sub(B_CLIENT, r"'queue\.backlog_10'", "'queue.backlog_20'"),
                     'navigateur: TELEMETRY_EVENTS is ')
        self.refuses(sub(MOTEUR, r'^\| `clock\.ahead_5m` \|', '| `clock.ahead_10m` |'),
                     'navigateur: TELEMETRY_EVENTS is ')

    def test_the_flush_period_changed_in_one_agent(self):
        self.refuses(sub(V_CLIENT, r'^const TELEMETRY_FLUSH_MS = 15 \*', 'const TELEMETRY_FLUSH_MS = 5 *'),
                     'vscode: flushes its telemetry every 300')
        self.refuses(sub(L_CLIENT, r'^TELEMETRY_FLUSH_S = 15 \*', 'TELEMETRY_FLUSH_S = 60 *'),
                     'libreoffice: flushes its telemetry every 3600')

    def test_the_caps_changed_in_one_agent(self):
        self.refuses(sub(L_CLIENT, r'^TELEMETRY_MAX_COUNT = \d+', 'TELEMETRY_MAX_COUNT = 1000'),
                     'libreoffice: caps a count at 1000')
        self.refuses(sub(B_CONSTANTS, r'^const TELEMETRY_MAX_FRAMES = \d+', 'const TELEMETRY_MAX_FRAMES = 20'),
                     'navigateur: TELEMETRY_MAX_FRAMES is 20')
        self.refuses(sub(W_CLIENT, r'^const TELEMETRY_MAX_FAULTS = \d+', 'const TELEMETRY_MAX_FAULTS = 50'),
                     'word: TELEMETRY_MAX_FAULTS is 50')

    def test_a_door_of_the_receiver_moved_in_one_agent(self):
        self.refuses(sub(J_CLIENT, r'^const val TELEMETRY_ANONYMOUS_PATH = "/faro/agents/anonymous"',
                         'const val TELEMETRY_ANONYMOUS_PATH = "/faro/anonymous"'),
                     'jetbrains: TELEMETRY_ANONYMOUS_PATH is /faro/anonymous')
        self.refuses(sub(L_CLIENT, r"^TELEMETRY_PATH = '/faro/agents'", "TELEMETRY_PATH = '/faro/agent'"),
                     'libreoffice: TELEMETRY_PATH is /faro/agent')
        self.refuses(sub(W_CLIENT, r"^const TELEMETRY_ANONYMOUS_PATH = '/faro/agents/anonymous';", ''),
                     'word: TELEMETRY_ANONYMOUS_PATH not found')

    def test_the_documentation_changed_alone(self):
        self.refuses(sub(MOTEUR, r'^\| `queue\.dropped` \|', '| `queue.lost` |'),
                     'navigateur: TELEMETRY_EVENTS is ', 'libreoffice: TELEMETRY_EVENTS is ')

    def test_the_link_to_the_help_form(self):
        # Not one of the nine, and held the same way: the fragment and the keys of « Signaler un
        # problème » are a contract with the form that reads them.
        self.refuses(sub(V_CLIENT, r"(REPORT_KEYS = [^;=]*?)'queued'", r"\1'queue'", flags=re.DOTALL),
                     'vscode: REPORT_KEYS is ')
        self.refuses(sub(L_CLIENT, r"^REPORT_FRAGMENT = '#report'", "REPORT_FRAGMENT = '#help'"),
                     "libreoffice: REPORT_FRAGMENT is not '#report'")
        # The Word add-in has no builder of its own: it reaches the extension's through a link,
        # so the extension's file is two agents at once.
        self.refuses(sub(B_REPORT, r"(REPORT_KEYS = [^;=]*?)'os'", r"\1'system'", flags=re.DOTALL),
                     'navigateur: REPORT_KEYS is ', 'word: REPORT_KEYS is ')


class Kotlin(Mutation):
    """The JetBrains plugin is read too, in its own spellings: `const val`, `listOf`, `mapOf`.

    The script was written for JavaScript and Python literals. Every pattern that had to learn a
    third spelling is broken here once, on the Kotlin side: a pattern that matched nothing there
    would let the fifth agent drift with `make check` green.
    """

    def test_a_constant(self):
        self.refuses(sub(J_SENSOR, r'^const val IDLE_FLUSH_MS = \d+', 'const val IDLE_FLUSH_MS = 3000'),
                     'jetbrains: IDLE_FLUSH_MS = 3000 instead of 2')
        self.refuses(sub(J_SENSOR, r'^const val RETURN_WINDOW_MS = 15 \*', 'const val RETURN_WINDOW_MS = 30 *'),
                     'jetbrains: RETURN_WINDOW_MS = 30000 instead of 15')
        self.refuses(sub(J_SENSOR, r'^const val FLUSH_KEYSTROKES =', 'const val KEYSTROKES_PER_WINDOW ='),
                     'jetbrains: FLUSH_KEYSTROKES', 'is missing from jetbrains/src/core')

    def test_a_kind_of_run_and_a_key_of_counts(self):
        self.refuses(sub(J_SENSOR, r'\brun\("suggest"', 'run("suggestion"'),
                     'jetbrains: writes runs of kind "suggestion"')
        self.refuses(sub(J_SENSOR, r'(countKeystrokes\(count, now, )"erase"\)', r'\1"erased")'),
                     'jetbrains: writes runs of kind "erased"')
        self.refuses(sub(J_SENSOR, r'counts\["back_keys"\] =', 'counts["keys_back"] ='),
                     'jetbrains: fills counts.keys_back', 'jetbrains: does not fill counts.back_keys')
        self.refuses(append(J_SENSOR, 'private fun copied(now: Double) = run("copy", 1, now)'),
                     'jetbrains: writes "copy" runs, which the accepted gaps say it cannot')

    def test_the_edges_of_the_histogram_and_the_batch(self):
        self.refuses(sub(J_SENSOR, r'^(val FLIGHT_BINS_MS = intArrayOf\(0, 20, )40', r'\g<1>45'),
                     'jetbrains: FLIGHT_BINS_MS = ')
        self.refuses(sub(J_CLIENT, r'^const val BATCH_MAX_WINDOWS = \d+', 'const val BATCH_MAX_WINDOWS = 128'),
                     'jetbrains: BATCH_MAX_WINDOWS = 128')

    def test_why_a_window_closed(self):
        self.refuses(sub(J_SENSOR, r'"blur" to "away"', '"blur" to "gone"'),
                     'jetbrains: translates "blur" into "gone"')
        self.refuses(sub(J_HOST, r'flushAll\("manual"\)', 'flushAll("button")'),
                     'jetbrains: flushes on "button" and its WIRE_FLUSH_REASONS does not')
        self.refuses(sub(J_SENSOR, r'("manual" to "save",)', r'\1\n    "timer" to "idle",'),
                     'jetbrains: translates "timer", which appears nowhere else')

    def test_the_addresses_and_the_declaration(self):
        self.refuses(sub(J_CLIENT, r'^(const val DEFAULT_ENGINE_URL = "https://)monespace', r'\1ailleurs'),
                     'default engine address: ')
        self.refuses(sub(J_CLIENT, r'^(val LOCAL_ENGINE_HOST = .*)\|192', r'\1|11\\.\\d+\\.\\d+\\.\\d+|192'),
                     'the hosts an http engine address may name differ')
        self.refuses(sub(J_CLIENT, r'^const val AGENT_KIND = "jetbrains"', 'const val AGENT_KIND = "vscode"'),
                     'jetbrains: declares itself "vscode"')
        self.refuses(sub(J_CLIENT, r'^const val AGENT_HEADER = "X-Certimens-Agent"', 'const val AGENT_HEADER = "X-Agent"'),
                     'the header an agent names itself in differs')
        self.refuses(append(J_CLIENT, 'val UNSEEN = listOf("hesitations")'),
                     "jetbrains: declares unseen = ['hesitations']")

    def test_names_telemetry_and_the_report(self):
        self.refuses(sub(J_CLIENT, r'^const val DOCUMENT_NAME_MAX = \d+', 'const val DOCUMENT_NAME_MAX = 100'),
                     'jetbrains: cuts a document name at 100')
        # Anywhere in the list, not "the last entry": the vocabulary grows at both ends.
        self.refuses(sub(J_CLIENT, r'(val TELEMETRY_EVENTS = listOf\([^)]*?)"queue\.dropped"', r'\1"queue.lost"',
                         flags=re.DOTALL),
                     'jetbrains: TELEMETRY_EVENTS is ')
        self.refuses(sub(J_CLIENT, r'^const val TELEMETRY_FLUSH_MS = 15 \*', 'const val TELEMETRY_FLUSH_MS = 60 *'),
                     'jetbrains: flushes its telemetry every 3600')
        self.refuses(sub(J_CLIENT, r'^const val TELEMETRY_MAX_FRAMES = \d+', 'const val TELEMETRY_MAX_FRAMES = 20'),
                     'jetbrains: TELEMETRY_MAX_FRAMES is 20')
        self.refuses(sub(J_CLIENT, r'(val REPORT_KEYS = listOf\([^)]*?)"queued"', r'\1"queue"'),
                     'jetbrains: REPORT_KEYS is ')
        self.refuses(sub(J_CLIENT, r'^const val REPORT_FRAGMENT = "#report"', 'const val REPORT_FRAGMENT = "#help"'),
                     "jetbrains: REPORT_FRAGMENT is not '#report'")

    def test_the_licence_is_a_link(self):
        self.refuses(materialise('jetbrains/LICENSE'), 'jetbrains/LICENSE is not a symlink')


if __name__ == '__main__':
    unittest.main(verbosity=1)
