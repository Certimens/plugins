"""The statement of the assignment a document answers (statement.py), without LibreOffice.

A description is HTML a teacher wrote, and no agent renders it: it becomes text. **The cases of
`CASES` are the same in the five agents** — `browser/tests/rules.test.mjs` (which the Word
add-in shares), `vscode/tests/statement.test.mjs` and the JetBrains plugin's `StatementTest.kt`
hold them too: a description must read the same in each.

What the engine client does to read a statement is in test_engine.py, and the window that
shows it in test_dialogs.py.
"""

import os
import sys
import time
import unittest
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src', 'pythonpath'))

from certimens_agent import i18n, statement
from certimens_agent.engine import read_instant
from certimens_agent.statement import (
    HANDOUT_EXTENSIONS,
    STATEMENT_MAX_HTML,
    attachment_label,
    exam_tools,
    format_size,
    handout_file_name,
    statement_of,
    statement_page,
    statement_text,
    tool_name,
)

CASES = [
    ('<p>Rédigez une <strong>dissertation</strong>.</p><p>Deux parties&nbsp;: A &amp; B.</p>',
     'Rédigez une dissertation.\n\nDeux parties\u00a0: A & B.'),
    ('<ul><li><p>Un</p></li><li>Deux<br>suite</li></ul><ol><li>Trois</li></ol>', '- Un\n- Deux\nsuite\n\n- Trois'),
    (('<p>Voir <a href="https://exemple.fr/a?b=1&amp;c=2">le corpus</a> et <a href="https://x.fr">https://x.fr</a>'
      ' et <a href="javascript:alert(1)">ici</a></p>'),
     'Voir le corpus (https://exemple.fr/a?b=1&c=2) et https://x.fr et ici'),
    ('<script>alert(1)</script><p>ok</p><style>p{}</style><img src=x onerror=alert(1)>fin', 'ok\n\nfin'),
    ('&lt;b&gt;gras&lt;/b&gt; &amp;lt; &#233; &#xE9; &#0; &#xD800; &bogus;',
     '<b>gras</b> &lt; é é &#0; &#xD800; &bogus;'),
    ('a < b et c > d <', 'a < b et c > d <'),
    ('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>', 'A\tB\n1\t2'),
    ('<h2>Titre</h2>\n\n<p>Texte\n  sur deux lignes</p><!-- note --><div>bloc</div>',
     'Titre\n\nTexte sur deux lignes\n\nbloc'),
    ('<p>un</p><p></p><p><br></p><p>deux</p><br><br><br><br>trois', 'un\n\ndeux\n\ntrois'),
    ('avant\u202eaprès\u0007 fin', 'avantaprès fin'),
    ('<p>&nbsp;</p><p>Sujet\u00a0: <b>A</b>\u00a0</p>', 'Sujet\u00a0: A'),
    ('   <p> </p> ', ''),
    ('', ''),
]

ASSIGNMENT = {'id': 'assign-1', 'title': 'Dissertation', 'deadline': '2026-12-18T17:00:00Z',
              'description': '<p>Rédigez <em>deux</em> parties.</p><ul><li>Un</li></ul>'}
HANDOUTS = [{'id': 'att-1', 'name': 'sujet.pdf', 'content_type': 'application/pdf', 'size': 2048},
            {'id': 'att-2', 'name': 'outil.exe', 'size': 10}]


class StatementTextTest(unittest.TestCase):
    def test_blocks_are_line_breaks_items_are_lines_and_entities_are_decoded_once(self):
        for html, text in CASES:
            with self.subTest(html=html):
                self.assertEqual(statement_text(html), text)

    def test_what_is_not_a_string_is_no_statement(self):
        for value in (None, 12, {}, ['<p>x</p>'], b'<p>x</p>'):
            self.assertEqual(statement_text(value), '')

    def test_nothing_a_server_sends_makes_it_rescan_and_what_is_read_is_bounded(self):
        started = time.monotonic()
        self.assertEqual(statement_text('<a' * 100000), '<a' * 100000)
        statement_text('<' * STATEMENT_MAX_HTML + '>')
        statement_text('<script>' * 30000)
        statement_text('<a href="https://x">' * 10000 + '</a>' * 10000)
        statement_text('&' * STATEMENT_MAX_HTML)
        self.assertLess(time.monotonic() - started, 5)
        self.assertEqual(len(statement_text('x' * (STATEMENT_MAX_HTML + 10))), STATEMENT_MAX_HTML)


class StatementOfTest(unittest.TestCase):
    def setUp(self):
        i18n.set_language('fr')

    def test_the_description_as_text_with_the_handouts(self):
        shaped = statement_of(ASSIGNMENT, HANDOUTS, read_instant)
        self.assertEqual(shaped['title'], 'Dissertation')
        self.assertEqual(shaped['deadline'], datetime(2026, 12, 18, 17, 0, tzinfo=timezone.utc))
        self.assertEqual(shaped['text'], 'Rédigez deux parties.\n\n- Un')
        self.assertEqual(shaped['attachments'], [{'id': 'att-1', 'name': 'sujet.pdf', 'size': 2048},
                                                 {'id': 'att-2', 'name': 'outil.exe', 'size': 10}])
        self.assertFalse(shaped['waiting'])

    def test_nothing_is_trusted_for_its_shape(self):
        shaped = statement_of({'title': 42, 'deadline': 'demain', 'exam_minutes': '120', 'exam_waiting': 'yes',
                               'description': {'html': 'x'}},
                              [None, 'att', {'id': '../auth/me', 'name': 'x.pdf'}, {'id': 'att-2', 'name': ''},
                               {'id': 'att-3', 'name': 'a\nb.pdf', 'size': -1},
                               {'id': 'att-4', 'name': 'c.pdf', 'size': True}],
                              read_instant)
        self.assertEqual(shaped, {'title': '', 'deadline': None, 'examMinutes': None, 'examTools': ['webapp'],
                                  'waiting': False, 'text': '',
                                  'attachments': [{'id': 'att-3', 'name': 'a b.pdf', 'size': None},
                                                  {'id': 'att-4', 'name': 'c.pdf', 'size': None}]})
        self.assertEqual(statement_of(None, 'x', read_instant)['attachments'], [])
        many = [{'id': 'a%d' % i, 'name': 'n%d.pdf' % i} for i in range(50)]
        self.assertEqual(len(statement_of({}, many, read_instant)['attachments']), 20)


class StatementPageTest(unittest.TestCase):
    def setUp(self):
        i18n.set_language('fr')

    def tearDown(self):
        i18n.set_language('fr')

    def test_the_title_the_deadline_then_the_text(self):
        shaped = statement_of(ASSIGNMENT, HANDOUTS, read_instant)
        due = shaped['deadline'].astimezone().strftime('%d/%m/%Y à %H:%M')
        self.assertEqual(statement_page(shaped),
                         'Dissertation\nÀ rendre avant le %s\n\nRédigez deux parties.\n\n- Un' % due)
        self.assertEqual([attachment_label(a) for a in shaped['attachments']],
                         ['sujet.pdf (2 Kio)', 'outil.exe (10 o)'])
        self.assertEqual(attachment_label({'id': 'a', 'name': 'sans taille.pdf', 'size': None}), 'sans taille.pdf')

    def test_an_exam_not_started_says_so_instead_of_an_empty_page(self):
        shaped = statement_of({'title': 'Partiel', 'description': '', 'exam_minutes': 90, 'exam_waiting': True}, [],
                              read_instant)
        self.assertEqual(statement_page(shaped), 'Partiel\nÉpreuve de 90 min\n\nCette épreuve s’écrit dans l’éditeur '
                         'Certimens. Écrire ici sera signalé à votre enseignant.\n\nL’épreuve n’a pas encore commencé.')

    def exam_line(self, exam):
        assignment = {'title': 'Partiel', 'description': '<p>Sujet.</p>', 'exam_minutes': 90, 'exam': exam}
        shaped = statement_of(assignment, [], read_instant)
        return statement_page(shaped).split('\n\n')[1]

    def test_an_exam_says_whether_it_may_be_written_in_writer(self):
        editor = 'Cette épreuve s’écrit dans l’éditeur Certimens. Écrire ici sera signalé à votre enseignant.'
        self.assertEqual(self.exam_line({'agents': ['webapp', 'libreoffice']}),
                         'Cette épreuve peut s’écrire ici. Quitter le document et coller un texte sont mesurés, '
                         'et montrés à votre enseignant.')
        # The default the engine reads when the rules were never set, and whatever is no list.
        for exam in ({'agents': ['webapp']}, None, {}, {'agents': 'libreoffice'}, {'agents': []},
                     {'agents': ['excel', 12, None, ['webapp']]}, 'libreoffice'):
            with self.subTest(exam=exam):
                self.assertEqual(self.exam_line(exam), editor)
        # Other tools allowed: named as the Certimens space names them, in a fixed order.
        self.assertEqual(self.exam_line({'agents': ['jetbrains', 'word', 'webapp', '<b>x</b>']}),
                         'Cette épreuve s’écrit avec : Éditeur Certimens, Complément Word, Plugin JetBrains. '
                         'Écrire ici sera signalé à votre enseignant.')
        self.assertEqual(self.exam_line({'agents': ['browser', 'vscode']}),
                         'Cette épreuve s’écrit avec : Extension de navigateur, Extension VS Code. '
                         'Écrire ici sera signalé à votre enseignant.')
        self.assertEqual(exam_tools({'exam': {'agents': ['libreoffice', 'webapp', 'libreoffice']}}),
                         ['webapp', 'libreoffice'])
        self.assertEqual([tool_name(kind) for kind in ('webapp', 'libreoffice')],
                         ['Éditeur Certimens', 'Extension LibreOffice Writer'])

    def test_work_that_is_not_an_exam_says_nothing_of_one(self):
        shaped = statement_of({'title': 'TP', 'description': '<p>Sujet.</p>', 'exam': {'agents': ['libreoffice']}}, [],
                              read_instant)
        self.assertEqual(statement_page(shaped), 'TP\n\nSujet.')

    def test_the_exam_is_worded_in_english_when_the_interface_is(self):
        i18n.set_language('en')
        self.assertEqual(self.exam_line({'agents': ['libreoffice']}),
                         'This exam can be written here. Leaving the document and pasting are measured, '
                         'and shown to your teacher.')
        self.assertEqual(self.exam_line(None),
                         'This exam must be written in the Certimens editor. '
                         'Writing here will be flagged to your teacher.')
        self.assertEqual(self.exam_line({'agents': ['word', 'webapp']}),
                         'This exam must be written with: Certimens editor, Word add-in. '
                         'Writing here will be flagged to your teacher.')

    def test_nothing_written_says_so_and_handouts_alone_are_a_statement(self):
        self.assertEqual(statement_page(statement_of({'title': 'TP'}, [], read_instant)),
                         'TP\n\nCe devoir n’a pas d’énoncé rédigé.')
        self.assertEqual(statement_page(statement_of({'title': 'TP'}, HANDOUTS[:1], read_instant)), 'TP')
        # An assignment without a title is still headed.
        self.assertTrue(statement_page(statement_of({}, [], read_instant)).startswith('Énoncé\n'))

    def test_in_english_when_the_interface_is(self):
        i18n.set_language('en')
        shaped = statement_of({'title': 'Midterm', 'exam_minutes': 60, 'exam_waiting': True}, [], read_instant)
        self.assertEqual(statement_page(shaped), 'Midterm\n60-minute exam\n\nThis exam must be written in the '
                         'Certimens editor. Writing here will be flagged to your teacher.\n\n'
                         'The exam has not started yet.')
        self.assertEqual(format_size(int(1.5 * 1024 * 1024)), '1.5 MiB')

    def test_sizes_are_written_as_the_certimens_space_writes_them(self):
        sizes = (0, 1023, 1536, 2048, int(1.25 * 1024 * 1024), 15 * 1024 * 1024)
        self.assertEqual([format_size(size) for size in sizes],
                         ['0 o', '1023 o', '2 Kio', '2 Kio', '1,3 Mio', '15 Mio'])


class HandoutFileNameTest(unittest.TestCase):
    def test_a_name_and_nothing_of_a_path_of_a_type_a_teacher_may_attach(self):
        self.assertEqual(handout_file_name('sujet.pdf'), 'sujet.pdf')
        self.assertEqual(handout_file_name('Corpus Été.DOCX'), 'Corpus Été.docx')
        self.assertEqual(handout_file_name('../../etc/x.PDF'), '_.._etc_x.pdf')
        self.assertEqual(handout_file_name('a/b\\c:d.png'), 'a_b_c_d.png')
        self.assertEqual(handout_file_name('...caché.txt'), 'caché.txt')
        self.assertEqual(len(handout_file_name('x' * 400 + '.pdf')), 124)

    def test_what_a_system_would_run_or_is_no_document_is_not_opened(self):
        for name in ('outil.exe', 'a.pdf.exe', 'run.bat', 'x.desktop', 'x.sh', 'x.lnk', 'x.html', 'x.svg', 'x.js',
                     '.pdf', 'pdf', 'sans extension', '', None, 12):
            with self.subTest(name=name):
                self.assertEqual(handout_file_name(name), '')
        for extension in ('exe', 'bat', 'cmd', 'sh', 'html', 'htm', 'svg', 'js', 'jar', 'lnk', 'desktop', 'app', 'py'):
            self.assertNotIn(extension, HANDOUT_EXTENSIONS)

    def test_the_module_knows_nothing_of_uno_nor_of_the_network(self):
        with open(statement.__file__, encoding='utf-8') as handle:
            source = handle.read()
        for name in ('import uno', 'urllib', 'com.sun.star'):
            self.assertNotIn(name, source)


if __name__ == '__main__':
    unittest.main()
