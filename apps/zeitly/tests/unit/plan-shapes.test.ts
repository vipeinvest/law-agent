import { expect, it } from 'vitest';
import { straighten } from '@/domain/plan-shapes';

const shape = (text: string) => straighten(text.split('\n').map((l) => l.split(';'))).map((r) => r.join(';').replace(/;+$/, ''));

it('a second line without a name is the second part of the days', () => {
  expect(shape('Name;Mo;Di;Mi;Do;Fr\nAnna Huber;8-12;8-12;frei;;8-12\n;16-20;16-20;;16-20;\nBert Koch;;10-18;10-18;10-18;10-18')).toEqual(['Name;Mo;Di;Mi;Do;Fr', 'Anna Huber;8-12 und 16-20;8-12 und 16-20;frei;16-20;8-12', 'Bert Koch;;10-18;10-18;10-18;10-18']);
  // dates, totals and a legend are no second part
  for (const text of ['Name;Mo;Di;Mi\n;1.2.;2.2.;3.2.\nAnna;8-12;8-12;8-12\n;4;4;4', 'Name;Mo;Di;Mi\nAnna;F;F;F\n;F = 6-14;S = 14-22', 'Name;Mo;Di;Mi\nAnna;F;F;F\n\n;6-14;14-22;22-6']) expect(shape(text)).toEqual(text.split('\n'));
});
it('people side by side with the days below each other are turned round', () => {
  expect(shape('Dienstplan KW 5\n;Anna Huber;Bert Koch;Cem Aydin\nMo 1.2.;8-16;frei;12-20\nDi 2.2.;8-16;8-16;12-20\nMi 3.2.;U;8-16;\nSumme;16;16;16')).toEqual(['Dienstplan KW 5', 'Name;Mo 1.2.;Di 2.2.;Mi 3.2.', 'Anna Huber;8-16;8-16;U', 'Bert Koch;frei;8-16;8-16', 'Cem Aydin;12-20;12-20']);
  // the date in a column of its own, letters, a legend below
  expect(shape('Tag;Datum;Anna;Bert\nMontag;1.2.;F;S\nDienstag;2.2.;F;S\nMittwoch;3.2.;S;F\n\nF = 6-14, S = 14-22')).toEqual(['Name;Montag 1.2.;Dienstag 2.2.;Mittwoch 3.2.', 'Anna;F;F;S', 'Bert;S;S;F', '', 'F = 6-14, S = 14-22']);
  // as Excel gives dates
  expect(shape(';Anna;Bert\n2027-02-01;8-16;8-16\n2027-02-02;8-16;\n2027-02-03;8-16;')[0]).toBe('Name;2027-02-01;2027-02-02;2027-02-03');
});
it('the hours of one person and opening hours are no plan', () => {
  for (const text of ['Tag;Beginn;Ende;Pause\nMo;8:00;16:00;30\nDi;8:00;16:00;30\nMi;8:00;16:00;30', 'Mo;8-18\nDi;8-18\nMi;8-18', 'Tag;Stunden;Projekt\nMo;8;Umbau\nDi;8;Umbau\nMi;8;Umbau', 'Name;Std\nAnna;20\nBert;20', 'Name;Mo;Di;Mi\nAnna;8-16;8-16;8-16']) expect(shape(text)).toEqual(text.split('\n'));
});
