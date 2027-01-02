import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { mailReminders, remindOfVacation, remindSchema } from '@/lib/vacation-reminders';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const { userIds, written } = await parseBody(req, remindSchema);
  const db = await getDb();
  const { notices, ...result } = await remindOfVacation(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, userIds, written);
  mailReminders(db, s, notices).catch((e) => console.warn('[vacation-reminders] mails stopped', e instanceof Error ? e.message : e));
  return json(result, { status: 201 });
});
