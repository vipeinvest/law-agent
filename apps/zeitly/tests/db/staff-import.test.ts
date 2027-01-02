import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { getLastMails } from '@/lib/mail';
import * as route from '@/app/api/admin/users/import/route';
import { isKind } from '@/domain/employment-kind';
import { handTyped, type StaffRow } from '@/lib/staff-import';
import { contractOn } from '@/domain/contract';
import { addDays, toISODate } from '@/domain/time';
import type { Employment } from '@/domain/types';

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

it('adds the entitlement of this year when the list stands from before the turn of the year', async () => {
  const year = Number(TODAY.slice(0, 4));
  const list = `Name;E-Mail;Eintritt;Resturlaub;Urlaub/Jahr\nAnna Huber;anna@firma.at;01.03.2010;12,5;30\nBert Bauer;bert@firma.at;;-2;\nCora Neu;cora@firma.at;01.01.${year};25;\nDora Leer;dora@firma.at;01.03.2015;;`;
  const { table, columns } = await read(list);
  const left = (r: { rows: Array<{ vacationLeft: number | null }> }) => r.rows.map((x) => x.vacationLeft);
  expect(left(await post({ table, columns }))).toEqual([12.5, -2, 25, null]);
  // who came this year had nothing left from the one before
  expect(left(await post({ table, columns, leftFromLastYear: true }))).toEqual([42.5, 23, 25, null]);
  await run(list, { leftFromLastYear: true });
  expect((await b.db.query(`select v.days::float8 as days from zt_vacation_bookings v join zt_users u on u.id = v.user_id order by u.name`)).rows.map((v) => v.days)).toEqual([42.5, 23, 25]);
});

it('whoever has been there for 25 years gets six weeks where the list says nothing', async () => {
  const r = await run('Name;E-Mail;Eintritt;Urlaubstage;Arbeitstage\nAlt Eins;eins@firma.at;01.03.1999;;\nAlt Zwei;zwei@firma.at;01.03.1999;;Mo-Do\nAlt Drei;drei@firma.at;01.03.1999;25;\nJung Vier;vier@firma.at;01.03.2015;;');
  expect(r.rows.map((x: { vacationDays: number }) => x.vacationDays)).toEqual([30, 24, 25, 25]);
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
  expect((await b.call(route.POST, { body: { text: `Datum;Art\n${'1.1.2026;x\n'.repeat(40_000)}` } })).status).toBe(400);
  await b.as(await b.addUser('manager', 'Nina Leitung'));
  expect((await b.call(route.POST, { body: { text: LIST } })).status).toBe(403);
  await b.as(await b.addUser('employee', 'Emil Eigen'));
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
  const preview = async (d: { table: object; columns: object; skip?: number[] }, more: object = {}) => (await post({ table: d.table, columns: d.columns, skip: d.skip, ...more })).rows.filter((r: { state: string }) => r.state !== 'skipped');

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
    // the number of days a week says which ones only from five on; days a year are none
    expect((await read('Name;Arbeitstage\nAnna Huber;5')).columns.workDays).toBe(1);
    expect((await read('Name;Arbeitstage\nAnna Huber;220')).columns.workDays).toBeUndefined();
  });

  it('takes hours, days and dates only from columns that mean them', async () => {
    for (const [heading, cells, field] of [
      ['Wochenstunden inkl. Mehrarbeit', ['38,5', '20'], 'weeklyHours'],
      ['Einsatzstunden/Woche', ['38,5', '20'], 'weeklyHours'],
      ['Vertragsstunden', ['38,5', '20'], 'weeklyHours'],
      ['Überstunden', ['12 Std', '3 Std'], null],
      ['ÜStd', ['22,5', '3'], null],
      ['Ü-Std.', ['22,5', '3'], null],
      ['MStd', ['4', '3'], null],
      ['WStd', ['38,5', '20'], 'weeklyHours'],
      ['W-Std.', ['38,5', '20'], 'weeklyHours'],
      ['ZA Std', ['12', '3'], null],
      ['Brutto/Std.', ['14,50', '15'], null],
      ['€/Std', ['14,50', '15'], null],
      ['Std/Tag', ['8', '4'], null],
      ['Stunden/Monat', ['43', '40'], null],
      ['Pause', ['1h', '1h'], null],
      ['Mo', ['8h', '4h'], null],
      ['Anmerkung', ['', '10h'], null],
      ['Ruhetag', ['Montag', 'Dienstag'], null],
      ['Freier Tag', ['Mo', 'Di'], null],
      ['Kürzel', ['Mi', 'So'], null],
      ['Bemerkung', ['macht den Dienstplan', ''], null],
      ['Dienst', ['Dienstplan', 'lt. Plan'], 'workDays'],
      ['Eintritt', ['03.2021', '11.2020'], 'startDate'],
      ['Arbeitsbeginn', ['08:00', '09:00'], null],
      ['Karenz seit', ['1.3.2026', ''], null],
      ['Startsaldo', ['12', '-3'], 'balance'],
      ['Urlaub verbraucht', ['13', '4'], null],
      ['Nummer', ['0664 1234567', '0676 7654321'], null],
    ] as const) {
      const d = await read(`Mitarbeiter\t${heading}\nAnna Huber\t${cells[0]}\nPaul Klein\t${cells[1]}`);
      expect(Object.entries(d.columns).filter(([, c]) => c === 1).map(([f]) => f), heading).toEqual(field ? [field] : []);
      expect((await preview(d)).map((r: { state: string; name: string }) => [r.state, r.name]), heading).toEqual([['new', 'Anna Huber'], ['new', 'Paul Klein']]);
    }
    const both = await read('Name\tStd/Tag\tBeschäftigungsausmaß\tWochenstunden\nAnna Huber\t8\t50%\t20');
    expect(both.columns.weeklyHours).toBe(3);
  });

  it('nobody is lost: a job is no heading, and a total only what has no person next to it', async () => {
    const names = async (text: string) => (await preview(await read(text))).map((r: { name: string }) => r.name);
    expect(await names('Anna Huber\tKöchin\t2019\nPaul Klein\tMitarbeiter Service\tseit 2021\nMia Lang\tLehrling\t2023')).toEqual(['Anna Huber', 'Paul Klein', 'Mia Lang']);
    expect(await names('Mitarbeiter\t\nPaul Klein\tPersonalchef\nMia Lang\tService')).toEqual(['Paul Klein', 'Mia Lang']);
    expect(await names('Unser Team 2026\nEva Startinger\tKüche\nAnna Huber\tKüche')).toEqual(['Eva Startinger', 'Anna Huber']);
    expect(await names('Nachname\tVorname\tStunden\nTotal\tPeter\t20\nSumme\tEva\t38,5\nSumme\t\t58,5')).toEqual(['Peter Total', 'Eva Summe']);
    expect(await names('Abteilung\tName\tStunden\nGesamt\tOlga Chef\t40\nKüche\tAnna Huber\t20')).toEqual(['Olga Chef', 'Anna Huber']);
    // what is left out by itself is said, and can be taken all the same
    const d = await read('Personalstand per\t1.12.2026\nName\tStunden\nKüche\t\nAnna Huber\t20\nMax Moser\t\nMia Lang\t10\nGesamtstunden\t20\n* geringfügig\t');
    expect([d.above, d.skip]).toEqual([['Personalstand per 1.12.2026'], [0, 4, 5]]);
    const r = await post({ table: d.table, columns: d.columns, skip: [4, 5], dryRun: false });
    expect(r.rows.map((x: { state: string; name: string }) => [x.state, x.name])).toEqual([['new', 'Küche'], ['new', 'Anna Huber'], ['new', 'Max Moser'], ['new', 'Mia Lang'], ['skipped', 'Gesamtstunden 20'], ['skipped', '* geringfügig']]);
    expect(r.created).toBe(4);
  });

  it('headings with words of their own, a title of one word, and totals with a text', async () => {
    const show = async (text: string) => (await preview(await read(text))).map((r: { name: string; weeklyMinutes: number }) => `${r.name} ${r.weeklyMinutes / 60}`);
    const two = 'Anna Huber\t38,5\nPaul Klein\t20';
    for (const head of ['Vollständiger Name\tStd (vereinbart)', 'MA-Name\tStunden wöchentlich', 'Kollege\tStunden wöchentlich', 'Name\tStunden lt. KV', 'Name\tStd (Winter)']) expect(await show(`${head}\n${two}`), head).toEqual(['Anna Huber 38.5', 'Paul Klein 20']);
    expect((await read('Name\tKV-Stunden\tIst-Stunden\nAnna Huber\t38,5\t20')).columns.weeklyHours).toBe(2);
    for (const title of ['Mitarbeiter', 'Personal']) expect(await show(`${title}\nName\tTelefon\tTätigkeit\nAnna Huber\t0664 123\tKoch`), title).toEqual(['Anna Huber 40']);
    for (const total of ['Summe: 2 Personen\t58,5', 'Gesamt 2 Mitarbeiter\t58,5', 'Total Stunden\t58,5', 'Summe der Stunden\t58,5', 'Summe\t58,5\tentspricht 1,46 VZÄ']) expect(await show(`Name\tStunden\n${two}\n${total}`), total).toEqual(['Anna Huber 38.5', 'Paul Klein 20']);
    expect(await show('Name\tStunden\nTotal Peter\t20\nMaria Summerer\t20')).toEqual(['Total Peter 20', 'Maria Summerer 20']);
    expect(await show('Name\tBeschäftigungsausmaß\nAnna Huber\t100\nPaul Klein\t50')).toEqual(['Anna Huber 40', 'Paul Klein 20']);
    // hours stay hours: with a total below, an explanation in the heading, or a slip of the pen
    expect(await show('Name\tBeschäftigungsausmaß\nAnna Huber\t38,5\nPaul Klein\t20\nMia Berg\t30\nSumme\t88,5')).toEqual(['Anna Huber 38.5', 'Paul Klein 20', 'Mia Berg 30']);
    expect(await show('Name\tStd (100% = 38,5)\nAnna Huber\t38,5\nPaul Klein\t20')).toEqual(['Anna Huber 38.5', 'Paul Klein 20']);
    expect((await show('Name\tBeschäftigungsausmaß\nAnna Huber\t385\nPaul Klein\t20'))[1]).toBe('Paul Klein 20');
    expect(await show('Name\tStunden\tNotiz\nAnna Huber\t38,5\t\nPaul Klein\t20\t\nSumme\t58,5\tohne Lehrlinge')).toEqual(['Anna Huber 38.5', 'Paul Klein 20']);
    expect(await show('Name\tStunden\nPaul Klein, BA\t20\nHuber, Anna\t20')).toEqual(['Paul Klein, BA 20', 'Anna Huber 20']);
    expect((await read('Name\tPersonalnummer\nAnna Huber\t0012345\nPaul Klein\t0012346')).columns.personnelNo).toBe(1);
  });

  it('surname and first name in any order, and hours behind a dash or as a share of full-time work', async () => {
    const show = async (text: string) => (await preview(await read(text))).map((r: { name: string; weeklyMinutes: number }) => `${r.name} ${r.weeklyMinutes / 60}`);
    expect(await show('Name\tVorname\tStunden\nHuber\tAnna\t38,5')).toEqual(['Anna Huber 38.5']);
    expect(await show('Name\tVorname\nAnna Huber\tAnna')).toEqual(['Anna Huber 40']);
    expect(await show('Nachname Vorname\nHuber Anna\nvan der Berg Mia')).toEqual(['Anna Huber 40', 'van der Berg Mia 40']);
    expect(await show('Name, Vorname\tStunden\nHuber, Anna\t20')).toEqual(['Anna Huber 20']);
    expect(await show('Anna Huber 38,5 Std\nPaul Klein - 20h\nMia Lang: 10 Std')).toEqual(['Anna Huber 38.5', 'Paul Klein 20', 'Mia Lang 10']);
    expect(await show('Name\tBeschäftigungsausmaß\nAnna Huber\t100%\nPaul Klein\t50 %')).toEqual(['Anna Huber 40', 'Paul Klein 20']);
    expect(await show('Name\tAusmaß in %\nAnna Huber\t100\nPaul Klein\t50')).toEqual(['Anna Huber 40', 'Paul Klein 20']);
    // pharmacies agree on tenths, others on a part of a full post
    expect(await show('Name\tDienstausmaß\nAnna Huber\t10/10\nPaul Klein\t7/10 Dienst\nJo Berg\t1/2\nMia Lang\tVollzeit')).toEqual(['Anna Huber 40', 'Paul Klein 28', 'Jo Berg 20', 'Mia Lang 40']);
    expect((await preview(await read('Name\tDienstausmaß\nAnna Huber\t7/10\nPaul Klein\t50 %\nMia Lang\t28 Std'))).map((r: { ofFull?: true }) => r.ofFull)).toEqual([true, true, undefined]);
    expect((await preview(await read('Name\tWochenstunden\nAnna Huber\t11/10\nPaul Klein\t3/0\nMia Lang\t20'))).map((r: { state: string }) => r.state)).toEqual(['error', 'error', 'new']);
    // unclear ones can be put right next to the name
    const rows = await preview(await read('Paul Klein 10-15 Std\nJo Berg (99h)'));
    expect(rows.map((r: { state: string; faults: string[] }) => [r.state, r.faults])).toEqual([['error', ['name']], ['error', ['name']]]);
  });

  it('an Excel file with merged titles, hours above 24, percentages and several sheets', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Info').addRows([['Firma', 'Café Rose'], ['Stand', '1.12.2026']]);
    const a = wb.addWorksheet('Küche');
    a.addRows([['Personalliste 2026'], ['Name', 'Wochenstunden'], ['Anna Huber', 38.5 / 24], ['Paul Klein', 20 / 24]]);
    a.mergeCells('A1:B1');
    a.getColumn('B').numFmt = '[h]:mm';
    const c = wb.addWorksheet('Service');
    c.addRows([['Name', 'Beschäftigungsausmaß'], ['Mia Lang', 0.5]]);
    c.getColumn('B').numFmt = '0%';
    const file = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const d = await upload('team.xlsx', file);
    expect([d.sheets, d.sheet, d.above]).toEqual([['Info', 'Küche', 'Service'], 1, ['Personalliste 2026']]);
    expect((await preview(d)).map((r: { name: string; weeklyMinutes: number }) => [r.name, r.weeklyMinutes])).toEqual([['Anna Huber', 2310], ['Paul Klein', 1200]]);
    const form = new FormData();
    form.append('file', new File([file], 'team.xlsx'));
    form.append('sheet', '2');
    const e = await (await route.POST(new Request('http://localhost/', { method: 'POST', body: form }), { params: {} })).json();
    expect((await preview(e)).map((r: { name: string; weeklyMinutes: number }) => [r.name, r.weeklyMinutes])).toEqual([['Mia Lang', 1200]]);
  });

  it('hours behind the name in a single column, and lines without headings stay people', async () => {
    const one = await read('Petra Meier 20 Std\nPaul Klein (12h)\nMax Moser');
    expect((await preview(one)).map((r: { name: string; weeklyMinutes: number }) => [r.name, r.weeklyMinutes])).toEqual([['Petra Meier', 1200], ['Paul Klein', 720], ['Max Moser', 2400]]);
    const bare = await read('Max Moser\nPetra Meier\tpetra@firma.at');
    expect((await preview(bare)).map((r: { name: string }) => r.name)).toEqual(['Max Moser', 'Petra Meier']);
    expect((await read('Name\nHuber, Anna\nKlein, Paul')).table.rows).toEqual([['Huber, Anna'], ['Klein, Paul']]);
  });

  it('takes a person typed in one line with address and hours', async () => {
    const show = async (text: string) => (await preview(await read(text))).map((r: { name: string; email: string; weeklyMinutes: number }) => `${r.name}|${r.email}|${r.weeklyMinutes / 60}`);
    const both = ['Ayşe Yılmaz|ayse@example.at|30', 'Paul Klein|paul@example.at|40'];
    expect(await show('Ayşe Yılmaz ayse@example.at 30 Std\nPaul Klein paul@example.at')).toEqual(both);
    expect(await show('Ayşe Yılmaz <ayse@example.at> 30h\nPaul Klein (paul@example.at)')).toEqual(both);
    expect(await show('Ayşe Yılmaz, ayse@example.at, 30 Std\nPaul Klein, paul@example.at')).toEqual(both);
    expect(await show('Ayşe Yılmaz 30 Std ayse@example.at\nPaul Klein - paul@example.at')).toEqual(both);
    expect(await show('Ayşe Yılmaz [ayse@example.at] 30 Std\nPaul Klein paul@example.at')).toEqual(both);
    expect(await show('Yılmaz, Ayşe <ayse@example.at>, 30 Std\nKlein, Paul <paul@example.at>')).toEqual(both);
    expect(await show('Vorname;Nachname\nAyşe;Yılmaz ayse@example.at\nPaul;Klein paul@example.at')).toEqual(['Ayşe Yılmaz|ayse@example.at|40', 'Paul Klein|paul@example.at|40']);
  });

  it('reads hours with a comma and surnames in front, also in a list with commas', async () => {
    const show = async (text: string) => (await preview(await read(text))).map((r: { name: string; weeklyMinutes: number }) => `${r.name}|${r.weeklyMinutes / 60}`);
    const both = ['Anna Huber|38.5', 'Paul Klein|20'];
    expect(await show('Anna Huber, anna@example.at, 38,5 Std\nPaul Klein, paul@example.at, 20 Std')).toEqual(both);
    // a bare number could be anything: the column is chosen by hand, but it is one
    expect((await read('Anna Huber, anna@example.at, 38,5\nPaul Klein, paul@example.at, 20')).table.rows).toEqual([['Anna Huber', 'anna@example.at', '38.5'], ['Paul Klein', 'paul@example.at', '20']]);
    expect(await show('Anna Huber, 38,5h\nPaul Klein, 20h')).toEqual(both);
    expect(await show('Huber, Anna, 38,5 Std\nKlein, Paul, 20 Std')).toEqual(both);
    expect(await show('Huber, Anna\nvan der Berg, Jan\nKlein, Paul')).toEqual(['Anna Huber|40', 'Jan van der Berg|40', 'Paul Klein|40']);
    expect(await show('Anna Huber, Verkauf\nPaul Klein, Backstube')).toEqual(['Anna Huber|40', 'Paul Klein|40']);
    // somebody and their department or their title
    expect(await show('Anna, Küche, 20 Std\nPaul, Service, 30 Std')).toEqual(['Anna|20', 'Paul|30']);
    expect(await show('Personal, Funktion\nAnna, Koch\nPaul, Kellner')).toEqual(['Anna|40', 'Paul|40']);
    expect((await preview(await read('Paul Klein, BA <paul@example.at>\nAnna Huber, Verkauf <anna@example.at>'))).map((r: { name: string; email: string }) => `${r.name}|${r.email}`)).toEqual(['Paul Klein|paul@example.at', 'Anna Huber|anna@example.at']);
    expect((await read('Mitarbeiter,Abteilung\nAnna,Küche\nPaul,Service')).table).toMatchObject({ headers: ['Mitarbeiter', 'Abteilung'], rows: [['Anna', 'Küche'], ['Paul', 'Service']] });
    expect(await show('Nachname,Vorname,Stunden\nHuber,Anna,20\nKlein,Paul,30')).toEqual(['Anna Huber|20', 'Paul Klein|30']);
  });

  it('the time account can begin on the first of the month', async () => {
    const start = async (name: string) => (await b.db.query<{ d: string }>(`select employment->>'trackingStart' as d from zt_users where name = $1`, [name])).rows[0].d;
    await run('Name\nAnna Huber');
    await run('Name\nPaul Klein', { fromMonthStart: true });
    expect([await start('Anna Huber'), await start('Paul Klein')]).toEqual([TODAY, `${TODAY.slice(0, 7)}-01`]);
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

it('takes departments and the birth date of people under 18, and names apprentices without one', async () => {
  const year = Number(TODAY.slice(0, 4));
  await b.db.query(`insert into zt_departments (org_id, name) values ($1,'Service')`, [b.orgId]);
  const list = `Name\tE-Mail\tAbteilung\tGeburtsdatum\tFunktion
Lena Lehrling-Test\tlena@firma.at\tservice\t01.02.${year - 16}\tLehrling 2. Lehrjahr
Paul Alt\tpaul@firma.at\tKüche\t01.02.1980\tKoch
Kim Ohne\tkim@firma.at\tKüche\t\t1. Lehrjahr`;
  const { table, columns } = await read(list);
  expect([columns.department, columns.birthDate]).toEqual([2, 3]);
  const preview = await post({ table, columns });
  expect(preview.rows.map((r: { name: string; birthDate: string | null; ageUnknown?: boolean }) => [r.name, r.birthDate, !!r.ageUnknown])).toEqual([['Lena Lehrling-Test', `${year - 16}-02-01`, false], ['Paul Alt', null, false], ['Kim Ohne', null, true]]);
  await run(list);
  const { rows } = await b.db.query<{ name: string; department: string; employment: { birthDate?: string } }>(`select u.name, d.name as department, u.employment from zt_users u join zt_departments d on d.id = u.department_id order by u.name`);
  expect(rows.map((r) => [r.name, r.department, r.employment.birthDate])).toEqual([['Kim Ohne', 'Küche', undefined], ['Lena Lehrling-Test', 'Service', `${year - 16}-02-01`], ['Paul Alt', 'Küche', undefined]]);
  await b.db.query(`update zt_users set department_id = null`);
  await b.db.query(`delete from zt_departments`);
});

it('a shop or site in the list is the department, unless the list names departments as well', async () => {
  const read2 = async (head: string) => (await read(`${head}\nAnna Huber\tGraz\t20\nPaul Klein\tLinz\t30`)).columns;
  for (const heading of ['Filiale', 'Standort', 'Betriebsstätte', 'Stammfiliale']) expect((await read2(`Name\t${heading}\tStunden`)).department, heading).toBe(1);
  for (const heading of ['Filialleitung', 'Filial-Nr.', 'Filialnummer', 'Standortleiter']) expect((await read2(`Name\t${heading}\tStunden`)).department, heading).toBeUndefined();
  expect((await read('Name\tFiliale\tAbteilung\nAnna Huber\tGraz\tVerkauf\nPaul Klein\tLinz\tBackstube')).columns.department).toBe(2);
});

it('a birth date that is not needed or not readable keeps nobody out', async () => {
  const { table, columns } = await read(`Name (geboren am)\tGeburtsdatum\tGeburtsdatum Kind
Hanna Haus\t12.05.1948\t01.02.2015
Ivo Immer\t03.04.48\t
Jana Jung\t12.05.
Karl Kern\t01.01.1970\t`);
  expect([columns.name, columns.birthDate]).toEqual([0, 1]);
  const preview = await post({ table, columns });
  expect(preview.rows.map((r: { state: string; birthDate: string | null; ageUnknown?: boolean }) => [r.state, r.birthDate, !!r.ageUnknown])).toEqual([['new', null, false], ['new', null, false], ['new', null, true], ['new', null, false]]);
  // social security numbers are no dates
  expect((await read(`Name\tSVNr./Geburtsdatum\nHanna Haus\t1234 120548\nKarl Kern\t4321 010170`)).columns.birthDate).toBeUndefined();
});

it('gives the hours of each weekday to people with the usual week only', async () => {
  await b.db.query(`update zt_orgs set settings = settings || '{"normalWeeklyMinutes":2310}'`);
  const dayHours = { 1: 510, 2: 510, 3: 510, 4: 510, 5: 270 };
  await run('Name\tE-Mail\tWochenstunden\nAnna Voll\tanna@firma.at\t38,5\nTom Teil\ttom@firma.at\t20', { dayHours });
  const { rows } = await b.db.query<{ employment: { dailyPattern?: object } }>(`select employment from zt_users where id <> $1 order by name`, [owner]);
  expect(rows.map((r) => r.employment.dailyPattern)).toEqual([dayHours, undefined]);
  await b.db.query(`update zt_orgs set settings = settings - 'normalWeeklyMinutes'`);
});

it('takes days that are not equally long from the times in the list, and says where they do not fit', async () => {
  const list = `Name;Std/Woche;Arbeitszeit
Anna Ordination;28,5;Mo/Mi/Fr 7:30-13:00, Di+Do 12:00-18:30
Berta Gleich;20;Mo-Do 8-13
Carla Anders;30;Mo-Fr 8-12`;
  const { table, columns } = await read(list);
  expect(columns).toMatchObject({ weeklyHours: 1, workDays: 2 });
  const { rows } = await post({ table, columns });
  expect(rows.map((r: { workDays: number[]; dayHours?: object; datesLeftOut?: string[] }) => [r.workDays, r.dayHours ?? null, r.datesLeftOut ?? []])).toEqual([
    [[1, 2, 3, 4, 5], { 1: 330, 2: 360, 3: 330, 4: 360, 5: 330 }, []],
    [[1, 2, 3, 4], null, []],
    [[1, 2, 3, 4, 5], null, ['Zeiten „Mo-Fr 8-12“ ergeben nicht 30:00 h pro Woche, die Tage sind gleich lang verteilt']],
  ]);
  // without a number for the week the times say it
  const only = await read('Name;Arbeitszeit\nAnna Kurz;Mo-Do 8-13\nBert Lang;Mo-Fr 8-16:30');
  expect((await post(only)).rows.map((r: { weeklyMinutes: number; usualHours: boolean; datesLeftOut?: string[] }) => [r.weeklyMinutes, r.usualHours, r.datesLeftOut ?? []])).toEqual([[1200, false, []], [2400, false, []]]);
});
it('reads split days and days by their length', async () => {
  const list = await read(`Name;Std/Woche;Arbeitszeit
Ayse Frueh;30;Mo-Fr 17-20, Mo-Fr 5-8
Fatma Drei;15;Mo, Mi, Fr 5 Std
Goran Glas;;Mo-Do 8,5 h, Fr 4,5 h
Ivana Lang;;Mo-Fr 7-11 und 12-16`);
  const { rows } = await post(list);
  expect(rows.map((r: { state: string; weeklyMinutes: number; workDays: number[]; dayHours?: object; datesLeftOut?: string[] }) => [r.state, r.weeklyMinutes, r.workDays, r.dayHours ?? null, r.datesLeftOut ?? []])).toEqual([
    ['new', 1800, [1, 2, 3, 4, 5], null, []],
    ['new', 900, [1, 3, 5], null, []],
    ['new', 2310, [1, 2, 3, 4, 5], { 1: 510, 2: 510, 3: 510, 4: 510, 5: 270 }, []],
    ['new', 2400, [1, 2, 3, 4, 5], null, []], // the hour between the parts is the break
  ]);
});

it('a phone number is taken only from a column about nothing else', async () => {
  const of = async (heads: string, ...cells: string[]) => (await read(`${heads}\n${cells.join('\t')}`)).columns;
  for (const h of ['Stunden pro Woche (Mobil)', 'Wochenstunden Mobile Dienste']) expect(await of(`Name\t${h}`, 'Anna Arm', '20'), h).toMatchObject({ weeklyHours: 1 });
  expect((await of('Name\tEintritt mobiler Dienst', 'Anna Arm', '01.02.2024')).startDate).toBe(1);
  for (const h of ['Tel. Eltern', 'Tel. Mutter', 'Telefonnummer Ehepartner', 'Telefon Vorgesetzte', 'Telefonzulage', 'Mobiles Arbeiten', 'Telefon Firma']) expect((await of(`Name\t${h}`, 'Anna Arm', '0664 1234567')).phone, h).toBeUndefined();
  for (const h of ['Telefon', 'Tel.-Nr.', 'Handy-Nr.', 'Mobilnummer', 'Telefon (dienstlich)', 'Tel./Mobil', 'Diensthandy']) expect((await of(`Name\tMobiles Arbeiten\t${h}`, 'Anna Arm', 'ja', '0664 1234567')).phone, h).toBe(2);
  // without headings a date or a number of the staff is none
  for (const c of ['01/09/2020', '01234567']) expect((await read(`Anna Arm\t${c}\nBert Bein\t${c}`)).columns.phone, c).toBeUndefined();
});

it('reads a language however the list writes it', async () => {
  const texts = ['de-AT', 'en_GB', 'Deutsch (Österreich)', 'Deutsch B2', 'Deutsch (Muttersprache)', 'Serbo-Kroatisch', 'Deutsch (Türkisch)', 'B2'];
  const list = ['Name\tE-Mail\tSprache', ...texts.map((x, i) => `Person ${'ABCDEFGH'[i]}\tsprache${i}@list.at\t${x}`)].join('\n');
  const { table, columns } = await read(list);
  const preview = await post({ table, columns });
  expect(preview.rows.map((r: { lang: string | null }) => r.lang)).toEqual(['de', 'en', 'de', 'de', 'de', 'bks', null, null]);
  expect((await read('Name\tSprache (Muttersprache)\nAda Ak\tTürkisch')).columns.lang).toBeUndefined();
  expect((await read('Name\tSprache (App)\nAda Ak\tTürkisch')).columns.lang).toBe(1);
});

it('takes over the language, and the invitation comes in it', async () => {
  const list = 'Name\tE-Mail\tSprache\nAda Ak\tada@list.at\tTürkisch\nBojan B\tbojan@list.at\tBosnisch/Kroatisch\nCora C\tcora@list.at\tDeutsch, Ungarisch\nDana D\tdana@list.at\tPolnisch\nEmil E\temil@list.at\t';
  const { table, columns } = await read(list);
  expect(columns).toMatchObject({ name: 0, email: 1, lang: 2 });
  const preview = await post({ table, columns });
  expect(preview.rows.map((r: { lang: string | null; langUnknown?: string }) => [r.lang, r.langUnknown])).toEqual([['tr', undefined], ['bks', undefined], [null, 'Deutsch, Ungarisch'], [null, 'Polnisch'], [null, undefined]]);
  await run(list, { invite: true });
  const { rows } = await b.db.query<{ lang: string | null }>(`select lang from zt_users where email like '%@list.at' order by email`);
  expect(rows.map((r) => r.lang)).toEqual(['tr', 'bks', null, null, null]);
  expect(getLastMails().find((m) => m.to === 'ada@list.at')?.subject).toMatch(/^Davet: /);
  expect((await read('Name\tMuttersprache\nAda Ak\tTürkisch')).columns.lang).toBeUndefined();
});

it('takes over phone numbers, also those Excel has made shorter', async () => {
  const list = `Name\tHandy\tTelefon Notfall
Anna Arm\t0664/123 45 67\t01 111111
Bert Bein\t6641234567\t
Cora Chor\t436641234567\t
Dora Dach\tnur Mail\t`;
  const { table, columns } = await read(list);
  expect([columns.name, columns.phone]).toEqual([0, 1]);
  const preview = await post({ table, columns });
  expect(preview.rows.map((r: { state: string; phone: string | null; phoneUnread?: string }) => [r.state, r.phone, r.phoneUnread])).toEqual([['new', '0664/123 45 67', undefined], ['new', '06641234567', undefined], ['new', '+436641234567', undefined], ['new', null, 'nur Mail']]);
  await run(list);
  const { rows } = await b.db.query<{ phone: string | null }>(`select phone from zt_users where id <> $1 order by name`, [owner]);
  expect(rows.map((r) => r.phone)).toEqual(['0664/123 45 67', '06641234567', '+436641234567', null]);
  // without headings the numbers speak for themselves, and a private one is only taken when somebody chooses the column
  expect((await read('Anna Arm\t0664 1234567\nBert Bein\t0664 7654321')).columns.phone).toBe(1);
  expect((await read('Name\tTelefon privat\nAnna Arm\t0664 1234567')).columns.phone).toBeUndefined();
});

it('takes over the end of a trial period and of a fixed term, where it is still ahead', async () => {
  const day = (n: number) => toISODate(new Date(Date.now() + n * 86_400_000), 'Europe/Vienna');
  const at = (n: number) => day(n).split('-').reverse().join('.');
  const list = `Name\tEintritt\tProbezeit bis\tBefristet bis
Anna Neu\t${at(-3)}\t${at(20)}\tbis ${at(200)}
Bert Lang\t1.3.2019\t31.3.2019\tunbefristet
Cora Vier\t${at(-3)}\t14 Tage\tnein
Dora Alt\t1.3.2019\t-\t31.3.2020
Emil Ja\t${at(-3)}\t\tja
Fred Vorher\t${at(30)}\t\t${at(10)}`;
  const { table, columns } = await read(list);
  expect(columns).toMatchObject({ name: 0, startDate: 1, probation: 2, fixedTerm: 3 });
  const preview = await post({ table, columns });
  expect(preview.rows.map((r: { state: string; probation: string | null; fixedTerm: string | null; datesLeftOut?: string[] }) => [r.state, r.probation, r.fixedTerm, r.datesLeftOut])).toEqual([
    ['new', day(20), day(200), undefined],
    ['new', null, null, undefined],
    ['new', day(10), null, undefined],
    ['new', null, null, ['Befristung war am 31.3.2020 zu Ende, wird nicht übernommen']],
    ['new', null, null, ['Befristung „ja“ nicht lesbar, wird nicht übernommen']],
    ['error', null, null, undefined],
  ]);
  expect(preview.rows[5]).toMatchObject({ error: 'Ende der Befristung liegt vor dem Eintritt', faults: ['fixedTerm'] });
  expect((await run(list)).created).toBe(5);
  const { rows } = await b.db.query(`select u.name, d.kind, d.due::text, d.due - d.remind_on as lead from zt_contract_dates d join zt_users u on u.id = d.user_id order by u.name, d.due`);
  expect(rows).toEqual([
    { name: 'Anna Neu', kind: 'probation', due: day(20), lead: 14 },
    { name: 'Anna Neu', kind: 'fixed_term', due: day(200), lead: 42 },
    { name: 'Cora Vier', kind: 'probation', due: day(10), lead: 5 },
  ]);
  // a column that says only yes or no, or when something began, is left out and named as such
  expect((await read('Name\tBefristet\nAnna Neu\tja\nBert Lang\tnein')).columns.fixedTerm).toBeUndefined();
  expect((await read('Name\tBefristet seit\nAnna Neu\t1.3.2026')).columns.fixedTerm).toBeUndefined();
  expect((await read(`Name\tBefristet\tBefristung von\tBefristung bis\nAnna Neu\tja\t${at(5)}\t${at(90)}\nBert Lang\tnein\t\t`)).columns.fixedTerm).toBe(3);
  expect((await read(`Name\tKündigungsfrist in der Probezeit\tProbezeitgespräch\nAnna Neu\t14 Tage\t${at(9)}`)).columns.probation).toBeUndefined();
  expect((await read(`Liste Küche\n\nMitarbeiter\tProbezeit bis\tVertragsende\nAnna Neu\t1 Monat\t${at(90)}`)).columns).toMatchObject({ name: 0, probation: 1, fixedTerm: 2 });
});

it('"von" and "bis" with a date are the first and the last day of a season', async () => {
  const day = (n: number) => addDays(toISODate(new Date(), 'Europe/Vienna'), n);
  const at = (n: number) => day(n).split('-').reverse().join('.');
  const list = `Erntehelfer Lese\n\nName\tTätigkeit\tvon\tbis\tStd/Wo\nAnna Lese\tLese\t${at(5)}\t${at(45)}\t40\nBert Lese\tTraktor\t${at(9)}\t\t40`;
  const { table, columns } = await read(list);
  expect(columns).toMatchObject({ startDate: 2, fixedTerm: 3 });
  expect((await post({ table, columns })).rows.map((r: { state: string; startDate: string; fixedTerm: string | null }) => [r.state, r.startDate, r.fixedTerm])).toEqual([['new', day(5), day(45)], ['new', day(9), null]]);
  // the first day may have a heading of its own
  expect((await read(`Name\tEintritt\tbis\nAnna Lese\t${at(5)}\t${at(45)}`)).columns).toMatchObject({ startDate: 1, fixedTerm: 2 });
  // times of the day, and lists of who is away
  const span = `${at(5)}\t${at(15)}`;
  for (const other of [
    `Urlaubsliste ${day(5).slice(0, 4)}\n\nName\tAbteilung\tvon\tbis\nAnna Lese\tKeller\t${span}\nBert Lese\tKeller\t${span}`,
    `Name\tBemerkung\tvon\tbis\nAnna Lese\tUrlaub\t${span}\nBert Lese\tZA\t${span}`,
    `Name\tSeminar\tvon\tbis\nAnna Lese\tBrandschutz\t${span}`,
    `Name\tAbteilung\tvon\tbis\tTage\nAnna Lese\tKeller\t${span}\t9\nBert Lese\tKeller\t${span}\t9`,
    `Name\tStaplerschein\tvon\tbis\nAnna Lese\tja\t${span}`,
    `Name\tvon\tbis\nAnna Lese\t07:00\t15:30`, `Name\tArt\tvon\tbis\nAnna Lese\tUrlaub\t${at(5)}\t${at(15)}`, `Name\tAbwesenheit\tvon\tbis\nAnna Lese\tKurs\t${at(5)}\t${at(15)}`]) {
    const { columns } = await read(other);
    expect([columns.startDate, columns.fixedTerm], other).toEqual([undefined, undefined]);
  }
});

it('"bis" next to something else than the first day is no end of the job', async () => {
  const day = (n: number) => addDays(toISODate(new Date(), 'Europe/Vienna'), n);
  const at = (n: number) => day(n).split('-').reverse().join('.');
  for (const other of [`Name\tEintritt\tStunden\tUrlaub\tvon\tbis\nAnna Lese\t01.03.2020\t38,5\t25\t${at(5)}\t${at(15)}`, `Name\tEintritt\tBeschäftigungsbewilligung\tbis\nAnna Lese\t01.03.2020\tja\t${at(90)}`, `Name\tEintritt\tProbezeit\tbis\nAnna Lese\t01.03.2020\tja\t${at(15)}`])
    expect((await read(other)).columns.fixedTerm, other).toBeUndefined();
});

it('the shortest list of pickers, also with days that have no year or only a month', async () => {
  const year = Number(toISODate(new Date(), 'Europe/Vienna').slice(0, 4));
  const dates = async (list: string) => {
    const { table, columns } = await read(list);
    return (await post({ table, columns })).rows.map((r: StaffRow) => [r.name, r.startDate, r.fixedTerm]);
  };
  const term = [`${year + 1}-09-01`, `${year + 1}-10-15`];
  expect(await dates(`Erntehelfer ${year + 1}\n\nName\tvon\tbis\nAnna Lese\t01.09.${year + 1}\t15.10.${year + 1}`)).toEqual([['Anna Lese', ...term]]);
  expect(await dates(`Erntehelfer ${year + 1}\n\nName\tTätigkeit\tvon\tbis\tUnterkunft\nAnna Lese\tLese\t01.09.${year + 1}\t15.10.${year + 1}\tja`)).toEqual([['Anna Lese', ...term]]);
  expect(await dates(`Erntehelfer ${year + 1}\n\nName\tvon\tbis\nAnna Lese\t1.9.\t15.10.\nBert Lese\t15.12.\t10.1.`)).toEqual([['Anna Lese', ...term], ['Bert Lese', `${year + 1}-12-15`, `${year + 2}-01-10`]]);
  expect(await dates(`Name\tvon\tbis\nAnna Lese\tSeptember ${year + 1}\tOktober ${year + 1}`)).toEqual([['Anna Lese', `${year + 1}-09-01`, `${year + 1}-10-31`]]);
});

it('hours next to the kind of employment count where the column of the hours is empty', async () => {
  const list = (kinds: string[]) => `Name\tAnmeldung\tStd.\n${kinds.map((k, i) => `${['Ada', 'Bea', 'Cleo', 'Dora', 'Eva', 'Fina', 'Gina'][i]} Neu\t${k}`).join('\n')}`;
  const { table, columns } = await read(list(['VZ\t40', 'TZ 30h\t', 'Teilzeit (25,5 Std.)\t', '20h TZ\t', 'Teilzeit 50 %\t', 'TZ 30h\t32', 'geringfügig 8 Std/Woche\t']));
  const { rows } = await post({ table, columns });
  const full = rows[4].weeklyMinutes * 2;
  expect(rows.map((r: StaffRow) => [r.state, r.weeklyMinutes])).toEqual([['new', 2400], ['new', 1800], ['new', 1530], ['new', 1200], ['new', full / 2], ['new', 1920], ['new', 480]]);
  expect([2310, 2400]).toContain(full);
});

it('a plan with surnames in front and with the kind of work next to the times', async () => {
  await b.addUser('employee', 'Bence Kovács', undefined, null);
  await b.addUser('employee', 'Réka Kovács', undefined, null);
  await b.addUser('employee', 'Ion Popescu', undefined, null);
  const { table, columns } = await read(`Name\tMo\tDi\tMi\tDo\tFr\nKovács Bence\t6-14:30\t6-14:30\t6-14:30\t6-14:30\tfrei\nKovács Réka\tTraktor 6-14:30\tTraktor 6-14:30\t6-14:30 Presse\tKurs 8-12\turlaub\nPopescu Ion\tTraktor 6-14:30\tTraktor 6-14:30\tTraktor 6-14:30\tTraktor 6-14:30\tTraktor 6-14:30\nNagy Zsombor\tKeller 7-15:30\tKeller 7-15:30\tKeller 7-15:30\tKeller 7-15:30\tKeller 7-15:30`);
  const { rows } = await post({ table, columns });
  const at = (days: number[], start: string, end: string, note?: string) => ({ days, start, end, breakMinutes: 30, ...(note && { note }) });
  expect(rows.map((r: { state: string; account?: string; error?: string; times?: unknown; timesOpen?: string }) => [r.state, r.account, r.error, r.times, r.timesOpen])).toEqual([
    ['exists', 'Bence Kovács', undefined, [at([1, 2, 3, 4], '06:00', '14:30')], undefined],
    ['exists', 'Réka Kovács', undefined, [at([1, 2], '06:00', '14:30', 'Traktor'), at([3], '06:00', '14:30', 'Presse')], 'Do Kurs 8-12, Fr urlaub'],
    ['exists', 'Ion Popescu', undefined, [at([1, 2, 3, 4, 5], '06:00', '14:30', 'Traktor')], undefined],
    ['new', undefined, undefined, [at([1, 2, 3, 4, 5], '07:00', '15:30', 'Keller')], undefined],
  ]);
});

it('a day at school in a plan with the kind of work keeps the other days', async () => {
  const k = 'Küche 7-15';
  for (const [days, want] of [[[k, k, 'BS', k, k], [1, 2, 4, 5]], [['BS', k, k, k, k], [2, 3, 4, 5]]] as Array<[string[], number[]]>) {
    const { table, columns } = await read(`Name\tMo\tDi\tMi\tDo\tFr\nLea Lehrling\t${days.join('\t')}\nKarl Koch\t${[k, k, k, k, k].join('\t')}`);
    const row = (await post({ table, columns })).rows[0] as StaffRow;
    expect([row.times?.flatMap((t) => t.days).sort(), row.times?.[0].note, row.timesOpen]).toEqual([want, 'Küche', undefined]);
  }
});

it('two names the other way round are two people where both are in the plan', async () => {
  await b.addUser('employee', 'Peter Thomas', undefined, null);
  const { table, columns } = await read(`Name\tMo\tDi\tMi\nThomas Peter\t6-14\t6-14\t6-14\nPeter Thomas\t8-12\t8-12\t8-12`);
  const { rows } = await post({ table, columns });
  expect(rows[1]).toMatchObject({ state: 'exists', times: [{ start: '08:00', end: '12:00' }] });
  expect(rows[0].state).not.toBe('exists');
});

it('a surname in front is known with a number next to it, too', async () => {
  await b.addUser('employee', 'Zsolt Szabó', undefined, null);
  await b.db.query(`update zt_users set personnel_no = null where name = 'Zsolt Szabó'`);
  const rows = async (name: string) => {
    const { table, columns } = await read(`Nr\tName\tMo\tDi\tMi\n77\t${name}\t6-14\t6-14\t6-14`);
    return (await post({ table, columns })).rows[0] as StaffRow;
  };
  const same = await rows('Zsolt Szabó');
  expect(same.state).not.toBe('new');
  expect((await rows('Szabó Zsolt')).state).toBe(same.state);
});

it('reads the last day of a span, and says what is missing', async () => {
  const day = (n: number) => toISODate(new Date(Date.now() + n * 86_400_000), 'Europe/Vienna');
  const at = (n: number) => day(n).split('-').reverse().join('.');
  const { rows } = await (async () => {
    const { table, columns } = await read(`Name\tEintritt\tProbezeit\tBefristung
A Eins\t${at(-3)}\t${at(-3)}-${at(24)}\t${at(-3)} bis ${at(200)}
B Zwei\t\t1 Monat\t${at(10)}, verlängert bis ${at(300)}
C Drei\t1.9.2020\t30.8.2020\t31.8.2020
D Vier\t\t\tab ${at(10)}
E Fünf\t\t\t31.3.99
F Sechs\t\t\t${at(10)} + 6 Monate`);
    return post({ table, columns });
  })();
  expect(rows.map((r: { state: string; probation: string | null; fixedTerm: string | null; datesLeftOut?: string[] }) => [r.state, r.probation, r.fixedTerm, r.datesLeftOut?.join()])).toEqual([
    ['new', day(24), day(200), undefined],
    ['new', null, day(300), 'Probezeit „1 Monat“ ohne Eintritt nicht berechenbar, wird nicht übernommen'],
    ['new', null, null, 'Befristung war am 31.8.2020 zu Ende, wird nicht übernommen'],
    ['new', null, null, `Befristung „ab ${at(10)}“ nicht lesbar, wird nicht übernommen`],
    ['new', null, null, 'Befristung „31.3.99“ nicht lesbar, wird nicht übernommen'],
    ['new', null, null, `Befristung „${at(10)} + 6 Monate“ nicht lesbar, wird nicht übernommen`],
  ]);
});

it('keeps the first person of a list without headings, whatever is said about their contract', async () => {
  const next = `31.8.${new Date().getUTCFullYear() + 1}`;
  for (const [list, names] of [
    [`Anna Huber, 20 Std, befristet bis ${next}\nPaul Klein, 30 Std`, 'Anna Huber,Paul Klein'],
    ['Anna Huber\tKüche\tbefristet\nPaul Klein\tService\tunbefristet', 'Anna Huber,Paul Klein'],
    [`Anna Huber, 20 Std, Probezeit bis ${next}\nPaul Klein, 30 Std`, 'Anna Huber,Paul Klein'],
    ['Huber, Anna, befristet\nKlein, Paul, unbefristet', 'Anna Huber,Paul Klein'],
    ['Anna Huber\tbefristeter Vertrag\nPaul Klein\tunbefristet', 'Anna Huber,Paul Klein'],
    [`Anna Huber\tVertragsende ${next}\nPaul Klein\t`, 'Anna Huber,Paul Klein'],
    ['Anna Huber\t0664 1234567\tbefristet\nPaul Klein\t0664 7654321\t', 'Anna Huber,Paul Klein'],
    ['Name\tVertrag\tAnmerkung\nPaul Klein\tunbefristet\t\nAnna Huber\tbefristet\tProbezeit', 'Paul Klein,Anna Huber'],
    [`Team Küche\nAnna Huber\tbefristet bis Ende August\nPaul Klein\tbefristet bis ${next}`, 'Anna Huber,Paul Klein'],
  ]) {
    const { table, columns, skip } = await read(list);
    const r = await post({ table, columns, skip });
    expect(r.rows.filter((x: { state: string }) => x.state === 'new').map((x: { name: string }) => x.name).join(), list).toBe(names);
  }
  const typed = await read(`Anna Huber, 20 Std, befristet bis ${next}\nPaul Klein, 30 Std`);
  expect(typed.columns.fixedTerm).toBe(2);
});

it('takes no column away from another field', async () => {
  const fields = async (heads: string, cells: string) => (await read(`${heads}\n${cells}`)).columns;
  expect(await fields('Befristete Mitarbeiter\tStunden', 'Anna Huber\t20')).toMatchObject({ name: 0, weeklyHours: 1 });
  expect(await fields('Mitarbeiter in Probezeit\tEintritt', 'Anna Huber\t1.12.2026')).toMatchObject({ name: 0, startDate: 1 });
  expect(await fields('Name\tEintritt (befristet)', 'Anna Huber\t1.12.2026')).toMatchObject({ name: 0, startDate: 1 });
  expect(await fields('Name\tEintritt / Probezeit bis', 'Anna Huber\t1.12.2026')).toMatchObject({ name: 0, startDate: 1 });
  expect(await fields('Name\tResturlaub bis Vertragsende', 'Anna Huber\t12')).toMatchObject({ name: 0, vacationLeft: 1 });
  expect(await fields('Name\tUrlaubsanspruch bis Vertragsende', 'Anna Huber\t12')).toMatchObject({ name: 0, vacationDays: 1 });
});

it('takes what an hour costs, but no wage by itself', async () => {
  const { table, columns } = await read('Name\tKostensatz\nAnna Huber\t28,50 €\nPaul Klein\t31 €/h\nEva Lang\t');
  expect(columns.hourlyCost).toBe(1);
  await post({ table, columns, dryRun: false });
  expect((await b.db.query<{ x: string }>(`select name || ' ' || coalesce(employment->>'hourlyCost', '–') as x from zt_users where id <> $1 order by name`, [owner])).rows.map((r) => r.x)).toEqual(['Anna Huber 28.5', 'Eva Lang –', 'Paul Klein 31']);
  expect((await read('Name\tStundenlohn\nAnna Huber\t14,20')).columns.hourlyCost).toBeUndefined();
  expect((await read('Name\tKosten je Stunde\tKostenstelle\nAnna Huber\t14,20\t100')).columns.hourlyCost).toBe(1);
  expect((await read('Name\tKostenstelle\nAnna Huber\t100')).columns.hourlyCost).toBeUndefined();
  for (const head of ['Kostensatz', 'Kostensatz (€/h)', 'Kostensatz €', 'Interner Kostensatz', 'Kosten pro Stunde', 'Personalkosten / h', 'Stundenkosten', 'Kostensatz je Std.']) expect((await read(`Name\t${head}\nAnna Huber\t28`)).columns.hourlyCost, head).toBe(1);
  for (const head of ['Kostensatz/Monat', 'Kostensatz pro Tag', 'Kostensatzgruppe', 'Kosten Überstunden pro Monat', 'Reisekosten pro Stunde', 'Kostenträger Stunden', 'Kosten']) expect((await read(`Name\t${head}\nAnna Huber\t28`)).columns.hourlyCost, head).toBeUndefined();
  for (const head of ['Kostenstelle Wochenstunden', 'Kostenstelle (Wochenstunden)']) expect((await read(`Name\t${head}\nAnna Huber\t20`)).columns, head).toMatchObject({ weeklyHours: 1 });
  const wrong = await read('Name\tKostensatz\nBerta Neu\tviel');
  expect((await post({ table: wrong.table, columns: wrong.columns })).rows[0].error).toContain('Kostensatz unklar');
});

describe('who leads whom', () => {
  const people = async () => Object.fromEntries((await b.db.query<{ name: string; role: string; lead: string | null }>(`select u.name, u.role, m.name as lead from zt_users u left join zt_users m on m.id = u.manager_id`)).rows.map((r) => [r.name, [r.role, r.lead]]));
  it('finds the column by its usual names, and never takes it for the person', async () => {
    for (const h of ['Vorgesetzte:r', 'Vorgesetzter', 'Vorgesetzter (Name)', 'Führungskraft', 'Teamleitung', 'Objektleiter', 'Name Vorgesetzte', 'E-Mail Vorgesetzte:r']) expect((await read(`${h};Name;E-Mail\nOlga Inhaber;Anna Huber;anna@firma.at`)).columns, h).toMatchObject({ manager: 0, name: 1, email: 2 });
  });
  it('by name, address or number, also further down in the list; whoever leads somebody gets the role for it', async () => {
    const list = 'Nr.;Name;E-Mail;Vorgesetzte:r\n1;Anna Huber;anna@firma.at;Bauer\n2;Cem Kaya;cem@firma.at;4\n3;Dora Dorn;;bert@firma.at\n4;Bert Bauer;bert@firma.at;Inhaber Olga';
    const { table, columns } = await read(list);
    const preview = await post({ table, columns });
    expect(preview.rows.map((r: { lead?: string; leads?: number }) => [r.lead, r.leads])).toEqual([['Bert Bauer', undefined], ['Bert Bauer', undefined], ['Bert Bauer', undefined], ['Olga Inhaber', 3]]);
    await run(list);
    expect(await people()).toEqual({ 'Olga Inhaber': ['owner', null], 'Anna Huber': ['employee', 'Bert Bauer'], 'Cem Kaya': ['employee', 'Bert Bauer'], 'Dora Dorn': ['employee', 'Bert Bauer'], 'Bert Bauer': ['manager', 'Olga Inhaber'] });
    expect((await b.db.query(`select 1 from zt_audit_log where action = 'user.create' and after->>'name' = 'Anna Huber' and after->>'manager_id' = (select id::text from zt_users where name = 'Bert Bauer')`)).rows).toHaveLength(1);
  });
  it('a name that fits nobody, several or the person keeps nobody out and is said', async () => {
    const r = await run('Nr.;Name;E-Mail;Vorgesetzte:r\n1;Anna Huber;anna@firma.at;Huber\n2;Karl Huber;karl@firma.at;Niemand Da\n3;Eva Ernst;eva@firma.at;Eva Ernst\n4;Ina Iks;ina@firma.at;-');
    expect(states(r)).toEqual([4, 0, 0]);
    expect(r.rows.map((x: { leadNote?: string }) => x.leadNote)).toEqual([expect.stringContaining('„Huber“ passt zu mehreren'), expect.stringContaining('„Niemand Da“ nicht gefunden'), expect.stringContaining('sie selbst'), undefined]);
    expect(Object.values(await people()).filter(([, lead]) => lead)).toEqual([]);
  });
  it('without an address nobody can sign in to decide, and a role somebody has already stays', async () => {
    const eva = await b.addUser('employee', 'Eva Ernst');
    const r = await run('Name;E-Mail;Vorgesetzte:r\nAnna Huber;anna@firma.at;Bert Bauer\nBert Bauer;;\nCem Kaya;cem@firma.at;Eva Ernst');
    expect(r.rows.map((x: { leadNote?: string }) => x.leadNote)).toEqual([undefined, expect.stringContaining('ohne E-Mail'), expect.stringContaining('Rolle')]);
    expect(await people()).toMatchObject({ 'Anna Huber': ['employee', 'Bert Bauer'], 'Bert Bauer': ['employee', null], 'Cem Kaya': ['employee', 'Eva Ernst'], 'Eva Ernst': ['employee', null] });
    expect(eva).toBeTruthy();
  });
});

it('takes "6 Tage" a week, and the end of a season as the last day of work when asked to', async () => {
  const day = (n: number) => toISODate(new Date(Date.now() + n * 86_400_000), 'Europe/Vienna');
  const end = day(90).split('-').reverse().join('.');
  const list = `Name\tStunden\tArbeitstage\tBefristet bis\nAnna Küche\t48\t6 Tage\t${end}\nBert Service\t40\t5\t\nCora Hilfe\t20\t3 Tage\t`;
  const { table, columns } = await read(list);
  expect(columns.workDays).toBe(2);
  expect((await post({ table, columns, byRoster: false, workDays: [1, 2, 3, 4, 5] })).rows.map((r: { state: string; workDays: number[] }) => [r.state, r.workDays.length])).toEqual([['new', 6], ['new', 5], ['error', 5]]);
  expect((await run(list, { byRoster: true, leaveAtTerm: true })).created).toBe(3);
  const { rows } = await b.db.query<{ name: string; employment: Record<string, unknown> }>(`select name, employment from zt_users where id <> $1 order by name`, [owner]);
  expect(rows.map((r) => [r.name, r.employment.targetMode, (r.employment.workDays as number[]).length, r.employment.vacationDaysPerYear, r.employment.endDate])).toEqual([
    ['Anna Küche', 'plan', 6, 30, day(90)],
    ['Bert Service', 'plan', 5, 25, undefined],
    ['Cora Hilfe', 'plan', 3, 15, undefined],
  ]);
});

const list = async (text: string) => {
  const { table, columns } = await read(text);
  return post({ table, columns });
};
it('days with their length keep their days when the length could mean the week', async () => {
  const t = await list(`Name\tWochenstunden\tArbeitstage
Anna Neun\t18\tDi, Do 9 h
Bea Zehn\t20\tMo, Di 10 h
Cora Mittag\t40\tMo-Fr 7-12/13-16
Dana Zwei\t20\tDi, Do 7-12/13-18
Eva Uhr\t22,5\tMo, Mi, Fr 7.30 h
Fee Woche\t15\tMo, Mi, Fr 15 Std`);
  expect(t.rows.map((r: { state: string; workDays: number[]; vacationDays: number; weeklyMinutes: number; datesLeftOut?: string[] }) => [r.state, r.workDays.join(''), r.vacationDays, r.weeklyMinutes, r.datesLeftOut ?? []])).toEqual([
    ['new', '24', 10, 1080, []],
    ['new', '12', 10, 1200, []],
    ['new', '12345', 25, 2400, []],
    ['new', '24', 10, 1200, []],
    ['new', '135', 15, 1350, []],
    ['new', '135', 15, 900, []],
  ]);
});
it('without hours for the week it asks where a length could be of the day or of the week', async () => {
  const t = await list(`Name\tArbeitstage
Anna Klar\tMo, Mi, Fr 5 Std
Bea Woche\tMo, Mi, Fr 15 Std
Cora Unklar\tDi, Do 10 Std
Dana Wechsel\tMo-Fr 6-14 / 14-22
Eva Komma\tMo-Fr 38.30 h`);
  expect(t.rows.map((r: { state: string; weeklyMinutes: number; error?: string }) => [r.state, r.error ?? r.weeklyMinutes])).toEqual([
    ['new', 900],
    ['new', 900],
    ['error', 'Wochenstunden fehlen: „Di, Do 10 Std“ sagt nicht, ob ein Tag oder die Woche gemeint ist'],
    ['error', 'Wochenstunden fehlen: „Mo-Fr 6-14 / 14-22“ sagt nicht, wie lang die Tage sind'],
    ['error', 'Wochenstunden fehlen: „Mo-Fr 38.30 h“ kann 38:30 oder 38:18 Stunden heißen'],
  ]);
});

it('reads the list of an office: titles, balance, all-in and the end of a contract', async () => {
  const text = `Name\tE-Mail\tZeitguthaben\tVorgesetzte/r\tVertrag\tKostensatz
DI Jakob Steiner\tsteiner@plan.at\t\t\tAll-in\t78,00
Miriam Auer, MSc\tauer@plan.at\t+34:15\t\t\t64,50
Lukas Brandl\tbrandl@plan.at\t12,25\tJakob Steiner\tunbefristet\t49
Emir Hadzic\themir@plan.at\t-4,5\tAuer\tbefristet bis 30.9.2096\t47
Paul Reiter, 8 Std\treiter@plan.at\t\tDipl.-Ing. Steiner Jakob\tgeringfügig\t24
Eva Kurz\tkurz@plan.at\t\t\tbefristet bis 30.9.${Number(TODAY.slice(0, 4)) + 1}\t24`;
  const { columns } = await read(text);
  expect(columns).toMatchObject({ balance: 2, allIn: 4, fixedTerm: 4 });
  const t = await list(text);
  type R = { name: string; openingBalanceMinutes: number; allIn: boolean; lead?: string; fixedTerm: string | null; datesLeftOut?: string[] };
  expect(t.rows.map((r: R) => [r.openingBalanceMinutes, r.allIn, r.lead ?? null, r.fixedTerm, r.datesLeftOut ?? []])).toEqual([
    [0, true, null, null, []],
    [2055, false, null, null, []],
    [735, false, 'DI Jakob Steiner', null, []],
    [-270, false, 'Miriam Auer, MSc', null, ['Befristung „befristet bis 30.9.2096“ nicht lesbar, wird nicht übernommen']],
    [0, false, 'DI Jakob Steiner', null, ['„geringfügig“ aus „Vertrag“ wird nicht übernommen']],
    [0, false, null, `${Number(TODAY.slice(0, 4)) + 1}-09-30`, []],
  ]);
  await run(text);
  const made = (await b.db.query<{ name: string; employment: { allIn: boolean } }>(`select name, employment from zt_users where name like '%Steiner' or name = 'Paul Reiter' order by name`)).rows;
  expect(made.map((u) => u.employment.allIn)).toEqual([true, false]);
});
it('a column of its own says who has an all-in contract', async () => {
  const t = await list('Name\tWochenstunden\tAll-In\nAnna Ja\t40\tja\nBea Nein\t40\tnein\nCora Kreuz\t40\tx\nDana Leer\t40\t');
  expect(t.rows.map((r: { allIn: boolean }) => r.allIn)).toEqual([true, false, true, false]);
  // what somebody earns or a remark is no contract
  expect((await read('Name\tAnmerkung\nAnna Ja\tkein All-in\nBea Nein\tneu')).columns.allIn ?? null).toBeNull();
});

it('opening hours with a longer break: what is missing to the hours of the week is the break of the long days', async () => {
  const t = await list(`Name\tArbeitszeit\tStunden/Woche
Anna Wolf\tFr 9-18\t8
Mirjana Petrovic\tMi 12-20, Do 12-20, Sa 8-14\t20
Yvonne Berger\tDi-Fr 9-18, Sa 8-13\t38,5
Selma Kaya\tDi-Fr 9-18, Sa 8-13\t39
Bea Zuviel\tMo-Fr 8-18\t25
Cora Kurz\tMo-Fr 8-13\t24`);
  type R = { dayHours?: Record<number, number>; pause?: number; datesLeftOut?: string[] };
  expect(t.rows.map((r: R) => [r.dayHours ?? null, r.pause ?? null, r.datesLeftOut?.length ?? 0])).toEqual([
    [null, 60, 0],
    [{ 3: 420, 4: 420, 6: 360 }, 60, 0],
    // 37 and a half minutes: whole ones, and the week is as in the contract
    [{ 2: 503, 3: 503, 4: 502, 5: 502, 6: 300 }, 38, 0],
    [{ 2: 510, 3: 510, 4: 510, 5: 510, 6: 300 }, null, 0], // half an hour, as the law has it
    [null, null, 1],
    [null, null, 1],
  ]);
});

it('a day of vocational school is a day of work, and the list says where it belongs', async () => {
  const t = await list(`Name\tArbeitszeit\tStunden/Woche
Lea Hofbauer\tDi-Sa, Berufsschule Mi\t40
Max Lehrling\tDi, Do-Sa (Mi Berufsschule)\t40
Ina Woche\tMo-Fr, Berufsschule geblockt\t40`);
  type R = { state: string; workDays: number[]; away?: unknown; datesLeftOut?: string[] };
  const school = { type: 'training', from: TODAY, to: null, weekdays: [3] };
  expect(t.rows.map((r: R) => [r.state, r.workDays, r.away ?? null, r.datesLeftOut ?? []])).toEqual([
    ['new', [2, 3, 4, 5, 6], school, []],
    ['new', [2, 3, 4, 5, 6], school, []],
    ['new', [1, 2, 3, 4, 5], null, ['Berufsschule in Blöcken: bitte als Abwesenheit eintragen, sobald die Wochen feststehen']],
  ]);
  const roster = await list('Name\tArbeitszeit\tStunden/Woche\nLea Hofbauer\tDienstplan, Berufsschule Mi\t40');
  expect(roster.rows[0]).toMatchObject({ byRoster: true, away: school });
});

it('who is on parental leave until a day is read wherever it stands', async () => {
  const next = Number(TODAY.slice(0, 4)) + 1;
  const t = await list(`Name\tStunden/Woche\tEintritt\tTelefon\tAnmerkung
Anna Wolf\t8\t1.10.2020\tdzt. Karenz bis 15.3.${next}\t
Bea Zurück\t20\t1.10.2020\t0664 1112229\tKarenz bis 15.3.2022
Cora Offen\t20\t1.10.2020\t0664 1112228\tin Karenz
Dana Klar\t20\t1.10.2020\t0664 1112227\tKarenzvertretung bis 30.6.${next}
Eva Bald\t20\t1.10.2020\t\tKarenz ab 1.5.${next}
Fea Ganz\t20\t1.10.2020\t\tKarenz 1.5.${next - 2} – 30.4.${next}
Gerda Lang\t20\t1.10.2020\t\tseit 1.5.${next - 2} in Karenz`);
  type R = { away?: unknown; phoneUnread?: string; datesLeftOut?: string[] };
  expect(t.rows.map((r: R) => [r.away ?? null, r.phoneUnread ?? null, r.datesLeftOut ?? []])).toEqual([
    [{ type: 'unpaid', from: TODAY, to: `${next}-03-15` }, null, []],
    [null, null, []],
    [{ type: 'unpaid', from: TODAY, to: null }, null, []],
    [null, null, []],
    [{ type: 'unpaid', from: `${next}-05-01`, to: null }, null, []],
    [{ type: 'unpaid', from: TODAY, to: `${next}-04-30` }, null, []],
    [{ type: 'unpaid', from: TODAY, to: null }, null, []],
  ]);
});

it('reads the list of a workshop: surnames in front, two parts of the day, and no overtime as the hours of the week', async () => {
  const text = `Nr.\tName\tFunktion\tArbeitszeit\tWStd\tÜStd
1\tHuber Franz\tWerkstattmeister\tMo-Do 7:00-12:00 u. 13:00-16:45, Fr 7:00-12:30\t40,5\t22,5
2\tKovács Gábor\tKfz-Techniker\tMo-Do 7:00-12:00 u. 13:00-16:45, Fr 7:00-10:30\t38,5\t-3
3\tSteiner Markus\tKfz-Techniker\twie Huber\t38,5\t0
4\tBauer Karin\tBüro\tMo u. Do 8-12\t8\t`;
  const { columns } = await read(text);
  expect(columns).toMatchObject({ name: 1, workDays: 3, weeklyHours: 4 });
  const t = await list(text);
  type R = { state: string; name: string; weeklyMinutes: number; workDays: number[]; dayHours?: Record<number, number> };
  expect(t.rows.map((r: R) => [r.state, r.name, r.weeklyMinutes, r.workDays, r.dayHours ?? null])).toEqual([
    ['new', 'Franz Huber', 2430, [1, 2, 3, 4, 5], { 1: 525, 2: 525, 3: 525, 4: 525, 5: 330 }],
    ['new', 'Gábor Kovács', 2310, [1, 2, 3, 4, 5], { 1: 525, 2: 525, 3: 525, 4: 525, 5: 210 }],
    ['new', 'Markus Steiner', 2310, [1, 2, 3, 4, 5], null],
    ['new', 'Karin Bauer', 480, [1, 4], null],
  ]);
  // "wie Huber" are the times of Huber, and they don't make the 38.5 hours of this line
  expect(t.rows[2].datesLeftOut).toEqual([expect.stringMatching(/^Zeiten „Mo-Do 7:00-12:00 u\. 13:00-16:45, Fr 7:00-12:30“ ergeben nicht 38:30 h/)]);
});

it('turns names round only where the whole list has the surname in front', async () => {
  const names = async (...x: string[]) => (await list(`Name\tStunden\n${x.map((n) => `${n}\t20`).join('\n')}`)).rows.map((r: { name: string }) => r.name);
  expect(await names('Huber Franz', 'Yılmaz Xaver', 'Bauer Karin')).toEqual(['Franz Huber', 'Xaver Yılmaz', 'Karin Bauer']);
  expect(await names('Huber Franz', 'Karin Bauer')).toEqual(['Huber Franz', 'Karin Bauer']);
  expect(await names('Paul Klein', 'Otto Franz', 'Mia Lang')).toEqual(['Paul Klein', 'Otto Franz', 'Mia Lang']);
  expect(await names('Huber Franz')).toEqual(['Huber Franz']);
});

const on = (n: number) => toISODate(new Date(Date.now() + n * 86_400_000), 'Europe/Vienna').split('-').reverse().join('.');
it('reads the list of an installer: "detto", a balance by its short name, and who has left', async () => {
  const text = `Pers.Nr.\tZuname\tVorname\tTätigkeit\tStd/Wo\tAZ\tStd.Lohn\tZA-Konto
1\tPichler\tAndreas\tObermonteur\t38,5\tMo-Do 7-16, Fr 7-11:30\t21,40\t+23,5
2\tJovanović\tDejan\tMonteur\t38,5\tdetto\t18,95\t-4
3\tDemir\tCan\tHelfer\t38,5\tw.o.\t15,20\t0
4\tFuchs\tLukas\tLehrling 2.Lj.\t38,5\tMo-Do 7-16, Fr 7-11:30 (BS Di)\t\t
5\tHolzer\tMartin\tMonteur (ausgetr. ${on(-30)})\t38,5\tMo-Do 7-16, Fr 7-11:30\t19,10\t0
6\tMoser\tEva\tBüro, ausgetreten\t20\tMo-Do 8-13\t19,10\t0
7\tLang\tPaul\tMonteur, geht in Pension ${on(60)}\t38,5\tdetto\t19,10\t`;
  const { table, columns, skip } = await read(text);
  expect(columns).toMatchObject({ weeklyHours: 4, workDays: 5, balance: 7 });
  expect(skip).toEqual([4, 5]);
  const t = await post({ table, columns, skip });
  type R = { state: string; name: string; workDays: number[]; openingBalanceMinutes: number; dayHours?: Record<number, number> };
  const full = { 1: 510, 2: 510, 3: 510, 4: 510, 5: 270 };
  expect(t.rows.filter((r: R) => r.state !== 'skipped').map((r: R) => [r.state, r.name, r.workDays, r.dayHours ?? null, r.openingBalanceMinutes])).toEqual([
    ['new', 'Andreas Pichler', [1, 2, 3, 4, 5], full, 1410],
    ['new', 'Dejan Jovanović', [1, 2, 3, 4, 5], full, -240],
    ['new', 'Can Demir', [1, 2, 3, 4, 5], full, 0],
    ['new', 'Lukas Fuchs', [1, 2, 3, 4, 5], full, 0],
    // the line above this one is somebody who works Monday to Thursday
    ['new', 'Paul Lang', [1, 2, 3, 4], null, 0],
  ]);
});

it('a day of leaving that is over leaves the line out, one ahead does not', async () => {
  const { skip } = await read(`Name\tStunden\tAustritt\tAnmerkung\nAnna Huber\t20\t${on(-3)}\t\nBert Bauer\t20\t${on(20)}\t\nCem Kaya\t20\t\tseit Mai da\nDora Ausgetreten\t20\t\t`);
  expect(skip).toEqual([0]);
});

it('knows somebody again whose name has a title here and none in the list', async () => {
  await b.db.query(`update zt_users set name = 'Ing. Thomas Wagner', personnel_no = null where id = $1`, [owner]);
  const r = await list('Nr\tName\tStunden\n101\tThomas Wagner\t38,5');
  await b.db.query(`update zt_users set name = 'Olga Inhaber' where id = $1`, [owner]);
  expect(r.rows[0]).toMatchObject({ state: 'error', error: expect.stringContaining('Ing. Thomas Wagner gibt es schon') });
});

it('a building company: the short and the long week in turn, once it is said which one this is', async () => {
  const LIST = 'Name\tWochenstunden\tArbeitstage\nAnton Maurer\t39\tkurze/lange Woche\nBence Maurer\t39\tjeden 2. Freitag frei\nClara Kanzlei\t20\tMo-Do';
  const { table, columns } = await read(LIST);
  const preview = await post({ table, columns });
  expect(preview.rows.map((r: { state: string; weeks?: { first: object; second: object }; vacationDays: number }) => [r.state, r.weeks && [r.weeks.first, r.weeks.second], r.vacationDays])).toEqual([
    ['new', [{ 1: 540, 2: 540, 3: 540, 4: 540, 5: 360 }, { 1: 540, 2: 540, 3: 540, 4: 540 }], 22.5],
    ['new', [{ 1: 540, 2: 540, 3: 540, 4: 540, 5: 360 }, { 1: 540, 2: 540, 3: 540, 4: 540 }], 22.5],
    ['new', undefined, 20],
  ]);
  const unsaid = await b.call(route.POST, { body: { table, columns, dryRun: false } });
  expect([unsaid.status, unsaid.body.error]).toEqual([400, 'Bitte angeben, ob diese Woche die lange oder die kurze ist.']);
  const of = async (longWeek: boolean) => {
    await b.db.query(`delete from zt_users where id <> $1`, [owner]);
    await run(LIST, { longWeek });
    const { rows } = await b.db.query<{ name: string; employment: Employment }>(`select name, employment from zt_users where id <> $1 order by name`, [owner]);
    expect(rows[0].employment).toMatchObject({ weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5] });
    expect(rows[2].employment.weeks).toBeUndefined();
    return rows.slice(0, 2).map((r) => [contractOn(r.employment, TODAY).weeklyMinutes, contractOn(r.employment, addDays(TODAY, 7)).weeklyMinutes]);
  };
  expect(await of(true)).toEqual([[2520, 2160], [2520, 2160]]);
  expect(await of(false)).toEqual([[2160, 2520], [2160, 2520]]);
});

it('a building company: crews are departments, and "ZA" with a sign is the time account', async () => {
  const rows = async (za: string[]) => {
    const { table, columns } = await read(`Name\tStd\tPartie\tZA\nFranz Gruber\t39\tPartie 1\t${za[0]}\nIvan Maurer\t39\tPartie 2\t${za[1]}`);
    return (await post({ table, columns })).rows.map((r: { department: string | null; openingBalanceMinutes: number }) => [r.department, r.openingBalanceMinutes]);
  };
  expect(await rows(['+31,5', '-3'])).toEqual([['Partie 1', 1890], ['Partie 2', -180]]);
  // may be days, or a yes
  expect(await rows(['2', '0'])).toEqual([['Partie 1', 0], ['Partie 2', 0]]);
  expect(await rows(['ja', 'nein'])).toEqual([['Partie 1', 0], ['Partie 2', 0]]);
});

it('three weeks in turn go by the roster, and the list says so', async () => {
  const { table, columns } = await read('Name\tStd\tArbeitszeit\nGábor Horváth\t39\tlange/lange/kurze Woche\nIvan Maurer\t39\tkurze/lange Woche');
  const rows = (await post({ table, columns })).rows;
  expect(rows[0].error).toBe('Drei Wochen im Wechsel gehen nur nach Dienstplan. Schreib „Dienstplan“ in die Spalte');
  expect(rows[1].state).toBe('new');
});

it('a care service: vacation stands in hours, and a day of it is as long as a day of that person', async () => {
  const LIST = ['Nachname;Vorname;Wochenstd.;Dienste;Url.Anspr. h;Resturlaub h;+/- Std', 'Berger;Ines;37;laut Dienstplan;185;64;+12,25', 'Novak;Jana;30;laut DP;150;22,5;-6,5', 'Özdemir;Aylin;20;Mo-Fr vormittags;100;30;3,75', 'Winkler;Paul;10,5;Sa/So;52,5;10;0'].join('\n');
  const { table, columns } = await read(LIST);
  const r = (await post({ table, columns })).rows;
  expect(r.map((x: { error?: string }) => x.error)).toEqual([undefined, undefined, undefined, undefined]);
  expect(r.map((x: { weeklyMinutes: number; vacationDays: number; vacationLeft: number; openingBalanceMinutes: number }) => [x.weeklyMinutes, x.vacationDays, x.vacationLeft, x.openingBalanceMinutes])).toEqual([[2220, 25, 8.65, 735], [1800, 25, 3.75, -390], [1200, 25, 7.5, 225], [630, 10, 1.9, 0]]);
  expect(r.every((x: { vacationInHours?: boolean }) => x.vacationInHours)).toBe(true);
  // in the cell it counts as well, and days stay days
  const cells = await read('Name;Wochenstunden;Resturlaub\nAnna Ast;40;64 h\nBert Baum;40;12,5\nCem Chaos;40;12 Tage');
  expect((await post({ table: cells.table, columns: cells.columns })).rows.map((x: { vacationLeft: number; vacationInHours?: boolean }) => [x.vacationLeft, !!x.vacationInHours])).toEqual([[8, true], [12.5, false], [12, false]]);
  // nobody has that many days
  const many = await read('Name;Wochenstunden;Resturlaub\nAnna Ast;40;185');
  expect((await post({ table: many.table, columns: many.columns })).rows[0].error).toBe('185 Tage Resturlaub sind sehr viel. Sind es Stunden, schreib „185 h“');
});

it('a security company: duties without days, and people who only come when they are called', async () => {
  const LIST = ['Pers.Nr.;Name;Funktion;Wochenstunden;Dienste;Abteilung', '11;Kovac Dragan;Wachorgan;48;12-Std-Dienste;Bewachung', '12;Huber Franz;Revierfahrer;40;Nachtdienst;Revier', '13;Steiner Lisa;Disponentin;38,5;Mo-Do 8-17, Fr 8-14:30;Büro', '14;Pichler Max;Ordner;fallweise;nach Bedarf;Event', '15;Maier Eva;Ordnerin;n. Bedarf;;Event'].join('\n');
  const { table, columns } = await read(LIST);
  const r = (await post({ table, columns })).rows;
  expect(r.map((x: { error?: string }) => x.error)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  expect(r.map((x: { weeklyMinutes: number; byRoster: boolean }) => [x.weeklyMinutes, x.byRoster])).toEqual([[2880, true], [2400, true], [2310, false], [0, true], [0, true]]);
  // more than 40 hours a week are normal hours only with readiness, and that is for the company to say
  const stored = async (name: string) => (await b.db.query<{ employment: { readinessWeekMinutes?: number } }>(`select employment from zt_users where org_id = $1 and name = $2`, [b.orgId, name])).rows[0]?.employment.readinessWeekMinutes;
  await post({ table, columns, readiness: true, dryRun: false });
  expect([await stored('Dragan Kovac'), await stored('Franz Huber')]).toEqual([2880, undefined]);
});

it('papers with an end become qualifications, so that somebody is reminded before they run out', async () => {
  const LIST = ['Name;Wochenstunden;Ausweis gültig bis;Staplerschein;Erste Hilfe bis;Visum bis;Befristet bis;Spind', 'Anna Ast;40;31.12.2027;ja;;31.1.2028;;4', 'Bert Baum;40;30.6.2027;nein;März 2028;;;7', 'Cora Cut;40;;x;abgelaufen;;31.12.2027;9'].join('\n');
  const { table, columns, qualifications } = await read(LIST);
  // nothing is made of a residence permit, and a fixed term has its own field
  expect(qualifications.map((i: number) => table.headers[i])).toEqual(['Ausweis gültig bis', 'Staplerschein', 'Erste Hilfe bis']);
  const r = await post({ table, columns, qualifications });
  expect(r.rows.map((x: { qualifications?: unknown }) => x.qualifications)).toEqual([
    [{ name: 'Ausweis', until: '2027-12-31' }, { name: 'Staplerschein', until: null }],
    [{ name: 'Ausweis', until: '2027-06-30' }, { name: 'Erste Hilfe', until: '2028-03-31' }],
    [{ name: 'Staplerschein', until: null }],
  ]);
  expect(r.rows[2].datesLeftOut).toContain('Erste Hilfe „abgelaufen“ ist kein Datum, wird nicht übernommen');
  await b.db.query(`insert into zt_qualifications (org_id, name) values ($1, 'staplerschein')`, [b.orgId]);
  await post({ table, columns, qualifications, dryRun: false });
  const held = await b.db.query(`select u.name, q.name as what, h.valid_until as until from zt_user_qualifications h join zt_users u on u.id = h.user_id join zt_qualifications q on q.id = h.qualification_id where h.org_id = $1 order by 1, lower(q.name)`, [b.orgId]);
  expect(held.rows).toEqual([
    { name: 'Anna Ast', what: 'Ausweis', until: '2027-12-31' },
    { name: 'Anna Ast', what: 'staplerschein', until: null },
    { name: 'Bert Baum', what: 'Ausweis', until: '2027-06-30' },
    { name: 'Bert Baum', what: 'Erste Hilfe', until: '2028-03-31' },
    { name: 'Cora Cut', what: 'staplerschein', until: null },
  ]);
  expect((await b.db.query(`select 1 from zt_audit_log where org_id = $1 and action = 'qualification.set'`, [b.orgId])).rows.length).toBe(5);
  // left out when nobody wants them
  const other = await read(LIST.replaceAll(/Anna Ast|Bert Baum|Cora Cut/g, (n) => `${n} Zwei`));
  expect((await post({ table: other.table, columns: other.columns })).rows.every((x: { qualifications?: unknown }) => x.qualifications === undefined)).toBe(true);
});

describe('vacation counted on other days than those of the person', () => {
  const days = (r: { rows: Array<{ vacationDays: number; vacationLeft: number | null }> }) => r.rows.map((x) => [x.vacationDays, x.vacationLeft]);
  it('25 days for somebody with three days a week would be eight weeks: asks, and converts both columns', async () => {
    const { table, columns } = await read('Name\tArbeitstage\tUrlaubsanspruch\tResturlaub\nAnna Voll\tMo-Fr\t25\t12\nBernd Drei\tMo, Mi, Fr\t25\t6\nGerda Vier\tDi-Fr\t25\t-2\nRosa Plan\tDienstplan\t25\t5');
    const asIs = await post({ table, columns });
    expect(asIs.askVacation).toBe(true);
    expect(days(asIs)).toEqual([[25, 12], [25, 6], [25, -2], [25, 5]]);
    expect(days(await post({ table, columns, vacationBasis: 5 }))).toEqual([[25, 12], [15, 3.6], [20, -1.6], [25, 5]]);
    expect(days(await post({ table, columns, vacationBasis: 'own' }))).toEqual(days(asIs));
    // nothing is saved on a guess
    await expect(post({ table, columns, dryRun: false })).rejects.toThrow(/Urlaubstage/);
  });
  it('30 for everybody are weekdays up to Saturday in many lists', async () => {
    const { table, columns } = await read('Name\tArbeitstage\tUrlaubsanspruch\nAnna Voll\tMo-Fr\t30\nGerda Vier\tMo-Do\t30');
    const r = await post({ table, columns });
    expect(r.askVacation).toBe(true);
    expect(days(await post({ table, columns, vacationBasis: 6 }))).toEqual([[25, null], [20, null]]);
  });
  it('does not ask where the days fit, in weeks or hours, or with six weeks after 25 years', async () => {
    const asks = async (text: string) => (await post(await read(text))).askVacation;
    expect(await asks('Name\tArbeitstage\tUrlaubsanspruch\nAnna Voll\tMo-Fr\t25\nGerda Vier\tMo-Do\t20\nPaula Lang\tMo-Fr\t30')).toBe(false);
    expect(await asks('Name\tArbeitstage\tUrlaubsanspruch\nGerda Vier\tMo-Do\t5 Wochen')).toBe(false);
    expect(await asks('Name\tArbeitstage\tEintritt\tUrlaubsanspruch\nPaula Lang\tMo-Fr\t01.03.1995\t30')).toBe(false);
    expect(await asks('Name\tArbeitstage\nGerda Vier\tMo-Do')).toBe(false);
  });
});

it('the job of each person can become a qualification, so that the roster can ask for one', async () => {
  const { table, columns, qualifications, jobs } = await read('Name;Funktion;Staplerschein\nAnna Berger;aHPh;ja\nBernd Cerny;ahph;nein\nClara Dorn;PKA;\nDora Leer;;');
  expect([jobs, qualifications]).toEqual([[1], [2]]);
  // offered, but only taken over when somebody wants it
  const held = (r: { rows: Array<{ qualifications?: Array<{ name: string }> }> }) => r.rows.map((x) => x.qualifications?.map((q) => q.name) ?? []);
  expect(held(await post({ table, columns, qualifications }))).toEqual([['Staplerschein'], [], [], []]);
  expect(held(await post({ table, columns, qualifications: [1, 2] }))).toEqual([['aHPh', 'Staplerschein'], ['ahph'], ['PKA'], []]);
  await post({ table, columns, qualifications: [1], dryRun: false });
  expect((await b.db.query<{ name: string; n: number }>(`select q.name, count(*)::int as n from zt_user_qualifications h join zt_qualifications q on q.id = h.qualification_id join zt_users u on u.id = h.user_id where h.org_id = $1 and u.name in ('Anna Berger', 'Bernd Cerny', 'Clara Dorn') group by 1 order by lower(q.name)`, [b.orgId])).rows).toEqual([{ name: 'aHPh', n: 2 }, { name: 'PKA', n: 1 }]);
  // numbers, or a different text for everybody, are no jobs to plan by
  expect((await read('Name;Position\nAnna Berger;1\nBernd Cerny;2')).jobs).toEqual([]);
  expect((await read(`Name;Tätigkeit\n${Array.from({ length: 14 }, (_, i) => `Person ${'abcdefghijklmn'[i]}x;macht ${'abcdefghijklmn'[i]}`).join('\n')}`)).jobs).toEqual([]);
});

it('the end of a season is the end of the contract and no qualification', async () => {
  for (const heading of ['Saison bis', 'Saisonende', 'Ende der Saison', 'Saison endet am']) {
    const { table, columns, qualifications } = await read(`Name\t${heading}\nIvan Petrovic\t30.11.2031\nJosef Huber\t`);
    expect([heading, columns.fixedTerm, qualifications]).toEqual([heading, 1, []]);
    expect((await post({ table, columns })).rows.map((r: { fixedTerm: string | null }) => r.fixedTerm)).toEqual(['2031-11-30', null]);
  }
  expect((await read('Name\tSaison\tSaisonstart\nIvan Petrovic\tSommer\t01.03.2031')).columns.fixedTerm).toBeUndefined();
});

describe('people hired by the day', () => {
  const preview = async (text: string) => {
    const { table, columns } = await read(text);
    return post({ table, columns });
  };
  it.each([
    ['in a column of its own', 'Name;Wochenstunden;Beschäftigung\nAnna Lang;38,5;Vollzeit\nBora Kaya;;fallweise beschäftigt'],
    ['instead of hours', 'Name;Wochenstunden\nAnna Lang;38,5\nBora Kaya;fallweise'],
    ['instead of days', 'Name;Arbeitstage\nAnna Lang;Mo-Fr\nBora Kaya;Fallweise'],
  ])('%s', async (_, text) => {
    const { rows } = await preview(text);
    expect(rows[0].casual).toBeUndefined();
    expect(rows[1]).toMatchObject({ state: 'new', casual: true, weeklyMinutes: 0, byRoster: true, usualHours: false });
  });
  it('are not those who come when they are needed', async () => {
    expect((await preview('Name;Wochenstunden\nBora Kaya;nach Bedarf')).rows[0]).toMatchObject({ weeklyMinutes: 0, byRoster: true });
    expect((await preview('Name;Wochenstunden\nBora Kaya;nach Bedarf')).rows[0].casual).toBeUndefined();
    // what is left in hours counts in days of a full week
    const left = await preview('Name;Std;Tage;Resturlaub (Std)\nJan Ott;;nach Bedarf;0\nMia Berger;;nach Bedarf;16');
    expect(left.rows.map((r: Record<string, unknown>) => [r.weeklyMinutes, r.vacationLeft, r.error])).toEqual([[0, 0, undefined], [0, 2, undefined]]);
  });
  it('nobody gets a full week whose days say they come when needed', async () => {
    const { rows } = await preview('Name;Std;Tage\nAnna Lang;38,5;Mo-Fr\nJan Ott;;nach Bedarf\nPetra Novak;20;nach Bedarf\nMia Berger;;nach Dienstplan');
    expect(rows.slice(1).map((r: StaffRow) => [r.weeklyMinutes, r.usualHours, r.byRoster])).toEqual([[0, false, true], [1200, false, true], [2400, true, true]]);
  });
  it.each(['geringfügig', 'geringfügig beschäftigt', 'GfB geringfügig', 'Geringfügige'])('%s is told, because the roster can warn of the limit', async (kind) => {
    const { rows } = await preview(`Name;Std;Anstellung\nAnna Lang;20;Teilzeit\nAmir Saric;8;${kind}`);
    expect(rows.map((r: StaffRow) => !!r.marginal)).toEqual([false, true]);
  });
  it('a column that only says how somebody is employed needs no place of its own', () => {
    for (const s of ['Vollzeit', 'teilzeit', 'fallweise beschäftigt', 'geringfügig', 'VZ', 'TZ']) expect(isKind(s), s).toBe(true);
    for (const s of ['Leasing', 'Karenzvertretung', 'Vollzeit ab März', 'Service']) expect(isKind(s), s).toBe(false);
  });
  it('keep that in the contract', async () => {
    await run('Name;Wochenstunden\nFanny Fallweise;fallweise');
    const { rows } = await b.db.query<{ employment: { casual?: boolean } }>(`select employment from zt_users where org_id = $1 and name = 'Fanny Fallweise'`, [b.orgId]);
    expect(rows[0].employment.casual).toBe(true);
  });
});

it('a haulier: when the tour begins, a night across midnight, and only part of the day', async () => {
  const { table, columns } = await read('Name;Std;Dienstzeit\nCem Yilmaz;40;Mo-Fr ab 4:00\nPaul Steger;25;Mo-Fr 22:00-03:00\nOtto Bauer;20;vormittags\nDejan Maric;30;4-Tage-Woche\nIda Nacht;;Mo-Do 21:30-6:00');
  const { rows } = await post({ table, columns });
  expect(rows.map((r: Record<string, unknown>) => [r.name, r.weeklyMinutes, r.workDays, r.error])).toEqual([
    ['Cem Yilmaz', 2400, [1, 2, 3, 4, 5], undefined],
    ['Paul Steger', 1500, [1, 2, 3, 4, 5], undefined],
    ['Otto Bauer', 1200, [1, 2, 3, 4, 5], undefined],
    ['Dejan Maric', 1800, [1, 2, 3, 4, 5], 'Welche Tage? Schreib z. B. Mo–Do oder Dienstplan („4-Tage-Woche“)'],
    ['Ida Nacht', 1920, [1, 2, 3, 4], undefined],
  ]);
  expect(rows[1].datesLeftOut).toBeUndefined();
});

it('asks whether the rest of truck drivers holds for those with a driver card, and only for them', async () => {
  const LIST = ['Name;Wochenstunden;Funktion;Führerschein bis;C95 bis;Fahrerkarte gültig bis', 'Cem Yilmaz;40;Lenker;30.11.2029;30.6.2029;', 'Ion Popescu;40;Fernverkehr;;;14.3.2029', 'Dejan Maric;40;LKW-Fahrer;;;', 'Lisa Gruber;40;Disposition;31.1.2030;–;nein', 'Otto Bauer;40;Lager;;;keine'].join('\n');
  const { table, columns } = await read(LIST);
  const { rows } = await post({ table, columns });
  expect(rows.filter((r: StaffRow) => r.driver).map((r: StaffRow) => r.name)).toEqual(['Cem Yilmaz', 'Ion Popescu', 'Dejan Maric']);
  const drivers = async () => (await b.db.query<{ name: string }>(`select name from zt_users where employment->>'euDriver' = 'true' order by name`)).rows.map((r) => r.name);
  await post({ table, columns, dryRun: false });
  expect(await drivers()).toEqual([]);
  await b.db.query(`delete from zt_users where id <> $1`, [owner]);
  await post({ table, columns, drivers: true, dryRun: false });
  expect(await drivers()).toEqual(['Cem Yilmaz', 'Dejan Maric', 'Ion Popescu']);
});

it('asks for the hours of whoever works half days, instead of taking a full week', async () => {
  const { table, columns } = await read('Name;Std;Dienstzeit\nIda Halb;;halbtags\nOtto Frueh;;Mo-Fr vormittags\nUwe Kurz;20;halbtags\nEva Voll;;ab 6:00\nPia Tipp;;Mo-Fr 33:00-6:00');
  const { rows } = await post({ table, columns });
  expect(rows.map((r: StaffRow) => [r.name, r.error ? r.error.slice(0, 22) : r.weeklyMinutes])).toEqual([['Ida Halb', 'Wochenstunden fehlen: '], ['Otto Frueh', 'Wochenstunden fehlen: '], ['Uwe Kurz', 1200], ['Eva Voll', 2400], ['Pia Tipp', 'Arbeitstage unklar, z.']]);
});
it('knows the usual names of truck and bus drivers, and a card that somebody does not have', async () => {
  const jobs = ['Autobuslenker', 'Linienbuslenkerin', 'Omnibusfahrer', 'Fernfahrer', 'Sattelzugfahrer', 'Lastwagenfahrer', 'LKW-Fahrer', 'Kraftfahrer', 'Kraftfahrer PKW', 'Staplerfahrer', 'Busbegleitung'];
  const drivers = async (text: string) => { const { table, columns } = await read(text); return (await post({ table, columns })).rows.map((r: StaffRow) => !!r.driver); };
  expect(await drivers(`Name;Std;Funktion\n${jobs.map((j, i) => `Person ${String.fromCharCode(65 + i)}mann;40;${j}`).join('\n')}`)).toEqual([...Array(8).fill(true), false, false, false]);
  expect(await drivers('Name;Std;Fahrerkarte\nAda Eins;40;14.3.2028\nBea Zwei;40;nicht vorhanden\nCleo Drei;40;beantragt\nDina Vier;40;✗\nEla Fuenf;40;ja')).toEqual([true, false, false, false, true]);
});

it('a factory: the hours are "Soll/Woche", and the shift model says who is planned in the roster', async () => {
  const { table, columns } = await read(['Personalnr\tName\tAbteilung\tSchichtgruppe\tSchichtmodell\tSoll/Woche', '101\tBrandl Josef\tProduktion\tA\t3-Schicht\t38,5', '107\tHuber Leo\tProduktion\t-\t2-Schicht (Früh/Spät)\t38,5', '108\tMayr Sabine\tQualität\t\tGleitzeit\t30', '109\tFuchs Peter\tInstandhaltung\t\tNormalschicht Mo-Do 7-16, Fr 7-12:30\t38,5', '110\tStern Eva\tBüro\t\tMo-Fr 8-12\t20'].join('\n'));
  const { rows } = await post({ table, columns });
  expect(rows.map((r: StaffRow) => [r.name, r.weeklyMinutes, r.byRoster, r.workDays.length, r.error])).toEqual([['Josef Brandl', 2310, true, 5, undefined], ['Leo Huber', 2310, true, 5, undefined], ['Sabine Mayr', 1800, false, 5, undefined], ['Peter Fuchs', 2310, false, 5, undefined], ['Eva Stern', 1200, false, 5, undefined]]);
});

it('a column with the days comes before one with parts of the day', async () => {
  const of = async (text: string) => { const { table, columns } = await read(text); return (await post({ table, columns })).rows.map((r: StaffRow) => r.error ?? [r.weeklyMinutes, r.workDays.join(''), r.byRoster]); };
  expect(await of('Name;Std;Dienst;Einsatz\nAda Eins;20;ab 6:00;Mo, Di\nBea Zwei;30;ab 7 Uhr;Mi-Fr\nCleo Drei;38,5;vormittags;Mo-Fr')).toEqual([[1200, '12', false], [1800, '345', false], [2310, '12345', false]]);
  // a shop that is open on Saturday morning, and full-time people who work in the afternoon
  expect(await of('Name;Arbeitstage\nAda Eins;Mo-Fr, Sa vormittag')).toEqual([[2400, '123456', false]]);
  expect(await of('Name;Beschäftigung;Arbeitstage\nAda Eins;Vollzeit;nachmittags')).toEqual([[2400, '12345', false]]);
});
it('truck drivers stay drivers when their job also names cars', async () => {
  const { table, columns } = await read(`Name;Std;Funktion\n${['Berufskraftfahrer (PKW und LKW)', 'Kraftfahrer LKW/PKW', 'Kraftfahrer Klasse B, C, E', 'Kraftfahrer Kat. B/C/E', 'Kraftfahrer C95, Klasse B', 'Kraftfahrer Klasse B', 'PKW-Kraftfahrer'].map((j, i) => `Person ${String.fromCharCode(65 + i)}mann;40;${j}`).join('\n')}`);
  expect((await post({ table, columns })).rows.map((r: StaffRow) => !!r.driver)).toEqual([true, true, true, true, true, false, false]);
});

describe('a column with the shifts', () => {
  const rows = async (text: string) => { const { table, columns } = await read(text); return (await post({ table, columns })).rows.map((r: StaffRow) => r.error ?? [r.weeklyMinutes, r.workDays.join(''), r.byRoster]); };
  it('does not stand in for the one with the days', async () => {
    expect(await rows('Name;Schicht;Arbeitszeit\nAda Eins;Nachtschicht;Mo-Fr 22-6')).toEqual([[2250, '12345', false]]);
    expect(await rows('Name;Schicht;Wochenstunden\nAda Eins;Nachtschicht;38,5\nBea Zwei;Frühschicht;38,5\nCleo Drei;Spätschicht;38,5\nDora Vier;Wechselschicht;38,5')).toEqual(Array(4).fill([2310, '12345', false]));
    expect(await rows('Name;Schicht;Wochenstunden\nAda Eins;3-Schicht;38,5\nBea Zwei;Wechselschicht;38,5\nCleo Drei;Frühschicht;38,5')).toEqual([[2310, '12345', true], [2310, '12345', true], [2310, '12345', false]]);
    // one after the other where the first says when on a day, and half days are still asked about
    expect((await rows('Name;Arbeitszeit;Dienstplan\nAda Eins;vormittags;Mo-Fr'))[0]).toMatch(/^Wochenstunden fehlen: „vormittags“/);
  });
  it('never makes a row fail for a word about the shift or the department', async () => {
    const five = [2400, '12345', false];
    expect(await rows('Name;Schicht\nAda Eins;Früh/Spät\nBea Zwei;Früh/Spät\nCleo Drei;nur Früh\nDora Vier;Tag')).toEqual([[2400, '12345', true], [2400, '12345', true], five, five]);
    expect(await rows('Name;Schicht\nAda Eins;Mo-Fr Früh\nBea Zwei;Mo-Fr Spät\nCleo Drei;Di-Sa Spät')).toEqual([five, five, [2400, '23456', false]]);
    expect(await rows('Name;Dienst\nAda Eins;Frühdienst\nBea Zwei;Spätdienst\nCleo Drei;Küche')).toEqual([five, five, five]);
    // half a day at school or on the phone is not the work
    expect(await rows('Name;Arbeitstage;Erreichbar;Berufsschule\nAda Eins;Mo-Fr;vormittags;\nBea Zwei;Mo-Fr;;vormittags')).toEqual([five, five]);
  });
  it('a number of days a week is no number of hours', async () => {
    expect(await rows('Name;Soll pro Woche;Arbeitstage\nAda Eins;5 Tage;Mo-Fr')).toEqual([[2400, '12345', false]]);
  });
  it('drivers of trucks and of cars, as jobs are advertised', async () => {
    const jobs = { 'Kraftfahrer Klasse B (m/w/d)': false, 'Kraftfahrer PKW (m/w/d)': false, 'Lkwfahrer (auch PKW)': true, 'LKWfahrer/PKW': true, 'Buslenker / PKW': true, 'Reisebuslenker, auch PKW': true, 'Fernfahrer + PKW': true, 'Kraftfahrer Klasse B, C (m/w/d)': true, 'Buslenkerin / PKW': true, 'Kraftfahrer PKW und Kleinbus': false, 'Kraftfahrer Klasse B, kein LKW': false };
    const { table, columns } = await read(`Name;Std;Funktion\n${Object.keys(jobs).map((j, i) => `Person ${String.fromCharCode(65 + i)}mann;40;${j}`).join('\n')}`);
    expect((await post({ table, columns })).rows.map((r: StaffRow) => !!r.driver)).toEqual(Object.values(jobs));
  });
});

it('a petrol station: how many hours a month go with the pay of whoever is marginally employed', async () => {
  const { table, columns } = await read('Name;Beschäftigung;Std/Wo;Einsatz;Stundenlohn\nLang Tobias;geringfügig;9,5;Sa/So;13,20\nSteiner Lisa;GFB;8;Wochenende;€ 14,00/h\nYilmaz Kerem;geringf.;8;Fr abend, Sa, So;\nDemir Aylin;Teilzeit;30;Mo-Sa;13,20\nMoser Paul;geringfügig;5;Mo;1.200,00');
  const { rows } = await post({ table, columns });
  // 551,10 € a month, rounded down to a quarter of an hour
  expect(rows.map((r: StaffRow) => [r.name, r.error, !!r.marginal, r.monthMinutes])).toEqual([['Tobias Lang', undefined, true, 41 * 60 + 45], ['Lisa Steiner', undefined, true, 39 * 60 + 15], ['Kerem Yilmaz', undefined, true, undefined], ['Aylin Demir', undefined, false, undefined], ['Paul Moser', undefined, true, undefined]]);
  await post({ table, columns, dryRun: false });
  const { rows: made } = await b.db.query<{ name: string; most: number | null }>(`select name, (employment->>'maxMonthMinutes')::int as most from zt_users where name in ('Tobias Lang', 'Aylin Demir') order by name`);
  expect(made).toEqual([{ name: 'Aylin Demir', most: null }, { name: 'Tobias Lang', most: 41 * 60 + 45 }]);
});
it('asks for the hours where a full week cannot be meant: marginal staff, and people on few days', async () => {
  const { table, columns } = await read('Name;Beschäftigung;Std/Wo;Einsatz\nSteiner Lisa;geringfügig;;nach Plan\nLang Tobias;;;Sa/So\nKurz Uwe;;;Mo, Di, Mi\nAda Eins;Teilzeit;8;Sa/So\nBea Zwei;;;Mo-Do\nCleo Drei;fallweise;;Sa/So\nDora Vier;;;nach Bedarf\nEva Fuenf;;;Sa 8-12, So 8-12\nFred Sechs;Teilzeit;;Mo-Fr');
  const { rows } = await post({ table, columns });
  expect(rows.map((r: StaffRow) => r.error?.split(',')[0] ?? r.weeklyMinutes)).toEqual(['Wochenstunden fehlen: Wer geringfügig beschäftigt ist', 'Wochenstunden fehlen: Für 2 Tage in der Woche sind 40:00 h zu viel', 'Wochenstunden fehlen: Für 3 Tage in der Woche sind 40:00 h zu viel', 480, 2400, 0, 0, 480, 'Wochenstunden fehlen: Wer in Teilzeit arbeitet']);
});

it('"both" and "everywhere" are no department: those people step in at all of them', async () => {
  const { table, columns } = await read('Name;Standort;Std/Wo\nPepi Maier;beide;40\nAda Eins;alle Standorte;20\nBea Zwei;Springer;20\nCleo Drei;Überall;20\nDora Vier;Alle Filialen;20\nEva Fuenf;Allerheiligen;20\nFred Sechs;Springerpool;20');
  const { rows } = await run('Name;Standort;Std/Wo\n' + table.rows.map((r: string[]) => r.join(';')).join('\n'));
  expect(columns.department).toBe(1);
  expect(rows.map((r: StaffRow) => [r.department, r.everywhere ?? null])).toEqual([[null, 'beide'], [null, 'alle Standorte'], [null, 'Springer'], [null, 'Überall'], [null, 'Alle Filialen'], ['Allerheiligen', null], ['Springerpool', null]]);
  const { rows: made } = await b.db.query<{ name: string }>(`select name from zt_departments where org_id = $1 and lower(name) in ('beide', 'alle standorte', 'springer', 'überall', 'alle filialen', 'allerheiligen', 'springerpool') order by name`, [b.orgId]);
  expect(made.map((d) => d.name)).toEqual(['Allerheiligen', 'Springerpool']);
  const { rows: paul } = await b.db.query<{ employment: object }>(`select employment from zt_users where name = 'Pepi Maier'`);
  expect(paul[0]?.employment).toMatchObject({ anyDepartment: true });
});

it('a column about extra duties is not the one of the work days', async () => {
  const days = async (text: string) => {
    const { table, columns } = await read(text);
    return (await post({ table, columns })).rows.map((r: StaffRow) => r.error?.split(':')[0] ?? r.workDays.join(''));
  };
  expect(await days('Name;Wochenstunden;Zusatzdienste;Arbeitszeit\nEva Klein;38,5;Wochenende;Mo-Fr\nTom Groß;38,5;;Mo-Fr\nUli Drei;30;Wochenende;Mo-Do')).toEqual(['12345', '12345', '1234']);
  expect(await days('Name;Wochenstunden;Dienst;Arbeitszeit\nEva Klein;38,5;Fr abends + Sa;Mo-Fr 8-16:12\nTom Groß;38,5;;Mo-Fr 8-16:12')).toEqual(['12345', '12345']);
  expect(await days('Name;Wochenstunden;Einsatz;Zeit\nEva Klein;30;wochentags;Mo-Do\nTom Groß;30;;Mo-Do')).toEqual(['1234', '1234']);
  expect(await days('Name;Wochenstunden;Journaldienst\nEva Klein;38,5;Wochenende\nTom Groß;38,5;Wochenende')).toEqual(['12345', '12345']);
  expect(await days('Name;Wochenstunden;Arbeitstage\nEva Klein;38,5;Wochenende\nTom Groß;16;Wochenende')).toEqual(['38', '67']);
});
it('days at school count for the week, initials say nothing, and a department of that name stays one', async () => {
  const one = async (text: string) => {
    const { table, columns } = await read(text);
    return (await post({ table, columns })).rows.map((r: StaffRow) => r.error ?? [r.weeklyMinutes, r.workDays.join(''), r.department, r.everywhere ?? null]);
  };
  expect(await one('Name;Position;Arbeitstage\nEva Klein;Lehrling;Mo-Mi, Berufsschule Do, Fr\nTom Groß;Koch;Mo-Fr')).toEqual([[2400, '12345', null, null], [2400, '12345', null, null]]);
  expect(await one('Kürzel;Name;Abteilung\nTZ;Thomas Zeller;Küche\nGFB;Gerda Fabian;Küche')).toEqual([[2400, '12345', 'Küche', null], [2400, '12345', 'Küche', null]]);
  await b.db.query(`insert into zt_departments (org_id, name) values ($1, 'Springer') on conflict do nothing`, [b.orgId]);
  expect(await one('Name;Abteilung;Std\nEva Klein;Springer;20\nTom Groß;beide;20')).toEqual([[1200, '12345', 'Springer', null], [1200, '12345', null, 'beide']]);
});

it('a list typed with dashes, with "Hr." and "Fr.", and groups in place of departments', async () => {
  const rows = async (text: string) => {
    const { table, columns } = await read(text);
    return (await post({ table, columns })).rows.map((r: StaffRow) => r.error ?? [r.name, r.weeklyMinutes, r.workDays.join(''), r.department, r.startDate]);
  };
  expect(await rows('NAME - JOB - STD - WANN\nPatrick Ott - Vorführer - 30h - Do - So\nSina Vogl - Kassa - 12h - Fr, Sa, So\nTamara Lutz-Meier - Leitung - 38,5h - Mo-Fr')).toEqual([
    ['Patrick Ott', 1800, '4567', null, null],
    ['Sina Vogl', 720, '567', null, null],
    ['Tamara Lutz-Meier', 2310, '12345', null, null],
  ]);
  expect(await rows('Name;Std.\nHr. Karl Binder;40\nFr. Dr. Doris Leitner;25\nFrau Eva Prinz;20\nHerr Anna;20')).toEqual([
    ['Karl Binder', 2400, '12345', null, null],
    ['Dr. Doris Leitner', 1500, '12345', null, null],
    ['Eva Prinz', 1200, '12345', null, null],
    ['Herr Anna', 1200, '12345', null, null],
  ]);
  expect(await rows('Name;Gruppe;Std;Dienstantritt\nChristine Berger;Sonnenkäfer;40;1.9.1998\nIvana Novak;Sonnenkäfer;30;1.9.2016\nElif Schuster;Springerin;20;8.1.2024')).toEqual([
    ['Christine Berger', 2400, '12345', 'Sonnenkäfer', '1998-09-01'],
    ['Ivana Novak', 1800, '12345', 'Sonnenkäfer', '2016-09-01'],
    ['Elif Schuster', 1200, '12345', null, '2024-01-08'],
  ]);
  // how somebody is insured or paid is no department
  for (const groups of [['Arbeiter', 'Arbeiter'], ['VB 3', 'VB 3'], ['2', '2']])
    expect((await rows(`Name;Gruppe;Std\nChristine Berger;${groups[0]};40\nIvana Novak;${groups[1]};30`)).map((r: unknown[]) => r[3])).toEqual([null, null]);
});
it('a free contract brings no vacation by law', async () => {
  const text = 'Name;Vertrag;Std;Urlaub\nLena Fink;freie Dienstnehmerin;6;\nMario Egger;Honorar;3;\nRosa Zwettler;FDV;5;10\nJulia Hofer;Angestellte;20;';
  const { table, columns } = await read(text);
  const rows = (await post({ table, columns })).rows as StaffRow[];
  expect(rows.map((r) => [r.name, r.vacationDays, r.free ?? false])).toEqual([['Lena Fink', 0, true], ['Mario Egger', 0, true], ['Rosa Zwettler', 10, true], ['Julia Hofer', 25, false]]);
  // no hours in the list: none are agreed, instead of a full week to fall short of
  const open = await read('Name;Vertrag;Std\nLena Fink;freie Dienstnehmerin;\nMario Egger;Honorar;3\nJulia Hofer;Angestellte;');
  expect(((await post({ table: open.table, columns: open.columns })).rows as StaffRow[]).map((r) => r.weeklyMinutes)).toEqual([0, 180, 2400]);
});

it('times next to a share of full time tell how long the full week is', async () => {
  const text = 'Name;Ausmaß;Dienstzeit\nIvana Novak;75%;Mo-Fr 7-13\nEva Klein;100%;Mo-Fr 8-16:30\nTom Groß;50%;Mo-Fr 8-12\nUli Drei;80%;Mo-Do\nRosa Vier;75%;Mo-Fr 8-12\nPia Acht;30;Mo-Fr 7-13';
  const { table, columns } = await read(text);
  const fits = async () => ((await post({ table, columns })).rows as StaffRow[]).filter((r) => r.fitsForty).map((r) => r.name);
  expect(await fits()).toEqual([]);
  await b.db.query(`update zt_orgs set settings = settings || '{"normalWeeklyMinutes":2310}'`);
  try {
    expect(await fits()).toEqual(['Ivana Novak', 'Eva Klein', 'Tom Groß']);
    // these times are those of 38.5 hours
    const other = await read('Name;Ausmaß;Dienstzeit\nEva Klein;100%;Mo-Do 8-16:30, Fr 8-14:30');
    expect((await post(other)).rows[0]).not.toHaveProperty('fitsForty');
  } finally {
    await b.db.query(`update zt_orgs set settings = settings - 'normalWeeklyMinutes'`);
  }
});
it('reads the plan of a week with a column for each day', async () => {
  const rows = async (text: string) => {
    const { table, columns, skip } = await read(text);
    return (await post({ table, columns, skip })).rows.filter((r: StaffRow) => r.state !== 'skipped').map((r: StaffRow) => r.error ?? [r.name, r.weeklyMinutes / 60, r.workDays.join(''), (r.times ?? []).map((t) => `${t.days.join('')} ${t.start}-${t.end}${t.breakMinutes ? ` ${t.breakMinutes}` : ''}`).join(', ')]);
  };
  expect(await rows('Mitarbeiter;Mo;Di;Mi;Do;Fr;Sa;So\nAli Yildiz;10-18;10-18;10-18;10-18;10-18;;\nSara Kern;;;17-22;17-22;17-23;17-23;\nBen Falk;frei;frei;10-14;10-14;10-14;11-20;11-20')).toEqual([
    ['Ali Yildiz', 37.5, '12345', '12345 10:00-18:00 30'],
    ['Sara Kern', 22, '3456', '34 17:00-22:00, 56 17:00-23:00'],
    ['Ben Falk', 29, '34567', '345 10:00-14:00, 67 11:00-20:00 30'],
  ]);
  expect(await rows('Name\tFunktion\tMontag\tDienstag\tMittwoch\tDonnerstag\tFreitag\tStunden\nPetra Maier\tAssistentin\t8:00-12:00 / 13:00-17:00\t8:00-12:00 / 13:00-17:00\t8:00-12:00\t12:00-19:00\t8:00-12:00\t31\nJana Roth\tEmpfang\t7:45-13:00\t7:45-13:00\t-\t7:45-13:00\t7:45-12:00\t20')).toEqual([
    ['Petra Maier', 31, '12345', '1235 08:00-12:00, 12 13:00-17:00, 4 12:00-19:00'],
    ['Jana Roth', 20, '1245', '124 07:45-13:00, 5 07:45-12:00'],
  ]);
  // without a heading above the names, below a title
  expect(await rows('Dienstplan KW 2\n;Mo 11.1.;Di 12.1.;Mi 13.1.;Do 14.1.;Fr 15.1.\nAnna Huber;8-12;8-12;8-12;8-12;8-12\nEva Klein;8-12;Urlaub;8-12;8-12;8-12\nUte Groß;K;K;K;K;K')).toEqual([
    ['Anna Huber', 20, '12345', '12345 08:00-12:00'],
    // a day of vacation is a day of work otherwise
    ['Eva Klein', 20, '12345', '1345 08:00-12:00'],
    ['Ute Groß', 40, '12345', ''],
  ]);
  // with a total below and beside, the dates in a line of their own, and "F" for free
  expect(await rows('Dienstplan Filiale Nord, Woche 11.1.-17.1.2027\nName;Mo;Di;Mi;Do;Fr;Sa;Summe\n;11.1.;12.1.;13.1.;14.1.;15.1.;16.1.;\nAnna Huber;8-12;8-12;8-12;8-12;8-12;F;20\nBert Koch;U;U;F;U;U;F;0\nSumme;4;4;4;4;4;;20')).toEqual([
    ['Anna Huber', 20, '12345', '12345 08:00-12:00'],
    ['Bert Koch', 40, '12345', ''],
  ]);
});
it('the next plan brings the times of people who are there, for the week it names', async () => {
  const first = await read('Name;Mo;Di;Mi;Do;Fr\nXenia Plan;8-16;8-16;8-16;8-16;8-16');
  expect(first.week).toBeNull();
  const made = await post({ table: first.table, columns: first.columns, skip: first.skip, dryRun: false });
  const next = await read('Name;Mo 11.1.2027;Di 12.1.2027;Mi 13.1.2027;Do 14.1.2027;Fr 15.1.2027\nXenia Plan;12-20;Urlaub;12-20;ZA;8-12\nYves Plan;8-12;8-12;8-12;8-12;8-12');
  expect(next.week).toBe('2027-01-11');
  const { rows } = await post({ table: next.table, columns: next.columns, skip: next.skip });
  expect(rows[0]).toMatchObject({ state: 'exists', userId: made.ids[0], times: [{ days: [1, 3], start: '12:00', end: '20:00', breakMinutes: 30 }, { days: [5], start: '08:00', end: '12:00', breakMinutes: 0 }], timesOpen: 'Di Urlaub, Do ZA' });
  expect(rows[1]).toMatchObject({ state: 'new', name: 'Yves Plan' });
  expect(rows[1].userId).toBeUndefined();
});
describe('dashes, groups and first days that mean something else', () => {
  const rows = async (text: string) => {
    const { table, columns, skip } = await read(text);
    return (await post({ table, columns, skip })).rows.filter((r: StaffRow) => r.state !== 'skipped').map((r: StaffRow) => r.error ?? [r.name, r.weeklyMinutes / 60, r.workDays.join(''), r.department, r.startDate].map((x) => x ?? '').join('|'));
  };
  it('a list with commas may have dashes inside its fields', async () => {
    expect(await rows('Anna Ahorn, Küche - Service - Bar, 20 Std, Mo-Fr, 01.09.2020\nBert Birke, Küche - Service - Bar, 30 Std, Di-Sa, 01.03.2021')).toEqual(['Anna Ahorn|20|12345||', 'Bert Birke|30|23456||']);
    expect(await rows('Anna Ahorn, - , - , 20 Std\nBert Birke, - , - , 30 Std')).toEqual(['Anna Ahorn|20|12345||', 'Bert Birke|30|12345||']);
    expect(await rows('Anna Ahorn, 38,5 Std, Mo-Fr 8:00 Uhr - 12:00 Uhr, 13:00 Uhr - 17:00 Uhr\nBert Birke, 20 Std, Mo-Fr 7:00 Uhr - 9:00 Uhr, 14:00 Uhr - 16:00 Uhr')).toEqual(['Anna Ahorn|38.5|12345||', 'Bert Birke|20|12345||']);
  });
  it('a dash between days or times belongs to them, and one before the hours does not', async () => {
    expect(await rows('Anna Ahorn - Kassa - 20h - Montag - Freitag\nBert Birke - Lager - 30h - Dienstag - Samstag')).toEqual(['Anna Ahorn|20|12345||', 'Bert Birke|30|23456||']);
    expect(await rows('Anna Ahorn - Kassa - 20 Std - Mo - Mi - Fr\nBert Birke - Lager - 30 Std - Di - Do - Sa')).toEqual(['Anna Ahorn|20|135||', 'Bert Birke|30|246||']);
    expect(await rows('Anna Ahorn - Kassa - Mo-Fr 8-12 - 20 Std\nBert Birke - Lager - Di-Sa 9-15 - 30 Std')).toEqual(['Anna Ahorn|20|12345||', 'Bert Birke|30|23456||']);
    expect(await rows('Anna Ahorn - Kassa - Mo-Fr 8 - 12 - 20 Std\nBert Birke - Lager - Di-Sa 9 Uhr - 15 Uhr - 30 Std')).toEqual(['Anna Ahorn|20|12345||', 'Bert Birke|30|23456||']);
    expect(await rows('Anna Ahorn - Kassa - 01.09.2020 - 20 Std\nBert Birke - Lager - 01.03.2021 - 30 Std')).toEqual(['Anna Ahorn|20|12345||', 'Bert Birke|30|12345||']);
    expect(await rows('Anna Ahorn - Kassa - 0660 1234567 - 20 Std\nBert Birke - Lager - 0660 7654321 - 30 Std')).toEqual(['Anna Ahorn|20|12345||', 'Bert Birke|30|12345||']);
  });
  it('"Dienstantritt" is a date or nothing, and never in place of "Eintritt"', async () => {
    expect(await rows('Name;Std;Dienstantritt\nAnna Ahorn;40;7 Uhr\nBert Birke;40;7.00')).toEqual(['Anna Ahorn|40|12345||', 'Bert Birke|40|12345||']);
    expect(await rows('Name;Std;Dienstantritt;Eintritt\nAnna Ahorn;40;Foyer;1.9.2020')).toEqual(['Anna Ahorn|40|12345||2020-09-01']);
    expect(await rows('Name;Std;Dienstantritt\nAnna Ahorn;40;1.9.2020\nBert Birke;40;')).toEqual(['Anna Ahorn|40|12345||2020-09-01', 'Bert Birke|40|12345||']);
  });
  it('"Gruppe" is no department where it says how somebody is employed or when they work', async () => {
    for (const [a, c] of [['Ang.', 'Arb.'], ['Frühdienst', 'Spätdienst'], ['Montag-Freitag', 'Montag-Freitag'], ['Vormittag', 'Nachmittag']])
      expect((await rows(`Name;Std;Gruppe\nAnna Ahorn;40;${a}\nBert Birke;40;${c}\nCora Dorn;40;${a}`)).map((r: string) => r.split('|')[3])).toEqual(['', '', '']);
  });
  it('somebody called Herr keeps the name where surnames stand in front', async () => {
    expect((await rows('Nachname Vorname;Std\nHerr Hans Peter;40\nAhorn Anna;40')).map((r: string) => r.split('|')[0])).toEqual(['Hans Peter Herr', 'Anna Ahorn']);
  });
});

describe('lists around a plan and lists with dashes', () => {
  const rows = async (text: string) => {
    const { table, columns, skip } = await read(text);
    return (await post({ table, columns, skip })).rows.filter((r: StaffRow) => r.state !== 'skipped') as StaffRow[];
  };
  const said = (list: StaffRow[]) => list.map((r) => r.error ?? [r.name, r.weeklyMinutes / 60, r.workDays.join(''), r.department, r.startDate].map((x) => x ?? '').join('|'));
  it('an apprentice in a plan is at school on the days that say so', async () => {
    const [lena] = await rows('Name;Mo;Di;Mi;Do;Fr;Std\nLena Lehr;BS;8-16;8-16;8-16;8-16;40\nAnton Alt;8-16;8-16;8-16;8-16;8-16;40');
    expect(lena).toMatchObject({ away: { type: 'training', weekdays: [1] }, times: [{ days: [2, 3, 4, 5], start: '08:00', end: '16:00' }] });
    // without hours the day at school is as long as the others
    const [alone] = await rows('Name;Mo;Di;Mi;Do;Fr\nLena Lehr;BS;8-16;8-16;8-16;8-16\nAnton Alt;8-16;8-16;8-16;8-16;8-16');
    expect(alone).toMatchObject({ weeklyMinutes: 2250, away: { weekdays: [1] }, times: [{ days: [2, 3, 4, 5], breakMinutes: 30 }] });
  });
  it('the opening hours above a list leave it alone', async () => {
    for (const first of ['', 'Geschäft'])
      expect(said(await rows(`Öffnungszeiten;Mo;Di;Mi;Do;Fr;Sa\n${first};8-18;8-18;8-18;8-18;8-18;9-12\nName;Std;Eintritt\nAdam Ahorn;20;1.9.2020\nTom Berg;38,5;1.3.2021`)).slice(-2)).toEqual(['Adam Ahorn|20|12345||2020-09-01', 'Tom Berg|38.5|12345||2021-03-01']);
  });
  it('two heading lines keep the headings of the second', async () => {
    expect(said(await rows(';;;;;Mo;Di;Mi;Do;Fr\nName;E-Mail;Wochenstunden;Eintritt;Abteilung;11.1.;12.1.;13.1.;14.1.;15.1.\nAdam Ahorn;a@ahorn.at;25;1.9.2015;Küche;8-13;8-13;8-13;8-13;8-13'))).toEqual(['Adam Ahorn|25|12345|Küche|2015-09-01']);
  });
  it('somebody who is free all week has no days to read', async () => {
    expect(said(await rows('Name;Mo;Di;Mi;Do;Fr\nAdam;8-12;8-12;8-12;8-12;8-12\nBen;frei;frei;frei;frei;frei'))).toEqual(['Adam|20|12345||', 'Ben|40|12345||']);
  });
  it('a surname in front with its comma does not turn off the dashes', async () => {
    for (const [a, b, names] of [
      ['Huber, Anton', 'Yildiz, Ayşegül', ['Anton Huber', 'Ayşegül Yildiz']],
      ['Maier Koch, Edith', 'Huber, Zsófia', ['Edith Maier Koch', 'Zsófia Huber']],
      ['Anton Huber, MSc', 'Edith Koch', ['Anton Huber, MSc', 'Edith Koch']],
    ] as const)
      expect(said(await rows(`${a} - Küche - 20 Std\n${b} - Service - 30 Std`)).map((r) => r.split('|').slice(0, 2).join('|'))).toEqual([`${names[0]}|20`, `${names[1]}|30`]);
  });
  it('times of a day with dashes, also with "h" and in two parts', async () => {
    const list = await rows('Adam Ahorn - Küche - Mo-Fr 9 - 15 h - 30 Std\nBert Birke - Küche - Mo-Fr 9 - 15 h - 30 Std');
    expect(list.map((r) => [r.weeklyMinutes, r.times?.[0].start, r.times?.[0].end])).toEqual([[1800, '09:00', '15:00'], [1800, '09:00', '15:00']]);
    for (const and of [' und ', ', ']) expect((await rows(`Adam Ahorn - Küche - Mo-Fr 8 - 12${and}13 - 17 - 40 Std\nBert Birke - Küche - Mo-Fr 8 - 12${and}13 - 17 - 40 Std`)).map((r) => [r.weeklyMinutes, r.times?.length])).toEqual([[2400, 2], [2400, 2]]);
  });
  it('"Dienstantritt" goes before the beginning of something else', async () => {
    for (const [other, value] of [['Ausbildungsbeginn', '1.9.2012'], ['Arbeitsbeginn', '07:00'], ['Arbeitsbeginn', '7 Uhr']]) expect(said(await rows(`Name;Std;Dienstantritt;${other}\nAdam Ahorn;40;1.9.2015;${value}\nBert Birke;40;1.9.2016;${value}`))).toEqual(['Adam Ahorn|40|12345||2015-09-01', 'Bert Birke|40|12345||2016-09-01']);
  });
  it('"Herr" goes where a first name does not follow', async () => {
    expect(said(await rows('Name Vorname;Std\nHerr Huber Franz;40\nAhorn Adam;40')).map((r) => r.split('|')[0])).toEqual(['Franz Huber', 'Adam Ahorn']);
    expect(said(await rows('Nachname, Vorname;Std\nHerr Huber, Franz;40\nAhorn, Adam;40')).map((r) => r.split('|')[0])).toEqual(['Franz Huber', 'Adam Ahorn']);
  });
  it('a whole week of leave is no line of headings, and a title goes in front', async () => {
    expect((await rows('Name;Mo;Di;Mi\nEva;8-12;8-12;8-12\nTom;8-12;8-12;8-12\nUli;Urlaub;Urlaub;Urlaub')).map((r) => r.name)).toEqual(['Eva', 'Tom', 'Uli']);
    expect((await rows('Dr. Huber, Anton - Küche - 20 Std\nMag. Dr. Koch, Edith - Service - 30 Std\nDi Angelo, Marco - Bar - 30 Std')).map((r) => r.name)).toEqual(['Dr. Anton Huber', 'Mag. Dr. Edith Koch', 'Marco Di Angelo']);
  });
  it('a line full of spaces takes no time', () => {
    const from = performance.now();
    handTyped(`Huber, 8${' '.repeat(100_000)}x - 20 Std\nKoch, Eva - 30 Std`);
    expect(performance.now() - from).toBeLessThan(500);
  });
});

it('a free contract is created as one', async () => {
  const { table, columns } = await read('Name;Vertrag;Std\nKim Kursleitung;Honorar;\nAngelika Fest;Angestellte;20');
  await post({ table, columns, dryRun: false });
  const { rows } = await b.db.query<{ employment: { freelance?: boolean; vacationDaysPerYear: number } }>(`select employment from zt_users where org_id = $1 and name = any($2) order by name`, [b.orgId, ['Kim Kursleitung', 'Angelika Fest']]);
  expect(rows.map((r) => [!!r.employment.freelance, r.employment.vacationDaysPerYear])).toEqual([[false, 25], [true, 0]]);
});

it('men and women with the same job get the same qualification', async () => {
  const { table, columns, jobs } = await read('Name;Std;Funktion\nAgnes Turnauer;38,5;Trainerin\nEmil Turnauer;38,5;Trainer\nGerda Turnauer;20;Empfang / Trainerin');
  expect((await post({ table, columns, qualifications: jobs })).rows.map((r: { qualifications?: Array<{ name: string }> }) => r.qualifications?.map((q) => q.name))).toEqual([['Trainer:in'], ['Trainer:in'], ['Empfang', 'Trainer:in']]);
  await post({ table, columns, qualifications: jobs, dryRun: false });
  const { rows } = await b.db.query<{ name: string; n: number }>(`select q.name, count(*)::int as n from zt_user_qualifications h join zt_qualifications q on q.id = h.qualification_id join zt_users u on u.id = h.user_id where u.name like '%Turnauer' group by 1 order by 1`);
  expect(rows).toEqual([{ name: 'Empfang', n: 1 }, { name: 'Trainer:in', n: 3 }]);
  // the next list finds it, whichever form it uses
  const more = await read('Name;Std;Funktion\nFerdinand Turnauer;38,5;Trainer');
  expect((await post({ table: more.table, columns: more.columns, qualifications: more.jobs })).rows[0].qualifications[0].name).toBe('Trainer:in');
});
it('a list for the season: days a week in a column of its own', async () => {
  for (const head of ['Tage/Woche', 'Tage pro Woche', 'Tage / Wo', 'AT/Woche']) {
    const t = (await b.call(route.POST, { body: { text: `Name;Std/Woche;${head}\nBence Winter;48;6\nMaria Winter;40;5\nLena Winter;;nach Bedarf` } })).body;
    expect(t.table.headers[t.columns.workDays]).toBe(head);
    const rows = (await post({ table: t.table, columns: t.columns })).rows as StaffRow[];
    expect(rows.slice(0, 2).map((r) => r.workDays)).toEqual([[1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5]]);
    expect([rows[2].byRoster, rows[2].weeklyMinutes]).toEqual([true, 0]);
  }
  for (const head of ['Urlaubstage/Jahr', 'Freie Tage/Woche']) expect((await b.call(route.POST, { body: { text: `Name;Std;${head}\nBence Winter;40;2\nMaria Winter;40;2` } })).body.columns.workDays ?? null).toBe(null);
});
