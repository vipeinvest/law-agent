import 'server-only';
import { PDFDocument, rgb } from 'pdf-lib';
import { fmtDate, fmtDateTime } from '../format';
import { hexToRgb, type OrgRow } from '../org';
import type { YouthEntry } from '../youth-register';
import { A4, drawFooter, ensure, M, newPage, text, type Ctx } from './pdf-page';
import { embedFonts, fit, wrap } from './pdf-text';

const GREY: [number, number, number] = [0.38, 0.38, 0.38];
const RED: [number, number, number] = [0.7, 0.1, 0.1];
const LABEL = 150;
const LINE = 13;

const periods = (v: YouthEntry['vacation']) => v.map((p) => (p.from === p.to ? `${fmtDate(p.from)}${p.half ? ' (½)' : ''}` : `${fmtDate(p.from)} – ${fmtDate(p.to)}`)).join('; ');

/** The list of young people as § 26 KJBG asks for it; what is missing is named, so that nobody hands it over unnoticed. */
export async function buildYouthPdf(org: OrgRow, entries: YouthEntry[], department: string | null, createdBy: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { font, bold } = await embedFonts(doc);
  const [r, g, b] = hexToRgb((org.theme as { primary?: string } | null)?.primary || '#1f5f5b') ?? [31, 95, 91];
  const company = org.legal_name || org.name;
  doc.setTitle(`Verzeichnis der Jugendlichen ${company}`);
  doc.setAuthor(company);
  doc.setCreator('Fairhours – Arbeitszeiterfassung');
  const ctx: Ctx = {
    doc,
    page: undefined as never,
    font,
    bold,
    y: 0,
    pageNo: 0,
    brand: [r / 255, g / 255, b / 255],
    footerText: `${company} · Stand ${fmtDateTime(new Date().toISOString(), org.time_zone)} · erstellt von ${createdBy}`,
    header: () => {
      ctx.page.drawRectangle({ x: 0, y: A4[1] - 26, width: A4[0], height: 26, color: rgb(...ctx.brand) });
      ctx.page.drawText(fit(bold, 10, company, A4[0] - 2 * M), { x: M, y: A4[1] - 17, size: 10, font: bold, color: rgb(1, 1, 1) });
      ctx.y = A4[1] - 54;
    },
  };
  const paragraph = (s: string, size: number, color?: [number, number, number]) => {
    for (const l of wrap(font, size, s, A4[0] - 2 * M)) {
      ensure(ctx, LINE);
      text(ctx, l, M, size, { color });
      ctx.y -= LINE;
    }
  };
  /** One person: what stands where, measured before it is drawn so that it stays on one page if it fits on one. */
  const block = (e: YouthEntry) => {
    const rows: Array<[string, string]> = [
      ['Wohnort', e.residence],
      ['Geboren am', fmtDate(e.birthDate)],
      ['Eintritt in den Betrieb', e.startDate ? fmtDate(e.startDate) : ''],
      ['Art der Beschäftigung', e.job],
      ['Urlaub', periods(e.vacation) || 'keiner eingetragen'],
      ['Gesetzliche Vertretung', e.guardians],
      ['Deren Wohnort', e.guardiansResidence],
    ];
    if (e.former) rows.push(['Nicht mehr im Verzeichnis', e.offSince ? `seit ${fmtDate(e.offSince)}` : 'Zugang beendet, letzter Tag im Betrieb nicht eingetragen']);
    const name = wrap(bold, 11, e.name, A4[0] - 2 * M);
    const lines = rows.flatMap(([label, value]) => wrap(font, 9.5, value || 'fehlt', A4[0] - 2 * M - LABEL).map((l, i) => ({ label: i ? '' : label, l, missing: !value })));
    return { name, lines, height: 22 + name.length * 14 + lines.length * LINE };
  };
  const person = ({ name, lines, height }: ReturnType<typeof block>) => {
    ensure(ctx, Math.min(height, 600)); // much vacation can take more than a page
    ctx.page.drawLine({ start: { x: M, y: ctx.y }, end: { x: A4[0] - M, y: ctx.y }, thickness: 0.6, color: rgb(0.8, 0.8, 0.8) });
    ctx.y -= 16;
    for (const l of name) {
      text(ctx, l, M, 11, { bold: true });
      ctx.y -= 14;
    }
    ctx.y -= 2;
    for (const { label, l, missing } of lines) {
      const page = ctx.pageNo;
      ensure(ctx, LINE);
      if (ctx.pageNo !== page) {
        text(ctx, `Fortsetzung: ${name.join(' ')}`, M, 11, { bold: true, maxWidth: A4[0] - 2 * M });
        ctx.y -= 16;
      }
      text(ctx, label, M, 9.5, { color: GREY, maxWidth: LABEL - 8 });
      text(ctx, l, M + LABEL, 9.5, missing ? { color: RED, bold: true } : {});
      ctx.y -= LINE;
    }
    ctx.y -= 4;
  };

  newPage(ctx);
  text(ctx, 'Verzeichnis der Jugendlichen', M, 16, { bold: true });
  ctx.y -= 20;
  paragraph([`Kinder- und Jugendlichen-Beschäftigungsgesetz (KJBG) § 26`, department && `Abteilung ${department}`, org.address && `Betrieb: ${org.address}`].filter(Boolean).join(' · '), 9.5, GREY);
  const now = entries.filter((e) => !e.former);
  const parts: Array<[string, YouthEntry[]]> = [
    [now.length === 1 ? '1 Person unter 18 Jahren' : `${now.length || 'Keine'} Personen unter 18 Jahren`, now],
    ['Frühere Eintragungen der letzten zwei Jahre', entries.filter((e) => e.former)],
  ];
  for (const [title, list] of parts) {
    if (!list.length && list !== now) continue;
    const blocks = list.map(block);
    ctx.y -= 14;
    ensure(ctx, 10 + Math.min(blocks[0]?.height ?? 0, 600));
    text(ctx, title, M, 12, { bold: true });
    ctx.y -= 10;
    blocks.forEach(person);
  }
  ctx.y -= 8;
  paragraph('Die Aufzeichnungen über die geleisteten Arbeitsstunden stehen in der Zeiterfassung (Prüfmappe), jene über die Entlohnung in der Lohnverrechnung.', 9, GREY);
  drawFooter(ctx);
  return doc.save();
}
