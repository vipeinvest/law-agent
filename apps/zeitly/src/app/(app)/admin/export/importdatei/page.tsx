import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { PageHeader } from '@/components/ui';
import { DEFAULT_FORMAT, storedFormat, type FileRow } from '@/domain/payroll-file';
import { toISODate } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { payrollMonth } from '@/lib/export/common';
import { payrollCodes, wageRows } from '@/lib/export/wages';
import { fmtMonth } from '@/lib/format';
import { formatAccounts, setsFormat } from '@/lib/payroll-format';
import { orgRules } from '@/lib/org';
import { prevMonth } from '@/lib/period';
import { FormatEditor } from './FormatEditor';

export const metadata: Metadata = { title: 'Importdatei fürs Lohnprogramm' };
export const dynamic = 'force-dynamic';

/** What the payroll program wants to read: columns, signs and the numbers of the wage types, seen at once in the file itself. */
export default async function ImportFilePage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  if (!setsFormat(s.user)) redirect('/admin/export');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const [py, pm] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const m = /^20\d\d-(0[1-9]|1[0-2])$/.test(searchParams.m ?? '') ? searchParams.m! : `${py}-${String(pm).padStart(2, '0')}`;
  const [year, month] = [Number(m.slice(0, 4)), Number(m.slice(5, 7))];
  const stored = storedFormat(s.org.settings);
  const codes = payrollCodes(s.org);
  const real: FileRow[] = wageRows(s.org, await payrollMonth(db, s, year, month)).filter((r) => r.key !== 'balanceEnd' || r.qty);
  const sample: FileRow[] = (
    [
      ['normal', 160],
      ['ot50', 6.5],
      ['vacation', 2],
    ] as const
  ).map(([key, qty]) => ({ key, pn: '17', name: 'Maria Muster', month: m, code: codes[key].code, label: codes[key].label, qty, unit: codes[key].unit === 'h' ? 'Stunden' : 'Tage' }));
  const firms = (await formatAccounts(db, s)).map((a) => ({ account: a.user.id, name: a.org.name, client: storedFormat(a.org.settings)?.client ?? '', set: !!storedFormat(a.org.settings) }));
  return (
    <div>
      <PageHeader
        title="Importdatei fürs Lohnprogramm"
        subtitle="Stell die Spalten so ein, wie dein Lohnprogramm sie erwartet. Die Datei liegt dann jeden Monat beim Export bereit."
        action={
          <Link className="btn-ghost btn-sm" href={`/admin/export?m=${m}`}>
            Zum Export
          </Link>
        }
      />
      <FormatEditor
        initial={stored ?? DEFAULT_FORMAT}
        isSet={!!stored}
        codes={Object.entries(codes).map(([key, c]) => ({ key, code: c.code, label: c.label }))}
        rows={real.length ? real.slice(0, 200) : sample}
        example={real.length ? `Zahlen aus ${fmtMonth(year, month)}` : 'Beispielzeilen, weil es für diesen Monat noch keine Zahlen gibt'}
        firms={firms}
        month={m}
        travelIncluded={orgRules(s.org).travelCountsAsWork}
      />
    </div>
  );
}
