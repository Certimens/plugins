"""The XML of the package, parsed — the one class of mistake only a real office suite caught.

An `.oxt` is read by LibreOffice's own deployment code, which is stricter than it looks. A
comment holding a double hyphen is **forbidden by XML itself**, and `unopkg add` refuses the
whole package over it: the extension does not install at all, and nothing says why until
somebody runs a real office suite.

Nothing else here would have seen it. `build.py` substitutes a version into `description.xml`
with a string replacement and never parses it, ruff reads Python and not XML, and the four-agent
check compares values rather than syntax. It took the container job to find a comment — and that
job is minutes of CI behind every unit test of this agent.

So: every XML file the package ships is parsed here, in milliseconds, with the standard library.

The `# noqa: S318` below answer ruff, which wants `defusedxml` for anything parsing XML. The
rule guards against hostile input — entity expansion, external entities — and what is parsed
here is **this repository's own files**, written by us and by `build.py`. `defusedxml` is a
third-party package, and this agent ships the standard library and nothing else: taking a
dependency to parse four files we wrote ourselves would be the real mistake.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.dom.minidom
from xml.parsers.expat import ExpatError

HERE = os.path.dirname(os.path.abspath(__file__))
AGENT = os.path.join(HERE, '..')
SOURCE = os.path.join(AGENT, 'src')

# build.py sits at the agent's root, beside src/: it is the tool, not the package.
sys.path.insert(0, AGENT)

import build  # noqa: E402


def xml_files():
    """Every XML file of the package, by path relative to src/."""
    found = []
    for directory, _, names in os.walk(SOURCE):
        for name in sorted(names):
            if name.endswith(('.xml', '.xcu')):
                path = os.path.join(directory, name)
                found.append((os.path.relpath(path, SOURCE), path))
    return sorted(found)


class PackageXmlTest(unittest.TestCase):
    def test_every_shipped_xml_file_parses(self):
        files = xml_files()
        # A guard on the guard: a walk that found nothing would pass silently for ever.
        self.assertGreaterEqual(len(files), 4, 'src/ should hold description.xml, the two .xcu and the manifest')
        for relative, path in files:
            with self.subTest(file=relative):
                try:
                    xml.dom.minidom.parse(path)  # noqa: S318 — our own package file
                except ExpatError as error:
                    self.fail(f'src/{relative} is not well-formed XML: {error}\n'
                              f'A comment holding a double hyphen is the usual cause, and '
                              f'LibreOffice refuses the whole package over it.')

    def test_the_built_description_still_parses(self):
        """The version is substituted by a string replacement, not by an XML writer."""
        with open(os.path.join(SOURCE, 'description.xml'), encoding='utf-8') as f:
            built = f.read().replace('{{VERSION}}', '1.4.2-a9085f3')
        xml.dom.minidom.parseString(built)  # noqa: S318 — our own package file


class UpdateFeedTest(unittest.TestCase):
    """The feed LibreOffice reads to learn that a newer version exists.

    It is generated, so nobody reads it before it is served; and it is served to every installed
    extension. A feed that does not parse, or that names another extension, is a silence —
    LibreOffice simply never offers the update.
    """

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        original = build.DIST
        build.DIST = __import__('pathlib').Path(self.dir)
        self.addCleanup(setattr, build, 'DIST', original)

    def feed(self, version='1.4.2'):
        build.write_feed(version)
        return xml.dom.minidom.parse(os.path.join(self.dir, 'update.xml'))  # noqa: S318 — written just above

    def test_the_feed_is_well_formed(self):
        self.feed()

    def test_it_names_the_extension_the_package_names(self):
        """An identifier that differs is a feed LibreOffice reads and then ignores."""
        identifier, _ = build.description_parts()
        found = self.feed().getElementsByTagName('identifier')[0].getAttribute('value')
        self.assertEqual(found, identifier)

    def test_it_announces_the_version_it_was_given(self):
        found = self.feed('1.5.0').getElementsByTagName('version')[0].getAttribute('value')
        self.assertEqual(found, '1.5.0')

    def test_it_points_at_the_oxt_of_that_release(self):
        """The download address is built from the tag: a wrong one is a 404 for every student."""
        source = self.feed('1.5.0').getElementsByTagName('update-download')[0]
        href = source.getElementsByTagName('src')[0].getAttribute('xlink:href')
        self.assertTrue(href.startswith('https://'), href)
        self.assertIn('libreoffice-v1.5.0/', href)
        self.assertTrue(href.endswith('certimens-libreoffice-1.5.0.oxt'), href)

    def test_outside_a_release_it_announces_the_highest_tag_of_the_repository(self):
        """Not the nearest one behind HEAD: built from a branch cut before the last release —
        which is what a release of another agent does — the feed would announce the previous
        version again, to every installed extension."""
        if not shutil.which('git'):
            self.skipTest('git is not installed')
        repository = os.path.join(self.dir, 'repository')
        os.mkdir(repository)

        def git(*args):
            # Nothing of the machine's own configuration: no identity to find, no hook, no
            # signature to ask for.
            subprocess.run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                            '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false',
                            '-c', 'core.hooksPath=/dev/null', *args],
                           cwd=repository, check=True, capture_output=True)

        git('init', '--quiet', '--initial-branch=main')
        git('commit', '--allow-empty', '--message', 'first')
        git('tag', 'libreoffice-v1.9.0')
        # The last release, and another agent's, on a branch HEAD does not descend from.
        git('checkout', '--quiet', '-b', 'release')
        git('commit', '--allow-empty', '--message', 'second')
        git('tag', 'libreoffice-v1.10.0')
        git('tag', 'browser-v2.0.0')
        git('tag', 'libreoffice-videos')
        # Above the releases by name, and no release.
        git('tag', 'libreoffice-v9.0.0-rc1')
        git('tag', 'libreoffice-v9"><x')
        git('checkout', '--quiet', 'main')
        git('commit', '--allow-empty', '--message', 'third')
        original = build.HERE
        build.HERE = __import__('pathlib').Path(repository)
        self.addCleanup(setattr, build, 'HERE', original)

        # The guard on the test: the nearest tag behind HEAD is the older one.
        self.assertEqual(build.git('describe', '--tags', '--abbrev=0', '--match', 'libreoffice-v*'),
                         'libreoffice-v1.9.0')
        self.assertEqual(build.released_version(''), '1.10.0')

    def test_a_stray_tag_does_not_stop_a_build_of_a_branch(self):
        """`libreoffice-v1.10.0-rc1` on HEAD is no release: skipped, as the feed skips it. Read
        as the last tag, it ended `make build` — and `make test-host` — for every branch."""
        if not shutil.which('git'):
            self.skipTest('git is not installed')
        repository = os.path.join(self.dir, 'stray')
        os.mkdir(repository)

        def git(*args):
            subprocess.run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                            '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false',
                            '-c', 'core.hooksPath=/dev/null', *args],
                           cwd=repository, check=True, capture_output=True)

        original = build.HERE
        build.HERE = __import__('pathlib').Path(repository)
        self.addCleanup(setattr, build, 'HERE', original)
        git('init', '--quiet', '--initial-branch=main')
        git('commit', '--allow-empty', '--message', 'first')
        # No release yet, and a tag that is not one: 0.0.0, as with no tag at all.
        git('tag', 'libreoffice-videos')
        git('tag', 'libreoffice-v0.9.0-rc1')
        self.assertRegex(build.resolve_version(''), r'^0\.0\.0-[0-9a-f]+$')
        git('tag', 'libreoffice-v1.9.0')
        git('commit', '--allow-empty', '--message', 'second')
        for stray in ('libreoffice-v1.10.0-rc1', 'libreoffice-v2.0', 'browser-v3.0.0'):
            git('tag', stray)
        self.assertRegex(build.resolve_version(''), r'^1\.9\.0-[0-9a-f]+$')

    def test_a_release_tag_is_three_numbers_and_nothing_else(self):
        self.assertEqual(build.released_version('libreoffice-v1.5.0'), '1.5.0')
        self.assertEqual(build.resolve_version('v1.5.0'), '1.5.0')
        for tag in ('libreoffice-v1.5', 'libreoffice-v1.5.0-rc1', 'libreoffice-v1.5.0\n', 'libreoffice-vv1.5.0',
                    'libreoffice-v1.5.0"/><x y="', 'libreoffice-v\u0661.5.0', 'browser-v1.5.0'):
            for read in (build.released_version, build.resolve_version):
                with self.subTest(tag=tag, read=read.__name__), self.assertRaises(SystemExit):
                    read(tag)

    def test_a_value_cannot_leave_its_attribute(self):
        version = self.feed('1"/><x y="').getElementsByTagName('version')[0]
        self.assertEqual(version.getAttribute('value'), '1"/><x y="')

    def test_it_carries_the_dependencies_of_the_package(self):
        """A version that raised the minimum LibreOffice must not be offered to an older one."""
        minimum = self.feed().getElementsByTagName('l:LibreOffice-minimal-version')
        self.assertTrue(minimum, 'the feed dropped the dependencies of description.xml')
