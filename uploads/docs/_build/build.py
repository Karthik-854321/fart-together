#!/usr/bin/env python3
"""Orchestrates the Technical Design Document build."""
import sys
sys.path.insert(0, '/home/user/uploads/docs/_build')

import _docx_helpers as H
import build_doc_part1 as P1
import build_doc_part2 as P2

from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH

# both modules operate on the same Document instance
P2.doc = H.doc

# ---- front matter (part 1)
P1.cover()
P1.toc()
P1.section_1()
P1.section_2()
P1.section_3()
P1.section_4()
P1.section_5()
P1.section_6()

# ---- body (part 2)
P2.section_7()
P2.section_8()
P2.section_9()
P2.section_10()
P2.section_11()
P2.section_12()
P2.section_13()
P2.section_14()
P2.section_appendix()

# ---- header and footer
section = H.doc.sections[0]

hp = section.header.paragraphs[0]
hp.text = ''
hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
r = hp.add_run('Raft Together  \u2014  Technical Design Document     \u00b7     RT-TDD-001 v1.0')
r.font.size = Pt(8)
r.font.color.rgb = H.LGREY

fp = section.footer.paragraphs[0]
fp.text = ''
fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = fp.add_run('Internal   \u00b7   Page ')
r.font.size = Pt(8)
r.font.color.rgb = H.LGREY
H.add_field(fp, 'PAGE')
r2 = fp.add_run(' of ')
r2.font.size = Pt(8)
r2.font.color.rgb = H.LGREY
H.add_field(fp, 'NUMPAGES')

out = '/home/user/uploads/docs/Raft-Together-Technical-Design-Document.docx'
H.doc.save(out)
print('saved', out)
print('paragraphs:', len(H.doc.paragraphs), 'tables:', len(H.doc.tables))
