import { z } from 'zod';
import { getDb, type Db } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { apiSession, clientIp, type Session } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { enterCompanyHoliday, holidayRemovalSchema, holidaySchema, previewCompanyHoliday, removeCompanyHoliday } from '@/lib/company-holiday';
import { mailNotice } from '@/lib/notices';

export const dynamic = 'force-dynamic';

const actorOf = (s: Session) => ({ id: s.user.id, email: s.user.email, ip: clientIp() });
/** Many mails take longer than a browser waits. */
const mails = (db: Db, s: Session, id: string) => void mailNotice(db, s, id).catch((e) => console.warn('[company-holiday] mails stopped', e instanceof Error ? e.message : e));

export const GET = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const q = z.object({ from: isoDate, to: isoDate }).safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return fail(400, 'Bitte Beginn und Ende angeben.');
  return json({ people: await previewCompanyHoliday(await getDb(), s, q.data) });
});

export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, holidaySchema);
  const db = await getDb();
  const done = await enterCompanyHoliday(db, s, actorOf(s), b);
  if (b.tell) mails(db, s, b.id);
  return json(done, { status: 201 });
});

export const DELETE = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, holidayRemovalSchema);
  const db = await getDb();
  const done = await removeCompanyHoliday(db, s, actorOf(s), b);
  if (b.notice && done.told) mails(db, s, b.notice);
  return json(done);
});
