import 'server-only';
import { rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import { fit, printable } from './pdf-text';

export const A4: [number, number] = [595.28, 841.89];
export const M = 40;

export interface Ctx {
  doc: PDFDocument;
  page: PDFPage;
  font: PDFFont;
  bold: PDFFont;
  y: number;
  pageNo: number;
  brand: [number, number, number];
  header: () => void;
  /** Without it the pages get no footer here; the caller draws one once the number of pages is known. */
  footerText?: string;
}

export function newPage(ctx: Ctx): void {
  if (ctx.pageNo > 0) drawFooter(ctx);
  ctx.page = ctx.doc.addPage(A4);
  ctx.pageNo++;
  ctx.y = A4[1] - M;
  ctx.header();
}

export function drawFooter(ctx: Ctx): void {
  if (ctx.footerText === undefined) return;
  const pageNo = `Seite ${ctx.pageNo}`;
  const x = A4[0] - M - ctx.font.widthOfTextAtSize(pageNo, 7.5);
  ctx.page.drawText(pageNo, { x, y: 22, size: 7.5, font: ctx.font, color: rgb(0.45, 0.45, 0.45) });
  ctx.page.drawText(fit(ctx.font, 7.5, ctx.footerText, x - M - 10), { x: M, y: 22, size: 7.5, font: ctx.font, color: rgb(0.45, 0.45, 0.45) });
}

export function ensure(ctx: Ctx, needed: number): void {
  if (ctx.y - needed < 50) newPage(ctx);
}

export function text(ctx: Ctx, s: string, x: number, size = 9, opts: { bold?: boolean; color?: [number, number, number]; maxWidth?: number; align?: 'left' | 'right' } = {}): void {
  const font = opts.bold ? ctx.bold : ctx.font;
  const str = opts.maxWidth ? fit(font, size, s, opts.maxWidth) : printable(font, s);
  if (!str) return;
  const xx = opts.align === 'right' ? x - font.widthOfTextAtSize(str, size) : x;
  const c = opts.color ?? [0.07, 0.09, 0.15];
  ctx.page.drawText(str, { x: xx, y: ctx.y, size, font, color: rgb(c[0] / 255 > 1 ? 1 : c[0] > 1 ? c[0] / 255 : c[0], c[1] > 1 ? c[1] / 255 : c[1], c[2] > 1 ? c[2] / 255 : c[2]) });
}

export function clockTime(iso: string, tz: string): string {
  return new Intl.DateTimeFormat('de-AT', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso));
}
