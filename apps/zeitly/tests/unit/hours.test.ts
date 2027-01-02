import { describe, expect, it } from 'vitest';
import { formatHoursInput, parseDuration, parseHours, spellMinutes } from '@/domain/hours';

describe('parseHours (contract hours, balances, limits)', () => {
  it.each([
    ['38,5', 2310],
    ['38.5', 2310],
    ['38,5h', 2310],
    [' 38,5 h ', 2310],
    ['38,5 Std', 2310],
    ['38,5 Stunden', 2310],
    ['38:30', 2310],
    ['38:30 h', 2310],
    ['40', 2400],
    ['0', 0],
    ['38,25', 2295],
    ['7:05', 425],
  ])('%s → %d min', (text, min) => expect(parseHours(text)).toBe(min));
  it.each(['', ' ', 'abc', '38,5x', '38,5,5', '38:5', '38:60', '1.000,5', 'h', ',5h,', '--3', 'NaN', 'Infinity', '1e3'])('refuses "%s"', (text) => expect(parseHours(text)).toBeNull());
  it('takes a sign only where it makes sense', () => {
    expect(parseHours('-3')).toBeNull();
    expect(parseHours('-3', { signed: true })).toBe(-180);
    expect(parseHours('−3,5', { signed: true })).toBe(-210); // typographic minus
    expect(parseHours('+12,5', { signed: true })).toBe(750);
    expect(parseHours('-0:30', { signed: true })).toBe(-30);
  });
});

describe('formatHoursInput', () => {
  it.each([
    [2310, '38,5'],
    [2400, '40'],
    [2295, '38,25'],
    [-210, '-3,5'],
    [2290, '38:10'],
    [-10, '-0:10'],
    [0, '0'],
  ])('%d → %s', (min, text) => expect(formatHoursInput(min)).toBe(text));
  it('survives a round trip for every minute', () => {
    for (let m = -3000; m <= 3000; m++) expect(parseHours(formatHoursInput(m), { signed: true })).toBe(m);
  });
});

describe('parseDuration ("Nur Dauer")', () => {
  it.each([
    ['7:30', 450],
    ['07:30', 450],
    ['730', 450],
    ['0730', 450],
    ['1015', 615],
    ['7,5', 450],
    ['7.5', 450],
    ['7,5 h', 450],
    ['7', 420],
    ['7h', 420],
    ['7h30', 450],
    ['7 h 30 min', 450],
    ['7 Std 30 Min', 450],
    ['45 min', 45],
    ['7,75', 465], // 75 cannot be minutes
    ['7.00', 420], // both readings agree
    ['0:15', 15],
    ['24', 1440],
  ])('%s → %d min', (text, minutes) => expect(parseDuration(text)).toEqual({ kind: 'ok', minutes }));
  it.each([
    ['7.30', [450, 438]],
    ['7,30', [450, 438]],
    ['7,25', [445, 435]],
    ['45', [45]],
  ])('%s asks back', (text, options) => expect(parseDuration(text)).toEqual({ kind: 'ask', options }));
  it.each(['', '  '])('nothing typed yet', (text) => expect(parseDuration(text)).toEqual({ kind: 'empty' }));
  it.each(['abc', '0', '0:00', '7:60', '780', '2500', '25:00', '24:01', '-7', '7,333', '99', '7:3', '12345'])('refuses "%s"', (text) => expect(parseDuration(text)).toEqual({ kind: 'bad' }));
});

it('spells minutes the way people say them', () => {
  expect(spellMinutes(450)).toBe('7 Std 30 Min');
  expect(spellMinutes(420)).toBe('7 Std');
  expect(spellMinutes(45)).toBe('45 Min');
  expect(spellMinutes(-210)).toBe('−3 Std 30 Min');
});
