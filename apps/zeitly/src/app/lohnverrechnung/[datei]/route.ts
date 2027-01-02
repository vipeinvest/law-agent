import { NextResponse } from 'next/server';
import { signupOpen } from '@/lib/env';
import { sampleMonths, sampleWorkbook } from '@/lib/sample-month';

export const dynamic = 'force-dynamic';

/** "Lohnverrechnung_Muster_2026-11.xlsx" */
export async function GET(_: Request, { params }: { params: { datei: string } }) {
  const [, y, m] = /^Lohnverrechnung_Muster_(\d{4})-(\d{2})\.xlsx$/.exec(params.datei) ?? [];
  const month = sampleMonths().find((x) => x[0] === Number(y) && x[1] === Number(m));
  if (!signupOpen() || !month) return new NextResponse('Diese Datei gibt es nicht.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new NextResponse(Buffer.from(await sampleWorkbook(...month)), {
    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${params.datei}"`, 'cache-control': 'public, max-age=3600' },
  });
}
