import { expect, it } from 'vitest';
import { guessColumns, staffTable } from '@/lib/staff-import';

/** Name and department of everybody in a list whose departments stand in lines of their own. */
const read = (text: string) => {
  const t = staffTable(text.split('\n').map((l) => l.split(';')));
  const c = guessColumns(t);
  return t.rows.flatMap((r, i) => (t.skip.includes(i) ? [] : [[r[c.name!], c.department == null ? undefined : r[c.department]]]));
};

it('a line with a department counts for the people below it', () => {
  const plan = 'Dienstplan KW 5;;;;;;;\nName;Mo;Di;Mi;Do;Fr;Sa;So\nEmpfang;;;;;;;\nAnna Huber;8-16;8-16;8-16;;;;\nBert Koch;;;8-16;8-16;8-16;;\nKüche;;;;;;;\nCem Aydin;10-18;10-18;;;10-18;10-18;\nDana Weiss;;10-18;10-18;10-18;;;';
  expect(read(plan)).toEqual([['Anna Huber', 'Empfang'], ['Bert Koch', 'Empfang'], ['Cem Aydin', 'Küche'], ['Dana Weiss', 'Küche']]);
  expect(read('Name;Std;E-Mail\nAbteilung: Service\nAnna Huber;38,5;a@x.at\nBert Koch;20;b@x.at\nTeam Küche\nCem Aydin;38,5;c@x.at')).toEqual([['Anna Huber', 'Service'], ['Bert Koch', 'Service'], ['Cem Aydin', 'Küche']]);
  // the first one stands above the headings
  expect(read('Abteilung: Service;;;;;;;\nName;Mo;Di;Mi;Do;Fr;Sa;So\nAnna Huber;8-16;8-16;8-16;;;;\nAbteilung: Küche;;;;;;;\nCem Aydin;10-18;10-18;;;10-18;10-18;')).toEqual([['Anna Huber', 'Service'], ['Cem Aydin', 'Küche']]);
});
it('what was taken as a department is not reported as left out', () => {
  const t = staffTable('Plan Jänner;;\nAbteilung: Service;;\nName;Std;E-Mail\nAnna Huber;38,5;a@x.at\nAbteilung: Küche;;\nCem Aydin;38,5;c@x.at'.split('\n').map((l) => l.split(';')));
  expect(t.above).toEqual(['Plan Jänner']);
});
it('a plan with the days once more above each department', () => {
  expect(read('Empfang;Mo;Di;Mi;Do;Fr\nAnna Huber;8-16;8-16;8-16;;\nBert Koch;;;8-16;8-16;8-16\nKüche;Mo;Di;Mi;Do;Fr\nCem Aydin;10-18;10-18;;;10-18')).toEqual([['Anna Huber', 'Empfang'], ['Bert Koch', 'Empfang'], ['Cem Aydin', 'Küche']]);
  expect(read('Name;Mo;Di;Mi;Do;Fr\nAnna Huber;8-16;8-16;8-16;;\nName;Mo;Di;Mi;Do;Fr\nCem Aydin;10-18;10-18;;;10-18')).toEqual([['Anna Huber', undefined], ['Cem Aydin', undefined]]);
});
it('a cell merged over several people counts for all of them', () => {
  expect(read('Bereich;Name;Mo;Di;Mi;Do;Fr\nEmpfang;Anna Huber;8-16;8-16;8-16;;\n;Bert Koch;;;8-16;8-16;8-16\nKüche;Cem Aydin;10-18;10-18;;;10-18\n;Dana Weiss;10-18;10-18;;;10-18')).toEqual([['Anna Huber', 'Empfang'], ['Bert Koch', 'Empfang'], ['Cem Aydin', 'Küche'], ['Dana Weiss', 'Küche']]);
  // where a department stands several times, a gap is a gap
  expect(read('Name;Abteilung;Std\nAnna Huber;Küche;20\nBert Koch;Küche;20\nCem Aydin;;20\nDana Weiss;Service;20')).toEqual([['Anna Huber', 'Küche'], ['Bert Koch', 'Küche'], ['Cem Aydin', ''], ['Dana Weiss', 'Service']]);
});
it('other lines are no departments', () => {
  for (const line of ['Anna', 'Huber', 'Aushilfen', 'Vollzeit', 'Lehrlinge', 'Bitte beachten: Inventur', 'Stand: 4.1.2027', 'Summe'])
    expect([line, read(`Name;Mo;Di;Mi;Do;Fr\nEva Klein;8-16;8-16;8-16;;\n${line};;;;;\nCem Aydin;10-18;10-18;;;10-18\nDana Weiss;10-18;10-18;;;10-18`).every(([, d]) => d === undefined)]).toEqual([line, true]);
  // a kind of contract below a department is still in it
  expect(read('Name;Std;E-Mail\nKüche\nAnna Huber;38,5;a@x.at\nAushilfen\nBert Koch;20;b@x.at')).toEqual([['Anna Huber', 'Küche'], ['Bert Koch', 'Küche']]);
});
it('a station with a number is a department', () => {
  expect(read('Station 1;Mo;Di;Mi;Do;Fr\nAnna Huber;8-16;8-16;8-16;;\nStation 2;Mo;Di;Mi;Do;Fr\nCem Aydin;10-18;10-18;;;10-18')).toEqual([['Anna Huber', 'Station 1'], ['Cem Aydin', 'Station 2']]);
});
