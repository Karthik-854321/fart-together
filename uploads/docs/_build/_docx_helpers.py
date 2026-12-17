#!/usr/bin/env python3
"""Builds the Raft Together Technical Design Document (.docx)."""

from docx import Document
from docx.shared import Pt, Cm, RGBColor, Emu
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
import datetime
import re

NAVY = RGBColor(0x12, 0x31, 0x3A)
TEAL = RGBColor(0x0B, 0x6B, 0x7A)
GREEN = RGBColor(0x2E, 0x8B, 0x57)
RED = RGBColor(0xC0, 0x39, 0x2B)
GREY = RGBColor(0x5C, 0x70, 0x76)
LGREY = RGBColor(0x8A, 0x9B, 0xA1)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)

doc = Document()

# ---------------------------------------------------------------- page setup
for section in doc.sections:
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.2)
    section.bottom_margin = Cm(2.0)
    section.left_margin = Cm(2.4)
    section.right_margin = Cm(2.2)

# base styles
normal = doc.styles['Normal']
normal.font.name = 'Calibri'
normal.font.size = Pt(10.5)
normal.font.color.rgb = RGBColor(0x1A, 0x2B, 0x32)
normal.paragraph_format.space_after = Pt(7)
normal.paragraph_format.line_spacing = 1.15

for name, size, color, before, after in [
    ('Heading 1', 20, NAVY, 20, 10),
    ('Heading 2', 14, TEAL, 16, 7),
    ('Heading 3', 11.5, NAVY, 12, 5),
]:
    st = doc.styles[name]
    st.font.name = 'Calibri'
    st.font.size = Pt(size)
    st.font.color.rgb = color
    st.font.bold = True
    st.paragraph_format.space_before = Pt(before)
    st.paragraph_format.space_after = Pt(after)
    st.paragraph_format.keep_with_next = True


# ---------------------------------------------------------------- helpers
def shade(cell, hexcolor):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hexcolor)
    tcPr.append(shd)


def cell_borders(cell, color='D8E0E4', sz='6'):
    tcPr = cell._tc.get_or_add_tcPr()
    borders = OxmlElement('w:tcBorders')
    for edge in ('top', 'left', 'bottom', 'right'):
        el = OxmlElement(f'w:{edge}')
        el.set(qn('w:val'), 'single')
        el.set(qn('w:sz'), sz)
        el.set(qn('w:color'), color)
        borders.append(el)
    tcPr.append(borders)


def para(text='', size=10.5, bold=False, italic=False, color=None,
         align=None, space_after=7, space_before=0, style=None):
    p = doc.add_paragraph(style=style)
    if align is not None:
        p.alignment = align
    p.paragraph_format.space_after = Pt(space_after)
    p.paragraph_format.space_before = Pt(space_before)
    if text:
        r = p.add_run(text)
        r.font.size = Pt(size)
        r.bold = bold
        r.italic = italic
        if color is not None:
            r.font.color.rgb = color
    return p


def rich(parts, size=10.5, align=None, space_after=7, style=None, indent=None):
    """parts = list of (text, dict(bold=,italic=,color=,mono=))"""
    p = doc.add_paragraph(style=style)
    if align is not None:
        p.alignment = align
    p.paragraph_format.space_after = Pt(space_after)
    if indent is not None:
        p.paragraph_format.left_indent = Cm(indent)
    for text, fmt in parts:
        r = p.add_run(text)
        r.font.size = Pt(fmt.get('size', size))
        r.bold = fmt.get('bold', False)
        r.italic = fmt.get('italic', False)
        if fmt.get('mono'):
            r.font.name = 'Consolas'
            r.font.size = Pt(fmt.get('size', size) - 0.8)
        if 'color' in fmt:
            r.font.color.rgb = fmt['color']
    return p


def bullet(text, level=0, bold_lead=None):
    p = doc.add_paragraph(style='List Bullet' if level == 0 else 'List Bullet 2')
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.left_indent = Cm(0.7 + level * 0.6)
    if bold_lead:
        r = p.add_run(bold_lead)
        r.bold = True
        r.font.size = Pt(10.5)
    r = p.add_run(text)
    r.font.size = Pt(10.5)
    return p


def numbered(text, bold_lead=None):
    p = doc.add_paragraph(style='List Number')
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.left_indent = Cm(0.7)
    if bold_lead:
        r = p.add_run(bold_lead)
        r.bold = True
        r.font.size = Pt(10.5)
    r = p.add_run(text)
    r.font.size = Pt(10.5)
    return p


CODE_COLOURS = {
    'kw':  RGBColor(0xAF, 0x00, 0xDB),   # keywords purple
    'str': RGBColor(0xA3, 0x15, 0x15),   # strings red-brown
    'num': RGBColor(0x09, 0x86, 0x58),   # numbers green
    'cmt': RGBColor(0x00, 0x80, 0x00),   # comments green
    'key': RGBColor(0x04, 0x51, 0xA5),   # json keys blue
    'pun': RGBColor(0x38, 0x38, 0x38),
}

_TOKEN_RE = re.compile(
    r'(?P<cmt>//[^\n]*)'
    r'|(?P<str>"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\')'
    r'|(?P<kw>\b(?:const|let|var|function|return|true|false|new|import|from|if|else|for|of|in|null)\b)'
    r'|(?P<num>\b\d+(?:\.\d+)?\b)'
    r'|(?P<key>"[A-Za-z_][\w]*"(?=\s*:))'
)


def _add_code_run(p, text, colour, size):
    if not text:
        return
    r = p.add_run(text)
    r.font.name = 'Consolas'
    r.font.size = Pt(size)
    r.font.color.rgb = colour


def code_block(lines, size=8.5, highlight=True):
    t = doc.add_table(rows=1, cols=1)
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    cell = t.cell(0, 0)
    shade(cell, 'F4F8FA')
    cell_borders(cell, 'D8E0E4')
    cell.width = Cm(16.4)
    first = True
    for line in lines:
        p = cell.paragraphs[0] if first else cell.add_paragraph()
        first = False
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.line_spacing = 1.0
        if not highlight:
            _add_code_run(p, line, RGBColor(0x1A, 0x2B, 0x32), size)
            continue
        pos = 0
        for m in _TOKEN_RE.finditer(line):
            _add_code_run(p, line[pos:m.start()], RGBColor(0x1A, 0x2B, 0x32), size)
            kind = m.lastgroup
            if kind == 'key':
                _add_code_run(p, m.group(), CODE_COLOURS['key'], size)
            else:
                _add_code_run(p, m.group(), CODE_COLOURS.get(kind, RGBColor(0x1A, 0x2B, 0x32)), size)
            pos = m.end()
        _add_code_run(p, line[pos:], RGBColor(0x1A, 0x2B, 0x32), size)
    para(space_after=6)


def table(headers, rows, widths=None, header_fill='0B6B7A', size=9, zebra=True):
    t = doc.add_table(rows=1, cols=len(headers))
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.autofit = False
    hdr = t.rows[0].cells
    for i, h in enumerate(headers):
        hdr[i].text = ''
        p = hdr[i].paragraphs[0]
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.space_before = Pt(2)
        r = p.add_run(h)
        r.bold = True
        r.font.size = Pt(size)
        r.font.color.rgb = WHITE
        shade(hdr[i], header_fill)
        cell_borders(hdr[i], 'D8E0E4')
        if widths:
            hdr[i].width = Cm(widths[i])
    for ri, row in enumerate(rows):
        cells = t.add_row().cells
        for ci, val in enumerate(row):
            cells[ci].text = ''
            p = cells[ci].paragraphs[0]
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.space_before = Pt(2)
            r = p.add_run(str(val))
            r.font.size = Pt(size)
            if ci == 0:
                r.bold = True
            if zebra and ri % 2 == 1:
                shade(cells[ci], 'F7FAFB')
            cell_borders(cells[ci], 'E2EAEE')
            if widths:
                cells[ci].width = Cm(widths[ci])
    para(space_after=8)
    return t


def callout(title, body, fill='FFF7E6', border='B8860B', title_color=None):
    t = doc.add_table(rows=1, cols=1)
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    cell = t.cell(0, 0)
    shade(cell, fill)
    cell_borders(cell, border, sz='12')
    cell.width = Cm(16.4)
    p = cell.paragraphs[0]
    p.paragraph_format.space_after = Pt(3)
    r = p.add_run(title)
    r.bold = True
    r.font.size = Pt(10)
    r.font.color.rgb = title_color or RGBColor(0x8A, 0x63, 0x00)
    p2 = cell.add_paragraph()
    p2.paragraph_format.space_after = Pt(3)
    r2 = p2.add_run(body)
    r2.font.size = Pt(9.5)
    para(space_after=8)


def figure(path, width_cm=16.4, caption=None):
    t = doc.add_table(rows=1, cols=1)
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    cell = t.cell(0, 0)
    cell.width = Cm(width_cm + 0.6)
    shade(cell, 'FFFFFF')
    cell_borders(cell, 'C9D9DE', sz='8')
    p = cell.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(4)
    p.add_run().add_picture(path, width=Cm(width_cm))
    if caption:
        para(caption, 8.5, italic=True, color=LGREY,
             align=WD_ALIGN_PARAGRAPH.CENTER, space_after=10)


def add_field(paragraph, instr):
    fld = OxmlElement('w:fldSimple')
    fld.set(qn('w:instr'), instr)
    run = OxmlElement('w:r')
    t = OxmlElement('w:t')
    t.text = '1'
    run.append(t)
    fld.append(run)
    paragraph._p.append(fld)


def page_break():
    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)


def hr():
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(8)
    pPr = p._p.get_or_add_pPr()
    pbdr = OxmlElement('w:pBdr')
    bottom = OxmlElement('w:bottom')
    bottom.set(qn('w:val'), 'single')
    bottom.set(qn('w:sz'), '6')
    bottom.set(qn('w:color'), 'D8E0E4')
    pbdr.append(bottom)
    pPr.append(pbdr)
