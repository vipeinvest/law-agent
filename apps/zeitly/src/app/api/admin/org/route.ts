import { z } from 'zod';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { ApiError, handler, json, parseBody, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { clockTime } from '@/domain/fields';
import { plainName } from '@/lib/signup';
import { leftOutToo } from '@/domain/payroll-file';
import { withCodes } from '@/lib/export/wages';
import { orgRules, type OrgRow } from '@/lib/org';
import { TEAM_ROSTER } from '@/lib/team-roster';
import { applyHandoverMode } from '@/lib/handover';
import { settleSwaps } from '@/lib/swap-end';
import { isPeakDay } from '@/domain/farm';
import { HANDOVER } from '@/lib/handover-mode';

export const dynamic = 'force-dynamic';

/** An end of 00:00 is midnight. */
const inOrder = (x: { start: string; end: string }) => (x.end === '00:00' ? x.start !== '00:00' : x.start < x.end);
const peakDay = z.string().refine(isPeakDay, 'Diesen Tag gibt es nicht.');
const rulesSchema = z
  .object({
    normalDailyMinutes: z.number().int().min(60).max(720),
    normalWeeklyMinutes: z.number().int().min(60).max(3600),
    maxDailyMinutes: z.number().int().min(480).max(720),
    maxWeeklyMinutes: z.number().int().min(2400).max(3600),
    breakAfterMinutes: z.number().int().min(60).max(360),
    minBreakMinutes: z.number().int().min(15).max(120),
    minDailyRestMinutes: z.number().int().min(480).max(720),
    overtimeThresholdDailyMinutes: z.number().int().min(60).max(720),
    overtimeThresholdWeeklyMinutes: z.number().int().min(60).max(3600),
    fullTimeWeeklyMinutes: z.number().int().min(60).max(3600),
    differenceSurcharge: z.enum(['low', 'high']).nullable(),
    roundingMinutes: z.union([z.literal(0), z.literal(1), z.literal(5), z.literal(10), z.literal(15)]),
    fixedBreakAgreement: z.boolean(),
    autoBreakDeduction: z.boolean(),
    travelCountsAsWork: z.boolean(),
    oncallByQuarter: z.boolean(),
    youthHospitality: z.boolean(),
    youthShifts: z.boolean(),
    splitRestFor: z.array(z.union([z.literal('all'), z.string().uuid()])).max(200),
    freeSaturday: z.boolean(),
    farm: z.object({ peaks: z.array(z.object({ from: peakDay, to: peakDay })).max(6) }).nullable(),
    weekendWork: z.boolean(),
    flexPeriodMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
    flexCreditMinutes: z.number().int().min(0).max(60_000).nullable(),
    flexDebtMinutes: z.number().int().min(0).max(60_000).nullable(),
    flexFrame: z.object({ start: clockTime, end: clockTime }).refine(inOrder, 'Der Rahmen endet vor dem Beginn.').nullable(),
    flexCore: z.object({ start: clockTime, end: clockTime, days: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((days) => [...new Set(days)].sort()) }).refine((x) => x.start < x.end, 'Die Kernzeit endet vor dem Beginn.').nullable(),
    averagingEndMonth: z.number().int().min(1).max(12).nullable(),
    extraHolidays: z.record(z.string().regex(/^\d{2}-\d{2}$/), z.number().min(0).max(1)),
    defaultWorkDays: z.array(z.number().int().min(1).max(7)),
    defaultDayHours: z.record(z.string().regex(/^[1-7]$/), z.number().int().min(1).max(720)).nullable(),
    defaultByRoster: z.boolean(),
    nightStart: clockTime,
    nightEnd: clockTime,
    overtimeNight: z.object({ start: clockTime, end: clockTime }).refine((x) => x.start !== x.end, 'Die Nacht braucht zwei verschiedene Uhrzeiten.').nullable(),
    doubleAtNight: z.boolean(),
    doubleOnRestDays: z.boolean(),
    firstYearVacation: z.enum(['full', 'months']),
  })
  .partial();

const themeSchema = z
  .object({
    primary: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    logoDataUrl: z.string().max(200_000).regex(/^data:image\/(png|jpeg|svg\+xml|webp);base64,/).nullable(),
    logoText: z.string().max(40).nullable(),
    appName: z.string().max(40).nullable(),
    radius: z.enum(['soft', 'round', 'square']),
  })
  .partial();

const schema = z.object({
  name: z.string().min(1).max(120).optional(),
  legalName: z.string().max(200).nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  uidNumber: z.string().max(30).nullable().optional(),
  contactEmail: z.string().email().nullable().optional(),
  payrollEmail: z.string().email().nullable().optional(),
  timeZone: z.string().min(1).max(60).optional(),
  rules: rulesSchema.optional(),
  theme: themeSchema.optional(),
  payrollCodes: z.record(z.string(), z.object({ code: z.string().max(20), label: z.string().max(80) })).optional(),
  /** first steps on the team page */
  startHidden: z.boolean().optional(),
  /** Days after the last day of work until the access ends by itself; null: by hand. */
  accessAfterLeaving: z.number().int().min(0).max(366).nullable().optional(),
  /** People with open days or months get a mail by itself. */
  autoRemind: z.boolean().optional(),
  /** People and their managers hear when nobody has clocked in for a shift that has begun. */
  tellLate: z.boolean().optional(),
  /** Everybody may enter a new project to book on. */
  staffProjects: z.boolean().optional(),
  /** Customers sign for the work on the phone. */
  workSlips: z.boolean().optional(),
  badWeather: z.boolean().optional(),
  /** What an hour on such a project costs the customer. */
  staffProjectRate: z.number().min(0).max(9999).nullable().optional(),
  /** Whoever has old vacation is asked to take it, by the app itself. */
  autoVacation: z.boolean().optional(),
  /** Whoever does payroll gets a mail when a month is approved for everybody. */
  payrollReady: z.boolean().optional(),
  /** Whose published shifts employees see. */
  teamRoster: z.enum(TEAM_ROSTER).optional(),
  /** Whether employees can say that they would like to give away a shift. */
  shiftHandover: z.enum(HANDOVER).optional(),
  /** What happens to overtime every month; null: it is reported and stays in the account as well. */
  overtimeAccount: z
    .object({ from: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/), overtime: z.enum(['pay', 'time']), extra: z.enum(['pay', 'time']), surcharge: z.enum(['time', 'pay']), percent50: z.number().min(0).max(200), percent100: z.number().min(0).max(200) })
    .nullable()
    .optional(),
  /** First month from which work on public holidays is paid; null: it stays in the account. */
  holidayPayFrom: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/).nullable().optional(),
  /** Wochenbudget Personalkosten in EUR (Dienstplan); null löscht das Budget. */
  laborBudgetWeekly: z.number().min(0).max(10_000_000).nullable().optional(),
});

export const PATCH = handler(async (req) => {
  const s = await apiSession('admin');
  if (!s) return unauthorized();
  const b = await parseBody(req, schema);
  const db = await getDb();
  const { rows: before } = await db.query<OrgRow>(`select * from zt_orgs where id = $1`, [s.org.id]);
  const org = before[0];
  if (!org) throw new ApiError(404, 'Organisation nicht gefunden.');
  // mails go out in the company's name, and anybody can register one
  if (org.trial_ends_at && [b.name, b.theme?.appName].some((n) => n && !plainName(1, 120).safeParse(n).success)) throw new ApiError(400, 'Der Name darf keine Webadresse enthalten.');
  if (b.timeZone !== undefined) {
    try {
      new Intl.DateTimeFormat('de-AT', { timeZone: b.timeZone });
    } catch {
      throw new ApiError(400, 'Ungültige Zeitzone.');
    }
  }
  if (b.rules?.nightStart || b.rules?.nightEnd) {
    const { nightStart, nightEnd } = orgRules({ ...org, settings: { ...org.settings, ...b.rules } });
    if (nightStart === nightEnd) throw new ApiError(400, 'Die Nacht braucht zwei verschiedene Uhrzeiten.');
  }
  if (b.rules?.flexFrame || b.rules?.flexCore) {
    const { flexFrame: frame, flexCore: core } = orgRules({ ...org, settings: { ...org.settings, ...b.rules } });
    if (frame && core && (core.start < frame.start || (frame.end !== '00:00' && core.end > frame.end))) throw new ApiError(400, 'Die Kernzeit muss im Gleitzeitrahmen liegen.');
  }
  // only what changes is written: other settings can be saved at the same moment
  // the form sends all hours: a limit nobody has set goes on following the week
  if (b.rules) {
    const sent: Record<string, unknown> = b.rules;
    const { overtimeThresholdDailyMinutes: _d, overtimeThresholdWeeklyMinutes: _w, fullTimeWeeklyMinutes: _f, ...rest } = b.rules;
    const following = orgRules({ ...org, settings: { ...org.settings, ...rest } });
    for (const k of ['overtimeThresholdDailyMinutes', 'overtimeThresholdWeeklyMinutes', 'fullTimeWeeklyMinutes'] as const) if (!org.settings[k] && sent[k] === following[k]) delete sent[k];
    // nobody has said no to these yet: choosing the trade may still switch them on
    for (const k of ['youthHospitality', 'freeSaturday'] as const) if (org.settings[k] === undefined && !sent[k]) delete sent[k];
  }
  const file = b.rules?.differenceSurcharge ? leftOutToo(org.settings) : {};
  const settings = { ...(b.rules || {}), ...file, ...(b.payrollCodes ? { payrollCodes: withCodes(org, b.payrollCodes) } : {}), ...(b.accessAfterLeaving !== undefined ? { accessAfterLeaving: b.accessAfterLeaving } : {}), ...(b.autoRemind !== undefined ? { autoRemind: b.autoRemind } : {}), ...(b.staffProjects !== undefined ? { staffProjects: b.staffProjects } : {}), ...(b.workSlips !== undefined ? { workSlips: b.workSlips } : {}), ...(b.badWeather !== undefined ? { badWeather: b.badWeather } : {}), ...(b.staffProjectRate !== undefined ? { staffProjectRate: b.staffProjectRate } : {}), ...(b.tellLate !== undefined ? { tellLate: b.tellLate } : {}), ...(b.autoVacation !== undefined ? { autoVacation: b.autoVacation } : {}), ...(b.payrollReady !== undefined ? { payrollReady: b.payrollReady } : {}), ...(b.holidayPayFrom !== undefined ? { holidayPayFrom: b.holidayPayFrom } : {}), ...(b.overtimeAccount !== undefined ? { overtimeAccount: b.overtimeAccount, overtimeChosen: true } : {}), ...(b.teamRoster !== undefined ? { teamRoster: b.teamRoster } : {}), ...(b.shiftHandover !== undefined ? { shiftHandover: b.shiftHandover } : {}), ...(b.startHidden !== undefined ? { startHidden: b.startHidden } : {}), ...(b.laborBudgetWeekly !== undefined ? { laborBudgetWeekly: b.laborBudgetWeekly } : {}) };
  const theme = b.theme ?? {};
  const { rows } = await db.query<OrgRow>(
    `update zt_orgs set name = coalesce($2, name), legal_name = case when $3::boolean then $4 else legal_name end, address = case when $5::boolean then $6 else address end, uid_number = case when $7::boolean then $8 else uid_number end,
       contact_email = case when $9::boolean then $10 else contact_email end, payroll_email = case when $11::boolean then $12 else payroll_email end, time_zone = coalesce($13, time_zone), settings = coalesce(settings, '{}'::jsonb) || $14::jsonb, theme = coalesce(theme, '{}'::jsonb) || $15::jsonb, updated_at = now() where id = $1 returning *`,
    [s.org.id, b.name ?? null, b.legalName !== undefined, b.legalName ?? null, b.address !== undefined, b.address ?? null, b.uidNumber !== undefined, b.uidNumber ?? null, b.contactEmail !== undefined, b.contactEmail ?? null, b.payrollEmail !== undefined, b.payrollEmail ?? null, b.timeZone ?? null, JSON.stringify(settings), JSON.stringify(theme)],
  );
  if (b.shiftHandover !== undefined) await applyHandoverMode(db, s.org.id, b.shiftHandover);
  if (b.shiftHandover !== undefined || b.teamRoster !== undefined) await settleSwaps(db, rows[0]);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'org.update', 'org', s.org.id, { ...org, theme: { ...org.theme, logoDataUrl: org.theme?.logoDataUrl ? '[logo]' : null } }, { ...b, ...file, theme: b.theme ? { ...b.theme, logoDataUrl: b.theme.logoDataUrl ? '[logo]' : b.theme.logoDataUrl } : undefined });
  return json({ org: rows[0] });
});
