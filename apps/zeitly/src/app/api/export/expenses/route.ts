import { z } from 'zod';
import { getDb } from '@/db/client';
import { RECEIPT_TYPES } from '@/domain/expenses';
import { monthRange } from '@/domain/time';
import { fail, handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { apiSession, clientIp } from '@/lib/auth';
import { listExpenses, receiptFiles } from '@/lib/expenses';
import { fileSafe } from '@/lib/export/common';
import { buildExpensesXlsx } from '@/lib/export/expenses-xlsx';
import { zipStream, type ZipPart } from '@/lib/export/zip';
import { seesPayItems } from '@/lib/pay-items';
import { listUsers } from '@/lib/repo';

export const dynamic = 'force-dynamic';

const query = z.object({ year: z.coerce.number().int().min(2020).max(2100), month: z.coerce.number().int().min(1).max(12).optional(), all: z.string().optional() });

/** The list of expenses with their receipts as a ZIP: the own ones, or with `all` those of everybody for admins and payroll. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const q = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Ungültiger Zeitraum.');
  const { year, month, all } = q.data;
  if (all && !seesPayItems(s.user)) return unauthorized();
  const db = await getDb();
  const { from, to } = month ? monthRange(year, month) : { from: `${year}-01-01`, to: `${year}-12-31` };
  const expenses = await listExpenses(db, s.org.id, from, to, all ? null : [s.user.id]);
  if (!expenses.length) return fail(404, 'In diesem Zeitraum gibt es keine Auslagen.');
  const people = (all ? await listUsers(db, s.org.id, { includeInactive: true }) : [s.user]).filter((u) => expenses.some((x) => x.userId === u.id));
  const sorted = people.flatMap((u) => expenses.filter((x) => x.userId === u.id));
  // numbered as they stand in the list
  const name = new Map(sorted.filter((x) => x.receipt).map((x, i) => [x.id, `${String(i + 1).padStart(3, '0')}_${x.date}_${fileSafe(`${people.find((u) => u.id === x.userId)!.name} ${x.purpose}`).slice(0, 80)}.${RECEIPT_TYPES[x.receipt!]}`]));
  const list = await buildExpensesXlsx(people.map((u) => ({ name: u.name, personnelNo: u.personnel_no, expenses: sorted.filter((x) => x.userId === u.id).map((x) => ({ ...x, file: name.get(x.id) ?? null })) })));
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.expenses', 'org', s.org.id, null, { from, to, all: !!all, expenses: expenses.length });
  const title = `Auslagen_${fileSafe(all ? s.org.name : s.user.name)}_${from.slice(0, month ? 7 : 4)}`;
  const parts = async function* (): AsyncGenerator<ZipPart> {
    yield { name: `${title}.xlsx`, content: list };
    yield* receiptFiles(db, sorted, (x) => `Belege/${name.get(x.id)}`);
  };
  const zip = zipStream(parts());
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      const { value, done } = await zip.next();
      if (done) c.close();
      else c.enqueue(value);
    },
    async cancel() {
      await zip.return(undefined);
    },
  });
  return new Response(body, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${title}.zip"`, 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
});
