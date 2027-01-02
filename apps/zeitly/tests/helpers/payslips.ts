import { PDFDocument, PDFName, StandardFonts, type PDFDict, type PDFEmbeddedPage } from 'pdf-lib';

/** A collective PDF as payroll programs make them: a page per entry, one line per string. */
export async function payslipPdf(pages: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([595, 842]);
    lines.forEach((l, i) => l && page.drawText(l, { x: 50, y: 780 - i * 18, size: 11, font }));
  }
  return doc.save();
}

/** The worst case for taking apart: every page lists the forms of all pages, links to the others and has an attachment beside it. */
export async function sharedPdf(names: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const forms: PDFEmbeddedPage[] = [];
  for (const n of names) {
    const one = await PDFDocument.create();
    one.addPage([595, 842]).drawText(`Netto ${n}`, { x: 50, y: 700, size: 11, font: await one.embedFont(StandardFonts.Helvetica) });
    forms.push((await doc.embedPdf(await one.save()))[0]);
  }
  await doc.attach(new TextEncoder().encode(names.join()), 'alle.txt');
  const pages = names.map((n, i) => {
    const page = doc.addPage([595, 842]);
    page.drawText(`Lohnabrechnung ${n}`, { x: 50, y: 780, size: 11, font });
    page.drawPage(forms[i]);
    return page;
  });
  await doc.flush();
  const { context } = doc;
  const all = context.obj({}) as PDFDict;
  for (const p of pages) for (const [k, v] of p.node.Resources()!.lookup(PDFName.of('XObject')) instanceof Object ? (p.node.Resources()!.lookup(PDFName.of('XObject')) as PDFDict).entries() : []) all.set(k, v);
  for (const p of pages) {
    p.node.Resources()!.set(PDFName.of('XObject'), all);
    p.node.set(PDFName.of('Annots'), context.obj(pages.map((x) => ({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], Dest: [x.ref, 'Fit'] }))));
  }
  return doc.save();
}
