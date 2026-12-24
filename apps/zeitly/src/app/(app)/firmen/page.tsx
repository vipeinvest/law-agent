import type { Metadata } from 'next';
import { getDb } from '@/db/client';
import { toISODate } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { accountsOf, firmMonth, inTurns, MAX_FIRMS, seesPayroll, type Account } from '@/lib/firms';
import { fmtMonth, ROLE_LABELS } from '@/lib/format';
import { prevMonth } from '@/lib/period';
import { PageHeader } from '@/components/ui';
import { FirmList, type Firm } from './FirmList';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Meine Firmen' };

export default async function FirmsPage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const [dy, dm] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const [, y, m] = /^(20[2-9]\d)-(0[1-9]|1[0-2])$/.exec(searchParams.m ?? '') ?? [];
  const [year, month] = y ? [Number(y), Number(m)] : [dy, dm];
  const accounts = await accountsOf(db, s);
  const stateOf = async (a: Account) => {
    const { approvals: _, ...month_ } = await firmMonth(db, a, year, month);
    return month_;
  };
  const firms: Firm[] = await inTurns(accounts, async (a) => ({
    account: a.user.id,
    name: a.org.name,
    role: ROLE_LABELS[a.user.role],
    current: a.user.id === s.user.id,
    isNew: a.isNew,
    team: a.user.role === 'manager',
    month: seesPayroll(a) ? await stateOf(a) : null,
  }));
  const payroll = firms.some((f) => f.month);
  const text = !s.confirmedEmail && firms.length < 2 ? 'Melde dich einmal neu an, dann stehen hier alle Firmen, in denen du mit dieser E-Mail-Adresse angelegt bist.' : 'Alle Firmen, in denen du mit dieser E-Mail-Adresse angelegt bist';
  return (
    <div>
      <PageHeader title="Meine Firmen" subtitle={payroll ? `Lohnverrechnung ${fmtMonth(year, month)}` : text} />
      <FirmList firms={firms} year={year} month={month} payroll={payroll} userId={s.user.id} max={MAX_FIRMS} />
    </div>
  );
}
