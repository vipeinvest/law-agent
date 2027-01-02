import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as shiftsApi from '@/app/api/admin/shifts/route';
import * as importApi from '@/app/api/admin/users/import/route';
import type { StaffRow } from '@/lib/staff-import';

/** The times of a staff list become the first week of the roster. */
let b: Bench;
let boss: string;
const post = async (body: object, api: { POST: typeof shiftsApi.POST } = shiftsApi) => {
  await b.as(boss);
  return b.call(api.POST, { body });
};
const shift = (days: number[], start: string, end: string, breakMinutes = 0) => ({ days, start, end, breakMinutes });
const enter = (people: Array<{ userId: string; times: object[] }>, date = '2027-02-01') => post({ action: 'from_times', date, people });
let last: StaffRow[] = [];
/** Who is meant by the lines of a plan with a column for each day. */
const found = async (lines: string) => {
  const t = (await post({ text: `Name;Mo;Di;Mi;Do;Fr\n${lines}` }, importApi)).body;
  last = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows;
  return last.map((r) => [r.name, r.state, r.userId, r.notPlanned]);
};
const plan = async () =>
  (await b.db.query<{ name: string; date: string; start_time: string; end_time: string; break_minutes: number; status: string }>(`select u.name, x.date, x.start_time, x.end_time, x.break_minutes, x.status from zt_shifts x join zt_users u on u.id = x.user_id where x.deleted_at is null order by x.date, x.start_time, u.name`)).rows.map((x) =>
    [x.name, x.date.slice(8), x.start_time, x.end_time, x.break_minutes, x.status].join(' '),
  );

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2027-01-25T05:00:00Z');
  b = await createBench();
  boss = await b.addUser('owner', 'Robert Adler');
  await b.db.query(`update zt_sessions set expires_at = '2099-01-01'`);
});
afterAll(async () => {
  vi.useRealTimers();
  await b.close();
});
beforeEach(async () => {
  for (const t of ['zt_shifts', 'zt_absences', 'zt_mail_log']) await b.db.query(`delete from ${t}`);
});

it('reads the shifts of each person out of the list, with the break', async () => {
  const text = [
    'Name;Std;Dienstzeit',
    'Ivana Novak;30;Mo-Fr 7-13',
    'Eva Klein;38,5;Mo-Fr 8-16:12',
    'Tom Groß;20;Mo/Mi 7:30-12:30, Di 13-23',
    'Nora Nacht;16;Fr+Sa 22-6',
    'Uli Drei;38,5;Mo-Fr',
    'Lea Lehr;32;Mo-Do 8-16:30, Berufsschule Fr',
    'Ada Spät;30;Mo-Fr 18-24',
  ].join('\n');
  const { table, columns } = (await post({ text }, importApi)).body;
  const rows = (await post({ table, columns }, importApi)).body.rows as StaffRow[];
  expect(Object.fromEntries(rows.map((r) => [r.name, r.times]))).toEqual({
    'Ivana Novak': [shift([1, 2, 3, 4, 5], '07:00', '13:00')],
    'Eva Klein': [shift([1, 2, 3, 4, 5], '08:00', '16:12', 30)],
    'Tom Groß': [shift([1, 3], '07:30', '12:30'), shift([2], '13:00', '23:00')],
    'Nora Nacht': [shift([5, 6], '22:00', '06:00')],
    'Uli Drei': undefined,
    'Lea Lehr': [shift([1, 2, 3, 4], '08:00', '16:30', 30)],
    'Ada Spät': [shift([1, 2, 3, 4, 5], '18:00', '00:00')],
  });
});

it('enters them as a draft for one week, without holidays, days off and days that are planned already', async () => {
  const ivana = await b.addUser('employee', 'Ivana Novak');
  const eva = await b.addUser('employee', 'Eva Klein', { startDate: '2027-03-24' });
  const times = [shift([1, 2, 3, 4, 5], '07:00', '13:00')];
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, half_day, status) values ($1,$2,'vacation','2027-02-02','2027-02-02',false,'approved')`, [b.orgId, ivana]);
  await post({ action: 'upsert', shift: { userId: ivana, date: '2027-02-03', start: '09:00', end: '12:00', breakMinutes: 0 } });
  // any day of the week will do
  const first = await enter([{ userId: ivana, times }], '2027-02-04');
  expect([first.status, first.body]).toEqual([200, { monday: '2027-02-01', added: 3, left: 2, why: ['abwesend', 'schon geplant'] }]);
  expect(await plan()).toEqual(['Ivana Novak 01 07:00 13:00 0 draft', 'Ivana Novak 03 09:00 12:00 0 draft', 'Ivana Novak 04 07:00 13:00 0 draft', 'Ivana Novak 05 07:00 13:00 0 draft']);
  // a second click adds nothing
  expect((await enter([{ userId: ivana, times }])).body).toMatchObject({ added: 0, left: 5 });
  // Easter Monday is free, and Eva starts on Wednesday the week before
  await b.db.query(`delete from zt_shifts`);
  expect((await enter([{ userId: eva, times }], '2027-03-22')).body).toMatchObject({ added: 3, left: 2 });
  expect((await enter([{ userId: eva, times }], '2027-03-29')).body).toMatchObject({ added: 4, left: 1 });
  expect((await b.db.query(`select 1 from zt_mail_log`)).rows).toHaveLength(0);
  expect((await b.db.query<{ n: number }>(`select count(*)::int as n from zt_audit_log where action = 'shift.from_list'`)).rows[0].n).toBe(4);
});

it('what the plan says about the work stands at the shift', async () => {
  const mina = await b.addUser('employee', 'Mina Most');
  await enter([{ userId: mina, times: [{ ...shift([1], '07:00', '13:00'), note: 'Traktor' }, shift([3], '07:00', '13:00')] }], '2027-02-04');
  expect((await b.db.query<{ note: string | null }>(`select note from zt_shifts order by date`)).rows.map((r) => r.note)).toEqual(['Traktor', null]);
});

it('both parts of a day, and only people this manager plans for', async () => {
  const lead = await b.addUser('manager', 'Lena Leitner');
  const own = await b.addUser('employee', 'Olga Eigen', {}, lead);
  const other = await b.addUser('employee', 'Franz Fremd');
  const parts = [shift([1], '05:00', '08:00'), shift([1], '17:00', '20:00')];
  await b.as(lead);
  expect((await b.call(shiftsApi.POST, { body: { action: 'from_times', date: '2027-02-01', people: [{ userId: own, times: parts }, { userId: other, times: parts }] } })).status).toBe(403);
  expect(await plan()).toEqual([]);
  await b.as(lead);
  expect((await b.call(shiftsApi.POST, { body: { action: 'from_times', date: '2027-02-01', people: [{ userId: own, times: parts }] } })).body).toMatchObject({ added: 2, left: 0 });
  await b.as(own);
  expect((await b.call(shiftsApi.POST, { body: { action: 'from_times', date: '2027-02-01', people: [{ userId: own, times: parts }] } })).status).toBe(401);
});

it('at the usual place of the company, not in an office', async () => {
  const ivana = await b.addUser('employee', 'Ilse Ort');
  const at = async () => (await b.db.query<{ location: string }>(`select location from zt_shifts where deleted_at is null`)).rows.map((x) => x.location);
  await b.db.query(`update zt_orgs set settings = settings || '{"places":{"list":["site:Betrieb","remote","field"],"standard":"site:Betrieb","former":[]}}' where id = $1`, [b.orgId]);
  await enter([{ userId: ivana, times: [shift([1], '07:00', '13:00')] }]);
  expect(await at()).toEqual(['site:Betrieb']);
  await b.db.query(`update zt_orgs set settings = settings - 'places' where id = $1`, [b.orgId]);
});

it('no shift at school, during a leave, or with times the page calls wrong', async () => {
  const text = 'Name;Std;Dienstzeit;Notiz\nSina Schuster;40;Mo-Fr 8-16:30 (Mi Berufsschule);\nKarin Kern;20;Mo-Fr 8-12;dzt. Karenz bis 15.8.2027\nVera Vogt;20;Mo-Fr 8-12;Karenz ab 1.9.2027\nSusi Shop;20;Mo-Fr 8-18;';
  const { table, columns } = (await post({ text }, importApi)).body;
  const rows = (await post({ table, columns }, importApi)).body.rows as StaffRow[];
  expect(rows.map((r) => [r.name, r.times?.map((t) => t.days.join('')).join(' ')])).toEqual([['Sina Schuster', '1245'], ['Karin Kern', undefined], ['Vera Vogt', '12345'], ['Susi Shop', undefined]]);
  expect(rows[3].datesLeftOut?.join()).toContain('ergeben nicht 20:00 h');
});

it('says why a day was left out, and refuses what is no shift', async () => {
  const lutz = await b.addUser('employee', 'Lang Lutz', { endDate: '2027-02-05' });
  const r = await enter([{ userId: lutz, times: [shift([3, 6], '07:00', '20:00', 30), shift([1], '08:00', '12:00')] }]);
  expect(r.body).toEqual({ monday: '2027-02-01', added: 1, left: 2, why: ['nicht beschäftigt (Lang Lutz)', 'über 12 Stunden (Lang Lutz)'] });
  await b.db.query(`insert into zt_absences (org_id, user_id, type, date_from, date_to, half_day, status) values ($1,$2,'vacation','2027-02-02','2027-02-02',false,'approved')`, [b.orgId, lutz]);
  expect((await enter([{ userId: lutz, times: [shift([1, 2], '08:00', '12:00')] }])).body).toMatchObject({ added: 0, left: 2, why: ['abwesend', 'schon geplant'] });
  for (const times of [[shift([1], '07:00', '07:00')], [shift([1], '07:00', '08:00', 90)], [shift([1], '07:00', '13:00'), shift([1], '08:00', '12:00')]]) expect((await enter([{ userId: lutz, times }], '2027-01-25')).status).toBe(400);
  const twice = { userId: lutz, times: [shift([1], '07:00', '13:00')] };
  expect((await enter([twice, twice], '2027-01-25')).status).toBe(400);
});

it('leaves out whoever is there but not in the roster, such as the founder', async () => {
  const chief = await b.addUser('admin', 'Christine Chefin', { recordsTime: false });
  const wanda = await b.addUser('employee', 'Wanda Woche');
  expect(await found('Christine Chefin;7-13;7-13;;;\nWanda Woche;7-13;7-13;;;')).toEqual([['Christine Chefin', 'exists', undefined, true], ['Wanda Woche', 'exists', wanda, undefined]]);
  await b.db.query(`update zt_users set active = false where id = any($1)`, [[chief, wanda]]);
});

it('finds people of a plan the way a plan calls them: by first name, by surname, with an initial', async () => {
  const [anna, huber, berg] = [await b.addUser('employee', 'Annika Forster'), await b.addUser('employee', 'Mag. Annika Hubertus'), await b.addUser('employee', 'Bertram Berghof')];
  expect(await found('Bertram;7-13;7-13;;;\nAnnika F.;7-13;;;;\nHubertus;7-13;;;;\nNiemand Neu;7-13;;;;')).toEqual([['Bertram', 'exists', berg, undefined], ['Annika F.', 'exists', anna, undefined], ['Hubertus', 'exists', huber, undefined], ['Niemand Neu', 'new', undefined, undefined]]);
  expect(await found('Annika;7-13;7-13;;;')).toEqual([['Annika', 'error', undefined, undefined]]);
  expect(last[0].error).toContain('Annika Forster oder Mag. Annika Hubertus');
  // the same person in two lines is entered once
  expect((await found('Bertram;7-13;;;;\nBerghof;;7-13;;;')).map((r) => r[1])).toEqual(['exists', 'error']);
});

it('an initial is the other name, and the full name goes before the short one', async () => {
  const [huber, thomas] = [await b.addUser('employee', 'Maria Martin'), await b.addUser('employee', 'Peter Thomas')];
  expect(await found('Maria A.;7-13;;;;\nMaria M.;7-13;;;;')).toEqual([['Maria A.', 'new', undefined, undefined], ['Maria M.', 'exists', huber, undefined]]);
  expect(last[1].account).toBe('Maria Martin');
  // a first name is no surname
  expect(await found('Thomas;7-13;;;;')).toEqual([['Thomas', 'new', undefined, undefined]]);
  expect(await found('Peter;7-13;;;;')).toEqual([['Peter', 'exists', thomas, undefined]]);
  // the line with the full name is the one for her
  expect((await found('Maria;7-13;;;;\nMaria Martin;;7-13;;;')).map((r) => r.slice(0, 3))).toEqual([['Maria', 'error', undefined], ['Maria Martin', 'exists', huber]]);
});

it('both parts of a day next to a day off, and what has no time is named', async () => {
  const doris = await b.addUser('employee', 'Doris Doppel');
  await b.addUser('employee', 'Otto Offen');
  await found('Doris;8-12, 13-17;8-12, 13-17;Urlaub;8-12, 13-17;8-12\nOtto;ab 8;ab 8;;;');
  expect(last[0].times).toEqual([shift([1, 2, 4, 5], '08:00', '12:00'), shift([1, 2, 4], '13:00', '17:00')]);
  expect(last.map((r) => r.timesOpen)).toEqual(['Mi Urlaub', 'Mo-Di ab 8']);
  expect((await enter([{ userId: doris, times: last[0].times! }])).body).toMatchObject({ added: 7, left: 0 });
});

it('somebody twice in the plan is said in the list, also by number', async () => {
  await b.addUser('employee', 'Nora Nummer');
  await b.db.query(`update zt_users set personnel_no = '77' where name = 'Nora Nummer'`);
  const t = (await post({ text: 'Nr;Name;Mo;Di;Mi\n77;Nora Nummer;8-12;8-12;\n77;Nora Nummer;;;8-12' }, importApi)).body;
  const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
  expect(rows.map((r) => r.state)).toEqual(['exists', 'error']);
  expect(rows[1].error).toContain('steht schon weiter oben');
});

it('the largest plan is checked quickly', async () => {
  const times = Array.from({ length: 21 }, (_, i) => shift([1, 2, 3, 4, 5, 6, 7], `${String(i).padStart(2, '0')}:00`, `${String(i).padStart(2, '0')}:30`));
  const people = [];
  for (let i = 0; i < 40; i++) people.push({ userId: await b.addUser('employee', `Viel ${i}`), times });
  const from = performance.now();
  expect((await enter(people)).status).toBe(200);
  expect(performance.now() - from).toBeLessThan(6000);
}, 30_000);

it('a plan with letters asks once what they mean, and knows it the next week', async () => {
  await b.addUser('employee', 'Ida Kürzel');
  await b.addUser('employee', 'Pia Kürzel');
  const text = 'Dienstplan KW 5;;;;;\nName;Mo;Di;Mi;Do;Fr\nIda Kürzel;F;F;S;S;U\nPia Kürzel;S;S;N;;F';
  const ask = (await post({ text }, importApi)).body;
  expect(ask).toEqual({ ask: [{ code: 'F', times: '', count: 3 }, { code: 'S', times: '', count: 4 }, { code: 'N', times: '', count: 1 }] });
  const wrong = (await post({ text, codes: { F: 'früh', S: '14-22', N: '' } }, importApi)).body;
  expect(wrong.ask[0]).toMatchObject({ code: 'F', times: 'früh', unread: true });
  const t = (await post({ text, codes: { F: '6-14', S: '14-22', N: '22-6' } }, importApi)).body;
  expect([t.week, t.codes.map((c: { code: string; times: string }) => `${c.code} ${c.times}`)]).toEqual(['2027-02-01', ['F 06:00-14:00', 'S 14:00-22:00', 'N 22:00-06:00']]);
  const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
  expect(rows.map((r) => [r.name, r.times?.map((x) => `${x.days} ${x.start}-${x.end}`)])).toEqual([['Ida Kürzel', ['1,2 06:00-14:00', '3,4 14:00-22:00']], ['Pia Kürzel', ['1,2 14:00-22:00', '3 22:00-06:00', '5 06:00-14:00']]]);
  // next week
  const next = (await post({ text: text.replace('KW 5', 'KW 6') }, importApi)).body;
  expect([next.ask, next.week, next.codes.length]).toEqual([undefined, '2027-02-08', 3]);
  expect((await b.org()).settings).toMatchObject({ planCodes: { F: '06:00-14:00', S: '14:00-22:00', N: '22:00-06:00' } });
  await b.db.query(`update zt_orgs set settings = settings - 'planCodes' where id = $1`, [b.orgId]);
});
it('a file with letters is asked about the same way', async () => {
  await b.as(boss);
  const send = async (codes?: object) => {
    const form = new FormData();
    form.append('file', new File(['Name;Mo;Di;Mi\nIda Kürzel;F;F;S'], 'plan.csv'));
    if (codes) form.append('codes', JSON.stringify(codes));
    return (await importApi.POST(new Request('http://localhost/api/admin/users/import', { method: 'POST', body: form }), { params: {} })).json();
  };
  expect((await send()).ask).toHaveLength(2);
  expect((await send({ F: '6-14', S: '14-22' })).table.rows).toHaveLength(1);
  await b.db.query(`update zt_orgs set settings = settings - 'planCodes' where id = $1`, [b.orgId]);
});
it('whoever is new and away on a day of the plan is taken in with their usual week', async () => {
  const t = (await post({ text: 'Name;Mo;Di;Mi;Do;Fr\nIwan Neuer;6-14;6-14;14-22;14-22;U\nIlse Neuer;8-12;K;8-12;K;8-12\nAda Neuer;U;U;U;U;U' }, importApi)).body;
  const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
  expect(rows.map((r) => [r.name, r.state, r.weeklyMinutes, r.workDays.join(''), r.times?.map((x) => `${x.days} ${x.start}`)])).toEqual([
    ['Iwan Neuer', 'new', 2250, '12345', ['1,2 06:00', '3,4 14:00']],
    ['Ilse Neuer', 'new', 1200, '12345', ['1,3,5 08:00']],
    ['Ada Neuer', 'new', 2400, '12345', undefined],
  ]);
});
it('a plan with from and to in columns of their own', async () => {
  await b.addUser('employee', 'Vera Vonbis');
  const t = (await post({ text: 'Name;Mo 1.2.;;Di 2.2.;;Mi 3.2.;\n;von;bis;von;bis;von;bis\nVera Vonbis;8:00;12:00;U;;22:00;6:00' }, importApi)).body;
  const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
  expect([t.week, rows.map((r) => [r.state, r.times?.map((x) => `${x.days} ${x.start}-${x.end}`), r.timesOpen])]).toEqual(['2027-02-01', [['exists', ['1 08:00-12:00', '3 22:00-06:00'], 'Di Urlaub']]]);
});
it('the hours beside a plan may be those without the days away', async () => {
  const t = (await post({ text: 'Name;Mo;Di;Mi;Do;Fr;Std\nUrsa Neu;22-6;22-6;22-6;U;U;24\nOtto Neu;8-16;8-16;8-16;8-16;8-16;40' }, importApi)).body;
  const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
  expect(rows.map((r) => r.times?.map((x) => `${x.days} ${x.start}-${x.end} ${x.breakMinutes}`))).toEqual([['1,2,3 22:00-06:00 0'], ['1,2,3,4,5 08:00-16:00 0']]);
});
it('a remark on a day keeps nobody new out, and is shown', async () => {
  const t = (await post({ text: 'Name;Mo;Di;Mi;Do;Fr\nRita Rest;8-16;8-16 + Inventur;8-16;8-16;8-16\nOdo Ohne;8-16;8-16;8-16;8-16;8-16' }, importApi)).body;
  const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
  expect(rows.map((r) => [r.state, r.workDays.join(''), r.times?.map((x) => x.days.join('')), r.datesLeftOut ?? null])).toEqual([['new', '12345', ['1345'], ['Nicht gelesen: Di 8-16 + Inventur']], ['new', '12345', ['12345'], null]]);
});
it('whoever is new and away all week works on the usual days', async () => {
  const t = (await post({ text: 'Name;Mo;Di;Mi;Do;Fr;Sa;So\nUlf Urlaub;U;U;U;U;U;U;U\nKai Kurz;8-16;8-16;8-16;;U;U;U\nOdo Ohne;8-16;8-16;8-16;8-16;8-16;;\nKarl Krank;KR;Kr;KS;Url;UR;;' }, importApi)).body;
  const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
  expect(rows.map((r) => [r.state, r.name, r.workDays.join(''), r.vacationDays])).toEqual([['new', 'Ulf Urlaub', '12345', 25], ['new', 'Kai Kurz', '12356', 25], ['new', 'Odo Ohne', '12345', 25], ['new', 'Karl Krank', '12345', 25]]);
});
it('the week is read from a title that also explains the letters', async () => {
  const t = (await post({ text: 'Dienstplan KW 5 (F = 6-14)\nName;Mo;Di;Mi\nOdo Ohne;F;F;F\nEva Eins;F;F;F' }, importApi)).body;
  expect([t.week, t.codes?.[0]?.times]).toEqual(['2027-02-01', '06:00-14:00']);
});
it('a table with strokes between its columns, as a chat shows it', async () => {
  const plan = '**Dienstplan KW 5**\n\n| Name | Mo | Di | Mi | Do | Fr |\n|---|:---:|---|---|---|---|\n| Odo Ohne | 8-16 | 8-16 | | 8-16 | U |\n| Eva Eins | | 10:00-18:00 | 10:00-18:00 | 10:00-18:00; Kassa | |\n';
  for (const text of [plan, 'Name | Mo | Di | Mi | Do | Fr\n-----+----+----\nOdo Ohne | 8-16 | 8-16 | | 8-16 | U\nEva Eins | | 10:00-18:00 | 10:00-18:00 | 10:00-18:00; Kassa |']) {
    const t = (await post({ text }, importApi)).body;
    const rows = (await post({ table: t.table, columns: t.columns, skip: t.skip }, importApi)).body.rows as StaffRow[];
    expect(rows.filter((r) => r.state !== 'skipped').map((r) => [r.state, r.name, r.times?.map((x) => `${x.days.join('')} ${x.start}-${x.end}`)])).toEqual([['new', 'Odo Ohne', ['124 08:00-16:00']], ['new', 'Eva Eins', ['23 10:00-18:00']]]);
  }
  // somebody typed a stroke once
  const one = (await post({ text: 'Name;Std\nOdo Ohne;40\nEva | Eins;20' }, importApi)).body;
  expect(one.table.rows).toHaveLength(2);
});
it('whoever leads a team reads the plan of the team, and nobody else', async () => {
  const lead = await b.addUser('manager', 'Lena Leiterin');
  const [mine] = [await b.addUser('employee', 'Mira Meine', {}, lead), await b.addUser('employee', 'Fred Fremd', {})];
  await b.as(lead);
  const ask = async (body: object) => b.call(importApi.POST, { body });
  const t = (await ask({ text: 'Name;Mo 1.2.;Di 2.2.;Mi 3.2.\nMira;8-16;8-16;U\nFred Fremd;8-16;8-16;8-16\nNina Neu;8-16;;8-16' })).body;
  const body = { table: t.table, columns: t.columns, skip: t.skip };
  const r = await ask(body);
  expect([r.status, r.body.rows.map((x: StaffRow) => [x.state, x.userId ?? null, x.error ?? null])]).toEqual([200, [['exists', mine, null], ['error', null, 'Nicht in deinem Team gefunden'], ['error', null, 'Nicht in deinem Team gefunden']]]);
  expect(JSON.stringify(r.body)).not.toContain('@');
  // nobody is created, and a list of people is for the office
  expect((await ask({ ...body, dryRun: false })).status).toBe(403);
  expect((await ask({ text: 'Name;Std\nNina Neu;20\nOtto Neu;20' })).status).toBe(403);
  expect((await ask({ table: { headers: ['Name', 'Std'], rows: [['Nina Neu', '20']] }, columns: { name: 0, weeklyHours: 1 } })).status).toBe(403);
  const row = r.body.rows[0] as StaffRow;
  expect((await b.call(shiftsApi.POST, { body: { action: 'from_times', date: t.week, people: [{ userId: mine, times: row.times }] } })).body).toMatchObject({ added: 2 });
  await b.as(mine);
  expect((await ask({ text: 'Name;Mo;Di;Mi\nMira;8-16;8-16;U' })).status).toBe(401);
});
it('a plan of a month comes as its weeks, letters asked once for all of them', async () => {
  await b.as(await b.addUser('admin', 'Ada Amt'));
  const days = Array.from({ length: 28 }, (_, i) => i);
  const text = `Name;${days.map((i) => `${i + 1}.2.2027`).join(';')}\nMona Monat;${days.map((i) => (i % 7 > 4 ? '' : i < 21 ? 'MF' : 'MS')).join(';')}\n\nMF = 6-14`;
  const ask = (await b.call(importApi.POST, { body: { text } })).body;
  expect(ask.ask.map((c: { code: string }) => c.code).sort()).toEqual(['MF', 'MS']);
  const r = (await b.call(importApi.POST, { body: { text, codes: { MF: '6-14', MS: '14-22' } } })).body;
  expect(r.weeks.map((w: { monday: string; table: { rows: string[][] } }) => [w.monday, w.table.rows.length])).toEqual([['2027-02-01', 1], ['2027-02-08', 1], ['2027-02-15', 1], ['2027-02-22', 1]]);
  expect([r.week, r.table]).toEqual([r.weeks[r.at].monday, r.weeks[r.at].table]);
  const last = r.weeks[3];
  const row = (await b.call(importApi.POST, { body: { table: last.table, columns: last.columns, skip: last.skip } })).body.rows[0];
  expect(row).toMatchObject({ name: 'Mona Monat', times: [{ days: [1, 2, 3, 4, 5], start: '14:00', end: '22:00' }] });
  // one week has none
  expect((await b.call(importApi.POST, { body: { text: 'Name;Mo;Di;Mi\nMona Monat;8-16;8-16;8-16' } })).body.weeks).toBeUndefined();
});
it('a plan for several weeks: letters, empty weeks and who may say what they mean', async () => {
  await b.as(await b.addUser('admin', 'Ute Amt'));
  const ask = async (body: object) => b.call(importApi.POST, { body });
  const lines = (r: { weeks: { table: { rows: string[][] } }[] }) => r.weeks.map((w) => w.table.rows.map((x) => x.join(' ')));
  // a letter means the same in every week, also where it stands alone next to times
  const head = `Name;${[1, 2, 3, 4, 5, 8, 9, 10, 11, 12].map((d) => `${d}.2.2027`).join(';')}`;
  const r = (await ask({ text: `${head}\nZoe Eins;${Array(10).fill('ZF').join(';')}\nZoe Zwei;${Array(5).fill('ZS').join(';')};${Array(5).fill('8-16').join(';')}`, codes: { ZF: '6-14', ZS: '14-22' } })).body;
  expect(lines(r)[1]).toEqual(['Zoe Eins Mo-Fr 06:00-14:00', 'Zoe Zwei Mo-Fr 8-16']);
  // somebody who leads a team: a week without anybody is no reason to stop, and the letters of the office stay
  const lead = await b.addUser('manager', 'Lara Leitet');
  await b.addUser('employee', 'Milo Mein', {}, lead);
  await b.as(lead);
  const t = (await ask({ text: `Name;${[1, 2, 3, 8, 9, 10, 15, 16, 17].map((d) => `${d}.2.2027`).join(';')}\nMilo;U;U;U;ZF;ZF;ZN;8-16;8-16;`, codes: { ZF: '9-17', ZN: '22-6' } })).body;
  expect([t.at, t.weeks.map((w: { empty?: boolean }) => !!w.empty)]).toEqual([1, [true, false, false]]);
  expect(lines(t)[1]).toEqual(['Milo Mo-Di 09:00-17:00, Mi 22:00-06:00']);
  const saved = (await b.db.query<{ c: Record<string, string> }>(`select settings->'planCodes' as c from zt_orgs where id = $1`, [b.orgId])).rows[0].c;
  expect([saved.ZF, saved.ZN]).toEqual(['06:00-14:00', '22:00-06:00']);
  const none = await ask({ text: 'Name;Mo 1.2.;Di 2.2.;Mi 3.2.\nMilo;U;U;U' });
  expect([none.status, none.body.error]).toEqual([400, 'In diesem Plan stehen keine Arbeitszeiten.']);
  const odd = await ask({ text: 'KW 5\nName;Mo;Di;Mi\nMilo;8-16;8-16;8-16\nOtto;8-16;8-16;8-16\n\nName;Mo;Di;Mi\nMilo;8-16;8-16;8-16\nOtto;8-16;8-16;8-16' });
  expect([odd.status, odd.body.error]).toEqual([400, expect.stringContaining('für welche Woche')]);
});
it('a sign inside a field is no column', async () => {
  await b.as(await b.addUser('admin', 'Ulf Amt'));
  const t = (await b.call(importApi.POST, { body: { text: 'Name;Bereich\nEva Strich;Küche|Service\nUwe Strich;Bar|Küche' } })).body;
  expect(t.table).toEqual({ headers: ['Name', 'Bereich'], rows: [['Eva Strich', 'Küche|Service'], ['Uwe Strich', 'Bar|Küche']] });
});
it('names whom the lines without a name were given to', async () => {
  await b.as(await b.addUser('admin', 'Ulli Amt'));
  const t = (await b.call(importApi.POST, { body: { text: 'Name;Mo;Di;Mi\nAnna Zeile;8-12;8-12;8-12\n;14-18;14-18;14-18' } })).body;
  expect(t.joined).toEqual(['Anna Zeile']);
});
it('one week with nothing but the dates above', async () => {
  await b.as(await b.addUser('admin', 'Ulla Amt'));
  for (const text of ['Name;1.2.2027;2.2.2027;3.2.2027;4.2.2027;5.2.2027\nAnna Datum;8-16;8-16;U;8-16;8-16', ';Anna Datum\n1.2.2027;8-16\n2.2.2027;8-16\n3.2.2027;U\n4.2.2027;8-16\n5.2.2027;8-16']) {
    const t = (await b.call(importApi.POST, { body: { text } })).body;
    expect([t.week, t.weeks, t.table.rows]).toEqual(['2027-02-01', undefined, [['Anna Datum', 'Mo-Di 8-16, Mi Urlaub, Do-Fr 8-16']]]);
  }
});
