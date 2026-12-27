import type { Metadata } from 'next';
import Link from 'next/link';
import { getDb } from '@/db/client';
import { storedFormat } from '@/domain/payroll-file';
import { toISODate } from '@/domain/time';
import { formatAccounts, setsFormat } from '@/lib/payroll-format';
import { adviserLink } from '@/lib/adviser';
import { isManagerOrAbove, requireSession } from '@/lib/auth';
import { de } from '@/i18n/core';
import { getT } from '@/i18n/server';
import { accountsOf, firmMonth, inTurns, MAX_FIRMS, seesPayroll, type Account } from '@/lib/firms';
import { fmtMonth, ROLE_LABELS } from '@/lib/format';
import { prevMonth } from '@/lib/period';
import type { UserRow } from '@/lib/org';
import { PageHeader } from '@/components/ui';
import { FirmList, type Firm } from './FirmList';
import { InviteClients } from './InviteClients';

export const dynamic = 'force-dynamic';
/** The office works in German, but somebody with two jobs changes the company here as well. */
const textsFor = async (u: UserRow) => (isManagerOrAbove(u) || u.role === 'payroll' ? de : getT(u));
export const generateMetadata = async (): Promise<Metadata> => ({ title: (await textsFor((await requireSession()).user))('Meine Firmen') });

export default async function FirmsPage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  const t = await textsFor(s.user);
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const [dy, dm] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const [, y, m] = /^(20[2-9]\d)-(0[1-9]|1[0-2])$/.exec(searchParams.m ?? '') ?? [];
  const [year, month] = y ? [Number(y), Number(m)] : [dy, dm];
  const accounts = await accountsOf(db, s);
  const stateOf = async (a: Account) => {
    const { approvals: _, items, ...month_ } = await firmMonth(db, a, year, month);
    return { ...month_, items: items.length };
  };
  const firms: Firm[] = await inTurns(accounts, async (a) => ({
    account: a.user.id,
    name: a.org.name,
    role: t(ROLE_LABELS[a.user.role]),
    current: a.user.id === s.user.id,
    isNew: a.isNew,
    canDecline: a.isNew && a.user.role === 'payroll' && a.user.id !== s.user.id,
    team: a.user.role === 'manager',
    month: seesPayroll(a) ? await stateOf(a) : null,
  }));
  const payroll = firms.some((f) => f.month);
  const invite = await adviserLink(db, s);
  const files = setsFormat(s.user) ? (await formatAccounts(db, s)).map((a) => !!storedFormat(a.org.settings)) : [];
  const lacking = files.filter((set) => !set).length;
  const text = !s.confirmedEmail && firms.length < 2 ? t('Melde dich einmal neu an, dann stehen hier alle Firmen, in denen du mit dieser E-Mail-Adresse angelegt bist.') : t('Alle Firmen, in denen du mit dieser E-Mail-Adresse angelegt bist');
  return (
    <div>
      <PageHeader title={t('Meine Firmen')} subtitle={payroll ? `Lohnverrechnung ${fmtMonth(year, month)}` : text} />
      <FirmList firms={firms} year={year} month={month} payroll={payroll} userId={s.user.id} max={MAX_FIRMS} />
      {files.length > 1 && (
        <p className="text-sm text-muted mt-4" data-testid="program-files">
          {lacking === files.length ? 'Dein Lohnprogramm erwartet bestimmte Spalten? Stell die Importdatei einmal ein, sie gilt dann für alle Firmen, die du auswählst.' : lacking ? `Die Importdatei fürs Lohnprogramm fehlt noch bei ${lacking === 1 ? '1 Firma' : `${lacking} Firmen`}.` : 'Alle Firmen haben eine Importdatei fürs Lohnprogramm.'}{' '}
          <Link className="underline" href="/admin/export/importdatei">
            {lacking === files.length ? 'Einstellen' : lacking ? 'Übernehmen' : 'Ändern'}
          </Link>
        </p>
      )}
      {invite && <InviteClients {...invite} />}
    </div>
  );
}
