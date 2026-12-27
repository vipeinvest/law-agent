import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { countersign } from '@/lib/countersign';
import { approvedSince } from '@/lib/firms';
import { remindPerson } from '@/lib/open-points';
import { markExported } from '@/lib/payroll-report';
import { approveClean, approvePeriod, reopenPeriod, reopenPreview, reopenWithNext, submitPeriod } from '@/lib/periods';
import { trialOf, trialOver } from '@/lib/trial';

export const dynamic = 'force-dynamic';

const schema = z.object({
  action: z.enum(['submit', 'approve', 'reopen']),
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  userId: z.string().uuid().optional(),
  note: z.string().max(1000).nullable().optional(),
  reason: z.string().max(500).optional(),
  terms: z.enum(['keep', 'today']).optional(),
  withNext: z.boolean().optional(),
  /** approve although days without times were named */
  gapsSeen: z.boolean().optional(),
});

/** Before reopening a month: which later months are closed already, and how its own figures would change. */
export const GET = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const q = z.object({ userId: z.string().uuid(), year: z.coerce.number().int(), month: z.coerce.number().int().min(1).max(12) }).safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'userId, year, month erforderlich.');
  return json(await reopenPreview(await getDb(), s, q.data.userId, q.data.year, q.data.month));
});

const month = { userId: z.string().uuid(), year: schema.shape.year, month: schema.shape.month };
const approvals = z.array(z.object({ id: z.string().uuid(), approvedAt: z.string().datetime() })).max(5000);
const items = z.array(z.string().uuid()).max(20_000).default([]);
const anySchema = z.union([
  z.object({ action: z.literal('export'), year: month.year, month: month.month, periods: approvals, items }),
  z.object({ action: z.literal('approve_clean'), which: z.enum(['submitted', 'open']).default('submitted'), items: z.array(z.object(month)).min(1).max(200) }),
  z.object({ action: z.literal('remind'), ...month }),
  z.object({ action: z.literal('countersign'), year: month.year, month: month.month, approvedAt: z.string().datetime() }),
  schema,
]);

export const POST = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  const b = await parseBody(req, anySchema);
  if (b.action !== 'export' && trialOf(s.org)?.over) throw trialOver(); // what is approved can still be handed over
  const db = await getDb();
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  switch (b.action) {
    case 'submit':
      return json({ period: await submitPeriod(db, s, actor, b.year, b.month, b.note ?? null, b.userId) });
    case 'approve':
      return json({ period: await approvePeriod(db, s, actor, b.userId ?? s.user.id, b.year, b.month, { askGaps: !b.gapsSeen }) });
    case 'approve_clean':
      return json({ results: await approveClean(db, s, actor, b.items, b.which) });
    case 'remind':
      await remindPerson(db, s, actor, b.userId, b.year, b.month);
      return json({ ok: true });
    case 'countersign':
      await countersign(db, s, actor, b.year, b.month, b.approvedAt);
      return json({ ok: true });
    case 'reopen':
      return json({ period: await (b.withNext ? reopenWithNext : reopenPeriod)(db, s, actor, b.userId ?? s.user.id, b.year, b.month, b.reason ?? '', b.terms) });
    case 'export': {
      const done = await markExported(db, s, actor, b, b.periods, b.items);
      const added = await approvedSince(db, s, b.year, b.month, b.periods);
      return json(added ? { ...done, added } : done);
    }
  }
});
