import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { copyWeek } from '@/lib/copy-week';
import { changeSchema, changeShifts } from '@/lib/change-shifts';
import { checkWeek, deleteShift, partsOf, publishWeek, publishWeeks, shiftSchema, upsertShift } from '@/lib/roster';
import { deleteOpenShift, openShiftSchema, saveOpenShift } from '@/lib/open-shifts';
import { fillSchema, fillShift, unfillShifts, unfillSchema, whoCanFill } from '@/lib/fill-shifts';
import { underPlanned } from '@/lib/under-planned';
import { askForShift, assignShift, findReplacement, withdrawOffers } from '@/lib/replacement';
import { declineHandover } from '@/lib/handover';
import { decideSwap } from '@/lib/swaps';
import { settleSwaps } from '@/lib/swap-end';
import { isoDate } from '@/domain/fields';
import { weekStart } from '@/domain/time';
import { placeSchema } from '@/domain/places';
import { placeFor } from '@/lib/places';
import { inTx } from '@/lib/locks';
import { assertProject } from '@/lib/team';
import { lockQualifications, needsOf, needsSchema } from '@/lib/qualifications';
import { weekFromList, weekFromListSchema } from '@/lib/week-from-list';

export const dynamic = 'force-dynamic';

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('upsert'), shift: shiftSchema }),
  z.object({ action: z.literal('delete'), id: z.string().uuid() }),
  changeSchema.extend({ action: z.literal('change') }),
  z.object({ action: z.literal('open'), shift: openShiftSchema }),
  z.object({ action: z.literal('open_delete'), id: z.string().uuid() }),
  z.object({ action: z.literal('copy'), fromMonday: z.string(), toMonday: z.string(), userIds: z.array(z.string().uuid()).optional(), onHolidays: z.boolean().default(false), absentAsOpen: z.boolean().default(false), as: z.record(z.string().uuid(), z.string().uuid()).optional(), only: z.record(z.string().uuid(), z.array(isoDate).max(7)).optional(), oneOfMany: z.boolean().default(false) }),
  weekFromListSchema.extend({ action: z.literal('from_times') }),
  z.object({ action: z.literal('check'), monday: z.string() }),
  z.object({ action: z.literal('publish'), monday: z.string(), force: z.boolean().default(false), notify: z.boolean().default(true) }),
  z.object({ action: z.literal('publish_weeks'), mondays: z.array(isoDate).min(1).max(14) }),
  z.object({ action: z.literal('candidates'), id: z.string().uuid(), /** also of other teams */ others: z.boolean().default(false) }),
  z.object({ action: z.literal('assign'), seen: z.string().max(3000), id: z.string().uuid(), userId: z.string().uuid() }),
  z.object({ action: z.literal('fill_who'), monday: isoDate }),
  fillSchema.extend({ action: z.literal('fill') }),
  unfillSchema.extend({ action: z.literal('unfill') }),
  z.object({ action: z.literal('ask'), seen: z.string().max(3000), id: z.string().uuid(), userIds: z.array(z.string().uuid()).min(1).max(50) }),
  z.object({ action: z.literal('unask'), id: z.string().uuid() }),
  z.object({ action: z.literal('swap_decide'), id: z.string().uuid(), yes: z.boolean() }),
  z.object({ action: z.literal('handover_decline'), id: z.string().uuid(), seen: z.string().max(3000) }),
  z.object({ action: z.literal('template'), name: z.string().min(1).max(40), start: shiftSchema.shape.start, end: shiftSchema.shape.end, breakMinutes: z.number().int().min(0).max(600), second: shiftSchema.shape.second, location: placeSchema, projectId: shiftSchema.shape.projectId, needs: needsSchema.default([]), color: z.string().nullable().optional() }),
  z.object({ action: z.literal('template_delete'), id: z.string().uuid() }),
]);

export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, actionSchema);
  const db = await getDb();
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  switch (b.action) {
    case 'upsert':
      return json({ shift: await upsertShift(db, s, actor, b.shift) });
    case 'delete':
      return json(await deleteShift(db, s, actor, b.id));
    case 'change':
      return json(await changeShifts(db, s, actor, b));
    case 'open':
      return json(await saveOpenShift(db, s, actor, b.shift));
    case 'open_delete':
      await deleteOpenShift(db, s, actor, b.id);
      return json({ ok: true });
    case 'copy':
      return json(await copyWeek(db, s, actor, b.fromMonday, b.toMonday, b));
    case 'from_times':
      return json(await weekFromList(db, s, actor, b));
    case 'check':
      return json({ checks: await checkWeek(db, s, b.monday), under: await underPlanned(db, s, b.monday) });
    case 'publish': {
      const result = await publishWeek(db, s, actor, b.monday, { force: b.force, notify: b.notify });
      await settleSwaps(db, s.org);
      return json({ ...result, under: await underPlanned(db, s, b.monday) });
    }
    case 'publish_weeks': {
      const result = await publishWeeks(db, s, actor, b.mondays.map(weekStart));
      await settleSwaps(db, s.org);
      return json(result);
    }
    case 'candidates':
      return json(await findReplacement(db, s, b.id, b.others));
    case 'assign':
      return json(await assignShift(db, s, actor, b.id, b.userId, b.seen));
    case 'fill_who':
      return json({ people: await whoCanFill(db, s, b.monday) });
    case 'fill':
      return json(await fillShift(db, s, actor, b));
    case 'unfill':
      return json(await unfillShifts(db, s, actor, b));
    case 'ask':
      return json(await askForShift(db, s, actor, b.id, b.userIds, b.seen));
    case 'unask':
      return json(await withdrawOffers(db, s, actor, b.id));
    case 'swap_decide':
      return json(await decideSwap(db, s, actor, b.id, b.yes));
    case 'handover_decline':
      return json(await declineHandover(db, s, actor, b.id, b.seen));
    case 'template': {
      const [first, second] = partsOf(b);
      for (const p of [first, second]) await assertProject(db, s.org.id, p?.projectId);
      const template = await inTx(db, async (c) => {
        const needs = needsOf(b.needs, await lockQualifications(c, s.org.id, b.needs));
        return (await c.query(`insert into zt_shift_templates (org_id, name, start_time, end_time, break_minutes, location, color, needs, second_start, second_end, second_break_minutes, project_id, second_location, second_project_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`, [s.org.id, b.name, b.start, b.end, b.breakMinutes, placeFor(s.org, b.location), b.color ?? null, needs, second?.start ?? null, second?.end ?? null, second?.breakMinutes ?? 0, first.projectId, second ? placeFor(s.org, second.location) : null, second?.projectId ?? null])).rows[0];
      });
      return json({ template });
    }
    case 'template_delete':
      await db.query(`delete from zt_shift_templates where org_id = $1 and id = $2`, [s.org.id, b.id]);
      return json({ ok: true });
  }
});
