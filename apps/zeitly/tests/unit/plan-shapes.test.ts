import { expect, it } from 'vitest';
import { straighten, weeksOf } from '@/domain/plan-shapes';
import { addDays } from '@/domain/time';

const shape = (text: string) => straighten(text.split('\n').map((l) => l.split(';'))).map((r) => r.join(';').replace(/;+$/, ''));

it('a second line without a name is the second part of the days', () => {
  expect(shape('Name;Mo;Di;Mi;Do;Fr\nAnna Huber;8-12;8-12;frei;;8-12\n;16-20;16-20;;16-20;\nBert Koch;;10-18;10-18;10-18;10-18')).toEqual(['Name;Mo;Di;Mi;Do;Fr', 'Anna Huber;8-12 und 16-20;8-12 und 16-20;frei;16-20;8-12', 'Bert Koch;;10-18;10-18;10-18;10-18']);
  // dates, totals and a legend are no second part
  for (const text of ['Name;Mo;Di;Mi\n;1.2.;2.2.;3.2.\nAnna;8-12;8-12;8-12\n;4;4;4', 'Name;Mo;Di;Mi\nAnna;F;F;F\n;F = 6-14;S = 14-22', 'Name;Mo;Di;Mi\nAnna;F;F;F\n\n;6-14;14-22;22-6']) expect(shape(text)).toEqual(text.split('\n'));
});
it('people side by side with the days below each other are turned round', () => {
  expect(shape('Dienstplan KW 5\n;Anna Huber;Bert Koch;Cem Aydin\nMo 1.2.;8-16;frei;12-20\nDi 2.2.;8-16;8-16;12-20\nMi 3.2.;U;8-16;\nSumme;16;16;16')).toEqual(['Dienstplan KW 5', 'Name;Mo 1.2.;Di 2.2.;Mi 3.2.', 'Anna Huber;8-16;8-16;U', 'Bert Koch;frei;8-16;8-16', 'Cem Aydin;12-20;12-20']);
  // the date in a column of its own, letters, a legend below
  expect(shape('Tag;Datum;Anna;Bert\nMontag;1.2.;F;S\nDienstag;2.2.;F;S\nMittwoch;3.2.;S;F\n\nF = 6-14, S = 14-22')).toEqual(['Name;Mo 1.2.;Di 2.2.;Mi 3.2.', 'Anna;F;F;S', 'Bert;S;S;F', '', 'F = 6-14, S = 14-22']);
  // as Excel gives dates
  expect(shape(';Anna;Bert\n2027-02-01;8-16;8-16\n2027-02-02;8-16;\n2027-02-03;8-16;')[0]).toBe('Name;1.2.2027;2.2.2027;3.2.2027');
});
it('the hours of one person and opening hours are no plan', () => {
  for (const text of ['Tag;Beginn;Ende;Pause\nMo;8:00;16:00;30\nDi;8:00;16:00;30\nMi;8:00;16:00;30', 'Mo;8-18\nDi;8-18\nMi;8-18', 'Tag;Stunden;Projekt\nMo;8;Umbau\nDi;8;Umbau\nMi;8;Umbau', 'Name;Std\nAnna;20\nBert;20', 'Name;Mo;Di;Mi\nAnna;8-16;8-16;8-16']) expect(shape(text)).toEqual(text.split('\n'));
});
const TODAY = '2027-01-28';
const weeks = (text: string, today = TODAY) => weeksOf(straighten(text.split('\n').map((l) => l.split(';'))), today).map((w) => [w.monday, ...w.lines.map((r) => r.join(';').replace(/;+$/, ''))]);
const list = (n: number, of: (i: number) => string) => Array.from({ length: n }, (_, i) => of(i)).join(';');
it('a plan of a month is one plan for each week', () => {
  const body = `\nAnna Huber;${list(28, (i) => (i % 7 < 5 ? 'F' : ''))};160\nBert Koch;${list(28, (i) => (i % 7 < 5 ? 'S' : 'U'))};160\n\nF = 6-14;S = 14-22`;
  const names = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const first = ['2027-02-01', 'Name;Mo 1.2.2027;Di 2.2.2027;Mi 3.2.2027;Do 4.2.2027;Fr 5.2.2027;Sa 6.2.2027;So 7.2.2027', 'Anna Huber;F;F;F;F;F', 'Bert Koch;S;S;S;S;S;U;U', '', 'F = 6-14 | S = 14-22'];
  for (const head of [`Name;${list(28, (i) => `${i + 1}.2.`)};Std`, `Name;${list(28, (i) => `${names[i % 7]} ${i + 1}.2.`)};Std`, `Name;${list(28, (i) => `2027-02-${String(i + 1).padStart(2, '0')}`)};Std`, `Dienstplan Februar 2027\nName;${list(28, (i) => String(i + 1))};Std\n;${list(28, (i) => names[i % 7])}`, `Februar\n;${list(28, (i) => names[i % 7])}\nName;${list(28, (i) => `${i + 1}.`)};Std`]) {
    const all = weeks(head + body);
    const title = all[0]?.slice(1).filter((l) => !/Februar/.test(l)) ?? [];
    expect([head.slice(0, 60), all.map((w) => w[0]), [all[0]?.[0], ...title]]).toEqual([head.slice(0, 60), ['2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22'], first]);
  }
});
it('a month that begins in the middle of a week, and one with the days below each other', () => {
  const days = (m: number, n: number) => Array.from({ length: n }, (_, i) => `${i + 1}.${m}.`);
  const march = weeks(`Name;${days(4, 30).join(';')}\nAnna;${list(30, () => '8-16')}`);
  expect(march.map((w) => w[0])).toEqual(['2027-03-29', '2027-04-05', '2027-04-12', '2027-04-19', '2027-04-26']);
  expect(march[0].slice(1)).toEqual(['Name;Mo 29.3.2027;Di 30.3.2027;Mi 31.3.2027;Do 1.4.2027;Fr 2.4.2027;Sa 3.4.2027;So 4.4.2027', 'Anna;;;;8-16;8-16;8-16;8-16']);
  const down = weeks(`Datum;Tag;Anna;Bert\n${days(2, 28).map((d, i) => `${d};${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'][i % 7]};8-16;${i % 2 ? 'U' : '10-18'}`).join('\n')}`);
  expect([down.length, down[1].slice(1)]).toEqual([4, ['Name;Mo 8.2.2027;Di 9.2.2027;Mi 10.2.2027;Do 11.2.2027;Fr 12.2.2027;Sa 13.2.2027;So 14.2.2027', 'Anna;8-16;8-16;8-16;8-16;8-16;8-16;8-16', 'Bert;U;10-18;U;10-18;U;10-18;U']]);
});
it('weeks side by side or below each other', () => {
  const side = weeks('Name;Mo 1.2.;Di 2.2.;Mi 3.2.;Do 4.2.;Fr 5.2.;Mo 8.2.;Di 9.2.;Mi 10.2.;Do 11.2.;Fr 12.2.\nAnna;8-16;8-16;8-16;8-16;8-16;10-18;10-18;10-18;10-18;10-18');
  expect(side.map((w) => [w[0], w[2]])).toEqual([['2027-02-01', 'Anna;8-16;8-16;8-16;8-16;8-16'], ['2027-02-08', 'Anna;10-18;10-18;10-18;10-18;10-18']]);
  const below = weeks('Dienstplan\nKW 5\nName;Mo;Di;Mi\nAnna;F;F;F\n\nKW 6\nName;Mo;Di;Mi\nAnna;S;S;\nF = 6-14, S = 14-22');
  expect(below.map((w) => w.filter((l) => l && !/^Name/.test(String(l))))).toEqual([['2027-02-01', 'Dienstplan', 'KW 5', 'Anna;F;F;F', 'F = 6-14, S = 14-22'], ['2027-02-08', 'KW 6', 'Anna;S;S', 'F = 6-14, S = 14-22']]);
});
it('one week, several departments and other tables are nothing to split', () => {
  for (const text of ['Name;Mo 1.2.;Di 2.2.;Mi 3.2.\nAnna;8-16;8-16;8-16', 'KW 5\nEmpfang;Mo;Di;Mi\nAnna;8-16;8-16;8-16\nKüche;Mo;Di;Mi\nBert;8-16;8-16;8-16', 'Name;Std;Eintritt\nAnna;20;1.2.2020', `Name;${list(20, (i) => String(i + 1))}\nAnna;${list(20, () => '1')}`]) expect(weeks(text)).toEqual([]);
});
it('weeks that are named only by their number', () => {
  const both = [['2027-02-01', 'Name;Mo 1.2.2027;Di 2.2.2027;Mi 3.2.2027;Do 4.2.2027;Fr 5.2.2027;Sa 6.2.2027;So 7.2.2027', 'Anna;8-16;8-16;U'], ['2027-02-08', 'Name;Mo 8.2.2027;Di 9.2.2027;Mi 10.2.2027;Do 11.2.2027;Fr 12.2.2027;Sa 13.2.2027;So 14.2.2027', 'Anna;10-18;10-18']];
  const noTitle = (w: string[][]) => w.map((x) => x.filter((l) => !/KW/.test(l)));
  expect(noTitle(weeks(';KW 5;;;;;KW 6;;;;\nName;Mo;Di;Mi;Do;Fr;Mo;Di;Mi;Do;Fr\nAnna;8-16;8-16;U;;;10-18;10-18;;;'))).toEqual(both);
  for (const text of [';Anna;Bert\nKW 5\nMo;8-16;10-18\nDi;8-16;10-18\nMi;U;\nKW 6\nMo;10-18;8-16\nDi;10-18;8-16\nMi;;8-16', 'KW 5-6\n;Anna;Bert\nMo;8-16;10-18\nDi;8-16;10-18\nMi;U;\n\nMo;10-18;8-16\nDi;10-18;8-16\nMi;;8-16'])
    expect(noTitle(weeks(text)).map((w) => w.slice(0, 3))).toEqual(both);
  // not one after the other
  expect(() => weeks(';KW 5;;;KW 9;;\nName;Mo;Di;Mi;Mo;Di;Mi;Do\nAnna;8-16;8-16;U;8-16;8-16;8-16;8-16')).toThrow('für welche Woche');
});
it('weeks without any date: a guess, and said to be one', () => {
  const guess = (text: string) => weeksOf(straighten(text.split('\n').map((l) => l.split(';'))), TODAY).map((w) => [w.monday, !!w.guessed]);
  // from next Monday on
  expect(guess('Name;Mo;Di;Mi;Do;Mo;Di;Mi;Do\nAnna;8-16;8-16;8-16;8-16;8-16;8-16;8-16;8-16')).toEqual([['2027-02-01', true], ['2027-02-08', true]]);
  expect(guess('Plan 8.2. - 21.2.2027\nName;Mo;Di;Mi;Do;Mo;Di;Mi;Do\nAnna;8-16;8-16;8-16;8-16;8-16;8-16;8-16;8-16')).toEqual([['2027-02-08', false], ['2027-02-15', false]]);
  // the next month that begins like this: the 1st is a Thursday
  const names = ['Do', 'Fr', 'Sa', 'So', 'Mo', 'Di', 'Mi'];
  expect(guess(`Name;${list(30, (i) => names[i % 7])}\n;${list(30, (i) => String(i + 1))}\nAnna;${list(30, () => '8-16')}`)[0]).toEqual(['2027-03-29', true]);
  expect(guess('Name;Mo 1.2.;Di 2.2.;Mi 3.2.;Mo 8.2.;Di 9.2.;Mi 10.2.\nAnna;8-16;8-16;8-16;8-16;8-16;8-16').map((w) => w[1])).toEqual([false, false]);
});
/** Who works when: "Anna 2027-02-01 8-16". */
const duties = (text: string, today = TODAY) =>
  weeksOf(straighten(text.split('\n').map((l) => l.split(';'))), today).flatMap((w) => w.lines.flatMap((r) => r.slice(-7).flatMap((c, i) => (r.length > 7 && /^\d.*-/.test(c) ? [`${r[0]} ${addDays(w.monday, i)} ${c}`] : [])))).sort();
const WEEK = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const row = (name: string, cell: string, n = 5) => `${name};${Array(n).fill(cell).join(';')}`;

it('people side by side change from one block to the next', () => {
  const days = (from: number, a: string, b: string) => [0, 1, 2].map((i) => `${WEEK[i]} ${from + i}.2.;${a};${b}`).join('\n');
  for (const corner of ['', 'KW 6']) {
    const all = duties(`;Anna;Bert\n${days(1, '8-16', '10-18')}\n${corner};Bert;Cem\n${days(8, '6-14', '14-22')}`);
    expect(all.filter((d) => d.includes('02-08'))).toEqual(['Bert 2027-02-08 6-14', 'Cem 2027-02-08 14-22']);
    expect(all.filter((d) => d.includes('02-01'))).toEqual(['Anna 2027-02-01 8-16', 'Bert 2027-02-01 10-18']);
  }
});
it('side by side: a second line of a day, and plain hours', () => {
  expect(shape(';Anna;Bert\nMo 1.2.;8-16;10-18\nDi 2.2.;8-12;10-18\n;16-20;\nMi 3.2.;8-16;')).toEqual(['Name;Mo 1.2.;Di 2.2.;Mi 3.2.', 'Anna;8-16;8-12 und 16-20;8-16', 'Bert;10-18;10-18']);
  expect(shape('KW 5;Anna Huber;Bert Moser;Cem Aydin\nMo 1.2.;8;8-16;8-16\nDi 2.2.;8;8-16;8-16\nMi 3.2.;8;8-16;8-16').slice(-3)).toEqual(['Anna Huber;8;8;8', 'Bert Moser;8-16;8-16;8-16', 'Cem Aydin;8-16;8-16;8-16']);
});
it('lists of people with dates stay as they are', () => {
  for (const text of ['Name;Eintritt;Arbeitszeit\nEva Neu;1.2.2020;Mo-Fr 8-16\nUwe Neu;1.3.2021;Mo-Fr 7-15\nIda Neu;1.5.2022;Mo-Fr 9-17', 'Name;Geburtsdatum;Kürzel\nEva Neu;1.2.1990;EN\nUwe Neu;3.2.1990;UN\nAda Hu;5.2.1990;AH', 'Datum;Name;Art\n1.2.2027;Maier;x\n1.2.2027;Huber;x\n2.2.2027;Maier;x', 'Eintritt;Abteilung;Vertrag\n1.2.2020;Bar;VZ\n1.3.2021;Spa;TZ\n1.5.2022;Bar;VZ']) {
    expect(shape(text)).toEqual(text.split('\n'));
    expect(weeks(text)).toEqual([]);
  }
});
it('breaks and opening hours below somebody are no second part', () => {
  for (const second of ['12-12:30', '7-18']) {
    const text = `KW 5;Mo;Di;Mi\n${row('Anna', '8-16', 3)}\n${row('', second, 3)}\n${row('Bert', '10-18', 3)}`;
    expect(shape(text)).toEqual(text.split('\n'));
  }
  // a merged cell repeats the name
  expect(shape(`KW 5;Mo;Di;Mi\n${row('Anna', '8-12', 3)}\n${row('Anna', '16-20', 3)}`)[1]).toBe(row('Anna', '8-12 und 16-20', 3));
  // two people with the same first name
  expect(shape(`KW 5;Mo;Di;Mi\n${row('Anna', '6-14', 3)}\n${row('Anna', '14-22', 3)}`)).toHaveLength(3);
});
it('split days in a plan of a month', () => {
  const all = duties(`Februar 2027\nName;${list(28, (i) => String(i + 1))}\nAnna;${list(28, () => '8-12')}\n;${list(28, () => '16-20')}`);
  expect([all.length, all[0]]).toEqual([28, 'Anna 2027-02-01 8-12 und 16-20']);
});
it('which month and year it is', () => {
  const winter = [...[28, 29, 30, 31].map((d) => [d, 12]), ...Array.from({ length: 31 }, (_, i) => [i + 1, 1])];
  for (const day of [(d: number[]) => `${d[0]}.${d[1]}.`, (d: number[], i: number) => `${WEEK[i % 7]} ${d[0]}.${d[1]}.`]) expect(duties(`Dienstplan Jänner 2027\nName;${winter.map(day).join(';')}\n${row('Anna', '8-16', 35)}`, '2026-12-14')[0]).toBe('Anna 2026-12-28 8-16');
  const may = [26, 27, 28, 29, 30, ...Array.from({ length: 30 }, (_, i) => i + 1)];
  for (const letters of ['', `;${list(35, (i) => 'MDMDFSS'[i % 7])}\n`]) {
    const all = duties(`Dienstplan Mai 2027\n${letters}Name;${may.join(';')}\n${row('Anna', '8-16', 35)}`, '2027-04-12');
    expect([all[0], all.at(-1)]).toEqual(['Anna 2027-04-26 8-16', 'Anna 2027-05-30 8-16']);
  }
  const body = `\nName;${list(28, (i) => String(i + 1))}\n${row('Anna', '8-16', 28)}`;
  for (const title of ['Dienstplan Filiale Mitte, Stand 20. Jänner 2027, für Februar 2027', 'Gasthaus Mai - Dienstplan Februar 2027']) expect(duties(title + body)[0]).toBe('Anna 2027-02-01 8-16');
});
it('a form for 31 days, letters for the days below, and sums between the weeks', () => {
  const form = duties(`Februar 2027\nName;${list(31, (i) => String(i + 1))}\n;${list(28, (i) => 'MDMDFSS'[i % 7])};;;\n${row('Anna', '8-16', 28)};;;`);
  expect([form.length, form.at(-1)]).toEqual([28, 'Anna 2027-02-28 8-16']);
  for (const [a, b] of [['Std', 'Std'], ['KW 5', 'KW 6']]) expect(duties(`Name;${[1, 2, 3, 4, 5].map((d) => `${d}.2.`).join(';')};${a};${[8, 9, 10, 11, 12].map((d) => `${d}.2.`).join(';')};${b}\n${row('Anna', '8-16')};40;${row('', '10-18').slice(1)};40`).filter((d) => /-0[58] /.test(d))).toEqual(['Anna 2027-02-05 8-16', 'Anna 2027-02-08 10-18']);
});
it('somebody with two letters is no legend', () => {
  const all = duties(`KW 5\nName;Mo;Di;Mi\n${row('Anna', '8-16', 3)}\nJo;;;8-16\nKW 6\nName;Mo;Di;Mi\n${row('Anna', '8-16', 3)}\nBert;;;8-16`);
  expect(all.filter((d) => /^Jo|^Bert/.test(d))).toEqual(['Bert 2027-02-10 8-16', 'Jo 2027-02-03 8-16']);
});
it('weeks below each other, in every way they are written', () => {
  // the dates in a line of their own
  const dated = (kw: number, from: number, people: string) => `KW ${kw}\nName;Mo;Di;Mi\n;2027-02-0${from};2027-02-${String(from + 1).padStart(2, '0')};2027-02-${String(from + 2).padStart(2, '0')}\n${people}`;
  const a = duties(`${dated(5, 1, row('Anna', '8-16', 3))}\n\n${dated(6, 8, `${row('Anna', '8-16', 3)}\n${row('Cem', '9-17', 3)}`)}`);
  expect([a.length, a.find((d) => d.startsWith('Cem'))]).toEqual([9, 'Cem 2027-02-08 9-17']);
  // two departments, each with both weeks
  const team = (kw: number, who: string) => `KW ${kw}\nName;Mo;Di;Mi\n${row(who, '8-16', 3)}`;
  const two = weeks(`Küche\n${team(5, 'Anna')}\n\n${team(6, 'Cem')}\n\nService\n${team(5, 'Bert')}\n\n${team(6, 'Dora')}`);
  expect(two.map((w) => [w[0], w.filter((l) => /^(?:Anna|Bert|Cem|Dora|Küche|Service)/.test(String(l))).map((l) => String(l).split(';')[0])])).toEqual([['2027-02-01', ['Küche', 'Anna', 'Service', 'Bert']], ['2027-02-08', ['Cem', 'Dora']]]);
  // a month in two parts, and two months
  const half = (from: number, n: number, people: string[]) => `Name;${list(n, (i) => String(i + from))}\n${people.map((p) => row(p, '8-16', n)).join('\n')}`;
  const b = duties(`Februar 2027\n${half(1, 14, ['Anna'])}\n\n${half(15, 14, ['Anna', 'Cem'])}`);
  expect([b.length, b.find((d) => d.startsWith('Cem'))]).toEqual([42, 'Cem 2027-02-15 8-16']);
  const c = duties(`März 2027\n${half(1, 31, ['Anna'])}\n\nApril 2027\n${half(1, 30, ['Anna', 'Cem'])}`);
  expect([c.length, c.filter((d) => /^Anna 2027-0(?:3-31|4-01)/.test(d)).length, c.find((d) => d.startsWith('Cem'))]).toEqual([91, 2, 'Cem 2027-04-01 8-16']);
  expect(weeks(`März 2027\n${half(1, 31, ['Anna'])}\n\nApril 2027\n${half(1, 30, ['Anna', 'Cem'])}`)[4].filter((l) => String(l).startsWith('Anna'))).toEqual([row('Anna', '8-16', 7)]);
});
it('the first and the second week of a month are not those of the year', () => {
  const text = `Dienstplan Februar 2027\nWoche 1\nName;Mo;Di;Mi\n${row('Anna', '8-16', 3)}\nWoche 2\nName;Mo;Di;Mi\n${row('Anna', '8-16', 3)}`;
  expect(weeksOf(text.split('\n').map((l) => l.split(';')), TODAY).map((w) => [w.monday, w.guessed])).toEqual([['2027-02-01', true], ['2027-02-08', true]]);
});
it('says so when only some of the weeks have a date', () => {
  const week = (title: string) => `${title}\nName;Mo;Di;Mi\n${row('Anna', '8-16', 3)}\n${row('Bert', '8-16', 3)}`;
  expect(() => weeks(`${week('KW 5')}\n\n${week('')}`)).toThrow('für welche Woche');
  expect(() => weeks(`Name;Mo 1.2.;Di 3.2.;Mi 4.2.;Do 5.2.;Fr 6.2.;Mo 8.2.;Di 9.2.\n${row('Anna', '8-16', 7)}`)).toThrow('passen nicht');
  // without any date the same people again are the next week
  expect(weeksOf(`${week('')}\n\n${week('')}`.split('\n').map((l) => l.split(';')), TODAY).map((w) => [w.monday, w.guessed])).toEqual([['2027-02-01', true], ['2027-02-08', true]]);
});
it('long exports are not held up', () => {
  const start = Date.now();
  const long = Array.from({ length: 200_000 }, () => ['1.1.2026', 'Maier', 'x']);
  expect(weeksOf(straighten([['Datum', 'Name', 'Art'], ...long]), TODAY)).toEqual([]);
  expect(Date.now() - start).toBeLessThan(1000);
});
const H = 'Mo;Di;Mi;Do;Fr';
const on = (all: string[], who: string, day: string) => all.filter((d) => d.startsWith(`${who} ${day} `)).map((d) => d.slice(`${who} ${day} `.length));
it('two weeks side by side, each with the names again', () => {
  for (const [a, b, top] of [[H, H, 'KW 5;;;;;;KW 6\n'], ['1.2.;2.2.;3.2.;4.2.;5.2.', '8.2.;9.2.;10.2.;11.2.;12.2.', '']]) {
    const all = duties(`${top}Name;${a};Name;${b}\n${row('Anna', '8-16')};${row('Bert', '6-14')}\n${row('Bert', '10-18')};${row('Anna', '12-20')}`);
    expect([on(all, 'Anna', '2027-02-08'), on(all, 'Bert', '2027-02-08'), on(all, 'Anna', '2027-02-01')]).toEqual([['12-20'], ['6-14'], ['8-16']]);
  }
});
it('short names side by side, and a day in two lines', () => {
  const days = (from: number, a: string, b: string) => [0, 1, 2].map((i) => `${WEEK[i]} ${from + i}.2.;${a};${b}`).join('\n');
  const all = duties(`;Eva;Tom\n${days(1, '8-16', '10-18')}\n;Tom;Eva\n${days(8, '6-14', '14-22')}`);
  expect([on(all, 'Eva', '2027-02-08'), on(all, 'Tom', '2027-02-08')]).toEqual([['14-22'], ['6-14']]);
  for (const day of [(i: number) => WEEK[i], (i: number) => `${WEEK[i]} ${i + 1}.2.`, (i: number) => `2027-02-0${i + 1}`]) expect(shape(`KW 5;Anna Huber;Bert Moser\n${[0, 1, 2].map((i) => `${day(i)};8-12;10-18\n${day(i)};16-20;`).join('\n')}`).slice(-2)).toEqual([row('Anna Huber', '8-12 und 16-20', 3), row('Bert Moser', '10-18', 3)]);
});
it('a line without a name right after the one above is no second part', () => {
  const text = `KW 5;${H}\n${row('Anna', '6-14')}\n${row('', '14-22')}`;
  expect(shape(text)).toEqual(text.split('\n'));
});
it('which of two months is meant', () => {
  const plan = (title: string, n = 28) => duties(`${title}\nName;${list(n, (i) => String(i + 1))}\n${row('Anna', '8-16', n)}`)[0];
  for (const title of ['Wünsche bis Ende Jänner abgeben\nDienstplan Februar 2027', 'Stand Jänner 2027 - Dienstplan Februar 2027', 'Dienstplan Februar 2027 (Stand Jänner 2027)']) expect(plan(title)).toBe('Anna 2027-02-01 8-16');
  expect(plan('Gasthaus Mai - Dienstplan Juni 2027')).toBe('Anna 2027-06-01 8-16');
  for (const title of ['Dezember 2026/Jänner 2027', 'Dezember/Jänner 2027']) for (const [from, to] of [[21, 17], [27, 9]]) expect(duties(`${title}\nName;${[...Array.from({ length: 32 - from }, (_, i) => from + i), ...Array.from({ length: to }, (_, i) => i + 1)].join(';')}\n${row('Anna', '8-16', 32 - from + to)}`)[0]).toBe(`Anna 2026-12-${from} 8-16`);
  expect(() => plan('Februar 2027, Mai 2027')).toThrow('mehrere Monate');
});
it('the day it was written says nothing about the week', () => {
  const two = (a: string, b: string) => weeks(`${a}\nName;${H}\n${row('Anna', '8-16')}\n${b}\nName;${H}\n${row('Anna', '10-18')}`).map((w) => w[0]);
  expect(two('Dienstplan, Stand 14.12.2026\nKW 5', 'KW 6')).toEqual(['2027-02-01', '2027-02-08']);
  expect(two('KW 5 2027', 'KW 6 2027')).toEqual(['2027-02-01', '2027-02-08']);
  expect(two('KW 6\nStandort Graz', 'KW 7\nStandort Graz')).toEqual(['2027-02-08', '2027-02-15']);
  expect(two('Dienstplan;KW 5;01.02.2027 - 05.02.2027', 'Dienstplan;KW 6;08.02.2027 - 12.02.2027')).toEqual(['2027-02-01', '2027-02-08']);
});
it('several tables for one week are one week', () => {
  const people = (c: string) => `${row('Anna', c)}\n${row('Bert', c)}`;
  for (const text of [
    `KW 5\nKüche;Mo 1.2.;Di 2.2.;Mi 3.2.\n${row('Anna', '8-16', 3)}\nService;Mo 2.2.;Di 3.2.;Mi 4.2.\n${row('Bert', '8-16', 3)}`,
    `KW 5\nKüche;Mo 1.2.;Di 2.2.;Mi 3.2.\n${row('Anna', '8-16', 3)}\nService;Mo 3.2.;Di 4.2.;Mi 5.2.\n${row('Bert', '8-16', 3)}`,
    `Soll;${H}\n${people('8-16')}\nIst;${H}\n${people('8-17')}`,
    `KW 5\nName;${H}\n${people('8-16')}\nBereitschaft;${H}\n${people('18-22')}`,
    `Öffnungszeiten;${H}\n${row('Lokal', '7-22')}\nDienstplan KW 5\nName;${H}\n${people('8-16')}`,
  ]) expect(weeks(text)).toEqual([]);
  // the same once more beside it is not the next week
  expect(() => weeks(`KW 5\nName;${H};${H}\n${row('Anna', '8-16')};${row('', '8-17').slice(1)}`)).toThrow('für welche Woche');
  expect(() => weeks(`KW 5\nName;So;Mo;Di;Mi;Do;Fr;Sa\nAnna;;8-16;8-16;8-16;8-16;8-16;`)).toThrow('Sonntag');
});
it('two columns for each day', () => {
  const head = (gap: (d: number) => string) => `Name;${[1, 2, 3, 4, 5, 8, 9, 10, 11, 12].map((d) => `${WEEK[(d - 1) % 7]} ${d}.2.;${gap(d)}`).join(';')}`;
  for (const gap of [() => '', (d: number) => `${WEEK[(d - 1) % 7]} ${d}.2.`]) {
    const all = duties(`${head(gap)}\nAnna;${list(10, () => '8-12;14-18')}\nBert;${list(10, () => ';14-18')}`);
    expect([all.length, on(all, 'Anna', '2027-02-12'), on(all, 'Bert', '2027-02-01')]).toEqual([20, ['8-12 und 14-18'], ['14-18']]);
  }
  expect(shape(`Name;Mo;;Di;;Mi;\n;F;S;F;S;F;S\nAnna;x;;x;;;x\nBert;;x;;x;x;`)).toEqual(['Name;Mo;Di;Mi', 'Anna;F;F;S', 'Bert;S;S;F']);
});
it('nobody and nothing gets lost between two weeks', () => {
  const block = (kw: number) => `KW ${kw}\nKüche;${H}\n${row('Bert', '8-16')}\n${row('Mai Linh', '9-17')}\nService;${H}\nCem;8-12;;;;\n;;16-20;;;`;
  const all = weeks(`${block(5)}\n${block(6)}`);
  expect(all.map((w) => w.filter((l) => /^Mai Linh|^;;16-20/.test(String(l))).length)).toEqual([2, 2]);
  expect(duties(`Name;${[1, 2, 3, 4, 5].map((d) => `${d}.2.`).join(';')};Std;ÜSt;${[8, 9, 10, 11, 12].map((d) => `${d}.2.`).join(';')};Std;ÜSt\n${row('Anna', '8-16')};40;0;${row('', '10-18').slice(1)};40;0`)).toHaveLength(10);
});
it('the days in two columns, as Excel gives them without headings', () => {
  expect(duties(`März 2027\nSpalte 1;Spalte 2;Anna Huber;Bert Moser\n${list(31, (i) => `${i + 1};${WEEK[i % 7]};8-16;10-18`).split(';').reduce((s, c, i) => s + (i ? (i % 4 ? ';' : '\n') : '') + c, '')}`)[0]).toBe('Anna Huber 2027-03-01 8-16');
});
it('a second table for the same people in each week, and the week in the corner', () => {
  const table = (head: string, c: string) => `${head};${H}\n${row('Anna', c)}\n${row('Bert', c)}`;
  const two = weeks([5, 6].map((kw) => `KW ${kw}\n${table('Name', '8-16')}\n${table('Bereitschaft', '18-22')}`).join('\n'));
  expect(two.map((w) => w.filter((l) => String(l).startsWith('Anna')).length)).toEqual([2, 2]);
  expect(duties(`${table('KW 5', '8-16')}\n${table('KW 6', '10-18')}`).filter((d) => d.startsWith('Anna') && /02-0[18] /.test(d))).toEqual(['Anna 2027-02-01 8-16', 'Anna 2027-02-08 10-18']);
});
const dates = (from: number, n = 5) => Array.from({ length: n }, (_, i) => `${WEEK[i]} ${from + i}.2.`).join(';');
it('names as headings, two weeks side by side', () => {
  const days = (corner: [string, string]) => `${corner[0]};Anna Huber;Bert Moser;${corner[1]};Cem Aydin;Dora Lang\n${[0, 1, 2, 3, 4].map((i) => `${WEEK[i]} ${1 + i}.2.;8-16;10-18;${WEEK[i]} ${8 + i}.2.;6-14;14-22`).join('\n')}`;
  for (const corner of [['', ''], ['Tag', 'Tag'], ['KW 5', 'KW 6']] as Array<[string, string]>) {
    const all = duties(days(corner));
    expect([all.length, on(all, 'Anna Huber', '2027-02-01'), on(all, 'Cem Aydin', '2027-02-08'), on(all, 'Dora Lang', '2027-02-12')]).toEqual([20, ['8-16'], ['6-14'], ['14-22']]);
  }
});
it('a second column of names between the days', () => {
  const two = (head: string, a: string, b: string) => duties(`Name;${dates(1)};${head};${dates(8)}\n${row('Anna Huber', '8-16')};${row(a, '10-18')}\n${row('Bert Moser', '6-14')};${row(b, '14-22')}`);
  for (const head of ['', 'Name', 'Mitarbeiter']) expect(on(two(head, 'Cem Aydin', 'Dora Lang'), 'Cem Aydin', '2027-02-08')).toEqual(['10-18']);
  expect(() => two('Vertretung', 'Bert Moser', 'Anna Huber')).toThrow('nebeneinander');
  expect(() => two('Vertretung', 'Cem', 'Dora')).toThrow('nebeneinander');
  // a remark is none
  expect(on(two('Bemerkung', 'bitte Schlüssel holen', ''), 'Anna Huber', '2027-02-08')).toEqual(['10-18']);
  // two teams in the same days
  expect(shape(`Küche;${H};Service;${H}\n${row('Anna Huber', '8-16')};${row('Bert Moser', '10-18')}`)).toEqual([`Küche;${H}`, row('Anna Huber', '8-16'), `Service;${H}`, row('Bert Moser', '10-18')]);
});
it('a list with three dates for each person is no plan', () => {
  for (const text of ['Name;E-Mail;Termin 1;Termin 2;Termin 3\nEva Neu;eva@firma.at;1.2.;3.2.;5.2.\nUwe Neu;uwe@firma.at;8.2.;10.2.;12.2.\nIda Neu;ida@firma.at;1.2.;3.2.;5.2.', 'Name;Urlaub von;Urlaub bis;Zurück\nEva Neu;2027-02-01;2027-02-03;2027-02-04\nUwe Neu;;;', 'Eva;1.2.;3.2.;5.2.\nUwe;8.2.;10.2.;12.2.\nIda;1.2.;3.2.;5.2.']) {
    expect(shape(text)).toEqual(text.split('\n').map((l) => l.replace(/;+$/, '')));
    expect(weeks(text)).toEqual([]);
  }
});
it('says to whom a line without a name went', () => {
  const joined: string[] = [];
  straighten(`Name;${H}\n${row('Anna', '8-12')}\nAnna;14-18;;;;\n${row('Bert', '8-12')}\n${row('', '14-18')}`.split('\n').map((l) => l.split(';')), joined);
  expect(joined).toEqual(['Bert']);
});
it('two columns for each day, as Excel gives them, and with the hours of the week', () => {
  const head = (std: string, no: (k: number) => string) => { let k = 1; const c = (t: string) => (k++, t || no(k - 1)); return ['Name', ...[1, 2, 3, 4, 5, 8, 9, 10, 11, 12].flatMap((d) => [c(`${d}.2.`), c(''), ...(std && d % 7 === 5 ? [c(std)] : [])])].join(';'); };
  for (const [std, no] of [['', (k: number) => `Spalte ${k + 1}`], ['Std', () => '']] as Array<[string, (k: number) => string]>) {
    const cells = (a: string, b: string) => [1, 2, 3, 4, 5, 8, 9, 10, 11, 12].flatMap((d) => [a, b, ...(std && d % 7 === 5 ? ['40'] : [])]).join(';');
    const all = duties(`${head(std, no)}\nAnna;${cells('8-12', '14-18')}\nBert;${cells('', '14-18')}`);
    expect([all.length, on(all, 'Anna', '2027-02-12'), on(all, 'Bert', '2027-02-08')]).toEqual([20, ['8-12 und 14-18'], ['14-18']]);
  }
  expect(shape('Name;Mo;;Di;;Mi;\n;Vormittag;Nachmittag;Vormittag;Nachmittag;Vormittag;Nachmittag\nAnna;8-12;;8-12;;8-12;\n;;;;14-18;;')).toEqual(['Name;Mo;Di;Mi', 'Anna;8-12;8-12 und 14-18;8-12']);
  expect(() => shape('Name;Mo;;;Di;;;Mi;;\nAnna;6-8;10-12;14-16;6-8;10-12;14-16;6-8;10-12;14-16')).toThrow('je Tag');
});
it('the month of each half', () => {
  const nums = (a: number, b: number) => list(b - a + 1, (i) => String(a + i));
  expect(() => weeks(`Februar 2027\nName;${nums(1, 14)}\n${row('Anna', '8-16', 14)}\nUrlaubswünsche für März bitte abgeben\nName;${nums(15, 28)}\n${row('Anna', '10-18', 14)}`)).toThrow('mehrere Monate');
  const two = duties(`Jänner/Februar 2027\nName;${nums(1, 31)}\n${row('Anna', '8-16', 31)}\nName;${nums(1, 28)}\n${row('Anna', '9-17', 28)}\n${row('Cem', '10-18', 28)}`);
  expect([two.length, on(two, 'Cem', '2027-02-28'), on(two, 'Anna', '2027-02-01'), on(two, 'Anna', '2027-01-01')]).toEqual([87, ['10-18'], ['9-17'], ['8-16']]);
  expect(() => weeks(`Gasthaus Mai - Juni 2027\nName;${nums(1, 30)}\n${row('Anna', '8-16', 30)}`)).toThrow('mehrere Monate');
  const over = duties(`Februar 2027\nName;${nums(22, 28)}\n${row('Anna', '8-16', 7)}\nName;${nums(1, 7)}\n${row('Anna', '9-17', 7)}`);
  expect([on(over, 'Anna', '2027-02-22'), on(over, 'Anna', '2027-03-01')]).toEqual([['8-16'], ['9-17']]);
});
it('a second week whose dates are wrong is not put into the first', () => {
  for (const [a, b] of [['', ''], ['KW 5\n', 'KW 6\n']]) expect(() => weeks(`${a}Name;${dates(1)}\n${row('Anna', '8-16')}\n${b}Name;${dates(9)}\n${row('Cem', '10-18')}`)).toThrow('passen nicht');
});
it('somebody called Mai, and day and night duty', () => {
  const all = weeks([5, 6].map((kw) => `KW ${kw}\nName;${H}\n${row('Bert', 'F')}\nMai Linh;F;S;;;`).join('\n'));
  expect(all.map((w) => w.filter((l) => String(l).startsWith('Mai Linh;F;S')).length)).toEqual([1, 1]);
  const duty = `Tagdienst\nName;${H}\nAnna;8-16;8-16;8-16;;\nBert;;;;8-16;8-16\nNachtdienst\nName;${H}\nAnna;;;;;22-6\nBert;22-6;22-6;;;`;
  for (const text of [`KW 5\n${duty}`, duty]) expect(weeks(text)).toEqual([]);
});
it('two weeks side by side with the week above, as Excel gives them', () => {
  const all = duties(`KW 5;${list(5, (i) => `Spalte ${i + 2}`)};KW 6;${list(5, (i) => `Spalte ${i + 8}`)}\nName;${H};Name;${H}\n${row('Anna', '8-16')};${row('Bert', '6-14')}\n${row('Bert', '10-18')};${row('Anna', '12-20')}`);
  expect([all.length, on(all, 'Anna', '2027-02-08')]).toEqual([20, ['12-20']]);
});
