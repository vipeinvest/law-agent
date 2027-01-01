import 'server-only';
import { LineCapStyle, PDFDocument, rgb } from 'pdf-lib';
import { formatMinutes, isoWeekday } from '@/domain/time';
import { PAD, strokePath, totalOf } from '@/domain/work-slip';
import { fmtDate, fmtDateTime, WEEKDAYS_SHORT } from '../format';
import { hexToRgb, type OrgRow } from '../org';
import type { SignedSlip } from '../work-slips';
import { A4, drawFooter, ensure, M, newPage, text, type Ctx } from './pdf-page';
import { embedFonts, fit, wrap } from './pdf-text';

const GREY: [number, number, number] = [0.38, 0.38, 0.38];
const WIDTH = A4[0] - 2 * M;
const LEFT = M + 90;
/** How wide the signature is on paper. */
const SIGNATURE = 210;

/** Work slips as the customers signed them, each on a page of its own. */
export async function buildSlipsPdf(org: OrgRow, slips: SignedSlip[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { font, bold } = await embedFonts(doc);
  const [r, g, b] = hexToRgb((org.theme as { primary?: string } | null)?.primary || '#1f5f5b') ?? [31, 95, 91];
  const company = org.legal_name || org.name;
  doc.setTitle(slips.length === 1 ? `Arbeitsschein Nr. ${slips[0].no}` : 'Arbeitsscheine');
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
    footerText: [company, org.address, org.uid_number && `UID ${org.uid_number}`].filter(Boolean).join(' · '),
    header: () => {
      ctx.page.drawRectangle({ x: 0, y: A4[1] - 26, width: A4[0], height: 26, color: rgb(...ctx.brand) });
      ctx.page.drawText(fit(bold, 10, company, WIDTH), { x: M, y: A4[1] - 17, size: 10, font: bold, color: rgb(1, 1, 1) });
      ctx.y = A4[1] - 54;
    },
  };
  /** A label on the left and its text beside it, over several lines and pages. */
  const block = (label: string, lines: string[], gap = 8) => {
    lines.flatMap((l) => wrap(font, 10, l, A4[0] - M - LEFT)).forEach((l, i) => {
      ensure(ctx, 14);
      if (!i) text(ctx, label, M, 10, { color: GREY });
      text(ctx, l, LEFT, 10);
      ctx.y -= 14;
    });
    if (lines.length) ctx.y -= gap;
  };

  for (const x of slips) {
    newPage(ctx);
    text(ctx, `Arbeitsschein Nr. ${x.no}`, M, 16, { bold: true });
    ctx.y -= 24;
    for (const [label, value] of [['Kunde', x.customer], ['Auftrag', x.project], ['Datum', `${WEEKDAYS_SHORT[isoWeekday(x.date) - 1]} ${fmtDate(x.date)}`], ['Ausgeführt von', x.by]] as const) if (value) block(label, [value], 0);
    ctx.y -= 10;
    block('Arbeiten', x.done ? x.done.split(/\r?\n/) : []);
    block('Material', x.material);
    x.lines.forEach((l, i) => {
      ensure(ctx, 14);
      if (!i) text(ctx, 'Stunden', M, 10, { color: GREY });
      text(ctx, l.label, LEFT, 10, { maxWidth: 260 });
      text(ctx, `${formatMinutes(l.minutes)} h`, LEFT + 330, 10, { align: 'right' });
      ctx.y -= 14;
    });
    if (x.lines.length > 1) {
      ensure(ctx, 14);
      text(ctx, 'Zusammen', LEFT, 10, { bold: true });
      text(ctx, `${formatMinutes(totalOf(x.lines))} h`, LEFT + 330, 10, { bold: true, align: 'right' });
      ctx.y -= 14;
    }
    const scale = SIGNATURE / PAD.width;
    const height = PAD.height * scale;
    ensure(ctx, height + 50);
    ctx.y -= 16;
    if (x.strokes) {
      ctx.page.drawSvgPath(strokePath(x.strokes), { x: LEFT, y: ctx.y, scale, borderColor: rgb(0.05, 0.1, 0.3), borderWidth: 4, borderLineCap: LineCapStyle.Round });
      ctx.y -= height + 2;
      ctx.page.drawLine({ start: { x: LEFT, y: ctx.y }, end: { x: LEFT + SIGNATURE + 40, y: ctx.y }, thickness: 0.6, color: rgb(0.5, 0.5, 0.5) });
      ctx.y -= 12;
      text(ctx, `${x.signer}, ${fmtDateTime(x.signedAt!, org.time_zone)}`, LEFT, 9);
      ctx.y -= 12;
      text(ctx, 'Unterschrift Kunde', LEFT, 8.5, { color: GREY });
    } else text(ctx, 'Ohne Unterschrift: Der Kunde war nicht da.', LEFT, 10, { color: GREY });
  }
  drawFooter(ctx);
  return doc.save();
}
