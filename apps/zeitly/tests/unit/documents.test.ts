import { deflateSync, inflateSync } from 'node:zlib';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, StandardFonts, type PDFObject } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { assignPages, monthsIn, type Candidate } from '@/domain/documents';
import { pdfJob, PDF_LIMITS } from '@/lib/pdf-pages';
import { namesUsed, openPdf, partOf, walk } from '@/lib/pdf-worker';
import { LOCKED_PDF, PROTECTED_PDF } from '../helpers/locked-pdfs';
import { payslipPdf, sharedPdf } from '../helpers/payslips';

const who = (id: string, name: string, more: Partial<Candidate> = {}): Candidate => ({ id, names: [name], svNumber: null, personnelNo: null, ...more });
const tobias = who('tobias', 'Tobias Kern', { svNumber: '1237010180', personnelNo: '0012' });
const manuela = who('manuela', 'Manuela Müller', { personnelNo: '13' });
const inge = who('inge', 'Inge Steiner');
const lukas = who('lukas', 'Lukas Brandstätter');
const team = [tobias, manuela, inge, lukas];
const one = (text: string, people = team, name = 'lohn.pdf') => assignPages([{ name, pages: [text] }], people)[0][0];

describe('whose page is it', () => {
  it.each([
    ['Dienstnehmer: Kern Tobias', 'tobias'],
    ['Dienstnehmer\tPersonalnummer\nKERN,Tobias\t12', 'tobias'],
    ['STEINERfood GmbH\n\nHerrn Mag. Tobias Kern\nLagergasse 3\n8020 Graz', 'tobias'],
    ['Frau\nManuela Mueller\nAm Damm 3/12\n8020 Graz', 'manuela'],
    ['Lohnabrechnung Dezember 2026\nBrandstätter Lukas', 'lukas'],
    ['Abrechnung für Lukas Brandstätter', 'lukas'],
    ['SV Dienstnehmer Anteil Laufend 450,00\nName: Tobias Kern', 'tobias'],
    // only a name: it can be anybody's
    ['Lukas Brandstätter', null],
    ['Herrn Lukas Brandstätter', null],
    ['Tobias Kern-Huber', null],
    ['Tobias\nHuber, Eva Kern', null],
    ['Lohnkonto ohne Namen', null],
  ])('%s', (text, id) => expect(one(text).userId).toBe(id));
  it('shows what was recognised with the words around it', () => {
    expect(one('Dienstnehmerin: Frau Manuela Müller Hauptplatz 1').found).toBe('Dienstnehmerin: Frau Manuela Müller Hauptplatz 1');
  });
  it.each([
    ['the employer', 'Dienstgeber: Inge Steiner e.U.\nDienstnehmer: Paula Neumann'],
    ['the employer without a label', 'Inge Steiner e.U.\nDienstnehmerin Paula Neumann'],
    ['the employer beside the insurance number of somebody unknown', 'Dienstgeber: Inge Steiner\nSV-Nr. 7824 010190'],
    ['somebody beside a name the app does not know', 'Lohnabrechnung\nInge Steiner\nDienstnehmer: Paula Neumann'],
    ['the contact', 'Lohnabrechnung\nSachbearbeiterin: Manuela Müller'],
    ['a longer name', 'Dienstnehmer: Paul Tobias Kern'],
    ['a double name without a hyphen', 'Tobias Kern Huber'],
    ['a name that goes on in the next line', 'Tobias Kern-\nHuber'],
    ['a street in the next line', 'Dienstnehmer: Paul Inge\nSteiner Gasse 5'],
    ['a name in two columns', 'Dienstnehmer\tTobias\tKern'],
    ['words in two columns', 'Paul Tobias\tKern Gasse'],
    ['a list of the whole company', '12 Kern Tobias 2.101,11\n14 Neumann Paula 1.900,00'],
    ['a list without amounts', '12 Kern Tobias\n14 Neumann Paula'],
    ['the number of somebody else', 'Personalnummer: 13 Tobias Kern'],
    ['a number the app does not know', 'Personalnummer: 99 Tobias Kern'],
    ['a second insurance number', 'Tobias Kern 1237 010180, mitversichert 7824 010190'],
  ])('leaves it to a human: %s', (_, text) => expect(one(text).userId).toBeNull());
  it.each([
    'Erstellt von Manuela Müller', 'Erstellt von: Manuela Müller', 'Geprüft von Manuela Müller', 'Rückfragen an Manuela Müller', 'Kontoinhaber: Manuela Müller', 'Zahlungsempfänger: Manuela Müller',
    'Ehepartner: Manuela Müller', 'Kind: Manuela Müller', 'Lohnpfändung zugunsten Manuela Müller', 'Personalabteilung: Manuela Müller', 'HR: Manuela Müller', 'Filialleiter: Manuela Müller',
    'Freigegeben: Manuela Müller', 'Vertretung: Manuela Müller', 'i.A. Manuela Müller', 'Kunde: Manuela Müller', 'Abrechnung: Manuela Müller', 'Kontakt Name: Manuela Müller', 'Ansprechpartnerin\nName: Manuela Müller',
    'Ansprechpartnerin\nFrau\nManuela Müller', 'Manuela Müller', 'Dienstgeber\tDienstnehmer\nManuela Müller\tPaula Neumann', 'Dienstgeber\nManuela Müller\nHauptplatz 1\n8010 Graz\nDienstnehmer\nPaula Neumann',
  ])('a name with another meaning is no recipient: %s', (line) => {
    for (const text of [line, `Lohnabrechnung Dezember 2026\nFrau\nPaula Neumann\nHauptstraße 1\n8010 Graz\n${line}`]) expect(one(text).userId).toBeNull();
  });
  it('the head of the paper is not the recipient, whether the other name is known or not', () => {
    const text = 'Inge Steiner\nHauptplatz 1\n8010 Graz\n\nPaula Neumann\nDorfstraße 2\nNetto 1.800,00';
    expect(one(text).userId).toBeNull();
    const boss = [who('inge', 'Inge Steiner', { boss: true }), tobias];
    expect(one('Inge Steiner\nHauptplatz 1\n8010 Graz\nLohnabrechnung', boss).userId).toBeNull();
    expect(one('Dienstnehmerin: Inge Steiner\nHauptplatz 1', boss).userId).toBe('inge');
    // an office that stands on every page
    const page = (n: string) => `Kanzlei Vogel\nHauptplatz 1\n8010 Graz\nDienstnehmer: ${n}`;
    expect(assignPages([{ name: 'a.pdf', pages: ['Tobias Kern', 'Lukas Brandstätter', 'Manuela Müller'].map(page) }], team)[0].map((g) => g.userId)).toEqual(['tobias', 'lukas', 'manuela']);
    expect(assignPages([{ name: 'a.pdf', pages: ['Tobias Kern', 'Lukas Brandstätter'].map(page) }], team)[0].map((g) => g.userId)).toEqual([null, null]);
  });
  it('without a label the place counts when it names somebody else on every page', () => {
    const page = (n: string) => `STEINERfood\n${n}\nNetto 1.800,00`;
    const names = ['Tobias Kern', 'Lukas Brandstätter', 'Manuela Müller'];
    expect(assignPages([{ name: 'a.pdf', pages: names.map(page) }], team)[0].map((g) => g.userId)).toEqual(['tobias', 'lukas', 'manuela']);
    expect(assignPages([{ name: 'a.pdf', pages: names.slice(1).map(page) }], team)[0].map((g) => g.userId)).toEqual([null, null]);
    expect(assignPages([{ name: 'a.pdf', pages: [...names, names[2]].map(page) }], team)[0].map((g) => g.userId)).toEqual([null, null, null, null]);
  });
  it.each(['SV-Nr. 7824 / 010190', 'SV-Nr. 7824 - 010190', 'SV-Nr. 7824  010190', 'SV-Nr. 78 24 01 01 90', 'VSNR 7824 01.01.1990', 'SV-Nummer 7825 010190', 'Personalnummer\n99', 'PNr 99', 'Pers.Nr. 99', 'Personal-ID 99', 'Personalnummer\tEintritt\n99\t01.01.2020'])('a number that is not the own one speaks against the name: %s', (line) => {
    expect(one('Dienstnehmer: Tobias Kern').userId).toBe('tobias');
    expect(one(`Dienstnehmer: Tobias Kern\n${line}`)).toMatchObject({ userId: null, people: ['tobias'], likely: false });
  });
  it('a clear name with an insurance number the app does not have is one click for all', () => {
    expect(one('Dienstnehmer: Lukas Brandstätter\nSV-Nr. 7824 010190')).toMatchObject({ userId: null, people: ['lukas'], likely: true });
    expect(one('Lukas Brandstätter\nSV-Nr. 7824 010190').likely).toBe(false);
    expect(one('Manuela Müller\nPersonalnummer: 13\nSV-Nr. 7824 010190')).toMatchObject({ userId: 'manuela', by: 'number' });
  });
  it.each(['Eva Svoboda', 'Sven Neumann', 'Eva Lohninger', 'Eva Steuerer', '14 Neumann Paula', 'Neumann P.', 'Maria da Silva', 'Jan van Dyk', "Sean O'Brien"])('notices somebody the app does not know: %s', (n) => {
    for (const at of [`Dienstnehmer: ${n}`, `Dienstnehmer/in: ${n}`, `Dienstnehmer\tEintritt\n${n}\t01.01.2020`]) expect(one(`Manuela Müller\nHauptplatz 1\n8010 Graz\n${at}`).userId).toBeNull();
    // page 2 of a file called after somebody else, neither by the file name nor as the page that follows
    const g = assignPages([{ name: 'Kern_Tobias_12_2026.pdf', pages: ['Dienstnehmer: Tobias Kern', `Zeitkonto Seite 2\nDienstnehmerin: ${n}\nUrlaubsstand 12 Tage`] }], team)[0];
    expect(g.map((x) => [x.userId, x.follows])).toEqual([['tobias', false], [null, false]]);
  });
  it.each(['Bei Fragen wenden Sie sich an:\nName: Manuela Müller', 'Zuständige Mitarbeiterin: Manuela Müller', 'Kontoinhaber/Empfänger: Manuela Müller', 'Unterschrift Dienstnehmer\nManuela Müller', 'Vertretung:\nManuela Müller'])('a label with another meaning in front: %s', (text) => {
    expect(one(`Lohnabrechnung\nNeumann P\n${text}`).userId).toBeNull();
  });
  it('family name and first name with a label each', () => {
    for (const text of ['Nachname: Kern\nVorname: Tobias', 'Familienname: Kern\tVorname: Tobias', 'Familien- oder Nachname\tVorname\nKern\tTobias']) expect(one(text)).toMatchObject({ userId: 'tobias', by: 'name' });
    expect(one('Manuela Müller\nHauptplatz 1\n8010 Graz\nFamilienname: Neumann\tVorname: Paula').userId).toBeNull();
    expect(one('Ehepartner\nNachname: Kern\tVorname: Tobias').userId).toBeNull();
  });
  it('one name with two insurance numbers is not that of the recipient', () => {
    const page = (sv: string, what: string) => `Lohnabrechnung\nLukas Brandstätter\n${what}\nSV-Nr. ${sv}`;
    const g = assignPages([{ name: 'a.pdf', pages: [page('7824 010190', 'Grundlohn Zulage Kost'), page('1237 010180', 'Urlaubszuschuss Pfändung')] }], [lukas, manuela])[0];
    expect(g.map((x) => [x.userId, x.likely])).toEqual([[null, false], [null, false]]);
  });
  it('a contact on every page does not stand in the way of a number that fits', () => {
    const page = (n: string, sv: string) => `Dienstnehmer: ${n}\nSV-Nr. ${sv}\nErstellt von Manuela Müller`;
    const people = [tobias, manuela, { ...lukas, svNumber: '7824010190' }, inge];
    expect(assignPages([{ name: 'a.pdf', pages: [page('Tobias Kern', '1237 010180'), page('Lukas Brandstätter', '7824 010190'), page('Paula Neumann', '')] }], people)[0].map((x) => x.userId)).toEqual(['tobias', 'lukas', null]);
  });
  it.each(['Kollektivvertrag Gastgewerbe\nStufe 3', 'Resturlaub Tage\nSeite 1', 'Gasthaus Adler\nFiliale 3', 'Lohnverrechnung: Tel. 0316 123', 'Kontoinhaber: Lukas Brandstätter'])('does not take for a person: %s', (line) => {
    expect(one(`Dienstnehmer: Lukas Brandstätter\n${line}`).userId).toBe('lukas');
  });
  it('the own personnel number has to stand where the word for it stands', () => {
    expect(one('Dienstnehmer: Tobias Kern\nPersonalnummer\tEintritt\n12\t01.01.2020').userId).toBe('tobias');
    expect(one('Dienstnehmer: Tobias Kern\nPersonalnummer\tEintritt\nneu\t01.01.2020\nUrlaubstage 12').userId).toBeNull();
  });
  it('a scan without text called after the owner is no payslip of the owner', () => {
    expect(assignPages([{ name: 'Inge Steiner 12-2026.pdf', pages: ['', ''] }], [who('inge', 'Inge Steiner', { boss: true }), tobias])[0].map((x) => [x.userId, x.people])).toEqual([[null, ['inge']], [null, ['inge']]]);
  });
  it('names with letters and words of other languages', () => {
    const people = [who('dm', 'Paolo Di Marco'), who('ma', 'Li Ma'), who('dj', 'Đorđe Đurić'), who('tr', 'Işıl Yıldız'), who('pl', 'Łukasz Bąk'), who('ti', 'DI Eva Berg, MA')];
    const found = (n: string) => one(`Dienstnehmer: ${n}`, people).userId;
    expect(['Paolo Di Marco', 'Di Marco Paolo', 'Li Ma', 'Dorde Duric', 'Isil Yildiz', 'Lukasz Bak', 'Eva Berg', 'DI Berg Eva', 'Paolo Marco'].map(found)).toEqual(['dm', 'dm', 'ma', 'dj', 'tr', 'pl', 'ti', 'ti', null]);
    expect(one('Dienstnehmer: Paolo Di Marco', [who('x', 'Marco Paolo')]).userId).toBeNull();
  });
  it.each(['Tobias Kern\u2011Huber', 'Tobias Kern\u2013Huber', 'Tobias Kern - Huber', 'Tobias Kern\u00adHuber'])('%s is not Tobias Kern', (text) => expect(one(text).userId).toBeNull());
  it('the number of the company is no personnel number', () => {
    const people = [who('inge', 'Inge Steiner', { personnelNo: '1' }), tobias];
    expect(one('Firma Nr. 1 Inge Steiner e.U.\nDienstnehmer: Kern Tobias', people)).toMatchObject({ userId: 'tobias', by: 'name' });
  });
  it('the company is not the person it is called after', () => {
    expect(assignPages([{ name: 'a.pdf', pages: ['Inge Steiner Catering Netto', 'Inge Steiner Catering\nName: Tobias Kern'] }], team, ['Inge Steiner Catering'])[0].map((g) => g.userId)).toEqual([null, 'tobias']);
  });
  it('a supervisor on the pages of others gets the own page all the same', () => {
    const page = (n: string, boss: string) => `Dienstnehmer: ${n}\nVorgesetzte: ${boss}`;
    const g = assignPages([{ name: 'a.pdf', pages: [page('Tobias Kern', 'Manuela Müller'), page('Lukas Brandstätter', 'Manuela Müller'), page('Manuela Müller', 'Inge Steiner')] }], team)[0];
    expect(g.map((x) => x.userId)).toEqual(['tobias', 'lukas', 'manuela']);
  });
  it('the same name on several payslips of one file is not taken for the recipient', () => {
    const slip = (n: string) => `Lohnabrechnung Bezug Zulage Sozialversicherung Lohnsteuer Auszahlung Konto\nInge Steiner\nNetto ${n}`;
    expect(assignPages([{ name: 'a.pdf', pages: [slip('1.800,00'), slip('1.900,00')] }], team)[0].map((g) => [g.userId, g.people])).toEqual([[null, ['inge']], [null, ['inge']]]);
  });
  it('the insurance number decides, also written with gaps, and speaks against a namesake', () => {
    expect(one('SV-Nr. 1237 010180')).toMatchObject({ userId: 'tobias', by: 'sv' });
    expect(one('Tobias Kern, SV-Nr. 1237 01 01 80')).toMatchObject({ userId: 'tobias', by: 'sv' });
    expect(one('Lukas Brandstätter 1237010180')).toMatchObject({ userId: null, people: ['tobias', 'lukas'] });
    // another person of this name: the number on the page is a real one, but not his
    expect(one('Tobias Kern, SV-Nr. 7824 010190').userId).toBeNull();
  });
  it('two people of one name need the personnel number', () => {
    const two = [who('a', 'Anna Huber', { personnelNo: '7' }), who('b', 'Anna Huber', { personnelNo: '8' })];
    expect(one('Name: Anna Huber', two)).toMatchObject({ userId: null, people: ['a', 'b'] });
    expect(one('Personalnummer: 008\nAnna Huber', two)).toMatchObject({ userId: 'b', by: 'number' });
  });
  it('a personnel number alone is only a hint', () => {
    expect(one('Personalnr. 13 Netto 1.800,00')).toMatchObject({ userId: null, people: ['manuela'], blank: false });
  });
  it('the longer name wins', () => {
    const two = [who('a', 'Anna Huber'), who('b', 'Anna Huber Klein')];
    expect(one('Name: Anna Huber Klein', two).userId).toBe('b');
    expect(one('Name: Anna Huber', two).userId).toBe('a');
  });
  it('who stands on every page is not taken for the recipient', () => {
    const g = assignPages([{ name: 'alle.pdf', pages: ['Tobias Kern', 'Lukas Brandstätter', 'Unbekannt Udo', 'Steiner Inge'].map((n) => `Ihr Büro Inge Steiner\nDienstnehmer: ${n}`) }], team)[0];
    expect(g.map((x) => x.userId)).toEqual(['tobias', 'lukas', null, null]);
  });
  it('tells a second page from the payslip of somebody unknown', () => {
    const slip = (name: string) => `Lohnabrechnung Dezember 2026\n${name}\nBruttobezug 2.500,00 Sozialversicherung 450,00 Lohnsteuer 210,00 Auszahlung 1.840,00`;
    const g = assignPages([{ name: 'alle.pdf', pages: [slip('Tobias Kern'), 'Blatt 2 Aufrollung Vormonat Zulage', slip('Paula Neumann'), 'Seite 2/2 Zulage', 'Abrechnung Sonderzahlung\nPaula Neumann\nUrlaubszuschuss', slip('Lukas Brandstätter')] }], team)[0];
    expect(g.map((x) => [x.userId, x.follows])).toEqual([['tobias', false], [null, true], [null, false], [null, true], [null, false], ['lukas', false]]);
  });
  it('several pages that go on, and running numbers of the whole file', () => {
    const more = (n: number) => `Fortsetzung Seite ${n} Lohnart Menge Satz Betrag Kostenstelle`;
    expect(assignPages([{ name: 'a.pdf', pages: ['Dienstnehmer: Tobias Kern', more(2), more(3), more(4)] }], team)[0].map((x) => x.follows)).toEqual([false, true, true, true]);
    const slip = (n: number) => `Lohnabrechnung Neumann Bruttobezug Sozialversicherung Lohnsteuer Seite ${n}`;
    expect(assignPages([{ name: 'a.pdf', pages: ['Dienstnehmer: Tobias Kern', slip(2), slip(3), slip(4)] }], team)[0].map((x) => x.follows)).toEqual([false, false, false, false]);
  });
  it('payslips of several people the app does not know are no second pages', () => {
    const slip = (name: string) => `Lohnabrechnung ${name} Bruttobezug Sozialversicherung Lohnsteuer Kommunalsteuer`;
    const g = assignPages([{ name: 'alle.pdf', pages: ['Deckblatt Kanzlei', slip('Neumann'), slip('Unbekannt'), slip('Vogel')] }], team)[0];
    expect(g.map((x) => x.follows).slice(2)).toEqual([false, false]);
    expect(assignPages([{ name: 'alle.pdf', pages: ['Neumann', 'Unbekannt', 'Vogel'].map(slip) }], team)[0].map((x) => x.follows)).toEqual([false, false, false]);
  });
  it('two people on one page are left to a human', () => {
    expect(one('Tobias Kern Lukas Brandstätter')).toMatchObject({ userId: null, people: ['tobias', 'lukas'] });
  });
  it('the file name speaks for pages without a name, not against others', () => {
    expect(one('Seite ohne Namen', team, 'Kern_Tobias_2026-12.pdf')).toMatchObject({ userId: 'tobias', by: 'file' });
    expect(one('Lukas Brandstätter', team, 'Kern_Tobias.pdf')).toMatchObject({ userId: null, people: ['lukas', 'tobias'] });
    const g = assignPages([{ name: 'Kern Tobias.pdf', pages: ['Tobias Kern', 'Seite 2'] }, { name: 'Kern Tobias.pdf', pages: ['Lukas Brandstätter', 'Seite 2'] }], team);
    expect(g.map((f) => f.map((x) => x.userId))).toEqual([['tobias', 'tobias'], [null, null]]);
    // called after the employer, or a collective file
    expect(one('Seite ohne Namen', team, 'Inge_Steiner_eU_2026-12.pdf').userId).toBeNull();
    const slip = 'Lohnabrechnung Bruttobezug Sozialversicherung Lohnsteuer';
    expect(assignPages([{ name: 'Inge Steiner.pdf', pages: [slip, slip] }], team)[0].map((x) => x.userId)).toEqual([null, null]);
  });
});

it('months in a text', () => {
  expect(monthsIn('Abrechnung Dezember 2026, Eintritt 24.12.2025, Zeitraum 11/2026, Jänner 2027')).toEqual(['2026-11', '2026-12', '2027-01']);
});

/** Everything a file holds, also what no page shows. */
async function everything(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  return doc.context
    .enumerateIndirectObjects()
    .map(([, o]) => {
      if (!(o instanceof PDFRawStream)) return o.toString();
      const flate = o.dict.lookup(PDFName.of('Filter')) === PDFName.of('FlateDecode');
      return `${o.dict} ${Buffer.from(flate ? inflateSync(o.contents) : o.contents).toString('latin1')}`;
    })
    .join('\n');
}
const hex = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
const pagesOf = async (bytes: Uint8Array) => (await openPdf('teil.pdf', bytes, 99)).pages;
const part = async (file: Uint8Array, pages: number[] | null) => (await partOf(await openPdf('a.pdf', file, 99), pages, 'Lohnzettel')).bytes;

/** Three pages, each showing its own name; `change` adds what is to be tested, with a form per person that says "GEHEIM <name>". */
const NAMES = ['Anna', 'Berta', 'Clara'];
async function trickyPdf(change: (x: { doc: PDFDocument; page: PDFDict; i: number; forms: PDFDict; add: (content: string) => void }) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const forms = context.obj({}) as PDFDict;
  NAMES.forEach((n, i) => forms.set(PDFName.of(`X${i}`), context.register(context.stream(`BT /F1 12 Tf 50 600 Td (GEHEIM ${n}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], Resources: { Font: { F1: font.ref } } }))));
  NAMES.forEach((n, i) => {
    const page = doc.addPage([595, 842]);
    page.drawText(`Lohnabrechnung ${n}`, { x: 50, y: 780, size: 11, font });
    change({ doc, page: page.node, i, forms, add: (c) => page.node.addContentStream(context.register(context.stream(c))) });
  });
  return doc.save({ useObjectStreams: false });
}
const put = (page: PDFDict, list: string, name: string, value: PDFObject) => {
  const resources = page.lookup(PDFName.of('Resources'), PDFDict);
  const all = resources.lookupMaybe(PDFName.of(list), PDFDict) ?? (resources.context.obj({}) as PDFDict);
  all.set(PDFName.of(name), value);
  resources.set(PDFName.of(list), all);
};
async function onlyBerta(file: Uint8Array): Promise<string> {
  const all = await everything(await part(file, [1]));
  for (const n of ['Anna', 'Clara']) for (const x of [n, hex(n)]) expect(all).not.toContain(x);
  return all;
}

describe('taking a file apart', () => {
  it('reads and keeps the text of each page', async () => {
    const file = await payslipPdf([['Tobias Kern', 'Netto 1.234,56'], ['Lukas Brandstätter']]);
    expect(await pagesOf(file)).toEqual(['Tobias Kern\nNetto 1.234,56', 'Lukas Brandstätter']);
    expect(await pagesOf(await part(file, [1]))).toEqual(['Lukas Brandstätter']);
  });
  it('a wide gap between words is a new column', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    page.drawText('Paul Tobias', { x: 50, y: 700, size: 10 });
    page.drawText('Kern Gasse', { x: 300, y: 700, size: 10 });
    expect(await pagesOf(await doc.save())).toEqual(['Paul Tobias\tKern Gasse']);
  });
  it('leaves nothing of the others in it, not even hidden', async () => {
    const file = await sharedPdf(NAMES);
    expect(await everything(file)).toContain(hex('Netto Clara'));
    const all = await onlyBerta(file);
    expect(all).toContain(hex('Netto Berta'));
    expect(all).not.toContain('Annots');
    expect((await pagesOf(await part(file, [1])))![0]).toMatch(/Lohnabrechnung Berta\s*Netto Berta/);
  });
  it('nor in the lists of a pattern', async () => {
    const file = await trickyPdf(({ doc, page, i, forms, add }) => {
      put(page, 'Pattern', 'P1', doc.context.register(doc.context.stream(`/X${i} Do`, { PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 595, 842], XStep: 595, YStep: 842, Resources: { XObject: forms } })));
      add('/Pattern cs /P1 scn 0 0 595 842 re f');
    });
    expect(await onlyBerta(file)).toContain('GEHEIM Berta');
  });
  it('nor in those of a mask', async () => {
    const file = await trickyPdf(({ doc, page, i, forms, add }) => {
      const group = doc.context.register(doc.context.stream(`/X${i} Do`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], Group: { S: 'Transparency' }, Resources: { XObject: forms } }));
      put(page, 'ExtGState', 'G1', doc.context.obj({ SMask: { S: 'Luminosity', G: group } }));
      add('/G1 gs 0 0 595 842 re f');
    });
    expect(await onlyBerta(file)).toContain('GEHEIM Berta');
  });
  it('nor in a form that uses the lists of the page, or in what programs write beside it', async () => {
    const file = await trickyPdf(({ doc, page, i, forms, add }) => {
      for (const [k, v] of forms.entries()) put(page, 'XObject', k.decodeText(), v);
      put(page, 'XObject', 'Outer', doc.context.register(doc.context.stream(`/X${i} Do`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], PieceInfo: { App: { Private: PDFString.of(NAMES.join()) } }, Metadata: doc.context.register(doc.context.stream(NAMES.join())) })));
      page.set(PDFName.of('PieceInfo'), doc.context.obj({ App: { Private: PDFString.of(NAMES.join()) } }));
      add('/Outer Do');
    });
    expect(await onlyBerta(file)).toContain('GEHEIM Berta');
  });
  it('tells a font and a form of the same name apart', async () => {
    const file = await trickyPdf(({ doc, page, i, forms, add }) => {
      put(page, 'Font', 'X0', page.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict).values()[0]);
      page.lookup(PDFName.of('Resources'), PDFDict).set(PDFName.of('XObject'), forms.clone(doc.context));
      add(`BT /X0 11 Tf 50 500 Td (Text) Tj ET /X${i} Do`);
    });
    expect(await onlyBerta(file)).toContain('GEHEIM Berta');
  });
  it('refuses letters that draw a page', async () => {
    const file = await trickyPdf(({ doc, page, i, forms, add }) => {
      put(page, 'Font', 'T3', doc.context.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 500, 500], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], CharProcs: { a: doc.context.register(doc.context.stream(`500 0 d0 /X${i} Do`)) }, Encoding: { Type: 'Encoding', Differences: [97, 'a'] }, FirstChar: 97, LastChar: 97, Widths: [500], Resources: { XObject: forms } }));
      add('BT /T3 12 Tf 50 500 Td (a) Tj ET');
    });
    await expect(part(file, [1])).rejects.toThrow('nicht sicher aufteilen');
  });
  it('reads names in the content as a viewer does', () => {
    const used = namesUsed('/F1 9 Tf (nicht /X1 Do \\) (auch /X2 Do) nicht) Tj /X3\0Do % /X4 Do\n/P << /K /X5 >> BDC <2F58> Tj BI /W 6 /H 1 /BPC 8 /CS /G ID /X6 Do EI /Pattern cs 1 0 0 /P1 scn /G gs [/X7] 0 d');
    expect(Object.fromEntries(Object.entries(used).map(([k, v]) => [k, [...v]]))).toMatchObject({ Font: ['F1'], XObject: ['X3'], Pattern: ['P1'], ExtGState: ['G'], Shading: [] });
  });
  it('refuses when programs disagree what stands on a page', async () => {
    // an old version of a page behind the valid one: readers follow the table of contents of the file, others take the last
    const file = Buffer.from(await payslipPdf([['Lohnabrechnung Anna'], ['Lohnabrechnung Berta']]).then(async (b) => (await PDFDocument.load(b)).save({ useObjectStreams: false }))).toString('latin1');
    const [first, second] = [...file.matchAll(/\d+ 0 obj\n<<[^]*?\/Type \/Page\n[^]*?endobj/g)].map((m) => m[0]);
    const stale = second.replace(/\/Contents (\[[^\]]*\]|\d+ 0 R)/, first.match(/\/Contents (\[[^\]]*\]|\d+ 0 R)/)![0]);
    expect(stale).not.toBe(second);
    const at = file.lastIndexOf('xref\n', file.lastIndexOf('startxref') - 1);
    // the table moves; what it says stays right
    const moved = file.slice(0, at) + stale + '\n' + file.slice(at).replace(/startxref\n\d+/, `startxref\n${at + stale.length + 1}`);
    const bytes = new Uint8Array(Buffer.from(moved, 'latin1'));
    expect(await pagesOf(bytes)).toEqual(['Lohnabrechnung Anna', 'Lohnabrechnung Berta']);
    for (const pages of [[1], null]) await expect(part(bytes, pages)).rejects.toThrow('nicht aufteilen');
  });
  it('a scan has no text to compare: with old versions in the file it is not taken apart', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.addPage();
    const file = await doc.save({ useObjectStreams: false });
    expect((await openPdf('scan.pdf', file, 9)).whole).toBeNull();
    const text = Buffer.from(file).toString('latin1');
    const again = text.match(/\d+ 0 obj\n<<[^]*?\/Type \/Page\n[^]*?endobj/)![0];
    const at = text.lastIndexOf('xref\n', text.lastIndexOf('startxref') - 1);
    const twice = text.slice(0, at) + again + '\n' + text.slice(at).replace(/startxref\n\d+/, `startxref\n${at + again.length + 1}`);
    expect((await openPdf('scan.pdf', new Uint8Array(Buffer.from(twice, 'latin1')), 9)).whole).toBe('fixed');
  });
  it('keeps size, rotation and what a page takes over from the list of pages', async () => {
    const doc = await PDFDocument.load(await payslipPdf([['Tobias Kern'], ['Lukas Brandstätter']]));
    const all = doc.catalog.Pages();
    const { node } = doc.getPage(1);
    const [mine, other] = [1, 0].map((i) => doc.getPage(i).node.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict));
    for (const [k, v] of other.entries()) mine.set(k, v);
    for (const [key, value] of [['MediaBox', doc.context.obj([0, 0, 700, 900])], ['CropBox', doc.context.obj([10, 10, 600, 850])], ['Rotate', doc.context.obj(90)], ['Resources', node.get(PDFName.of('Resources'))!]] as const) {
      all.set(PDFName.of(key), value);
      for (const p of doc.getPages()) p.node.delete(PDFName.of(key));
    }
    node.set(PDFName.of('Group'), doc.context.obj({ S: 'Transparency', CS: 'DeviceRGB' }));
    const one = await PDFDocument.load(await part(await doc.save(), [1]));
    const page = one.getPage(0);
    expect([page.getMediaBox(), page.getCropBox(), page.getRotation().angle]).toEqual([{ x: 0, y: 0, width: 700, height: 900 }, { x: 10, y: 10, width: 590, height: 840 }, 90]);
    expect(page.node.lookup(PDFName.of('Group'), PDFDict).toString()).toContain('/CS /DeviceRGB');
    expect(page.node.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict).keys()).toHaveLength(1);
  });
  it('refuses content it cannot look into, rather than losing a picture', async () => {
    const rows = Buffer.from('BT /X0 Do ET'.padEnd(20)).toString('latin1').match(/.{10}/g)!.map((r) => `\x00${r}`).join('');
    const file = await trickyPdf(({ doc, page }) => {
      const packed = PDFRawStream.of(doc.context.obj({ Filter: 'FlateDecode', DecodeParms: { Predictor: 15, Columns: 10 } }) as PDFDict, new Uint8Array(deflateSync(Buffer.from(rows, 'latin1'))));
      page.set(PDFName.of('Contents'), doc.context.obj([page.get(PDFName.of('Contents'))!, doc.context.register(packed)].flatMap((x) => (x instanceof PDFArray ? x.asArray() : [x]))));
    });
    await expect(part(file, [1])).rejects.toThrow('nicht sicher aufteilen');
  });
  it('draws a field anew when the file says its picture is old', async () => {
    const doc = await PDFDocument.create();
    const f = doc.getForm().createTextField('netto');
    f.setText('alt');
    f.addToPage(doc.addPage());
    doc.addPage();
    const file = await PDFDocument.load(await doc.save());
    file.getForm().getTextField('netto').acroField.setValue(PDFString.of('neu') as never);
    file.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('NeedAppearances'), file.context.obj(true));
    expect(await pagesOf(await part(await file.save({ updateFieldAppearances: false }), [0]))).toEqual(['neu']);
  });
  it('keeps what stands in fields and notes, and leaves out what is hidden', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const v of ['Tobias', 'Lukas']) {
      const page = doc.addPage();
      for (const [name, text] of [['offen', `Feld ${v}`], ['versteckt', `Intern ${v}`]]) {
        const f = doc.getForm().createTextField(`${name}.${v}`);
        f.setText(text);
        f.addToPage(page, { y: name === 'offen' ? 100 : 200 });
        if (name === 'versteckt') f.acroField.getWidgets()[0].dict.set(PDFName.of('F'), doc.context.obj(2));
      }
      const look = doc.context.register(doc.context.stream(`BT /F 12 Tf 0 0 Td (KORREKTUR ${v}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 20], Resources: { Font: { F: font.ref } } }));
      page.node.lookup(PDFName.of('Annots'), PDFArray).push(doc.context.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [50, 400, 250, 420], Contents: PDFString.of(`KORREKTUR ${v}`), AP: { N: look } }));
    }
    const file = await doc.save();
    expect((await pagesOf(file))![1].split('\n').sort()).toEqual(['Feld Lukas', 'KORREKTUR Lukas']);
    const one = await part(file, [1]);
    expect((await pagesOf(one))![0]).toMatch(/Feld Lukas\s*KORREKTUR Lukas/);
    expect(await everything(one)).not.toMatch(new RegExp(`Intern|${hex('Intern')}|Tobias|${hex('Tobias')}`));
    // fields whose form got lost when files were put together
    const merged = await PDFDocument.load(file);
    merged.catalog.delete(PDFName.of('AcroForm'));
    expect((await pagesOf(await part(await merged.save({ updateFieldAppearances: false }), [0])))![0]).toContain('Feld Tobias');
  });
  it('with layers that are switched off a file is not handed out', async () => {
    const doc = await PDFDocument.load(await payslipPdf([['Lohnabrechnung Anna'], ['Lohnabrechnung Berta']]));
    const layer = doc.context.register(doc.context.obj({ Type: 'OCG', Name: PDFString.of('intern') }));
    doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: [layer], D: { OFF: [layer] } }));
    const file = await openPdf('a.pdf', await doc.save(), 9);
    expect(file).toMatchObject({ whole: 'fixed' });
    await expect(partOf(file, [1], 'x')).rejects.toThrow('nicht aufteilen');
    await expect(partOf(file, null, 'x')).rejects.toThrow('nicht aufteilen');
  });
  it('a whole file loses pages that were taken out and attachments, a signed one stays as it is', async () => {
    const doc = await PDFDocument.load(await sharedPdf(['Anna', 'Berta']));
    doc.removePage(1);
    const file = await doc.save();
    expect(await everything(file)).toContain(hex('Netto Berta'));
    const all = await everything(await part(file, null));
    expect(all).toContain(hex('Netto Anna'));
    expect(all).not.toMatch(new RegExp(`${hex('Berta')}|alle.txt`));
    const plain = await PDFDocument.load(await payslipPdf([['Vertrag']]));
    await plain.attach(new TextEncoder().encode('alle Gehälter'), 'alle.txt');
    const old = plain.context.register(plain.context.stream('Fassung von gestern'));
    expect(old).toBeTruthy();
    expect(await everything(await part(await plain.save(), null))).not.toMatch(/alle.txt|alle Geh|von gestern/);
    const signed = new Uint8Array(Buffer.concat([Buffer.from(file), Buffer.from('\n%/ByteRange [0 1 2 3]\n')]));
    expect(await part(signed, null)).toEqual(signed);
  });
  it('a page that shows only a part of a sheet does not take the rest along', async () => {
    const sheet = async (draw: (doc: PDFDocument, page: ReturnType<PDFDocument['addPage']>) => Promise<void>) => {
      const doc = await PDFDocument.create();
      for (const x of [0, 595]) {
        const page = doc.addPage([1190, 842]);
        await draw(doc, page);
        page.setCropBox(x, 0, 595, 842);
      }
      return doc.save();
    };
    const two = await sheet(async (doc, page) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      page.drawText('Lohnabrechnung Anna', { x: 50, y: 700, font });
      page.drawText('Lohnabrechnung Berta', { x: 645, y: 700, font });
    });
    expect(await pagesOf(two)).toEqual(['Lohnabrechnung Anna', 'Lohnabrechnung Berta']);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const scan = (width: number) => sheet(async (doc, page) => page.drawImage(await doc.embedPng(png), { x: 0, y: 0, width, height: 842 }));
    for (const file of [two, await scan(1190)]) {
      await expect(part(file, [0])).rejects.toThrow('nicht sicher aufteilen');
      expect((await pdfJob({ files: [{ name: 'a.pdf', bytes: file }], maxPages: 9 })).files[0].whole).toBe('fixed');
    }
    expect(await part(await scan(595).then(async (f) => { const d = await PDFDocument.load(f); d.removePage(1); return d.save(); }), [0])).toBeTruthy();
  });
  it('nor when the sheet is cut inside the page, as a picture or as text', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    // a scan of two payslips, one half shown on each page
    const doc = await PDFDocument.create();
    const image = await doc.embedPng(png);
    for (const i of [0, 1]) {
      const page = doc.addPage([595, 842]);
      const name = page.node.newXObject('Im', image.ref).toString();
      page.node.addContentStream(doc.context.register(doc.context.stream(`q 50 400 400 300 re W n 400 0 0 600 50 ${i ? 400 : 100} cm ${name} Do Q`)));
    }
    await expect(part(await doc.save(), [0])).rejects.toThrow('nicht sicher aufteilen');
    // the text of somebody else below the edge of the shown part
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `1 0 0 1 60 ${300 - i * 14} Tm (Berta ${i}) Tj`).join(' ');
    const text = (n: number) => trickyPdf(({ add }) => add(`q 50 400 500 300 re W n BT /F1 9 Tf ${lines(n)} ET Q`));
    const withFont = async (n: number) => { const d = await PDFDocument.load(await text(n)); for (const p of d.getPages()) { const f = p.node.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict); f.set(PDFName.of('F1'), f.values()[0]); } return d.save(); };
    await expect(part(await withFont(9), [1])).rejects.toThrow('nicht sicher aufteilen');
    expect(await part(await withFont(2), [1])).toBeTruthy();
    // and one line in a form that shows only its upper half
    const form = await trickyPdf(({ doc: d, page, add }) => {
      put(page, 'XObject', 'Half', d.context.register(d.context.stream('BT /F1 12 Tf 50 700 Td (Anna) Tj 0 -400 Td (Berta 2.222,22) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 421, 595, 842], Resources: { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' } } } })));
      add('/Half Do');
    });
    await expect(part(form, [1])).rejects.toThrow('nicht sicher aufteilen');
  });
  it('an untidy layout is no reason to refuse: logo over the edge, larger scan, lines that run out', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const paper = await doc.embedPng(png);
    for (const n of NAMES) {
      const page = doc.addPage([595, 842]);
      page.drawImage(await doc.embedPng(png), { x: -40, y: 800, width: 120, height: 80 });
      page.drawImage(await doc.embedPng(png), { x: -8, y: -83, width: 612, height: 1008 });
      page.drawImage(paper, { x: -100, y: -50, width: 800, height: 950 });
      page.drawText(`Lohnabrechnung ${n}`, { x: 50, y: 700, size: 11, font });
      page.drawText(`Netto ${n} ${'sehr lang '.repeat(20)}`, { x: 300, y: 600, size: 11, font });
      page.drawText('Fusszeile', { x: 50, y: -6, size: 8, font });
      page.drawText(`Druckzeile ${n.length}`, { x: 50, y: -60, size: 8, font });
      page.drawText('Mo/Mi Do gs', { x: 50, y: 500, size: 8, font });
    }
    const [file] = (await pdfJob({ files: [{ name: 'a.pdf', bytes: await doc.save() }], maxPages: 9 })).files;
    expect(file.whole).toBeNull();
  });
  it('knows the same pages again, and a correction that changes a picture only', async () => {
    const slip = async (color: number, title: string) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage();
      page.drawText('Lohnabrechnung Tobias Kern, die Beträge stehen im Bild darunter', { x: 50, y: 700, font: await doc.embedFont(StandardFonts.Helvetica) });
      page.drawImage(await doc.embedPng(Buffer.from(['iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='][color], 'base64')), { x: 50, y: 300 });
      doc.setTitle(title);
      return (await partOf(await openPdf('a.pdf', await doc.save(), 9), null, 'Lohnzettel')).look;
    };
    expect(await slip(0, 'neu')).toBe(await slip(0, 'alt'));
    expect(await slip(1, 'neu')).not.toBe(await slip(0, 'neu'));
  });
  it('weighs every page with its own copy of what is shared', async () => {
    const weight = async (n: number) => (await pdfJob({ files: [{ name: 'a.pdf', bytes: await sharedPdf(Array.from({ length: n }, (_, i) => `Person ${i}`)) }], maxPages: 99 })).files[0].weight;
    const [one, many] = [await weight(1), await weight(50)];
    expect(many / one).toBeGreaterThan(40);
    expect(many / one).toBeLessThan(60);
  });
  it('one page of a collective file saved on its own: bookmarks, fields and forms of the others stay out', async () => {
    const doc = await PDFDocument.load(await sharedPdf(['Anna', 'Berta']));
    const { context } = doc;
    context.lookup(doc.getPage(0).ref);
    const mark = context.register(context.obj({ Title: PDFString.of('Berta 7824 010190') }));
    doc.catalog.set(PDFName.of('Outlines'), context.register(context.obj({ First: mark, Last: mark, Count: 1 })));
    const f = doc.getForm().createTextField('netto');
    f.setText('Netto Berta 2.500');
    f.addToPage(doc.getPage(1));
    doc.removePage(1);
    const all = await everything(await part(await doc.save(), null));
    expect(all).toContain(hex('Netto Anna'));
    expect(all).not.toMatch(new RegExp(`Berta|${hex('Berta')}`));
  });
  it('refuses layers that show something else depending on where they are opened', async () => {
    for (const D of [{ AS: [{ Event: 'View' }] }, { BaseState: 'OFF' }]) {
      const doc = await PDFDocument.load(await payslipPdf([['Anna'], ['Berta']]));
      doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: [], D }));
      expect((await openPdf('a.pdf', await doc.save(), 9)).whole).toBe('fixed');
    }
    const doc = await PDFDocument.load(await payslipPdf([['Anna'], ['Berta']]));
    doc.context.register(doc.context.obj({ Type: 'OCMD', P: 'AllOff' }));
    expect((await openPdf('a.pdf', await doc.save(), 9)).whole).toBe('fixed');
  });
  it('pictures written into the content end where they end', async () => {
    const raw = 'BI /W 4 /H 1 /BPC 8 /CS /G ID \x01 EI EI /X1 Do';
    expect([...walk(raw).used.XObject]).toEqual(['X1']);
    expect([...walk('BI /W 1 /H 1 /BPC 8 /CS /G /F /A85 ID !!~>EI /X1 Do').used.XObject]).toEqual(['X1']);
    expect([...walk('BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 00>EI\n/X1 Do').used.XObject]).toEqual(['X1']);
    expect([...walk('BI /W 1 /H 1 /F /Fl ID \x80\x01EI \x82\x90 EI\nQ /X1 Do').used.XObject]).toEqual(['X1']);
    for (const bad of ['BI /W 4 /H 1 /BPC 8 /CS /G ID abcdefg EI', 'BI /W 4 /H 1 /CS /Eigen /BPC 8 ID abcd EI', 'BI /F /Fl ID abc']) expect(() => walk(bad)).toThrow('nicht sicher aufteilen');
  });
  it('refuses a page that draws something its list does not have', async () => {
    const file = await trickyPdf(({ add }) => add('/Fehlt Do'));
    await expect(part(file, [1])).rejects.toThrow('nicht sicher aufteilen');
  });
  it('saved states: how deep a page goes below its start and what it leaves open', () => {
    expect(walk('Q Q q q q')).toMatchObject({ low: -2, end: 1 });
    expect(walk('q 2 0 0 2 10 20 cm q 1 0 0 1 5 5 cm /A Do Q /B Do Q /C Do').drawn).toMatchObject([{ name: 'A', at: [2, 0, 0, 2, 20, 30] }, { name: 'B', at: [2, 0, 0, 2, 10, 20] }, { name: 'C', at: [1, 0, 0, 1, 0, 0] }]);
  });
  it('says a field with its font, and refuses one that shows a value without a picture', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const f = doc.getForm().createTextField('netto');
    f.setText('Netto 100');
    f.addToPage(page);
    page.node.Annots()!.lookup(0, PDFDict).delete(PDFName.of('AP'));
    const file = await doc.save({ updateFieldAppearances: false });
    const out = await PDFDocument.load(await part(file, [0]));
    const fonts = out.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.lookup(PDFName.of('Type')) === PDFName.of('Font'));
    expect(fonts).toHaveLength(1);
    doc.catalog.delete(PDFName.of('AcroForm'));
    await expect(part(await doc.save({ updateFieldAppearances: false }), [0])).rejects.toThrow('nicht sicher aufteilen');
  });
  it('protected and locked files can be handed out whole and unchanged', async () => {
    const [open, locked] = [await openPdf('a.pdf', PROTECTED_PDF.slice(), 9), await openPdf('a.pdf', LOCKED_PDF.slice(), 9)];
    expect(open).toMatchObject({ whole: 'protected', pages: ['Tobias Kern', 'Lukas Brandstaetter'] });
    expect(locked).toMatchObject({ whole: 'locked', pages: null });
    expect((await partOf(locked, null, 'x')).bytes).toEqual(LOCKED_PDF);
    await expect(partOf(open, [0], 'x')).rejects.toThrow('ohne Kennwortschutz');
  });
  it('says what is wrong with a file', async () => {
    await expect(openPdf('foto.pdf', new Uint8Array([1, 2, 3]), 10)).rejects.toThrow('„foto.pdf“ ist kein PDF.');
    await expect(openPdf('kaputt.pdf', new TextEncoder().encode('%PDF-1.7 abc'), 10)).rejects.toThrow('lässt sich nicht lesen');
    await expect(openPdf('lang.pdf', await payslipPdf([['a'], ['b'], ['c']]), 2)).rejects.toThrow('hat 3 Seiten');
    const doc = await PDFDocument.load(await payslipPdf([['a'], ['b']]));
    doc.catalog.Pages().Kids().set(1, doc.context.obj(null));
    await expect(openPdf('luecke.pdf', await doc.save(), 9)).rejects.toThrow('lässt sich nicht lesen');
  });
});

describe('the process that reads files', () => {
  const job = (bytes: Uint8Array, more = {}) => ({ files: [{ name: 'a.pdf', bytes }], maxPages: 9, ...more });
  it('reads and splits, and says the same as before when a file is wrong', async () => {
    const file = () => payslipPdf([['Tobias Kern'], ['Lukas Brandstätter']]);
    const r = await pdfJob(job(await file(), { split: { parts: [{ file: 0, pages: [1] }, { file: 0, pages: [0] }], title: 'x', maxBytes: 1e6, maxTotal: 1e6 } }));
    expect(await Promise.all(r.parts.map((p) => pagesOf(p.bytes)))).toEqual([['Lukas Brandstätter'], ['Tobias Kern']]);
    await expect(pdfJob(job(new Uint8Array([1])))).rejects.toMatchObject({ status: 400, message: '„a.pdf“ ist kein PDF.' });
    await expect(pdfJob({ files: await Promise.all([1, 2, 3].map(async () => ({ name: 'a.pdf', bytes: await payslipPdf([['a'], ['b'], ['c'], ['d']]) }))), maxPages: 9 })).rejects.toMatchObject({ status: 400 });
    for (const limit of [{ maxBytes: 10, maxTotal: 1e6 }, { maxBytes: 1e6, maxTotal: 10 }]) await expect(pdfJob(job(await file(), { split: { parts: [{ file: 0, pages: [1] }], title: 'x', ...limit } }))).rejects.toMatchObject({ status: 400 });
  });
  it('stops a small file that would need the memory of the whole server, and goes on with the next', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    page.node.set(PDFName.of('Contents'), doc.context.register(PDFRawStream.of(doc.context.obj({ Filter: 'FlateDecode' }) as PDFDict, new Uint8Array(deflateSync(Buffer.alloc(400e6, ' '))))));
    const [bad, good] = await Promise.allSettled([pdfJob(job(await doc.save())), pdfJob(job(await payslipPdf([['Tobias Kern']])))]);
    expect(bad).toMatchObject({ status: 'rejected', reason: { status: 422 } });
    expect(good).toMatchObject({ status: 'fulfilled', value: { files: [{ pages: ['Tobias Kern'] }] } });
  }, 30_000);
  it('gives back the memory of what it stopped', async () => {
    const before = process.memoryUsage().rss;
    for (let i = 0; i < 3; i++) await expect(pdfJob({ files: [{ name: 'a.pdf', bytes: await payslipPdf([['a']]) }], maxPages: 9 }, { ...PDF_LIMITS, bytes: 60 * 1024 * 1024 })).rejects.toMatchObject({ status: 422 });
    expect(process.memoryUsage().rss - before).toBeLessThan(60 * 1024 * 1024);
  });
  it('stops one that takes too long, and does not let too many wait', async () => {
    await expect(pdfJob(job(await payslipPdf([['a']])), { ...PDF_LIMITS, seconds: 0 })).rejects.toMatchObject({ status: 422 });
    const files = await Promise.all([1, 2].map(() => payslipPdf([['a']])));
    const r = await Promise.allSettled(files.map((f) => pdfJob(job(f), { ...PDF_LIMITS, waiting: 1 })));
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
  });
});
