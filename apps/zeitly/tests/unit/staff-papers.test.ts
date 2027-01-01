import { expect, it } from 'vitest';
import { paperColumns, paperIn, paperName } from '@/domain/staff-papers';

const day = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const columns = (headers: string[], cells: string[]) => paperColumns(headers, [cells], new Set(), day).map((i) => headers[i]);

it('names of papers without the words about their end', () => {
  expect(['Ausweis gültig bis', 'Erste Hilfe (bis)', 'Staplerschein', 'FS C Ablaufdatum', 'Gültig bis', 'Kürbisschein'].map(paperName)).toEqual(['Ausweis', 'Erste Hilfe', 'Staplerschein', 'FS C', '', 'Kürbisschein']);
});
it('nothing about residence, health or the contract becomes a qualification', () => {
  const heads = ['Aufenthaltstitel bis', 'Arbeitsbewilligung gültig bis', 'Reisepass gültig bis', 'Impfung bis', 'Gesundheitsausweis', 'Behindertenausweis', 'Befristet bis', 'Karenz bis', 'Ausweis bis'];
  expect(columns(heads, heads.map(() => '2030-01-01'))).toEqual(['Ausweis bis']);
});
it('a column without anything to go by is left alone', () => {
  expect(columns(['Anwesend bis', 'Ausweisnummer', 'Staplerschein', 'Kranschein'], ['17 Uhr', 'A-4711', 'nein', 'ja'])).toEqual(['Kranschein']);
  expect([paperIn('', day), paperIn('keiner', day), paperIn('X', day), paperIn('gültig bis 2030-01-01', day), paperIn('bald', day)]).toEqual([false, false, null, '2030-01-01', undefined]);
});
