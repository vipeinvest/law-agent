import { describe, expect, it } from 'vitest';
import { paperColumns, paperIn, paperName, jobNames } from '@/domain/staff-papers';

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

describe('what somebody works as', () => {
  it('is one and the same for men and women', () => {
    expect(jobNames(['Trainerin', 'Trainer', 'Empfang', ''])).toEqual([['Trainer:in'], ['Trainer:in'], ['Empfang'], []]);
    expect(jobNames(['Koch', 'Köchin', 'Verkäufer', 'Verkäuferin', 'Arzt', 'Ärztin'])).toEqual([['Koch/Köchin'], ['Koch/Köchin'], ['Verkäufer:in'], ['Verkäufer:in'], ['Arzt/Ärztin'], ['Arzt/Ärztin']]);
    expect(jobNames(['Pädagogin', 'Pädagoge', 'Bürokauffrau', 'Bürokaufmann'])).toEqual([['Pädagoge/Pädagogin'], ['Pädagoge/Pädagogin'], ['Bürokaufmann/Bürokauffrau'], ['Bürokaufmann/Bürokauffrau']]);
    expect(jobNames(['Kellner/in', 'Kellnerin', 'Trainer/Trainerin'])).toEqual([['Kellner:in'], ['Kellner:in'], ['Trainer:in']]);
    expect(jobNames(['Trainerin Yoga', 'Trainer Yoga'])).toEqual([['Trainer:in Yoga'], ['Trainer:in Yoga']]);
  });
  it('stays as it is written where there is only one form', () => {
    expect(jobNames(['Trainerin', 'Köchin', 'Kellner/in', 'aHPh', 'ahph', 'Medizin', 'Büro'])).toEqual([['Trainerin'], ['Köchin'], ['Kellner/in'], ['aHPh'], ['ahph'], ['Medizin'], ['Büro']]);
  });
  it('is called what the company calls it already', () => {
    expect(jobNames(['Trainerin', 'Empfang'], ['trainer', 'Staplerschein'])).toEqual([['trainer'], ['Empfang']]);
    expect(jobNames(['Trainerin', 'Trainer'], ['Trainer:in'])).toEqual([['Trainer:in'], ['Trainer:in']]);
    // both forms are there already: each keeps its own
    expect(jobNames(['Trainerin', 'Trainer'], ['Trainer', 'Trainerin'])).toEqual([['Trainerin'], ['Trainer']]);
  });
  it('can be two things', () => {
    expect(jobNames(['Trainer / Empfang', 'Empfang, Kassa', 'Schlosser/Schweißer', 'Service + Bar'])).toEqual([['Trainer', 'Empfang'], ['Empfang', 'Kassa'], ['Schlosser', 'Schweißer'], ['Service', 'Bar']]);
    for (const one of ['Kraftfahrer Klasse B, C, E', 'Kraftfahrer LKW/PKW', 'Berufskraftfahrer (PKW und LKW)', 'Service-/Barkraft', 'Helfer 1/2']) expect(jobNames([one])).toEqual([[one]]);
  });
  it('a long cell does not hold anybody up', () => {
    const start = Date.now();
    jobNames([`${'a/'.repeat(40_000)}in`, `Koch${' '.repeat(50_000)}x`]);
    expect(Date.now() - start).toBeLessThan(300);
  });
});
it('a job written for everybody stays one job', () => {
  for (const job of ['Kaufmann/frau', 'Verkäufer/innen', 'Verkäufer/-in', 'Ein/Verkauf', 'Ein-/Verkauf', 'Hausmeister/in']) expect(jobNames([job]).flat()).toHaveLength(1);
  expect(jobNames(['Hausmeister/in, Fahrer/in'])[0]).toHaveLength(2);
  expect(jobNames(['Bar/Küche'])[0]).toEqual(['Bar', 'Küche']);
});
