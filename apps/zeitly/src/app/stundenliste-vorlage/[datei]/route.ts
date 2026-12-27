import { NextResponse } from 'next/server';
import { toISODate } from '@/domain/time';
import { signupOpen } from '@/lib/env';
import { templateYears, timesheetTemplate } from '@/lib/export/timesheet-template';

export const dynamic = 'force-dynamic';

/** "stundenliste-2027.xlsx": only the years on offer, so nobody can make the server build more files. */
export async function GET(_: Request, { params }: { params: { datei: string } }) {
  const year = Number(/^stundenliste-(\d{4})\.xlsx$/.exec(params.datei)?.[1]);
  if (!signupOpen() || !templateYears(toISODate(new Date(), 'Europe/Vienna')).includes(year)) return new NextResponse('Diese Datei gibt es nicht.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new NextResponse(Buffer.from(await timesheetTemplate(year)), {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="stundenliste-${year}.xlsx"`,
      'cache-control': 'public, max-age=3600',
    },
  });
}
