import 'server-only';
import type { DbClient } from '@/db/client';
import { allowancesOf } from '@/domain/allowances';
import { suggestionsOf } from './allowances';
import { isAdmin, type Session } from './auth';
import type { OrgMonth } from './export/common';
import { openExpenses } from './expenses';
import { openJourneys } from './journeys';
import { payItems, seesPayItems, type PayItem } from './pay-items';
import { openTrips } from './trips';

/** Something of a month that nobody has decided on, so that it is in no file for payroll. */
export interface OpenPay {
  /** "6 Zulagen" */
  text: string;
  /** Where on the page of the export it can be entered. */
  at: 'zulagen' | 'kilometergeld' | 'dienstreisen' | 'auslagen';
}

interface Found {
  suggestions: unknown[];
  trips: { people: unknown[] } | null;
  journeys: { people: unknown[] } | null;
  expenses: { people: unknown[] } | null;
}

export function openPayOf(x: Found): OpenPay[] {
  const of = (list: unknown[] | undefined, what: string, at: OpenPay['at']): OpenPay[] => (list?.length ? [{ text: `${what} von ${list.length} ${list.length === 1 ? 'Person' : 'Personen'}`, at }] : []);
  const n = x.suggestions.length;
  return [
    ...(n ? [{ text: n === 1 ? '1 Zulage aus den Zeiten' : `${n} Zulagen aus den Zeiten`, at: 'zulagen' as const }] : []),
    ...of(x.trips?.people, 'Kilometergeld', 'kilometergeld'),
    ...of(x.journeys?.people, 'Dienstreisen', 'dienstreisen'),
    ...of(x.expenses?.people, 'Auslagen', 'auslagen'),
  ];
}

/** The same for a page that shows none of it. */
export async function openPay(db: DbClient, s: Session, month: OrgMonth): Promise<OpenPay[]> {
  if (!seesPayItems(s.user)) return [];
  const { year, month: m } = month;
  const items: PayItem[] = month.items ?? (await payItems(db, s, year, m));
  return openPayOf({
    suggestions: isAdmin(s.user) && allowancesOf(s.org.settings).length ? await suggestionsOf(db, s.org, month, items) : [],
    trips: await openTrips(db, s, year, m),
    journeys: await openJourneys(db, s, year, m),
    expenses: await openExpenses(db, s, year, m),
  });
}
