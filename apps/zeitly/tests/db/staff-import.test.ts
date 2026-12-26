import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import * as route from '@/app/api/admin/users/import/route';
import { toISODate } from '@/domain/time';

/** A staff list from Excel becomes people with their contract, once, and nobody gets a mail unasked. */
let b: Bench;
let owner: string;
const TODAY = toISODate(new Date(), 'Europe/Vienna');
const post = async (body: object) => {
  const r = await b.call(route.POST, { body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const read = async (text: string) => post({ text });
const run = async (text: string, more: object = {}) => {
  const { table, columns } = await read(text);
  return post({ table, columns, dryRun: false, ...more });
};
const states = (r: { rows: Array<{ state: string }> }) => ['new', 'exists', 'error'].map((s) => r.rows.filter((x) => x.state === s).length);
const mails = async () => (await b.db.query<{ to_email: string }>(`select to_email from zt_mail_log where template = 'invite' order by 1`)).rows.map((m) => m.to_email);
const LIST = `Pers.-Nr.\tNachname\tVorname\tE-Mail\tWochenstunden\tEintritt\tUrlaubstage\tSaldo
7\tHuber\tAnna\tAnna.Huber@Firma.at\t38,5\t01.09.1998\t30\t12,5
8\tMüller\tJörg\tjoerg@firma.at\t20\t2.1.26\t\t-3:15
9\tLeer\tLea\tlea@firma.at\t\t\t\t`;

beforeAll(async () => {
  b = await createBench();
  owner = await b.addUser('owner', 'Olga Inhaber');
});
afterAll(async () => {
  await b.close();
});
beforeEach(async () => {
  await b.db.query(`delete from zt_users where id <> $1`, [owner]);
  await b.db.query(`delete from zt_mail_log`);
  await b.as(owner);
});

it('creates everybody with contract, balance and a time account that starts today, without a mail', async () => {
  const { table, columns } = await read(LIST);
  expect(columns).toEqual({ personnelNo: 0, lastName: 1, firstName: 2, email: 3, weeklyHours: 4, startDate: 5, vacationDays: 6, balance: 7, name: null });
  const preview = await post({ table, columns });
  expect([preview.dryRun, states(preview), preview.invitable]).toEqual([true, [3, 0, 0], 3]);
  expect((await b.db.query(`select 1 from zt_users`)).rows).toHaveLength(1);
  expect((await run(LIST)).created).toBe(3);
  const { rows } = await b.db.query<{ name: string; email: string; role: string; personnel_no: string; employment: Record<string, unknown> }>(`select * from zt_users where id <> $1 order by personnel_no`, [owner]);
  expect(rows.map((r) => [r.name, r.email, r.role, r.employment.weeklyMinutes, r.employment.startDate, r.employment.vacationDaysPerYear, r.employment.openingBalanceMinutes, r.employment.trackingStart])).toEqual([
    ['Anna Huber', 'anna.huber@firma.at', 'employee', 2310, '1998-09-01', 30, 750, TODAY],
    ['Jörg Müller', 'joerg@firma.at', 'employee', 1200, '2026-01-02', 25, -195, TODAY],
    ['Lea Leer', 'lea@firma.at', 'employee', 2400, undefined, 25, 0, TODAY],
  ]);
  expect(await mails()).toEqual([]);
  const again = await run(LIST);
  expect([again.created, states(again)]).toEqual([0, [0, 3, 0]]);
});

it('starts the vacation account with the days left, where the list has them', async () => {
  const list = 'Name;E-Mail;Resturlaub;Urlaub/Jahr\nAnna Huber;anna@firma.at;12,5 Tage;30\nBert Bauer;bert@firma.at;;\nCora Chaos;cora@firma.at;viel;';
  const { columns } = await read(list);
  expect(columns).toMatchObject({ vacationLeft: 2, vacationDays: 3 });
  const r = await run(list);
  expect(states(r)).toEqual([2, 0, 1]);
  expect(r.rows.find((x: { state: string }) => x.state === 'error').error).toContain('Resturlaub unklar');
  const { rows } = await b.db.query(`select u.name, v.kind, v.date, v.days::float8 as days from zt_vacation_bookings v join zt_users u on u.id = v.user_id`);
  expect(rows).toEqual([{ name: 'Anna Huber', kind: 'start', date: `${TODAY.slice(0, 7)}-01`, days: 12.5 }]);
});

it('does not take old days, claims or money for the days left, and starts later hires in their month', async () => {
  for (const h of ['Resturlaub Vorjahr', 'Alturlaub', 'Gehalt inkl. Urlaubsgeld', 'Übertrag Urlaub']) expect(Object.values((await read(`Name;E-Mail;${h}\nAnna Huber;anna@firma.at;5`)).columns), h).not.toContain(2);
  expect((await read('Name;E-Mail;Urlaubsanspruch (Stand 2026)\nAnna Huber;anna@firma.at;25')).columns.vacationDays).toBe(2);
  const next = Number(TODAY.slice(0, 4)) + 1;
  await run(`Name;E-Mail;Eintritt;Resturlaub\nKarl Kommt;karl@firma.at;01.03.${next};25`);
  expect((await b.db.query(`select date from zt_vacation_bookings`)).rows).toEqual([{ date: `${next}-03-01` }]);
});

it('invites when asked, also people who were created earlier without one, and nobody twice', async () => {
  await run(LIST);
  const [one, two] = await Promise.all([run(LIST, { invite: true }), run(LIST, { invite: true })]);
  expect(one.invited + two.invited).toBe(3);
  await run(LIST, { invite: true });
  expect(await mails()).toEqual(['anna.huber@firma.at', 'joerg@firma.at', 'lea@firma.at']);
});

it('says for each line what is wrong and creates the others', async () => {
  const r = await run(`Name;E-Mail;Std/Woche;Eintritt;Personalnummer
Huber, Anna;anna@firma.at;38.5;1.9.2020;1
Anna Zwei;ANNA@firma.at;;;
Ohne Mail;;;;
Bert Datum;bert@firma.at;;31.02.2020;
Cora Stunden;cora@firma.at;viel;;
Dora Nummer;dora@firma.at;;;1
Emil Gut;emil@firma.at;40;;2`);
  expect(states(r)).toEqual([3, 0, 4]);
  expect(r.rows.map((x: { error?: string }) => x.error ?? 'ok')).toEqual(['ok', 'E-Mail steht schon weiter oben in der Liste', 'ok', 'Eintritt unklar, z. B. 01.09.2020 („31.02.2020“)', 'Wochenstunden unklar, z. B. 38,5 („viel“)', 'Personalnummer hat schon Anna Huber', 'ok']);
  expect((await b.db.query(`select name from zt_users where id <> $1 order by name`, [owner])).rows).toEqual([{ name: 'Anna Huber' }, { name: 'Emil Gut' }, { name: 'Ohne Mail' }]);
});

it('people without an address are recognised by name and number', async () => {
  const list = 'Name;Personalnummer\nKarim Demir;11\nLena Bauer;\nPaul Moser;12\nPaul Moser;13';
  const first = await run(list, { invite: true });
  expect([first.created, first.invitable, await mails()]).toEqual([4, 0, []]);
  expect((await b.db.query(`select 1 from zt_users where email is null`)).rows).toHaveLength(4);
  expect(states(await run(list))).toEqual([0, 4, 0]);
  // another number is another person; a number on one side only has to be checked, so nobody is left out without a word
  const other = await run('Name;Personalnummer\nkarim demir;\nLena Bauer;21\nPaul Moser;14');
  expect(other.rows.map((r: { state: string; error?: string }) => r.error ?? r.state)).toEqual([expect.stringContaining('Karim Demir gibt es schon (Nr. 11)'), expect.stringContaining('Lena Bauer gibt es schon (ohne Personalnummer)'), 'new']);
  const twice = await run('Name\nEva Klein\nEva Klein');
  expect([states(twice), twice.rows[1].error]).toEqual([[1, 0, 1], expect.stringContaining('Personalnummern')]);
  await b.db.query(`update zt_users set active = false where name = 'Eva Klein'`);
  expect((await run('Name;Personalnummer\nEva Klein;77')).rows[0].error).toContain('ohne Personalnummer, deaktiviert');
  const later = await run('Name;E-Mail\nLena Bauer;lena@firma.at');
  expect([states(later), later.rows[0].error]).toEqual([[0, 0, 1], expect.stringContaining('schon ohne E-Mail angelegt')]);
});

it('reads a list without headings and an Excel file', async () => {
  expect((await read('Nr\tName\tE-Mail\n7\tAnna Huber\tanna@firma.at')).columns).toMatchObject({ personnelNo: 0, name: 1, email: 2 });
  const bare = await read('Anna Huber\tanna@firma.at\nJörg Müller\tjoerg@firma.at');
  expect([bare.columns, bare.table.rows.length]).toEqual([{ email: 1, name: 0 }, 2]);
  for (const [text, people] of [
    ['Anna Huber\t38,5\nBert Bauer\t20', 2],
    ['Anna Huber\nBert Bauer\nCora Cerny', 3],
    ['Eva Startinger;38,5\nBert Bauer;20', 2],
    ['Mitarbeiter\nBert Bauer', 1],
    ['Dienstnehmer;Std\nBert Bauer;20', 1],
  ] as const) {
    const t = await read(text);
    expect([t.table.rows.length, t.columns.name], text).toEqual([people, 0]);
  }
  const names = new ExcelJS.Workbook();
  names.addWorksheet('Tabelle1').addRows([['Name'], ['Anna Huber'], ['Bert Bauer']]);
  const list = new FormData();
  list.append('file', new File([(await names.xlsx.writeBuffer()) as ArrayBuffer], 'namen.xlsx'));
  const only = await (await route.POST(new Request('http://localhost/', { method: 'POST', body: list }), { params: {} })).json();
  expect((await post({ table: only.table, columns: only.columns })).rows).toMatchObject([{ state: 'new', name: 'Anna Huber' }, { state: 'new', name: 'Bert Bauer' }]);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Personal');
  ws.addRow(['Mitarbeiter', 'E-Mail-Adresse', 'Wochenstunden', 'Eintrittsdatum']);
  ws.addRow(['Anna Huber', { text: 'anna@firma.at', hyperlink: 'mailto:anna@firma.at' }, 38.5, new Date(Date.UTC(2019, 2, 1))]);
  const form = new FormData();
  form.append('file', new File([(await wb.xlsx.writeBuffer()) as ArrayBuffer], 'personal.xlsx'));
  const res = await route.POST(new Request('http://localhost/', { method: 'POST', body: form }), { params: {} });
  const { table, columns } = await res.json();
  expect((await post({ table, columns })).rows).toMatchObject([{ state: 'new', name: 'Anna Huber', email: 'anna@firma.at', weeklyMinutes: 2310, startDate: '2019-03-01' }]);
});

it('is for admins, and for 200 people at most', async () => {
  const many = 'Name\tE-Mail\n' + Array.from({ length: 201 }, (_, i) => `Person ${i}\tp${i}@firma.at`).join('\n');
  expect((await b.call(route.POST, { body: { text: many } })).status).toBe(400);
  await b.as(await b.addUser('manager', 'Nina Leitung'));
  expect((await b.call(route.POST, { body: { text: LIST } })).status).toBe(401);
});

describe('a list as it is in real life', () => {
  const upload = async (name: string, content: BlobPart) => {
    const form = new FormData();
    form.append('file', new File([content], name));
    return (await route.POST(new Request('http://localhost/', { method: 'POST', body: form }), { params: {} })).json();
  };
  const xlsx = async (rows: unknown[][]) => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Personal').addRows(rows);
    return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  };
  const preview = async (d: { table: object; columns: object }, more: object = {}) => (await post({ table: d.table, columns: d.columns, ...more })).rows;

  it('a title above, a total below and hours under any heading', async () => {
    const rows = [['Personal Café Morgenrot, Stand Dezember 2026'], ['Name', 'Tätigkeit', 'Std', 'Dienste'], ['Petra Meier', 'Service', '20 Std', 'Mo-Mi'], ['Paul Klein', 'Service', '12', 'Sa, So'], ['Ivan Novak', 'Backstube', '30h', 'Dienstplan'], ['Summe', '', '62', '']];
    for (const d of [await upload('p.csv', rows.map((r) => r.join(';')).join('\r\n')), await upload('p.xlsx', await xlsx(rows)), await read(rows.map((r) => r.join('\t')).join('\n'))]) {
      expect(d.table.headers).toEqual(['Name', 'Tätigkeit', 'Std', 'Dienste']);
      expect((await preview(d)).map((r: { name: string; weeklyMinutes: number; workDays: number[]; byRoster: boolean; vacationDays: number }) => [r.name, r.weeklyMinutes, r.workDays, r.byRoster, r.vacationDays])).toEqual([
        ['Petra Meier', 1200, [1, 2, 3], false, 15],
        ['Paul Klein', 720, [6, 7], false, 10],
        ['Ivan Novak', 1800, [1, 2, 3, 4, 5], true, 25],
      ]);
    }
    for (const h of ['Std.', 'Std/Wo', 'h/Woche', 'Wochenstd.', 'Beschäftigungsausmaß', 'Kontingent']) expect((await read(`Name;${h}\nAnna Huber;20 Std`)).columns.weeklyHours, h).toBe(1);
    for (const h of ['Überstunden', 'Stundenlohn', 'Mehrstunden']) expect((await read(`Name;${h}\nAnna Huber;12`)).columns.weeklyHours, h).toBeUndefined();
    // the number of days does not say which ones
    expect((await read('Name;Arbeitstage\nAnna Huber;5')).columns.workDays).toBeUndefined();
  });

  it('hours behind the name in a single column, and lines without headings stay people', async () => {
    const one = await read('Petra Meier 20 Std\nPaul Klein (12h)\nMax Moser');
    expect((await preview(one)).map((r: { name: string; weeklyMinutes: number }) => [r.name, r.weeklyMinutes])).toEqual([['Petra Meier', 1200], ['Paul Klein', 720], ['Max Moser', 2400]]);
    const bare = await read('Max Moser\nPetra Meier\tpetra@firma.at');
    expect((await preview(bare)).map((r: { name: string }) => r.name)).toEqual(['Max Moser', 'Petra Meier']);
    expect((await read('Name\nHuber, Anna\nKlein, Paul')).table.rows).toEqual([['Huber, Anna'], ['Klein, Paul']]);
  });

  it('says which field is wrong, reads a month as its first day, and takes the days chosen for everybody else', async () => {
    const d = await read('Name;Wochenstunden;Eintritt;Arbeitstage;E-Mail\nAnna Huber;12-15;März 2021;Mo-Fr;anna@\nBert Bauer;20;03/2019;;\nCora Cerny;20;1.5.2020;Mi–So;');
    const rows = await preview(d, { byRoster: false, workDays: [7, 6, 6] });
    expect(rows[0]).toMatchObject({ state: 'error', faults: ['email', 'weeklyHours'], startDate: '2021-03-01' });
    expect(rows[1]).toMatchObject({ state: 'new', workDays: [6, 7], vacationDays: 10, startDate: '2019-03-01' });
    expect(rows[2]).toMatchObject({ workDays: [3, 4, 5, 6, 7], vacationDays: 25 });
    d.table.rows[0][1] = '15';
    d.table.rows[0][4] = '';
    await post({ table: d.table, columns: d.columns, byRoster: true, dryRun: false });
    const { rows: saved } = await b.db.query<{ name: string; employment: { workDays: number[]; targetMode?: string } }>(`select name, employment from zt_users where id <> $1 order by name`, [owner]);
    expect(saved.map((u) => [u.name, u.employment.workDays, u.employment.targetMode])).toEqual([['Anna Huber', [1, 2, 3, 4, 5], undefined], ['Bert Bauer', [1, 2, 3, 4, 5], 'plan'], ['Cora Cerny', [3, 4, 5, 6, 7], undefined]]);
  });
});
