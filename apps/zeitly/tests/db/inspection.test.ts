import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { nextHeadersMock, createBench, pdfText, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as route from '@/app/api/export/inspection/route';
import * as journal from '@/app/api/export/journal/route';
import { TYPE_LABELS } from '@/lib/format';
import { findingsOf, lastMonths, loadInspection, papersOf, specialWork } from '@/lib/inspection';

let b: Bench;
let owner: string, nina: string, payroll: string, lukas: string, manuela: string;
const START = { startDate: '2026-10-01', trackingStart: '2026-10-01' };

beforeAll(() => {
  vi.useFakeTimers({ now: new Date('2026-12-02T09:00:00Z'), toFake: ['Date'] });
});
afterAll(() => {
  vi.useRealTimers();
});
beforeEach(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Inge Chefin', { recordsTime: false });
  nina = await b.addUser('manager', 'Nina Leitung', START);
  payroll = await b.addUser('payroll', 'Lena Lohn');
  lukas = await b.addUser('employee', 'Lukas Eigen', START, nina);
  manuela = await b.addUser('employee', 'Manuela Fremd', { ...START, gleitzeit: true, startDate: '2026-11-01', trackingStart: '2026-11-01' });
  return () => b.close();
});

const get = async (who: string, query: string) => {
  await b.as(who);
  return b.call(route.GET, { url: `/api/export/inspection?${query}` });
};
const pdfOf = async (who: string, query: string) => {
  const r = await get(who, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const bytes = new Uint8Array(await r.res.arrayBuffer());
  return { text: await pdfText(bytes), pages: (await PDFDocument.load(bytes)).getPageCount(), res: r.res };
};
const load = async (from: string, to: string, ids: string[] = [], who = owner) => loadInspection(b.db, await b.session(who), { from, to }, ids);
const absence = (user: string, type: string, day: string) => b.db.query(`insert into zt_absences (org_id, user_id, date_from, date_to, type, status, note) values ($1,$2,$3,$3,$4,'approved','Rückenschmerzen')`, [b.orgId, user, day, type]);
const breaks = (id: string, start: string, end: string) => b.db.query(`update zt_time_entries set breaks = $2 where id = $1`, [id, JSON.stringify([{ start, end }])]);

describe('the PDF', () => {
  it('has a cover, one sheet per person and month, and the list of Sundays and holidays', async () => {
    await breaks(await b.entry(lukas, '2026-10-05', '08:00', '16:30', 30), '2026-10-05T10:00:00.000Z', '2026-10-05T10:30:00.000Z');
    await b.entry(lukas, '2026-10-26', '09:00', '11:00');
    const { text, pages, res } = await pdfOf(owner, 'from=2026-10&to=2026-11');
    // Nina and Lukas two months each, Manuela joined in November
    expect(pages).toBe(1 + 2 + 2 + 1 + 1);
    expect(res.headers.get('content-disposition')).toMatch(/Pruefmappe_.*_2026-10_bis_2026-11\.pdf/);
    for (const s of ['Oktober 2026 bis November 2026', '3 Personen: alle Mitarbeiter:innen mit Zeiterfassung', 'durch Inge Chefin', '12:00–12:30', 'Nationalfeiertag', 'Seite 7 von 7', 'Gleitzeit']) expect(text).toContain(s);
  });

  it('cites no law that does not hold for a farm', async () => {
    await b.entry(lukas, '2026-10-05', '04:00', '18:30', 0);
    await b.db.query(`update zt_orgs set settings = settings || '{"fixedBreakAgreement": true}'::jsonb`);
    const both = async () => {
      await b.as(owner);
      const one = await pdfText(new Uint8Array(await (await b.call(journal.GET, { url: `/api/export/journal?year=2026&month=10&userId=${lukas}` })).res.arrayBuffer()));
      return one + (await pdfOf(owner, 'from=2026-10&to=2026-11')).text;
    };
    const cited = async () => [...new Set((await both()).match(/\bA[ZR]G\b/g) ?? [])].sort();
    expect(await cited()).toEqual(['ARG', 'AZG']);
    await b.db.query(`update zt_orgs set settings = settings || '{"farm": {"peaks": []}}'::jsonb`);
    expect(await cited()).toEqual([]);
    expect(await both()).toContain('LAG 2021');
  });

  it('says how much of a day somebody was away', async () => {
    await b.entry(lukas, '2026-10-07', '08:00', '15:00');
    await absence(lukas, 'special_leave', '2026-10-07');
    await b.db.query(`update zt_absences set half_day = true, minutes = 60`);
    expect((await pdfOf(owner, `from=2026-10&to=2026-10&userId=${lukas}`)).text).toContain('1:00 h abwesend');
    await b.db.query(`update zt_absences set minutes = null`);
    expect((await pdfOf(owner, `from=2026-10&to=2026-10&userId=${lukas}`)).text).toContain('halber Tag abwesend');
    await absence(lukas, 'other', '2026-10-07');
    await b.db.query(`update zt_absences set half_day = true, minutes = 60 where type = 'other'`);
    expect((await pdfOf(owner, `from=2026-10&to=2026-10&userId=${lukas}`)).text).toContain('teilweise abwesend');
  });

  it('leaves out reasons of absences, notes, balances and addresses', async () => {
    await absence(lukas, 'sick', '2026-10-06');
    const id = await b.entry(lukas, '2026-10-07', '08:00', '19:00', 0);
    await b.db.query(`update zt_time_entries set note = 'Arzttermin danach' where id = $1`, [id]);
    await b.db.query(`insert into zt_periods (org_id, user_id, year, month, status, submitted_at, submitted_by, employee_note) values ($1,$2,2026,10,'submitted',now(),$2,'Bin im Krankenhaus')`, [b.orgId, lukas]);
    const { text } = await pdfOf(owner, `from=2026-10&to=2026-10&userId=${lukas}`);
    expect(text).toContain('abwesend');
    expect(text).toContain('Elektronisch bestätigt durch Lukas Eigen');
    const sheets = text.slice(text.indexOf('Personalnummer') === -1 ? text.lastIndexOf('Lukas Eigen, Oktober') : 0);
    for (const s of ['Rückenschmerzen', 'Arzttermin', 'Krankenhaus', 'Saldo', 'Ruhepause', 'Höchstgrenze', (await b.user(lukas)).email!]) expect(sheets).not.toContain(s);
    expect(sheets.replace('Krankenstand, Zeitausgleich', '')).not.toContain('Krankenstand');
  });

  it('adds up weeks over the turn of the month and marks weeks that are not complete', async () => {
    for (const d of ['2026-10-28', '2026-10-30']) await b.entry(lukas, d, '08:00', '12:00'); // week 44 ends on 1 November
    await b.entry(lukas, '2026-11-01', '08:00', '09:15');
    await b.entry(lukas, '2026-11-30', '08:00', '11:20');
    const both = (await pdfOf(owner, `from=2026-10&to=2026-11&userId=${lukas}`)).text;
    expect(both).toContain('9:15');
    expect(both).not.toContain('9:15*');
    expect(both).toContain('3:20*');
    const november = (await pdfOf(owner, `from=2026-11&to=2026-11&userId=${lukas}`)).text;
    expect(november).toContain('1:15*');
  });

  it('shows a booking without an end, a length of a break without times, and no days to come', async () => {
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, source) values ($1,$2,'2026-12-01','2026-12-01T07:00:00Z','timer')`, [b.orgId, lukas]);
    await b.entry(lukas, '2026-12-02', '08:00', '09:00', 10);
    const { text } = await pdfOf(owner, `from=2026-12&to=2026-12&userId=${lukas}`);
    for (const s of ['offen', '10 min', 'Mi 2.12.', 'ausgewählte Mitarbeiter:innen']) expect(text).toContain(s);
    expect(text).not.toContain('Do 3.12.');
  });

  it('keeps the approved month, whatever changes later', async () => {
    await b.entry(lukas, '2026-10-05', '08:00', '12:00');
    const { approvePeriod } = await import('@/lib/periods');
    await approvePeriod(b.db, await b.session(owner), { id: owner, email: null, ip: null }, lukas, 2026, 10);
    await b.db.query(`update zt_users set name = 'Lukas Neu', employment = jsonb_set(employment, '{weeklyMinutes}', '1200') where id = $1`, [lukas]);
    const { text } = await pdfOf(owner, `from=2026-10&to=2026-10&userId=${lukas}`);
    expect(text).toContain('Lukas Eigen, Oktober 2026');
    expect(text).toContain('40:00 h');
    expect(text).not.toContain('Lukas Neu');
  });
});

describe('months nobody approved', () => {
  it('are the same whether or not the balances before are worked out', async () => {
    const { evaluateUserMonth } = await import('@/lib/period');
    await b.entry(lukas, '2026-10-05', '08:00', '20:30', 0);
    await b.entry(lukas, '2026-11-05', '08:00', '16:30', 30);
    const s = await b.session(owner);
    const u = await b.user(lukas);
    const [full, quick] = [await evaluateUserMonth(b.db, s.org, u as never, 2026, 11), await evaluateUserMonth(b.db, s.org, u as never, 2026, 11, { balances: false })];
    expect(full.summary.balanceStartMinutes).not.toBe(0);
    expect(quick.summary).toEqual({ ...full.summary, balanceStartMinutes: 0, balanceEndMinutes: full.summary.balanceEndMinutes - full.summary.balanceStartMinutes });
  });
});

describe('nothing that happened is left out', () => {
  const raw = (user: string, date: string, start: string, end: string | null, more: Record<string, unknown> = {}) =>
    b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type, break_minutes, breaks, location) values ($1,$2,$3,$4,$5,$6,$7,$8,'field')`, [b.orgId, user, date, start, end, more.type ?? 'work', more.breakMinutes ?? 0, more.breaks ? JSON.stringify(more.breaks) : null]);

  it('a shift from the evening before the period is named on the sheet and among the holidays', async () => {
    await raw(lukas, '2026-10-31', '2026-10-31T21:00:00Z', '2026-11-01T05:00:00Z');
    const { text } = await pdfOf(owner, 'from=2026-11&to=2026-11');
    expect(text).toContain('Arbeit an Sonn- und Feiertagen (§ 25 ARG): 1 Buchung');
    expect(text).toContain('Nicht enthalten, weil vor dem Zeitraum begonnen: 31.10.2026, 22:00 bis 06:00.');
    expect(specialWork(await load('2026-11', '2026-11')).map((w) => [w.date, w.day, w.name])).toEqual([['2026-11-01', 'Allerheiligen, Sonntag', 'Lukas Eigen']]);
    // the team of somebody else stays out
    expect(specialWork(await load('2026-11', '2026-11', [manuela]))).toEqual([]);
    // not twice when October is part of it
    expect(specialWork(await load('2026-10', '2026-11'))).toHaveLength(1);
  });

  it('travel without driving that began before is called that', async () => {
    await raw(lukas, '2026-10-31', '2026-10-31T21:30:00Z', '2026-11-01T02:00:00Z', { type: 'ride' });
    const { text } = await pdfOf(owner, 'from=2026-11&to=2026-11');
    expect(text).toContain(TYPE_LABELS.ride);
    expect(text).not.toContain('(Rufbereitschaft)');
  });

  it('a running clock stands there without an end, and a forgotten one is pointed out', async () => {
    const clock = (user: string, start: string, more = '') => b.db.query(`insert into zt_timers (user_id, org_id, started_at, breaks, break_minutes, break_started_at) values ($1,$2,$3,$4,10,$5)`, [user, b.orgId, start, JSON.stringify([{ start: '2026-12-02T07:30:00.000Z', end: '2026-12-02T07:40:00.000Z' }]), more || null]);
    await clock(lukas, '2026-12-02T06:00:00Z', '2026-12-02T08:55:00Z');
    await clock(nina, '2026-11-30T07:00:00Z');
    const { text } = await pdfOf(owner, `from=2026-12&to=2026-12&userId=${lukas}`);
    const row = text.slice(text.indexOf('Mi 2.12.'));
    for (const s of ['07:00', 'offen', '08:30–08:40', '09:55–offen']) expect(row).toContain(s);
    expect(row.slice(0, row.indexOf('Arbeitszeit im Monat'))).not.toContain('0:00\n0:00');
    const i = await load('2026-11', '2026-12');
    const f = (id: string) => findingsOf(i.people.find((p) => p.user.id === id)!);
    expect(f(lukas).unfinished).toEqual([]);
    expect(f(nina).unfinished).toEqual(['2026-11-30']);
  });

  it('the last night of somebody who left is named even without a sheet', async () => {
    await b.db.query(`update zt_users set active = false, employment = employment || '{"endDate":"2026-11-30"}' where id = $1`, [lukas]);
    await raw(lukas, '2026-11-30', '2026-11-30T21:00:00Z', '2026-12-01T05:00:00Z');
    const line = 'Lukas Eigen: Nicht enthalten, weil vor dem Zeitraum begonnen: 30.11.2026, 22:00 bis 06:00.';
    for (const q of ['', `&userId=${lukas}`]) {
      const flat = (await pdfOf(owner, `from=2026-12&to=2026-12${q}`)).text.replace(/\s+/g, ' ');
      expect(flat).toContain(line);
      expect(flat).toContain(q ? '1 Person: ausgewählte' : '3 Personen: alle');
    }
    const { rows } = await b.db.query<{ after: { users: string[] } }>(`select after from zt_audit_log where action = 'export.inspection' order by id desc limit 1`);
    expect(rows[0].after.users).toEqual([lukas]);
  });

  it('it does not stand on the sheet of a later month', async () => {
    await b.db.query(`update zt_users set employment = employment || '{"recordsTime":false}' where id = $1`, [lukas]);
    await raw(lukas, '2026-10-31', '2026-10-31T21:00:00Z', '2026-11-01T05:00:00Z');
    await b.entry(lukas, '2026-12-01', '08:00', '12:00');
    const { text } = await pdfOf(owner, `from=2026-11&to=2026-12&userId=${lukas}`);
    expect(text.match(/Nicht enthalten, weil/g)).toHaveLength(1);
    expect(text.indexOf('Nicht enthalten, weil')).toBeLessThan(text.indexOf('Lukas Eigen, Dezember 2026'));
  });

  it('a clock that runs since the evening before is named, on a holiday too', async () => {
    vi.setSystemTime(new Date('2026-11-01T02:00:00Z'));
    try {
      await b.db.query(`insert into zt_timers (user_id, org_id, started_at) values ($1,$2,'2026-10-31T21:00:00Z')`, [lukas, b.orgId]);
      const { text } = await pdfOf(owner, `from=2026-11&to=2026-11&userId=${lukas}`);
      expect(text).toContain('Nicht enthalten, weil vor dem Zeitraum begonnen: 31.10.2026, 22:00, Ende offen.');
      expect(text).toContain('Arbeit an Sonn- und Feiertagen (§ 25 ARG): 1 Buchung');
      for (const from of ['2026-10', '2026-11']) expect(specialWork(await load(from, '2026-11')).map((w) => w.day)).toEqual(['Allerheiligen, Sonntag']);
    } finally {
      vi.setSystemTime(new Date('2026-12-02T09:00:00Z'));
    }
  });

  it('a running clock with breaks of which not all have times shows their length', async () => {
    await b.db.query(`insert into zt_timers (user_id, org_id, started_at, breaks, break_minutes) values ($1,$2,'2026-12-02T05:00:00Z',$3,45)`, [lukas, b.orgId, JSON.stringify([{ start: '2026-12-02T08:00:00.000Z', end: '2026-12-02T08:15:00.000Z' }])]);
    const { text } = await pdfOf(owner, `from=2026-12&to=2026-12&userId=${lukas}`);
    expect(text).toContain('45 min');
    expect(text).not.toContain('09:00–09:15');
  });

  it('a day with more bookings than fit on a page goes on', async () => {
    const minute = (m: number) => new Date(Date.UTC(2026, 9, 5, 4, m)).toISOString();
    for (let k = 0; k < 90; k++) await raw(lukas, '2026-10-05', minute(k * 10), minute(k * 10 + 5));
    const { text } = await pdfOf(owner, `from=2026-10&to=2026-10&userId=${lukas}`);
    for (let k = 0; k < 90; k++) expect(text).toContain(new Date(Date.UTC(2026, 9, 5, 6, k * 10)).toISOString().slice(11, 16));
    expect(text).toContain('7:30');
  });

  it('a sheet names the contract of its month', async () => {
    await b.db.query(`update zt_users set employment = employment || $2 where id = $1`, [lukas, JSON.stringify({ gleitzeit: true, weeklyMinutes: 1200, earlier: [{ until: '2026-10-31', weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], gleitzeit: false, allIn: false, vacationDaysPerYear: 25 }] })]);
    const { text } = await pdfOf(owner, `from=2026-10&to=2026-10&userId=${lukas}`);
    expect(text).toContain('40:00 h je Woche, feste Arbeitszeit');
    expect(text).not.toContain('Gleitzeit');
    expect(papersOf(await b.session(owner), await load('2026-10', '2026-10', [lukas]))).toEqual([]);
    expect((await pdfOf(owner, `from=2026-10&to=2026-11&userId=${lukas}`)).text).toMatch(/feste Arbeitszeit,\s+Gleitzeit/);
  });

  it('who left without a last day has no empty sheets', async () => {
    await b.entry(lukas, '2026-10-05', '08:00', '12:00');
    await b.db.query(`update zt_users set active = false where id = $1`, [lukas]);
    const i = await load('2026-10', '2026-12', [lukas]);
    expect(i.people[0].months.map((m) => m.summary.month)).toEqual([10]);
  });

  it('somebody who does payroll now is there with the times from before', async () => {
    await b.entry(lukas, '2026-10-05', '08:00', '12:00');
    await b.db.query(`update zt_users set role = 'payroll' where id = $1`, [lukas]);
    expect((await load('2026-10', '2026-10')).people.map((p) => p.user.name)).toContain('Lukas Eigen');
    expect((await load('2026-11', '2026-11')).people.map((p) => p.user.name)).not.toContain('Lukas Eigen');
  });

  it('long texts go on in the next line', async () => {
    const x = await b.addUser('employee', 'Alexandra Katharina Brandstätter-Hofbauer von der Wiese', { ...START, recordMode: 'full', endDate: '2026-10-30', azgExempt: true });
    await b.db.query(`update zt_users set personnel_no = 'P-2026-000123-B' where id = $1`, [x]);
    await b.db.query(`update zt_orgs set settings = settings || '{"travelCountsAsWork": false}' where id = $1`, [b.orgId]);
    const at = (h: string) => `2026-10-26T${h}:00.000Z`;
    await raw(x, '2026-10-26', at('06:00'), at('15:00'), { breakMinutes: 45, breaks: [{ start: at('08:00'), end: at('08:15') }, { start: at('11:00'), end: at('11:30') }] });
    await raw(x, '2026-10-25', '2026-10-25T21:00:00Z', '2026-10-26T04:00:00Z', { type: 'travel' });
    await raw(x, '2026-10-26', at('20:00'), at('21:00'), { type: 'oncall' });
    const { text } = await pdfOf(owner, `from=2026-10&to=2026-10&userId=${x}`);
    // only the line at the top of each page may be cut, its text stands in full below
    expect(text.split('\n').filter((l) => l.includes('…') && !l.startsWith('Alexandra'))).toEqual([]);
    const flat = text.replace(/\s+/g, ' ');
    for (const s of ['Eintritt 1.10.2026', 'Austritt 30.10.2026', 'Reisezeit (keine Arbeitszeit)', 'Rufbereitschaft']) expect(flat).toContain(s);
    expect(flat).toMatch(/09:00–09:15,? ?12:00–12:30/);
  });
});

describe('who may create it', () => {
  it('managers for their team, payroll and admins for everybody, employees not at all', async () => {
    expect((await get(lukas, 'from=2026-11&to=2026-11')).status).toBe(403);
    const team = (await pdfOf(nina, 'from=2026-11&to=2026-11')).text;
    expect(team).toContain('Lukas Eigen');
    expect(team).toContain('das Team der erstellenden Person');
    expect(team).not.toContain('Manuela Fremd');
    expect((await get(nina, `from=2026-11&to=2026-11&userId=${manuela}`)).status).toBe(404);
    expect((await pdfOf(payroll, 'from=2026-11&to=2026-11')).text).toContain('Manuela Fremd');
  });
  it('is on record with period and people', async () => {
    await pdfOf(owner, `from=2026-10&to=2026-11&userId=${lukas}`);
    const { rows } = await b.db.query(`select after from zt_audit_log where action = 'export.inspection'`);
    expect(rows).toEqual([{ after: { from: '2026-10', to: '2026-11', users: [lukas] } }]);
  });
  it.each([
    ['from=2026-11&to=2026-10', 400, /nach dem letzten/],
    ['from=2026-10&to=2027-01', 400, /Zukunft/],
    ['from=2025-10&to=2026-11', 400, /höchstens 12 Monate/],
    ['from=2026-13&to=2026-11', 400, /ersten und den letzten Monat/],
    ['from=2026-01&to=2026-02', 404, /keine Aufzeichnungen/],
  ])('refuses %s', async (query, status, message) => {
    const r = await get(owner, query);
    expect([r.status, r.body.error]).toEqual([status, expect.stringMatching(message)]);
  });
});

describe('what to look at before', () => {
  const findings = async (from: string, to: string) => findingsOf((await load(from, to, [lukas])).people[0]);
  it('names open months, gaps, bookings without an end, breaks without times and limits', async () => {
    await b.entry(lukas, '2026-10-01', '08:00', '20:30', 0);
    await b.entry(lukas, '2026-10-02', '08:00', '16:30', 30);
    await breaks(await b.entry(lukas, '2026-10-05', '08:00', '16:30', 30), '2026-10-05T10:00:00.000Z', '2026-10-05T10:30:00.000Z');
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, source) values ($1,$2,'2026-10-06','2026-10-06T06:00:00Z','timer')`, [b.orgId, lukas]);
    await absence(lukas, 'vacation', '2026-10-07');
    const f = await findings('2026-10', '2026-12');
    expect(f.open).toEqual(['2026-10', '2026-11']); // December still runs
    expect(f.unfinished).toEqual(['2026-10-06']);
    expect(f.breaks).toEqual(['2026-10-02']);
    expect(f.missing.slice(0, 2)).toEqual(['2026-10-08', '2026-10-09']);
    expect(f.missing.at(-1)).toBe('2026-12-01');
    expect(f.limits.map((v) => v.date)).toEqual(['2026-10-01', '2026-10-01']); // longer than 12 hours, and no break
  });
  it('asks for no times of breaks that an agreement sets', async () => {
    await b.db.query(`update zt_orgs set settings = settings || '{"fixedBreakAgreement": true}' where id = $1`, [b.orgId]);
    await b.entry(lukas, '2026-10-02', '08:00', '16:30', 30);
    expect((await findings('2026-10', '2026-10')).breaks).toEqual([]);
    expect(papersOf(await b.session(owner), await load('2026-10', '2026-11'))).toEqual(['Gleitzeitvereinbarung (§ 4b AZG): Manuela Fremd', 'Vereinbarung über die Lage der Pausen (§ 26 Abs 5 AZG)']);
  });
  it('finds work on Sundays and holidays, also when it began the evening before', async () => {
    await b.entry(lukas, '2026-10-25', '22:00', '23:00'); // Sunday
    const over = async (day: string, next: string, end: string) => b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at) values ($1,$2,$3,$4,$5)`, [b.orgId, lukas, day, `${day}T21:00:00Z`, `${next}T${end}:00Z`]);
    await over('2026-11-07', '2026-11-08', '01:00'); // Saturday into Sunday
    await over('2026-11-14', '2026-11-14', '23:00'); // until midnight
    await b.entry(lukas, '2026-11-01', '08:00', '09:00'); // a holiday on a Sunday
    await b.db.query(`insert into zt_time_entries (org_id, user_id, date, start_at, end_at, type) values ($1,$2,'2026-11-22','2026-11-22T08:00:00Z','2026-11-22T10:00:00Z','oncall')`, [b.orgId, lukas]);
    expect(papersOf(await b.session(owner), await load('2026-12', '2026-12'))).not.toContain('Aufzeichnungen über Ersatzruhe nach Arbeit am Wochenende (§ 25 ARG)');
    const i = await load('2026-10', '2026-11');
    expect(specialWork(i).map((w) => [w.date, w.day])).toEqual([['2026-10-25', 'Sonntag'], ['2026-11-01', 'Allerheiligen, Sonntag'], ['2026-11-08', 'Sonntag']]);
    expect(papersOf(await b.session(owner), i)).toContain('Aufzeichnungen über Ersatzruhe nach Arbeit am Wochenende (§ 25 ARG)');
  });
  it('the last months end with the running one', () => {
    expect(lastMonths(3, 'Europe/Vienna')).toEqual({ from: '2026-10', to: '2026-12' });
    expect(lastMonths(12, 'Europe/Vienna')).toEqual({ from: '2026-01', to: '2026-12' });
  });
});
