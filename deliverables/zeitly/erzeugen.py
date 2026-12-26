#!/usr/bin/env python3
"""Erzeugt DOCX und PDF aus den Markdown-Dateien. Braucht pandoc, LibreOffice (soffice) und python-docx.

Aufruf: python3 erzeugen.py [Zielordner]
"""
import subprocess
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor
from docx.text.paragraph import Paragraph

HERE = Path(__file__).resolve().parent
WIDE = ('01', '04', '07')  # breite Tabellen, Querformat
GREEN, GREY = RGBColor(0x1F, 0x3B, 0x2E), RGBColor(0x66, 0x70, 0x6A)


def el(tag, **attrs):
    e = OxmlElement(tag)
    for k, v in attrs.items():
        e.set(qn('w:' + k), v)
    return e


def put_before(parent, new, *followers):
    """Word prüft die Reihenfolge der Elemente: vor dem ersten einfügen, das danach kommen muss."""
    names = {qn('w:' + f) for f in followers}
    for child in parent:
        if child.tag in names:
            child.addprevious(new)
            return
    parent.append(new)


def field(paragraph, code):
    for kind in ('begin', None, 'end'):
        run = paragraph.add_run()
        if kind:
            run._r.append(el('w:fldChar', fldCharType=kind))
        else:
            text = el('w:instrText')
            text.text = code
            run._r.append(text)


def page(doc, wide):
    s = doc.sections[0]
    s.orientation = WD_ORIENT.LANDSCAPE if wide else WD_ORIENT.PORTRAIT
    s.page_width, s.page_height = (Mm(297), Mm(210)) if wide else (Mm(210), Mm(297))
    s.left_margin = s.right_margin = Mm(16 if wide else 20)
    s.top_margin, s.bottom_margin, s.footer_distance = Mm(16), Mm(18), Mm(9)
    return s


def styles(doc):
    for st in doc.styles:
        if st.type != 1:  # nur Absatzformate
            continue
        rpr = st.element.get_or_add_rPr()
        for old in rpr.findall(qn('w:rFonts')):
            rpr.remove(old)
        rpr.insert(0, el('w:rFonts', ascii='Calibri', hAnsi='Calibri', eastAsia='Calibri', cs='Calibri'))
        size = {'Heading 1': 16, 'Heading 2': 12.5, 'Heading 3': 11}.get(st.name)
        if size:
            st.font.size, st.font.bold, st.font.color.rgb = Pt(size), True, GREEN
            st.paragraph_format.keep_with_next = True
            st.paragraph_format.space_before, st.paragraph_format.space_after = Pt(size), Pt(3)
    normal = doc.styles['Normal']
    normal.font.size = Pt(10)
    rpr = normal.element.get_or_add_rPr()
    for old in rpr.findall(qn('w:lang')):
        rpr.remove(old)
    put_before(rpr, el('w:lang', val='de-AT'), 'eastAsianLayout', 'specVanish', 'oMath')
    body = doc.styles['Body Text'].paragraph_format
    body.space_before, body.space_after = Pt(3), Pt(5)
    settings = doc.settings.element
    tab = settings.find(qn('w:defaultTabStop'))
    if tab is not None:
        tab.addnext(el('w:autoHyphenation', val='true'))


def widths(t, total):
    """Spaltenbreiten nach Inhalt: das längste Wort passt hinein, den Rest teilt sich der Text."""
    cells = [[r.cells[i].text for r in t.rows] for i in range(len(t.columns))]
    need = [max((len(w) for text in col for w in text.replace('-', '- ').replace('/', '/ ').split()), default=1) * 96 + 240 for col in cells]
    need = [int(n * min(1, total / sum(need))) for n in need]
    share = [max(sum(len(text) for text in col) / len(col), 1) ** 0.7 for col in cells]
    rest = total - sum(need)
    out = [round(n + rest * s / sum(share)) for n, s in zip(need, share)]
    for column, w in zip(t._tbl.tblGrid.findall(qn('w:gridCol')), out):
        column.set(qn('w:w'), str(w))
    for r in t.rows:
        for cell, w in zip(r.cells, out):
            tc = cell._tc.get_or_add_tcPr()
            for old in tc.findall(qn('w:tcW')):
                tc.remove(old)
            tc.insert(0, el('w:tcW', w=str(w), type='dxa'))


def tables(doc, total):
    for t in doc.tables:
        columns = len(t.columns)
        signature = '____' in ''.join(c.text for r in t.rows for c in r.cells)
        pr = t._tbl.tblPr
        for name in ('tblW', 'tblBorders'):
            for old in pr.findall(qn('w:' + name)):
                pr.remove(old)
        after = ('jc', 'tblCellSpacing', 'tblInd', 'tblBorders', 'shd', 'tblLayout', 'tblCellMar', 'tblLook', 'tblCaption', 'tblDescription')
        put_before(pr, el('w:tblW', w='5000', type='pct'), *after)
        if not signature:
            widths(t, total)
            before = t._tbl.getprevious()
            if before is not None and before.tag == qn('w:p'):
                before.get_or_add_pPr().get_or_add_keepNext()
            after_table = t._tbl.getnext()
            if after_table is not None and after_table.tag == qn('w:p'):
                Paragraph(after_table, t._parent).paragraph_format.space_before = Pt(8)
            borders = el('w:tblBorders')
            for side in ('top', 'bottom', 'insideH'):
                borders.append(el('w:' + side, val='single', sz='4', space='0', color='C9D3CD'))
            put_before(pr, borders, *after[4:])
        for i, row in enumerate(t.rows):
            row._tr.get_or_add_trPr().append(el('w:cantSplit'))
            for cell in row.cells:
                head = i == 0 and not signature
                if head:
                    put_before(cell._tc.get_or_add_tcPr(), el('w:shd', val='clear', color='auto', fill='E8EFEA'), 'noWrap', 'tcMar', 'textDirection', 'tcFitText', 'vAlign', 'hideMark')
                for p in cell.paragraphs:
                    for run in p.runs:
                        run.font.size = Pt(8.5 if columns > 2 else 9.5)
                        if head:
                            run.bold = True


def rules(doc):
    """Trennlinien aus dem Markdown sind im Druck überflüssig, die Überschriften gliedern."""
    for p in list(doc.element.body.iter(qn('w:p'))):
        if any(e.tag.endswith('}rect') for e in p.iter()):
            p.getparent().remove(p)


def footer(section, title):
    p = section.footer.paragraphs[0]
    p.add_run(f'{title} · Seite ')
    field(p, 'PAGE')
    p.add_run(' von ')
    field(p, 'NUMPAGES')
    for run in p.runs:
        run.font.size, run.font.color.rgb = Pt(8), GREY


def main():
    out = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE
    made = []
    for md in sorted(HERE.glob('*.md')):
        target = out / f'{md.stem}.docx'
        title = md.read_text('utf8').splitlines()[0].lstrip('# ').replace('**', '')
        subprocess.run(['pandoc', str(md), '-o', str(target)], check=True)
        doc = Document(target)
        section = page(doc, md.name.startswith(WIDE))
        styles(doc)
        rules(doc)
        tables(doc, int((section.page_width - section.left_margin - section.right_margin) / 635))
        footer(section, title)
        doc.core_properties.title = title
        doc.save(target)
        made.append(str(target))
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', str(out), *made], check=True, stdout=subprocess.DEVNULL)


main()
