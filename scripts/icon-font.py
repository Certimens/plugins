#!/usr/bin/env python3
"""Builds the icon font of the VS Code agent (vscode/src/media/certimens-icons.woff).

The status bar of VS Code only draws an icon that comes from a font: `$(name)` resolves to a
codicon, or to a glyph an extension declares under `contributes.icons`. The nib of the brand is
therefore shipped as a font of one glyph, drawn from the very path of the activity-bar icon
(vscode/src/media/shield.svg), so the two cannot drift apart.

It is run by hand, when the mark changes, and not by the build: it needs fontTools, which is
no dependency of this repository.

    python3 -m venv /tmp/fontenv && /tmp/fontenv/bin/pip install fonttools
    /tmp/fontenv/bin/python scripts/icon-font.py
"""
import re
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.areaPen import AreaPen
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.reverseContourPen import ReverseContourPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'vscode/src/media/shield.svg'
OUT = ROOT / 'vscode/src/media/certimens-icons.woff'

# The private-use code point package.json names for `certimens-nib`.
CODEPOINT = 0xE001
EM, ASCENT, DESCENT = 1000, 850, 150
# The path is drawn in a box of 124 by 204 around its own origin, y pointing down. It is scaled
# to the height of a capital and centred on the middle of the line, as a codicon is.
SCALE = 4.2


def contours(path):
    """The sub-paths of the mark: the cap, the body, then the two shapes cut out of the body."""
    return ['M' + part for part in path.split('M') if part.strip()]


def main():
    path = re.search(r'\sd="([^"]+)"', SOURCE.read_text(encoding='utf-8')).group(1)
    parts = contours(path)
    if len(parts) != 4:
        raise SystemExit(f'{SOURCE.name}: expected the 4 sub-paths of the nib, found {len(parts)}')

    pen = TTGlyphPen(None)
    middle = (ASCENT - DESCENT) / 2
    # y is flipped (a font's y axis points up), which reverses every contour once.
    place = (SCALE, 0, 0, -SCALE, EM / 2, middle + 2 * SCALE)
    for index, part in enumerate(parts):
        drawn = RecordingPen()
        parse_path(part, TransformPen(drawn, place))
        area = AreaPen()
        drawn.replay(area)
        # The SVG fills with the even-odd rule; a font fills by winding. Whatever way the source
        # draws them, the hole and the slit are therefore wound against the shapes that are
        # filled: clockwise for those (a negative area, y pointing up), the other way for the cuts.
        cut = index >= 2
        target = Cu2QuPen(pen, max_err=1.0, reverse_direction=False)
        drawn.replay(ReverseContourPen(target) if (area.value > 0) != cut else target)

    builder = FontBuilder(EM, isTTF=True)
    builder.setupGlyphOrder(['.notdef', 'nib'])
    builder.setupCharacterMap({CODEPOINT: 'nib'})
    builder.setupGlyf({'.notdef': TTGlyphPen(None).glyph(), 'nib': pen.glyph()})
    # The left side bearing is where the outline starts: a renderer places the glyph by it, and
    # a bearing of zero would push the nib against the left edge of its cell.
    bearing = builder.font['glyf']['nib'].xMin
    builder.setupHorizontalMetrics({'.notdef': (EM, 0), 'nib': (EM, bearing)})
    builder.setupHorizontalHeader(ascent=ASCENT, descent=-DESCENT)
    builder.setupNameTable({'familyName': 'Certimens Icons', 'styleName': 'Regular'})
    builder.setupOS2(sTypoAscender=ASCENT, sTypoDescender=-DESCENT, usWinAscent=ASCENT, usWinDescent=DESCENT)
    builder.setupPost()
    # A fixed date, so that rebuilding an unchanged mark yields the same bytes.
    builder.setupHead(unitsPerEm=EM, created=0, modified=0)
    builder.font['head'].created = builder.font['head'].modified = 0
    builder.font.recalcTimestamp = False
    builder.font.flavor = 'woff'
    builder.save(OUT)
    print(f'{OUT.relative_to(ROOT)}: {OUT.stat().st_size} bytes')


if __name__ == '__main__':
    main()
