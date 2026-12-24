import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { evaluateOrgMonth } from '@/lib/export/common';
import { toISODate } from '@/domain/time';
import { prevMonth } from '@/lib/period';
import { onceOnly, payrollCorrections } from '@/lib/payroll-report';
import { LeavingFigures } from '@/components/LeavingCard';
import { leavingIn } from '@/lib/leaving';
import { visibleUsers } from '@/lib/repo';
import { fmtDate, fmtH, fmtMonth, fmtNumber, PERIOD_LABELS } from '@/lib/format';
import { Badge, Card, PageHeader } from '@/components/ui';
import { ExportPanel } from './ExportPanel';

export const dynamic = 'force-dynamic';

export default async function ExportPage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const [dy, dm] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const m = /^\d{4}-\d{2}$/.test(searchParams.m ?? '') ? searchParams.m! : `${dy}-${String(dm).padStart(2, '0')}`;
  const year = Number(m.slice(0, 4));
  const month = Number(m.slice(5, 7));
  const data = await evaluateOrgMonth(db, s, year, month);
  const leaving = await leavingIn(db, s.org, await visibleUsers(db, s.user, { includeInactive: true }), year, month, today);
  const corrected = await payrollCorrections(db, s);
  const differences = corrected.months.filter((c) => c.rows.length);
  const once = onceOnly(corrected.months, data);
  const approvals = new Map([...data.employees.flatMap((e) => (e.period?.status === 'approved' ? [[e.period.id, e.period.approved_at!] as const] : [])), ...corrected.months.map((c) => [c.id, c.approvedAt] as const)]);
  const approved = data.employees.filter((e) => e.period && (e.period.status === 'approved' || e.period.status === 'exported')).length;
  return (
    <div>
      <PageHeader title="Export Lohnverrechnung & Buchhaltung" subtitle={`${fmtMonth(year, month)} · ${approved} von ${data.employees.length} Monaten freigegeben`} />
      <ExportPanel year={year} month={month} payrollEmail={s.org.payroll_email} employees={data.employees.map((e) => ({ id: e.user.id, name: e.user.name, status: e.period?.status ?? 'open' }))} approvals={[...approvals].map(([id, approvedAt]) => ({ id, approvedAt }))} corrections={differences.map((c) => `${c.name}, ${fmtMonth(c.year, c.month)}`)} />
      {(differences.length > 0 || corrected.waiting.length > 0) && (
        <Card title="Korrekturen zu schon gemeldeten Monaten" className="mt-4">
          <p className="text-sm text-muted mb-2">Diese Monate hatte die Lohnverrechnung schon. Danach wurden sie geändert. Die Differenz steht im Excel und in der E-Mail, für den CSV-Import in der Datei „Korrekturen“.</p>
          {once && <p className="text-sm text-amber-800 mb-2">{once}</p>}
          <ul className="divide-y divide-line text-sm" data-testid="payroll-corrections">
            {differences.map((c) => (
              <li key={c.id} className="py-2">
                <div className="font-medium">
                  {c.name} · {fmtMonth(c.year, c.month)}
                </div>
                <ul className="tabular-nums">
                  {c.rows.map((r) => (
                    <li key={r.label} className="flex flex-wrap justify-between gap-x-3">
                      <span>
                        {r.code && <span className="text-muted">{r.code} </span>}
                        {r.label}
                      </span>
                      <span>
                        <span className="text-muted">
                          {fmtNumber(r.before)} → {fmtNumber(r.after)}
                        </span>{' '}
                        <span className="font-semibold">
                          {r.difference > 0 ? '+' : ''}
                          {fmtNumber(r.difference)} {r.unit === 'Stunden' ? 'h' : 'Tage'}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
            {corrected.waiting.map((c) => (
              <li key={`${c.userId}-${c.year}-${c.month}`} className="py-2">
                {c.name} · {fmtMonth(c.year, c.month)} <span className="text-muted">· wieder geöffnet, die Differenz steht nach der Freigabe fest</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {leaving.length > 0 && (
        <Card title={`Austritte im ${fmtMonth(year, month)}`} className="mt-4">
          <p className="text-sm text-muted mb-2">Für die letzte Abrechnung. Dieselben Werte stehen im Excel im Blatt „Austritte“ und in der E-Mail.</p>
          <ul className="divide-y divide-line">
            {leaving.map((l) => (
              <li key={l.userId} className="py-3">
                <div className="font-medium mb-2">
                  {l.name}, letzter Arbeitstag {fmtDate(l.endDate)}
                </div>
                <LeavingFigures l={l} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="Vorschau Summen" className="mt-4" padded={false}>
        <div className="overflow-x-auto p-2">
          <table className="table min-w-[640px]">
            <thead>
              <tr>
                <th>Mitarbeiter:in</th>
                <th className="text-right">Soll</th>
                <th className="text-right">Ist</th>
                <th className="text-right">Normal</th>
                <th className="text-right">Mehrarbeit</th>
                <th className="text-right">ÜSt 50</th>
                <th className="text-right">ÜSt 100</th>
                <th className="text-right">Url./KS/ZA</th>
                <th className="text-right">Saldo</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.employees.map((e) => {
                const x = e.summary;
                const st = e.period?.status ?? 'open';
                return (
                  <tr key={e.user.id}>
                    <td className="font-medium">{e.user.name}</td>
                    <td className="text-right tabular-nums">{fmtH(x.targetMinutes)}</td>
                    <td className="text-right tabular-nums">{fmtH(x.workedMinutes)}</td>
                    <td className="text-right tabular-nums">{fmtH(Math.max(0, x.workedMinutes - x.overtimeMinutes - x.mehrarbeitMinutes))}</td>
                    <td className="text-right tabular-nums">{fmtH(x.mehrarbeitMinutes)}</td>
                    <td className="text-right tabular-nums">{fmtH(x.overtime50Minutes)}</td>
                    <td className="text-right tabular-nums">{fmtH(x.overtime100Minutes)}</td>
                    <td className="text-right tabular-nums">
                      {x.absenceDays.vacation}/{x.absenceDays.sick}/{x.absenceDays.time_comp}
                    </td>
                    <td className={`text-right tabular-nums ${x.balanceEndMinutes < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{fmtH(x.balanceEndMinutes, true)}</td>
                    <td>
                      <Badge tone={st === 'approved' || st === 'exported' ? 'green' : st === 'submitted' ? 'blue' : 'gray'}>{PERIOD_LABELS[st]}</Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
