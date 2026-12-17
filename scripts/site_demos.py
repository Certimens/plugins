"""The animated diagrams of the documentation site: where to click, in what order.

**What they are.** Each one replays an installation procedure written on the same page, in the
product's own interface as the student will meet it: the real layout and placement — Word's
ribbon and its « Compléments Office » dialog, the store page and the browser's Extensions menu,
the LibreOffice catalogue's page, the browser's downloads and LibreOffice's « Extensions » dialog
with its confirmation and restart prompt, VS Code's activity bar, the JetBrains « Paramètres »
dialog's Marketplace tab — with the **labels the product itself shows** in the page's language
(`site_content.DEMOS`, where each one that could not be read in the product's own sources or
documentation says so), and each product's neutral light-theme colours. What makes somebody find
the button is that it looks where it is and says what it says.

**What they are not.** No vendor logo, no vendor icon: where a product shows its mark, the
drawing shows an empty neutral square, and the few glyphs it needs (a magnifier, a puzzle piece,
a gear, a pin) are drawn here from plain shapes. No bitmap, no screenshot: flat vector shapes in
the product's arrangement. The Certimens elements — the mark, the agent's own pane — keep the
Certimens palette, which is how the eye tells the agent from its host. The written steps stay the
primary content; each drawing's `<desc>` states the same steps in words.

**How they move.** Inline SVG, so the page's font and selection apply to the labels, and the
animation is CSS `@keyframes` written into the drawing's own `<style>` — no script, no SMIL,
nothing loaded. The timeline is declared by class names on the shapes and turned into keyframes
here:

    k12   visible from click 1 until click 2      k0z  always visible (no class needed)
    k3z   visible from click 3 to the end         h2   the hover ring of click 2, for a moment

The cursor travels from one click target to the next, presses (a shrink and a ripple), and the
loop holds its final frame for the last fifth before starting again.

**On a phone** the whole window would be too small to read, so under 600 px the drawing becomes
a camera: the scene is scaled up and follows the cursor from one click target to the next
(`camera` below), and comes to rest on the result. The keyframes are the same clicks, so nothing
is written twice.

**The static frame is the final frame.** Every element's base style is its state at the end of
the loop; the animation only describes how it got there. So `prefers-reduced-motion: reduce`
and the pause/play control (a checkbox drawn as an icon, site.css) remove the animation and leave the finished
picture — the installed agent — rather than an empty window; on a phone, centred on the result.

The keyframe rules are scoped with `:where(.demo-<key>)`, which weighs nothing: two drawings on
one page share class names and must not share timings, and site.css must still be able to switch
the animation off without `!important`.
"""

import html
import re

# Certimens: the charter of its website, for what belongs to the agent.
INK = '#1A202C'
MUTED = '#54595F'
GOLD = '#C5A059'
SLATE = '#1E293B'
WHITE = '#FFFFFF'

# Neutral host chrome: light greys, hairlines, placeholder bars.
LINE = '#D9D9D9'
SOFT = '#F5F5F5'
BAR = '#E1E3E6'
GREY = '#6B6B6B'

WIDTH, HEIGHT = 640, 360

# Where the loop starts and where it stops moving: clicks are spread between the two, and what
# lies beyond the last one is the pause on the finished picture.
FIRST, LAST = 6.0, 80.0

# The phone camera: how much it enlarges (it switches on at 600 px and below). The media query
# is written `max-width`, not `width <=`: a `<` inside the drawing's <style> is not well-formed XML.
ZOOM = 1.8


def esc(text):
    return html.escape(text, quote=True)


def text_width(label, size):
    """A generous estimate of a label's width: the boxes are sized from it, in both languages."""
    return len(label) * size * 0.6


# --- Drawing primitives ---------------------------------------------------------------------

def t(x, y, label, size=11, fill=INK, weight=500, anchor='start', cls=''):
    klass = f' class="{cls}"' if cls else ''
    return (f'<text x="{x:g}" y="{y:g}" font-size="{size}" font-weight="{weight}" fill="{fill}" '
            f'text-anchor="{anchor}"{klass}>{esc(label)}</text>')


def rect(x, y, w, h, fill=WHITE, stroke=None, rx=4, cls='', width=1):
    edge = f' stroke="{stroke}" stroke-width="{width}"' if stroke else ''
    klass = f' class="{cls}"' if cls else ''
    return f'<rect x="{x:g}" y="{y:g}" width="{w:g}" height="{h:g}" rx="{rx}" fill="{fill}"{edge}{klass}/>'


def path(d, stroke=GREY, fill='none', width=1.4):
    return f'<path d="{d}" fill="{fill}" stroke="{stroke}" stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round"/>'


def group(content, cls):
    return f'<g class="{cls}">{content}</g>' if cls else content


def controls(x, y, ink):
    """Minimise, maximise, close: the three marks at the right of a desktop window's title bar."""
    return (path(f'M{x} {y}h9', ink) + rect(x + 22, y - 5, 9, 9, 'none', ink, 1)
            + path(f'M{x + 45} {y - 5}l9 9m0-9-9 9', ink))


def app_window(x, y, w, h, title, bar, ink=INK, centred=True, bar_h=30):
    """A desktop window: its title bar, an empty square where the product's mark would be, the
    title, the three controls."""
    head = (f'<path d="M{x} {y + bar_h}V{y + 8}a8 8 0 0 1 8-8h{w - 16}a8 8 0 0 1 8 8v{bar_h - 8}z" fill="{bar}"/>')
    title_x, anchor = (x + w / 2, 'middle') if centred else (x + 34, 'start')
    return (rect(x, y, w, h, WHITE, LINE, 8) + head
            + rect(x + 10, y + bar_h / 2 - 6, 12, 12, 'none', ink, 3, width=1.2)
            + t(title_x, y + bar_h / 2 + 4, title, 11, ink, 500, anchor)
            + controls(x + w - 70, y + bar_h / 2, ink))


def dialog(x, y, w, h, title, size=12, close=True, bar=WHITE):
    """A dialog: a white sheet, its title, its close mark."""
    out = rect(x, y, w, h, bar, '#BDBDBD', 6) + t(x + 14, y + 22, title, size, INK, 700)
    if close:
        out += path(f'M{x + w - 22} {y + 13}l8 8m0-8-8 8', GREY)
    return out


def button(x, y, label, kind='neutral', size=11, cls='', w=None, h=None, pill=False):
    """A labelled button; returns its markup, the point the cursor presses, and its width.

    `kind` is a colour pair: the host's own (`office`, `chrome`, `vscode`, `jetbrains`,
    `catalogue`, `neutral`, `outline`) or the agent's (`primary`, gold carrying ink — the charter's one way of
    wearing gold)."""
    w = w or text_width(label, size) + 22
    h = h or size + 13
    fill, ink, stroke = {
        'primary': (GOLD, INK, None),
        'office': ('#0F6CBD', WHITE, None),
        'chrome': ('#0B57D0', WHITE, None),
        'vscode': ('#005FB8', WHITE, None),
        'jetbrains': ('#3574F0', WHITE, None),
        'outline': (WHITE, '#3574F0', '#3574F0'),
        'catalogue': ('#188203', WHITE, None),
        'neutral': (WHITE, INK, '#BDBDBD'),
        'link': ('none', '#0B57D0', None),
    }[kind]
    markup = group(rect(x, y, w, h, fill, stroke, h / 2 if pill else 4)
                   + t(x + w / 2, y + h / 2 + size * 0.36, label, size, ink, 600, 'middle'), cls)
    # The cursor presses near the right end, so that its arrow leaves the label readable.
    return markup, (x + w - min(12, w / 4), y + h / 2 + 2), w


def ring(x, y, w, h, cls):
    """The gold ring that marks what is about to be clicked, or what has just appeared."""
    return rect(x - 3, y - 3, w + 6, h + 6, 'none', GOLD, 6, cls, 2.5)


# The nib of the agents' icon, in the units of the brand's own drawing: a cap, a body, and the
# breather hole and slit cut out of it (even-odd), so the tile shows through them.
NIB = ('M-30-100H30V-82H-30Z M-34-70H34C38-38 56-20 62 4C44 34 18 62 0 104C-18 62-44 34-62 4'
       'C-56-20-38-38-34-70Z M-13 2a13 13 0 1 0 26 0a13 13 0 1 0-26 0Z M-4 14.7H4V92H-4Z')


def brand_mark(x, y, scale=1.0, cls=''):
    """The agents' icon, centred on (x, y) and drawn flat: the gold nib on its dark tile.

    It takes the room the mark has always taken here (22 units at scale 1), so every place
    that puts it beside a label keeps its spacing.
    """
    return group(f'<g transform="translate({x:g} {y:g}) scale({scale:g})">'
                 f'<rect x="-11" y="-10" width="22" height="22" rx="4.8" fill="#0F172A"/>'
                 f'<path transform="translate(0 0.8) scale(0.088)" fill-rule="evenodd" d="{NIB}" fill="{GOLD}"/>'
                 f'</g>', cls)


def tile(x, y, size=12, fill=BAR):
    """A neutral square where the host shows an icon of its own."""
    return rect(x, y, size, size, fill, rx=3)


def lines(x, y, w, count, gap=12, fill=BAR, cls=''):
    """Grey bars standing for text: what is written in the document is not the point here."""
    bars = ''.join(rect(x, y + i * gap, w * (0.6 if i % 4 == 3 else 1), 5, fill, rx=2.5)
                   for i in range(count))
    return group(bars, cls)


def magnifier(x, y, ink=GREY):
    return f'<circle cx="{x}" cy="{y}" r="4.5" fill="none" stroke="{ink}" stroke-width="1.4"/>' + path(f'M{x + 3.3} {y + 3.3}l3.5 3.5', ink)


def field(x, y, w, label, h=24, size=11, ink=INK, search=True, stroke='#BDBDBD', rx=4, cls=''):
    """A text field, already holding what is typed in it."""
    inner = magnifier(x + 13, y + h / 2 - 1) if search else ''
    return group(rect(x, y, w, h, WHITE, stroke, rx) + inner
                 + t(x + (26 if search else 9), y + h / 2 + size * 0.36, label, size, ink, 500), cls)


def row_of(x, y, labels, size, gap, fill=INK, weight=500, upto=None):
    """Words set side by side — a menu bar, a row of tabs. Returns the markup and where each
    word sits, `(x, width)`, so that a click can be aimed at one of them."""
    out, where = [], {}
    for label in labels:
        w = text_width(label, size)
        if upto and x + w > upto:
            break
        out.append(t(x, y, label, size, fill, weight))
        where[label] = (x, w)
        x += w + gap
    return ''.join(out), where


def wrap(label, budget):
    """Splits a sentence into lines of at most `budget` characters, on spaces."""
    out, line = [], ''
    for word in label.split():
        if line and len(line) + 1 + len(word) > budget:
            out.append(line)
            line = word
        else:
            line = f'{line} {word}'.strip()
    return [*out, line] if line else out


def paragraph(x, y, label, budget, size=10, fill=MUTED, cls='', anchor='start', weight=500):
    return group(''.join(t(x, y + i * (size + 4), part, size, fill, weight, anchor)
                         for i, part in enumerate(wrap(label, budget))), cls)


def agent_pane(x, y, w, L, button_y, title=True):
    """The agent's own panel, as the student finds it after installing: the mark, its
    sentence, its sign-in button. Certimens colours, whatever the host."""
    out = ''
    if title:
        out += brand_mark(x + 16, y + 16, 0.75) + t(x + 30, y + 20, 'Certimens', 11, INK, 700)
    out += paragraph(x + 10, y + 44, L['pane'], int((w - 20) / 5.6))
    sign, _, _ = button(x + 10, button_y, L['login'], 'primary', w=w - 20)
    return out + sign


# --- Scenes ---------------------------------------------------------------------------------
#
# Each scene draws one procedure and returns (markup, clicks, seconds, focus, park): the click
# targets in order, the cursor starting from the bottom right corner; the point the phone camera
# settles on at the end — the result —, and where the cursor waits meanwhile, off it. The labels
# come from the page's language.

WX, WY, WW, WH = 16, 12, 608, 336


def scene_word(L):
    blue = '#185ABD'
    out = [app_window(WX, WY, WW, WH, L['doc'], blue, WHITE)]
    # The tab row and the classic ribbon, groups labelled underneath.
    out.append(rect(WX + 1, 42, WW - 2, 24, '#F3F3F3', rx=0))
    tabs, where = row_of(32, 58, L['tabs'], 10.5, 14, INK, 500, upto=WX + WW - 10)
    out.append(tabs)
    hx, hw = where[L['tabs'][1]]
    out.append(t(hx, 58, L['tabs'][1], 10.5, blue, 700) + rect(hx, 62, hw, 2.5, blue, rx=1))
    out.append(rect(WX + 1, 66, WW - 2, 62, '#FAFAFA', rx=0) + path(f'M{WX + 1} 128h{WW - 2}', LINE, width=1))
    groups = [(28, 64), (100, 160), (268, 118), (394, 112)]
    for (gx, gw), label in zip(groups, L['groups']):
        out.append(''.join(tile(gx + 8 + (i // 2) * 20, 76 + (i % 2) * 18, 14) for i in range(2 * ((gw - 8) // 20)))
                   + t(gx + gw / 2, 122, label, 9, GREY, 500, 'middle')
                   + path(f'M{gx + gw + 3} 72v50', LINE, width=1))
    # The Add-ins button: a large icon over its name, in a group of its own.
    ax = 520
    out.append(group(''.join(tile(ax + 26 + (i % 2) * 11, 72 + (i // 2) * 11, 9, '#BFC5CE') for i in range(4))
                     + t(ax + 37, 108, L['addins'], 10, INK, 600, 'middle')
                     + t(ax + 37, 122, L['addins'], 9, GREY, 500, 'middle'), ''))
    out.append(ring(ax + 2, 70, 70, 44, 'h1'))
    c1 = (ax + 52, 100)
    out.append(rect(WX + 1, 129, WW - 2, 205, '#E6E6E6', rx=0) + rect(120, 140, 290, 194, WHITE, rx=0)
               + lines(146, 164, 238, 12, 13))
    out.append(rect(WX + 1, 334, WW - 2, 13, '#F3F3F3', rx=0) + rect(30, 338, 60, 5, BAR, rx=2) + rect(100, 338, 50, 5, BAR, rx=2))
    # Click 1: the Add-ins flyout, its last line « More Add-ins ».
    fw = max(180, text_width(L['more'], 11) + 50)
    fx = WX + WW - fw - 8
    flyout = (rect(fx, 116, fw, 120, WHITE, '#BDBDBD', 6)
              + ''.join(tile(fx + 14, 130 + i * 26, 18, '#E8EAED') + rect(fx + 40, 134 + i * 26, fw - 70, 6, BAR, rx=3)
                        for i in range(3))
              + path(f'M{fx + 8} 208h{fw - 16}', LINE, width=1)
              + path(f'M{fx + 18} 216v12m-6-6h12', GREY) + t(fx + 34, 226, L['more'], 11, INK, 600)
              + ring(fx + 8, 211, fw - 16, 20, 'h2'))
    out.append(group(flyout, 'k12'))
    c2 = (fx + 34 + text_width(L['more'], 11) - 8, 223)
    # Click 2: the « Office Add-ins » dialog, on its store tab; click 3 adds. My Add-ins comes
    # first and Store last, as in Microsoft's own screenshot of the dialog.
    dx, dy, dw, dh = 70, 56, 470, 270
    add, c3, w3 = button(dx + dw - 86, dy + 122, L['add'], 'office', w=66)
    sx = dx + 30 + text_width(L['mine_tab'], 10)
    store = (dialog(dx, dy, dw, dh, L['dialog'], 13)
             + t(dx + 16, dy + 50, L['mine_tab'], 10, GREY, 600)
             + t(sx, dy + 50, L['store_tab'], 10, '#0F6CBD', 700)
             + rect(sx, dy + 54, text_width(L['store_tab'], 10), 2, '#0F6CBD', rx=1)
             + field(dx + 16, dy + 66, 150, 'Certimens')
             + ''.join(rect(dx + 16, dy + 106 + i * 18, 90 - (i % 3) * 18, 6, BAR, rx=3) for i in range(7))
             + rect(dx + 180, dy + 66, dw - 196, 1, LINE, rx=0)
             + rect(dx + 186, dy + 110, 44, 44, '#F3F3F3', rx=6) + brand_mark(dx + 208, dy + 132, 1.4)
             + t(dx + 240, dy + 124, 'Certimens', 13, INK, 700)
             + ''.join(f'<path transform="translate({dx + 244 + i * 12} {dy + 136})" d="M0-4 1.2-1.2 4-1 1.8 .8 2.5 3.8 0 2.2-2.5 3.8-1.8.8-4-1-1.2-1.2z" fill="#BFC5CE"/>' for i in range(5))
             + paragraph(dx + 240, dy + 158, L['tagline'], 30, 10, GREY)
             + add + ring(dx + dw - 86, dy + 122, w3, 24, 'h3')
             + rect(dx + 186, dy + 194, dw - 210, 6, BAR, rx=3) + rect(dx + 186, dy + 208, dw - 260, 6, BAR, rx=3))
    out.append(group(store, 'k23'))
    # Click 3: the task pane opens on the right of the document.
    px = 434
    pane = (rect(px, 129, WX + WW - px - 1, 205, WHITE, rx=0) + path(f'M{px} 129v205', '#BDBDBD', width=1)
            + path(f'M{WX + WW - 22} 139l7 7m0-7-7 7', GREY)
            + agent_pane(px, 129, WX + WW - px - 1, L, 230)
            + ring(px + 2, 131, WX + WW - px - 5, 201, ''))
    out.append(group(pane, 'k3z'))
    return ''.join(out), [c1, c2, c3], 10, (520, 200), (300, 300)


def puzzle(x, y, ink=GREY):
    """A puzzle piece, from plain strokes: the browsers' Extensions menu."""
    return path(f'M{x} {y + 4}h4a2.5 2.5 0 1 1 5 0h4v4a2.5 2.5 0 1 1 0 5v4h-4a2.5 2.5 0 1 0-5 0h-4z', ink, width=1.4)


def pin(x, y, ink=GREY, fill='none'):
    """A pushpin, from plain strokes."""
    return path(f'M{x - 4} {y - 6}h8l-1.5 5 3 3h-11l3-3zM{x} {y + 2}v6', ink, fill, 1.3)


def browser_frame(tab, url):
    """A browser window as Chrome draws it: the tab strip with one tab, its favicon an empty
    circle; the toolbar with back, forward, reload and the address field. A title longer than
    the tab is cut, as Chrome cuts it (with a fade, which a cut stands for here)."""
    if len(tab) > 28:
        tab = tab[:27].rstrip()
    return (rect(WX, WY, WW, WH, WHITE, LINE, 8)
            + f'<path d="M{WX} {WY + 34}V{WY + 8}a8 8 0 0 1 8-8h{WW - 16}a8 8 0 0 1 8 8v26z" fill="#DFE3E7"/>'
            + f'<path d="M24 46v-18a6 6 0 0 1 6-6h196a6 6 0 0 1 6 6v18z" fill="{WHITE}"/>'
            '<circle cx="40" cy="34" r="5" fill="none" stroke="#9AA0A6" stroke-width="1.3"/>'
            + t(52, 38, tab, 10.5, INK, 500) + path('M218 30l7 7m0-7-7 7', GREY, width=1.2)
            + path('M244 34h10m-5-5v10', GREY) + controls(WX + WW - 70, 30, INK)
            + rect(WX + 1, 46, WW - 2, 34, WHITE, rx=0) + path(f'M{WX + 1} 80h{WW - 2}', LINE, width=1)
            + path('M34 63h12m-5-5-5 5 5 5', GREY) + path('M62 63h12m-5-5 5 5-5 5', '#BDBDBD')
            + path('M98 58a6 6 0 1 0 2 4M100 56v4h-4', GREY)
            + rect(112, 51, 360, 24, '#F1F3F4', rx=12) + path('M124 60h8m-8 6h8', GREY, width=1.2)
            + t(140, 67, url, 10.5, INK, 500))


def scene_browser(L):
    out = [browser_frame(L['tab'], L['url'])]
    out.append(puzzle(508, 54) + ring(503, 53, 26, 22, 'h3'))
    c3 = (521, 66)
    out.append('<circle cx="550" cy="63" r="8" fill="#E8EAED"/>' + ''.join(f'<circle cx="578" cy="{57 + i * 6}" r="1.4" fill="{GREY}"/>' for i in range(3)))
    # The mark pinned beside the Extensions menu: what the whole procedure is for.
    out.append(group(brand_mark(488, 63, 0.75) + ring(479, 53, 18, 21, ''), 'k4z'))
    # The store's page: its name as text, a search field, the listing.
    out.append(tile(34, 92, 20, '#E8EAED') + t(62, 107, L['store'], 13, '#5F6368', 600)
               + rect(380, 92, 220, 26, '#F1F3F4', rx=13) + magnifier(396, 104))
    addc, c1, w1 = button(600 - text_width(L['install'], 11.5) - 24 - 14, 140, L['install'], 'chrome', 11.5, pill=True)
    out.append(rect(34, 134, 50, 50, '#F1F3F4', rx=10) + brand_mark(59, 159, 1.8)
               + t(98, 154, 'Certimens', 18, INK, 700) + t(98, 172, 'certimens.fr', 10.5, '#0B57D0', 500)
               + rect(98, 182, 64, 16, '#F1F3F4', rx=8) + rect(168, 182, 52, 16, '#F1F3F4', rx=8)
               + addc + ring(c1[0] - w1 + 12, 140, w1, 24.5, 'h1')
               + path(f'M34 214h{566}', LINE, width=1) + lines(34, 232, 560, 8, 13))
    # Click 1: the browser asks; click 2 grants.
    bx, by, bw = 170, 86, 300
    ok, c2, w2 = button(bx + 16, by + 118, L['accept'], 'chrome', 11, pill=True)
    cancel, _, _ = button(bx + 24 + w2, by + 118, L['cancel'], 'neutral', 11, pill=True)
    ask = (rect(bx, by, bw, 156, WHITE, '#BDBDBD', 10) + brand_mark(bx + 24, by + 26, 0.9)
           + t(bx + 40, by + 30, L['ask'], 13, INK, 700) + t(bx + 16, by + 56, L['it_can'], 11, INK, 500)
           + paragraph(bx + 24, by + 76, L['permission'], 46, 10.5, GREY)
           + f'<circle cx="{bx + 18}" cy="{by + 73}" r="1.6" fill="{GREY}"/>'
           + ok + cancel + ring(bx + 16, by + 118, w2, 24, 'h2'))
    out.append(group(ask, 'k12'))
    # Click 3 opens the Extensions menu, click 4 pins the mark.
    mx, my, mw = 350, 82, 250
    menu = (rect(mx, my, mw, 116, WHITE, '#BDBDBD', 8) + t(mx + 14, my + 24, L['extensions'], 12, INK, 700)
            + path(f'M{mx + mw - 22} {my + 14}l8 8m0-8-8 8', GREY)
            + brand_mark(mx + 22, my + 54, 0.8) + t(mx + 36, my + 58, 'Certimens', 11, INK, 500)
            + pin(mx + mw - 46, my + 54) + ''.join(f'<circle cx="{mx + mw - 20}" cy="{my + 48 + i * 6}" r="1.3" fill="{GREY}"/>' for i in range(3))
            + ring(mx + mw - 56, my + 43, 20, 22, 'h4')
            + path(f'M{mx} {my + 78}h{mw}', LINE, width=1)
            + tile(mx + 14, my + 89, 12, '#E8EAED') + t(mx + 34, my + 99, L['manage'], 11, INK, 500))
    out.append(group(menu, 'k34'))
    c4 = (mx + mw - 42, my + 57)
    return ''.join(out), [c1, c2, c3, c4], 11, (470, 90), (430, 140)


def scene_libreoffice(L):
    """The catalogue is a website: it serves the `.oxt`, and LibreOffice installs what it opens.

    LibreOffice has no store inside its own window. The Extensions dialog's « Get more
    extensions online... » is a link to the website (`getextensions`, a `weld::LinkButton` with
    a URI, desktop/source/deployment/gui/dp_gui_dialog2.cxx), and the in-app « Additions » dialog
    that does install (cui/source/dialogs/AdditionsDialog.cxx) is on no menu of Writer
    (sw/uiconfig/swriter/menubar/menubar.xml has only `.uno:ExtensionManager`). So the drawing
    shows what the student does: « Download latest » on the extension's page, the file opened
    from the browser's downloads, LibreOffice's own confirmation, then its restart prompt."""
    oxt = 'certimens-libreoffice-X.Y.Z.oxt'
    out = [app_window(WX, WY, WW, WH, L['doc'], WHITE, INK)]
    out.append(path(f'M{WX + 1} 42h{WW - 2}', LINE, width=1))
    # The menu bar. After the restart, the add-on menu sits before « Window ».
    before = L['menus'][:L['menus'].index(L['tools']) + 1]
    after = L['menus'][len(before):]
    menus, where = row_of(26, 56, before, 9.5, 9)
    out.append(menus)
    tx, tw = where[L['tools']]
    nx = tx + tw + 9
    out.append(group(row_of(nx, 56, after, 9.5, 9)[0], 'k05'))
    cw = text_width('Certimens', 9.5)
    out.append(group(t(nx, 56, 'Certimens', 9.5, INK, 700) + ring(nx - 4, 45, cw + 8, 16, '')
                     + row_of(nx + cw + 9, 56, after, 9.5, 9, upto=WX + WW - 4)[0], 'k5z'))
    # Two toolbars, then the page.
    out.append(rect(WX + 1, 62, WW - 2, 40, '#F7F7F7', rx=0)
               + ''.join(tile(28 + i * 18, 67, 12, '#D5D8DC') for i in range(24))
               + rect(28, 85, 120, 14, WHITE, '#C8C8C8', 2) + rect(154, 85, 90, 14, WHITE, '#C8C8C8', 2)
               + ''.join(tile(252 + i * 18, 86, 12, '#D5D8DC') for i in range(14))
               + rect(WX + 1, 102, WW - 2, 232, '#DADADA', rx=0) + rect(170, 112, 300, 222, WHITE, rx=0)
               + lines(196, 136, 248, 13, 13)
               + rect(WX + 1, 334, WW - 2, 13, '#F0F0F0', rx=0) + rect(28, 338, 70, 5, BAR, rx=2))
    # Click 2 opens the file: LibreOffice shows its Extensions dialog and asks first (click 3);
    # Certimens then joins the list, and click 4 closes the dialog.
    dx, dy, dw, dh = 76, 70, 488, 262
    bx, buttons = dx + 14, ''
    for label in L['ext_buttons']:
        markup, _, w = button(bx, dy + 186, label, 'neutral', 9.5)
        buttons += markup
        bx += w + 6
    close, c4, w4 = button(dx + dw - 70, dy + dh - 34, L['close'], 'neutral', 10.5, w=56)
    helpb, _, _ = button(dx + dw - 130, dy + dh - 34, L['help'], 'neutral', 10.5, w=52)
    ext = (dialog(dx, dy, dw, dh, L['extensions_title'], 11.5)
           + field(dx + 14, dy + 34, 180, L['search'], 22, 10, GREY)
           + rect(dx + 14, dy + 62, dw - 28, 116, WHITE, '#C8C8C8', 2)
           + group(rect(dx + 15, dy + 63, dw - 30, 40, '#E5F1FB', rx=0) + brand_mark(dx + 36, dy + 83, 1.1)
                   + t(dx + 54, dy + 80, L['name'], 11.5, INK, 700) + t(dx + dw - 24, dy + 80, 'X.Y.Z', 10, GREY, 500, 'end')
                   + t(dx + 54, dy + 95, L['tagline'], 9.5, GREY, 500), 'k3z')
           + buttons
           + t(dx + 14, dy + dh - 18, L['get_more'], 10, '#0B57D0', 500)
           + helpb + close + ring(dx + dw - 70, dy + dh - 34, w4, 23.5, 'h4'))
    out.append(group(ext, 'k24'))
    # LibreOffice's confirmation, a warning box over the dialog.
    ww, wh = 500, 136
    wx, wy = (WIDTH - ww) / 2, 128
    ok, c3, w3 = button(wx + ww - 168, wy + wh - 34, L['ok'], 'office', 10.5, w=70)
    cancel, _, _ = button(wx + ww - 90, wy + wh - 34, L['cancel'], 'neutral', 10.5, w=76)
    warn = (dialog(wx, wy, ww, wh, L['warning_title'], 11.5)
            + f'<path d="M{wx + 26} {wy + 40}l11 19h-22z" fill="#F2C744"/>' + t(wx + 26, wy + 56, '!', 11, INK, 800, 'middle')
            + ''.join(t(wx + 48, wy + 50 + i * 15, line, 10, INK, 500) for i, line in enumerate(L['warning_text']))
            + ok + cancel + ring(wx + ww - 168, wy + wh - 34, w3, 23.5, 'h3'))
    out.append(group(warn, 'k23'))
    # Click 4: LibreOffice asks to restart; click 5 restarts it.
    rw = max(340, text_width(L['restart_now'], 10.5) + text_width(L['restart_later'], 10.5) + 76)
    rx, ry = (WIDTH - rw) / 2, 130
    now, c5, w5 = button(rx + rw - 16 - text_width(L['restart_later'], 10.5) - 22 - 8 - text_width(L['restart_now'], 10.5) - 22,
                         ry + 76, L['restart_now'], 'office', 10.5)
    later, _, _ = button(rx + rw - 16 - text_width(L['restart_later'], 10.5) - 22, ry + 76, L['restart_later'], 'neutral', 10.5)
    restart = (dialog(rx, ry, rw, 116, L['restart_title'], 11.5)
               + paragraph(rx + 14, ry + 48, L['restart_text'], int((rw - 28) / 5.8), 10.5, INK)
               + now + later + ring(c5[0] - w5 + 12, ry + 76, w5, 23.5, 'h5'))
    out.append(group(restart, 'k45'))
    # The browser, in front at first: the extension's page on the catalogue (click 1 downloads),
    # then Chrome's downloads bubble (click 2 opens the file).
    web = [browser_frame(L['tab'], L['url'])]
    web.append(group(path('M556 57v9m-4-4 4 4 4-4M550 70h12', '#0B57D0', width=1.6) + ring(545, 52, 22, 22, ''), 'k1z'))
    web.append(''.join(f'<circle cx="590" cy="{57 + i * 6}" r="1.4" fill="{GREY}"/>' for i in range(3)))
    # The catalogue's header, then its title band (#DFF8D5) and its « Download latest » button
    # (rgb(24, 130, 3)): extensions.libreoffice.org's own stylesheet. The site is in English
    # only, its /fr/ pages included, so its words stay English on the French page.
    web.append(tile(34, 90, 18, '#D5D8DC') + t(60, 103, L['site'], 12, INK, 700)
               + row_of(380, 103, L['site_nav'], 10.5, 16, MUTED)[0]
               + rect(WX + 1, 118, WW - 2, 96, '#DFF8D5', rx=0)
               + rect(40, 132, 40, 40, WHITE, rx=6) + brand_mark(60, 152, 1.4)
               + t(92, 158, 'Certimens', 20, INK, 700)
               + t(40, 192, L['tagline'], 10.5, INK, 500)
               + rect(40, 199, 44, 11, WHITE, rx=2) + t(44, 208, 'Writer', 8.5, INK, 500))
    dl, c1, w1 = button(440, 138, L['download'], 'catalogue', 12, w=150, h=34)
    web.append(dl + ring(440, 138, w1, 34, 'h1') + t(440, 192, L['latest'], 9, MUTED, 500)
               + t(40, 240, L['description'], 14, INK, 700) + lines(40, 256, 560, 6, 13))
    # Chrome's downloads bubble, its words from chrome/app/resources/generated_resources_fr.xtb
    # (IDS_DOWNLOAD_BUBBLE_HEADER_LABEL, ..._FOOTER_LABEL): a click on the row opens the file
    # with the program the system gives it, LibreOffice for a `.oxt`.
    bw = max(280, text_width(L['downloads_title'], 11) + 40)
    bx = WX + WW - bw - 12
    bubble = (rect(bx, 82, bw, 118, WHITE, '#BDBDBD', 8) + t(bx + 14, 104, L['downloads_title'], 11, INK, 700)
              + path(f'M{bx + bw - 22} 95l8 8m0-8-8 8', GREY)
              + f'<path d="M{bx + 16} 118h11l5 5v15h-16z" fill="{WHITE}" stroke="{GREY}" stroke-width="1.2"/>'
              + t(bx + 42, 128, oxt, 10.5, INK, 500) + rect(bx + 42, 134, 70, 5, BAR, rx=2.5)
              + ring(bx + 8, 112, bw - 16, 32, 'h2')
              + path(f'M{bx + 1} 156h{bw - 2}', LINE, width=1)
              + t(bx + 14, 180, L['downloads_footer'], 10.5, INK, 500))
    web.append(group(bubble, 'k12'))
    c2 = (bx + 42 + text_width(oxt, 10.5) - 10, 130)
    out.append(group(''.join(web), 'k02'))
    return ''.join(out), [c1, c2, c3, c4, c5], 12, (nx + 30, 120), (nx + 60, 150)


def scene_vscode(L):
    chrome = '#F8F8F8'
    blue = '#005FB8'
    out = [app_window(WX, WY, WW, WH, '', chrome, INK, bar_h=30)]
    # The title bar: the menu, folded into « … » when the window is narrow, and the command centre.
    menus, _ = row_of(44, 31, L['menus'], 10.5, 11)
    out.append(menus + rect(250, 19, 170, 18, WHITE, '#D0D0D0', 5) + magnifier(262, 27) + t(274, 31, L['project'], 10, GREY, 500))
    out.append(path(f'M{WX + 1} 42h{WW - 2}', LINE, width=1))
    # The activity bar: Explorer, Search, Source Control, Run and Debug, Extensions, from plain shapes.
    out.append(rect(WX + 1, 42, 42, 290, chrome, rx=0) + path(f'M{WX + 43} 42v290', LINE, width=1))
    icons = [
        path('M31 54h8l4 4v12H31zM39 54v4h4', GREY),
        magnifier(36, 99, GREY),
        '<circle cx="33" cy="130" r="2.3" fill="none" stroke="#6B6B6B" stroke-width="1.3"/><circle cx="33" cy="146" r="2.3" fill="none" stroke="#6B6B6B" stroke-width="1.3"/><circle cx="43" cy="134" r="2.3" fill="none" stroke="#6B6B6B" stroke-width="1.3"/>' + path('M33 132v12M43 136c0 5-10 4-10 8', GREY),
        path('M32 168l12 7-12 7z', GREY),
        path('M30 212h7v7h-7zM39 212h7v7h-7zM30 203h7v7h-7zM40 200l5 5-5 5-5-5z', GREY),
    ]
    out.append(''.join(icons))
    out.append(group(rect(WX + 1, 50, 2.5, 26, blue, rx=0), 'k01') + group(rect(WX + 1, 197, 2.5, 26, blue, rx=0), 'k13')
               + group(rect(WX + 1, 236, 2.5, 26, blue, rx=0), 'k3z'))
    tip = f"{L['view']} ({L['keys']})"
    out.append(group(ring(26, 197, 24, 26, '') + rect(56, 199, text_width(tip, 10) + 14, 22, '#FFFFFF', '#C8C8C8', 3)
                     + t(63, 214, tip, 10, INK, 500), 'h1'))
    c1 = (44, 214)
    out.append(group(brand_mark(37, 249, 0.8), 'k2z') + group(ring(26, 236, 24, 26, ''), 'k23') + ring(26, 236, 24, 26, 'h3'))
    c3 = (44, 254)
    # The side bar: the Explorer at first, the Extensions view after click 1, Certimens after click 3.
    sx, sw = WX + 44, 220
    out.append(rect(sx, 42, sw, 290, chrome, rx=0) + path(f'M{sx + sw} 42v290', LINE, width=1))
    out.append(group(t(sx + 12, 60, L['explorer'], 9.5, GREY, 700) + lines(sx + 20, 74, 140, 10, 16, '#E1E3E6'), 'k01'))
    install, c2, w2 = button(sx + sw - 66, 128, L['install'], 'vscode', 10, w=54, h=18)
    ext = (t(sx + 12, 60, L['view_title'], 9.5, GREY, 700) + field(sx + 10, 68, sw - 20, 'Certimens', 22, 10.5, INK, False, blue)
           + rect(sx + 1, 98, sw - 2, 54, '#E4E6F1', rx=0) + brand_mark(sx + 26, 116, 1.4)
           + t(sx + 46, 112, 'Certimens', 11, INK, 700) + t(sx + 46, 126, L['tagline'], 9.5, GREY, 500)
           + t(sx + 46, 141, 'Certimens', 9.5, GREY, 600) + install + ring(sx + sw - 66, 128, w2, 18, 'h2')
           + lines(sx + 12, 166, 180, 6, 22, '#E1E3E6'))
    out.append(group(ext, 'k13'))
    out.append(group(rect(sx, 43, sw - 1, 288, chrome, rx=0) + t(sx + 12, 60, 'CERTIMENS', 9.5, GREY, 700)
                     + agent_pane(sx, 50, sw, L, 140, title=False), 'k3z'))
    # The editor: a tab, the code; the status bar.
    ex = sx + sw + 1
    out.append(rect(ex, 42, WX + WW - ex - 1, 26, chrome, rx=0) + rect(ex, 42, 100, 26, WHITE, rx=0) + rect(ex, 42, 100, 1.5, blue, rx=0)
               + t(ex + 26, 59, 'main.py', 10.5, INK, 500) + rect(ex + 10, 51, 10, 10, '#E8D9A8', rx=2)
               + ''.join(rect(ex + 18 + (i % 3) * 14, 82 + i * 15, 60 + (i * 53) % 170, 5,
                              ['#C5D3F0', '#E1E3E6', '#CFE5D3'][i % 3], rx=2.5) for i in range(16))
               + rect(WX + 1, 332, WW - 2, 15, chrome, rx=0) + path(f'M{WX + 1} 332h{WW - 2}', LINE, width=1)
               + rect(30, 337, 50, 5, BAR, rx=2) + rect(520, 337, 80, 5, BAR, rx=2))
    return ''.join(out), [c1, c2, c3], 10, (150, 150), (230, 290)


def gear(x, y, ink=GREY):
    teeth = ''.join(f'<rect x="{x - 1.4}" y="{y - 8}" width="2.8" height="4" fill="{ink}" transform="rotate({a} {x} {y})"/>' for a in range(0, 360, 45))
    return teeth + f'<circle cx="{x}" cy="{y}" r="5" fill="none" stroke="{ink}" stroke-width="1.6"/>'


def scene_jetbrains(L):
    head = '#F7F8FA'
    blue = '#3574F0'
    out = [rect(WX, WY, WW, WH, WHITE, LINE, 8)
           + f'<path d="M{WX} {WY + 34}V{WY + 8}a8 8 0 0 1 8-8h{WW - 16}a8 8 0 0 1 8 8v26z" fill="{head}"/>']
    # The main window: its header (project, branch), the two tool-window stripes, the editor.
    out.append(rect(WX + 10, 23, 12, 12, 'none', INK, 3, width=1.2) + path('M32 26h9m-9 3h9m-9 3h9', GREY)
               + t(52, 33, L['project'], 11, INK, 700) + path(f'M{56 + text_width(L["project"], 11)} 27l3 3 3-3', GREY)
               + t(110 + text_width(L['project'], 11), 33, 'main', 10.5, INK, 500)
               + ''.join(tile(470 + i * 20, 23, 12, '#DADDE3') for i in range(3)) + controls(WX + WW - 70, 29, INK)
               + path(f'M{WX + 1} 46h{WW - 2}', LINE, width=1)
               + rect(WX + 1, 46, 30, 301, head, rx=0) + ''.join(tile(WX + 9, 56 + i * 26, 14, '#DADDE3') for i in range(4))
               + rect(WX + WW - 31, 46, 30, 301, head, rx=0) + ''.join(tile(WX + WW - 23, 56 + i * 26, 14, '#DADDE3') for i in range(2))
               + lines(64, 66, 340, 18, 15))
    # After the restart: the Certimens tool window, its icon in the right stripe.
    px = 410
    tool = (rect(px, 47, WX + WW - 31 - px, 299, WHITE, rx=0) + path(f'M{px} 47v299', LINE, width=1)
            + t(px + 12, 66, 'Certimens', 11, INK, 700) + agent_pane(px, 66, WX + WW - 31 - px, L, 170, title=False)
            + rect(WX + WW - 27, 104, 22, 22, '#DFE1E5', rx=4)
            # The plugin's own tool-window icon: the nib's silhouette, in the IDE's icon grey.
            + f'<path transform="translate({WX + WW - 16} 115) scale(0.075)" fill-rule="evenodd" d="{NIB}" fill="#6E6E6E"/>'
            + ring(WX + WW - 27, 104, 22, 22, ''))
    out.append(group(tool, 'k3z'))
    # The Settings dialog, open from the start.
    dx, dy, dw, dh = 54, 30, 532, 304
    tree = ''.join(rect(dx + 26, dy + 70 + i * 20, 80 + (i * 29) % 40, 6, '#D5D8DC', rx=3) for i in range(4))
    plugins_y = dy + 160
    tree += group(rect(dx + 8, plugins_y - 13, 146, 20, '#D4E2FF', rx=4), 'k1z') + t(dx + 26, plugins_y + 1, 'Plugins', 11, INK, 500)
    tree += ring(dx + 8, plugins_y - 13, 146, 20, 'h1') + ''.join(rect(dx + 26, plugins_y + 22 + i * 20, 70 + (i * 23) % 50, 6, '#D5D8DC', rx=3) for i in range(4))
    c1 = (dx + 80, plugins_y)
    rx0 = dx + 166
    install, c2, w2 = button(dx + dw - 96, dy + 128, L['install'], 'outline', 10.5, w=80)
    restart_w = text_width(L['restart'], 10.5) + 22
    restart, c3, w3 = button(dx + dw - 16 - restart_w, dy + 128, L['restart'], 'jetbrains', 10.5)
    right = (t(rx0, dy + 58, 'Plugins', 13, INK, 700)
             + t(rx0, dy + 84, 'Marketplace', 11, INK, 600) + rect(rx0, dy + 90, text_width('Marketplace', 11), 2, blue, rx=1)
             + rect(rx0 + text_width('Marketplace', 11) + 16, dy + 78, 50, 6, '#D5D8DC', rx=3)
             + gear(dx + dw - 30, dy + 80)
             + field(rx0, dy + 100, dw - 182, 'Certimens', 22, 10.5)
             + rect(rx0, dy + 128 - 6, dw - 182, 40, '#EDF3FF', rx=4) + brand_mark(rx0 + 18, dy + 142, 1.1)
             + t(rx0 + 36, dy + 139, 'Certimens', 11.5, INK, 700) + t(rx0 + 36, dy + 153, L['tagline'], 9.5, GREY, 500)
             + group(install + ring(dx + dw - 96, dy + 128, w2, 24, 'h2'), 'k12')
             + group(restart + ring(dx + dw - 16 - restart_w, dy + 128, w3, 24, 'h3'), 'k23')
             + lines(rx0, dy + 180, 300, 5, 14))
    ok, _, _ = button(dx + dw - 210, dy + dh - 34, 'OK', 'jetbrains', 10.5, w=56)
    cancel, _, _ = button(dx + dw - 148, dy + dh - 34, L['cancel'], 'neutral', 10.5, w=64)
    apply_, _, _ = button(dx + dw - 78, dy + dh - 34, L['apply'], 'neutral', 10.5, w=64)
    settings = (dialog(dx, dy, dw, dh, L['settings'], 12, bar=WHITE)
                + rect(dx + 1, dy + 34, 156, dh - 76, head, rx=0) + field(dx + 8, dy + 40, 146, '', 20, 10, GREY)
                + tree + group(right, 'k1z') + group(lines(rx0, dy + 76, 300, 10, 16), 'k01')
                + path(f'M{dx + 1} {dy + dh - 42}h{dw - 2}', LINE, width=1) + ok + cancel + apply_)
    out.append(group(settings, 'k03'))
    return ''.join(out), [c1, c2, c3], 10, (480, 170), (300, 290)


def scene_pairing(L, opens_itself):
    """The sign-in every agent shares: the agent shows a short code and opens the « authorize an
    agent » page of the student's Certimens space, the code already in it.

    The browser extension opens that page by itself; the other agents show a button to it, which
    is one click more. Both windows here are Certimens's own, so they wear its colours."""
    out = []
    step = 0 if opens_itself else 1
    agent = app_window(16, 40, 200, 286, 'Certimens', '#F3F4F6', INK, centred=False) + brand_mark(116, 96, 1.5)
    sign, c1, _ = button(30, 136, L['login'], 'primary', 11, w=172)
    agent += group(sign + ring(30, 136, 172, 24, 'h1'), 'k01')
    agent += group(paragraph(116, 134, L['show_code'], 30, 10, MUTED, anchor='middle')
                   + rect(36, 160, 160, 40, '#F8FAFC', '#E5E5E5', 8)
                   + t(116, 187, 'CDFH-JKMN', 19, INK, 800, 'middle'), f'k1{3 + step}')
    clicks = [c1]
    if not opens_itself:
        open_, c2, _ = button(30, 216, L['open_space'], 'primary', 10, w=172)
        agent += group(open_ + ring(30, 216, 172, 23, 'h2'), 'k14')
        clicks.append(c2)
    done = f'k{3 + step}z'
    agent += group(f'<circle cx="116" cy="150" r="17" fill="#F8FAFC" stroke="{GOLD}" stroke-width="2.5"/>'
                   + path('m108 150 6 6 11-11', SLATE, width=3)
                   + paragraph(116, 192, L['connected'], 28, 11, INK, anchor='middle'), done)
    out.append(agent)
    # The space, in the browser: the code already filled in, then the confirmation.
    bx, by, bw, bh = 228, 56, 396, 270
    page = (rect(bx, by, bw, bh, WHITE, LINE, 8)
            + f'<path d="M{bx} {by + 34}V{by + 8}a8 8 0 0 1 8-8h{bw - 16}a8 8 0 0 1 8 8v26z" fill="#F1F3F4"/>'
            + rect(bx + 12, by + 7, bw - 24, 20, WHITE, rx=10) + t(bx + 24, by + 21, 'monespace.certimens.fr/device', 10, INK, 500)
            + rect(bx + 20, by + 46, bw - 40, bh - 60, '#F8FAFC', '#E5E5E5', 10))
    cont, c_cont, wc = button(bx + 36, by + 170, L['continue'], 'primary', 11, w=bw - 72)
    first = (t(bx + 36, by + 72, L['device_title'], 13, INK, 800)
             + paragraph(bx + 36, by + 90, L['device_subtitle'], 60, 9.5, MUTED)
             + t(bx + 36, by + 128, L['code_label'], 10, INK, 600)
             + rect(bx + 36, by + 134, bw - 72, 26, WHITE, '#CBD5E1', 6) + t(bx + 46, by + 152, 'CDFH-JKMN', 12, INK, 700)
             + cont + ring(bx + 36, by + 170, wc, 24, f'h{2 + step}'))
    yes_w = text_width(L['approve'], 10) + 22
    no, _, _ = button(bx + 36, by + 196, L['deny'], 'neutral', 10)
    yes, c_yes, wy = button(bx + bw - 36 - yes_w, by + 196, L['approve'], 'primary', 10)
    second = (t(bx + 36, by + 72, L['device_title'], 13, INK, 800)
              + paragraph(bx + 36, by + 96, L['confirm_q'], 50, 11, INK, weight=600)
              + rect(bx + 36, by + 132, bw - 72, 50, '#FDF6E8', rx=6)
              + paragraph(bx + 46, by + 148, L['warning'], 62, 9, '#5C2A04')
              + no + yes + ring(bx + bw - 36 - yes_w, by + 196, wy, 24, f'h{3 + step}'))
    third = (t(bx + 36, by + 72, L['device_title'], 13, INK, 800)
             + f'<circle cx="{bx + 50}" cy="{by + 106}" r="11" fill="none" stroke="{GOLD}" stroke-width="2.2"/>'
             + path(f'm{bx + 44} {by + 106} 4 4 8-8', SLATE, width=2.4)
             + paragraph(bx + 70, by + 102, L['approved'], 48, 10.5, INK))
    out.append(group(page + group(first, f'k{1 + step}{2 + step}') + group(second, f'k{2 + step}{3 + step}')
                     + group(third, f'k{3 + step}z'), f'k{1 + step}z'))
    clicks += [c_cont, c_yes]
    return ''.join(out), clicks, 11, (120, 170), (300, 330)


SCENES = {
    'word': scene_word,
    'browser': scene_browser,
    'libreoffice': scene_libreoffice,
    'vscode': scene_vscode,
    'jetbrains': scene_jetbrains,
    'pairing': lambda L: scene_pairing(L, opens_itself=False),
    'pairing-browser': lambda L: scene_pairing(L, opens_itself=True),
}


# --- Timeline ---------------------------------------------------------------------------------

CURSOR = (f'<path d="M0 0v19l5-4.5 3.5 8 3-1.4-3.4-7.8H15z" fill="{INK}" stroke="{WHITE}" '
          f'stroke-width="1.5" stroke-linejoin="round"/>')
START = (560, 320)


def pct(value):
    return f'{max(0.0, min(100.0, value)):.2f}%'


def camera_on(point):
    """The transform that enlarges the scene ZOOM times around `point`, kept inside the frame."""
    span_w, span_h = WIDTH / ZOOM, HEIGHT / ZOOM
    left = min(max(point[0] - span_w / 2, 0), WIDTH - span_w)
    top = min(max(point[1] - span_h / 2, 0), HEIGHT - span_h)
    return f'{{transform:scale({ZOOM}) translate({-left:.1f}px,{-top:.1f}px)}}'


def timeline(uid, markup, clicks, seconds, rest_focus, park):
    """The `<style>` that animates a scene: one keyframes rule per class the scene wears."""
    count = len(clicks)
    at = [FIRST + (i + 1) * (LAST - FIRST) / count for i in range(count)]
    run = f'{seconds}s linear infinite'
    scope = f':where(.demo-{uid})'
    rules = []

    def shown(step):
        return 0.0 if step == 0 else at[step - 1] + 0.5

    for a, b in sorted(set(re.findall(r'\bk(\d)(\d|z)\b', markup))):
        start = shown(int(a))
        frames = []
        if start > 0:
            frames.append(f'0%,{pct(start - 0.6)}{{opacity:0}}')
        if b == 'z':
            frames.append(f'{pct(start)},100%{{opacity:1}}')
        else:
            end = shown(int(b))
            frames.append(f'{pct(start)},{pct(end - 0.6)}{{opacity:1}}{pct(end)},100%{{opacity:0}}')
        name = f'{uid}-k{a}{b}'
        rules.append(f'@keyframes {name}{{{"".join(frames)}}}')
        base = 1 if b == 'z' else 0
        rules.append(f'{scope} .k{a}{b}{{opacity:{base};animation:{name} {run}}}')

    for step in sorted(set(re.findall(r'\bh(\d)\b', markup))):
        click = at[int(step) - 1]
        name = f'{uid}-h{step}'
        rules.append(f'@keyframes {name}{{0%,{pct(click - 4)}{{opacity:0}}{pct(click - 3.5)},'
                     f'{pct(click + 1)}{{opacity:1}}{pct(click + 1.5)},100%{{opacity:0}}}}')
        rules.append(f'{scope} .h{step}{{opacity:0;animation:{name} {run}}}')

    def move(point, scale=1):
        return f'{{transform:translate({point[0]:.1f}px,{point[1]:.1f}px) scale({scale})}}'

    frames = [f'0%{move(START)}']
    for click, point in zip(at, clicks):
        frames.append(f'{pct(click - 5)},{pct(click - 0.6)}{move(point)}')
        frames.append(f'{pct(click)}{move(point, 0.85)}')
        frames.append(f'{pct(click + 0.8)}{move(point)}')
    # Once the last click is made, the arrow steps aside to where the scene parks it, off the
    # result: the finished picture is what the pause is for.
    rest = park
    frames.append(f'{pct(at[-1] + 3)}{move(clicks[-1])}')
    frames.append(f'{pct(at[-1] + 9)},100%{move(rest)}')
    rules.append(f'@keyframes {uid}-cursor{{{"".join(frames)}}}')
    rules.append(f'{scope} .cursor{{transform:translate({rest[0]:.1f}px,{rest[1]:.1f}px);'
                 f'animation:{uid}-cursor {seconds}s ease-in-out infinite}}')

    # One ripple per click: never more than one flash a second, far under the three of WCAG 2.3.1.
    ripple = ['0%{opacity:0;transform:scale(.2)}']
    for click in at:
        ripple.append(f'{pct(click - 0.1)}{{opacity:0;transform:scale(.2)}}{pct(click)}{{opacity:.7;transform:scale(.3)}}'
                      f'{pct(click + 3)}{{opacity:0;transform:scale(1)}}')
    rules.append(f'@keyframes {uid}-ripple{{{"".join(ripple)}}}')
    rules.append(f'{scope} .ripple{{opacity:0;transform-box:fill-box;transform-origin:center;'
                 f'animation:{uid}-ripple {run}}}')

    # The phone camera: on the first target at the start, on each target as it is clicked, on
    # the result at the end. Its resting transform is the result, for a drawing that is stopped.
    shots = [f'0%{camera_on(clicks[0])}']
    for click, point in zip(at, clicks):
        shots.append(f'{pct(click - 4)},{pct(click + 1.5)}{camera_on(point)}')
    shots.append(f'{pct(at[-1] + 9)},100%{camera_on(rest_focus)}')
    rules.append(f'@keyframes {uid}-camera{{{"".join(shots)}}}')
    resting = camera_on(rest_focus)[len('{transform:'):-1]
    rules.append(f'@media (max-width: 600px){{{scope} .stage{{transform:{resting};'
                 f'animation:{uid}-camera {seconds}s ease-in-out infinite}}}}')
    return '<style>' + ''.join(rules) + '</style>'


def render(key, labels, uid=None):
    """The inline `<svg>` of one scene, with its timeline, title and description."""
    uid = uid or key
    markup, clicks, seconds, rest_focus, park = SCENES[key](labels)
    cursor = f'<g class="cursor"><circle class="ripple" r="16" fill="{GOLD}"/>{CURSOR}</g>'
    return (f'<svg class="demo-{uid}" viewBox="0 0 {WIDTH} {HEIGHT}" width="{WIDTH}" height="{HEIGHT}" '
            f'role="img" aria-labelledby="demo-{uid}-title demo-{uid}-desc" '
            f'xmlns="http://www.w3.org/2000/svg">'
            f'<title id="demo-{uid}-title">{esc(labels["title"])}</title>'
            f'<desc id="demo-{uid}-desc">{esc(labels["desc"])}</desc>'
            f'{timeline(uid, markup, clicks, seconds, rest_focus, park)}'
            f'<rect width="{WIDTH}" height="{HEIGHT}" fill="#EEF0F3"/>'
            f'<g class="stage">{markup}{cursor}</g></svg>')
