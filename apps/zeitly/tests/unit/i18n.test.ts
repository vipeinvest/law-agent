import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { statutoryHolidaysAT } from '@/domain/holidays';
import { liveHints } from '@/domain/rules';
import { DEFAULT_RULES } from '@/domain/types';
import { browserLang, de, LANGS, makeT, type Lang } from '@/i18n/core';
import { loadDict } from '@/i18n/load';
import { MESSAGES } from '@/i18n/messages';
import { documentTitle, fmtDate, fmtDateLong, fmtDays, fmtMonth, noteText } from '@/lib/format';
import { tooMany } from '@/lib/rate-limit';
import { collectKeys, placeholders, sources } from '../helpers/i18n';

const OTHERS = LANGS.filter((l): l is Exclude<Lang, 'de'> => l !== 'de');
const { keys, dynamic } = collectKeys();
const t = async (lang: Lang) => makeT(lang, await loadDict(lang));

describe('dictionaries', () => {
  it('finds the texts in the source', () => {
    expect(keys.size).toBeGreaterThan(500);
    expect(keys.has('Einstempeln')).toBe(true);
  });

  it.each(OTHERS)('%s has every text, none that nobody uses, and the same placeholders', async (lang) => {
    const dict = await loadDict(lang);
    expect([...keys].filter(([k]) => !dict[k]?.trim()).map(([k, file]) => `${file}: ${k}`)).toEqual([]);
    expect(Object.keys(dict).filter((k) => !keys.has(k))).toEqual([]);
    expect(Object.entries(dict).filter(([k, v]) => placeholders(k) !== placeholders(v))).toEqual([]);
  });

  it('only constants marked with tk() are translated without the text at the place', () => {
    // names of tables, and single variables that hold a marked text
    const unknown = dynamic.map((d) => d.slice(d.indexOf(': ') + 2)).filter((code) => !/^([A-Z][A-Z_]+(\[.+\])?|[a-z]+|[a-zA-Z]+\.(label|title|hint|start_at|end_at)|placeLabel\(l\))$/.test(code));
    expect(unknown).toEqual([]);
  });

  it('German needs no dictionary', async () => {
    expect(await loadDict('de')).toEqual({});
    expect(de('Noch offen ({n})', { n: 3 })).toBe('Noch offen (3)');
    expect(makeT('tr', {})('Einstempeln')).toBe('Einstempeln');
  });
});

describe('messages of the server', () => {
  it('still stand in the code as they are listed', () => {
    const code = sources().filter((f) => !f.includes('/i18n/')).map((f) => readFileSync(f, 'utf8')).join('\n');
    // composed of parts that belong to a few words: checked by the tests below
    const composed = /^(\{what\} Bitte|\{months\}|An (1|\{n\}) |Am \{date\}|in |am \{|vom \{|Zu viele Codes angefordert\. Ein|Bitte wähle andere Tage oder|Bei einer Verlängerung)/;
    const gone = MESSAGES.filter((m) => !composed.test(m)).filter((m) => m.split(/\{\w+\}/).some((part) => part.trim().length > 2 && !code.includes(part.trim())));
    expect(gone).toEqual([]);
  });

  it('are found with what stands in the placeholders', async () => {
    const tr = await t('tr');
    expect(tr.msg('Die PIN stimmt nicht.')).toBe('PIN doğru değil.');
    expect(tr.msg('Nur 9:30 h Ruhezeit seit dem Vortag (mindestens 11:00 h).')).toBe('Önceki günden sonra sadece 9:30 saat dinlenme süresi var (en az 11:00 saat olmalı).');
    const en = await t('en');
    expect(en.msg('Bei mehr als 6:00 h Arbeitszeit ist eine Ruhepause von mindestens 30 Minuten zu halten (erfasst: 10 min).')).toBe('With more than 6:00 h of work, a break of at least 30 minutes is required (recorded: 10 min).');
  });

  it('translate what stands inside as well', async () => {
    const en = await t('en');
    expect(en.msg(tooMany('Zu viele falsche PINs.', 300).message)).toBe('Too many wrong PINs. Please try again in 5 minutes.');
    expect(en.msg(tooMany('Zu viele falsche PINs.', 60).message)).toBe('Too many wrong PINs. Please try again in 1 minute.');
    expect(en.msg('Heiliger Abend (halber Tag frei)')).toBe('Christmas Eve (half day off)');
    expect(en.msg('Am 24.12.2026 ist bereits Urlaub eingetragen. Bitte wähle andere Tage oder entferne zuerst den vorhandenen Eintrag.')).toBe('On 24.12.2026 there is already an absence: Holiday (Urlaub). Please choose other days or remove the existing entry first.');
    expect(en.msg('Am 24.12.2026 ist bereits Krankenstand beantragt. Bei einer Verlängerung trage nur die zusätzlichen Tage ein, oder bitte deine Führungskraft, den vorhandenen Eintrag zu entfernen.')).toBe('On 24.12.2026 an absence is already requested: Sick leave (Krankenstand). For an extension enter only the additional days, or ask your manager to remove the existing entry.');
    expect(en.msg('Jänner 2026, März 2026 sind freigegeben und gesperrt. Änderungen kannst du unter „Monat“ beim Tag als Korrektur beantragen.')).toBe('January 2026, March 2026 are approved and locked. You can request changes as a correction under “Month” on the day.');
    expect(en.msg('Zu viele falsche Codes für diese E-Mail-Adresse. Bitte neuen Code anfordern, er ist dann zehnstellig. Sechsstellige Codes gehen wieder in etwa 3 Stunden.')).toBe('Too many wrong codes for this email address. Please request a new code, it will have ten digits. Six-digit codes work again in about 3 hours.');
  });

  it('leave names alone, also those that mean something in the code or in the app', async () => {
    const en = await t('en');
    expect(en.msg('Den Arbeitsort „constructor“ gibt es nicht mehr. Bitte einen anderen wählen.')).toContain('“constructor”');
    expect(en.msg('Den Arbeitsort „Urlaub“ gibt es nicht mehr. Bitte einen anderen wählen.')).toContain('“Urlaub”');
    expect(en('constructor')).toBe('constructor');
    expect(en('Plan: {note}', { note: '{toString}' })).toBe('Plan: {toString}');
  });

  it('notes and titles that the app wrote are translated, those of people are not', async () => {
    const en = await t('en');
    const note = (n: string, source: string, x = en) => noteText({ note: n, source }, x);
    expect(note('wie geplant', 'plan')).toBe('as planned');
    expect(note('Plan (automatisch): Urlaub', 'plan')).toBe('Plan (automatic): Urlaub');
    expect(note('Lieferung · Ende eingetragen von Nina Hofer: Bus: verpasst', 'correction')).toBe('Lieferung · End entered by Nina Hofer: Bus: verpasst');
    expect(note('wie geplant', 'manual')).toBe('wie geplant');
    expect(note('Plan: x', 'plan', de)).toBe('Plan: x');
    const title = (kind: string, d: string, x = en) => documentTitle({ kind, title: d }, x);
    expect(title('payslip', 'Lohnzettel Dezember 2026, Korrektur')).toBe('Payslip (Lohnzettel) December 2026, Korrektur');
    expect(title('annual', 'Jahreslohnzettel 2026')).toBe('Annual payslip (Jahreslohnzettel) 2026');
    expect(title('other', 'Lohnzettel Dezember 2026')).toBe('Lohnzettel Dezember 2026');
    expect(title('payslip', 'Lohnzettel Dezember 2026', de)).toBe('Lohnzettel Dezember 2026');
  });

  it('that nobody listed stay German, and German stays as it is', async () => {
    expect((await t('ro')).msg('Etwas ganz Neues.')).toBe('Etwas ganz Neues.');
    expect(de.msg('Die PIN stimmt nicht.')).toBe('Die PIN stimmt nicht.');
  });

  it.each(OTHERS)('%s knows the public holidays and the hints of the running day', async (lang) => {
    const x = await t(lang);
    for (const h of statutoryHolidaysAT(2026)) expect(x.msg(h.name), h.name).not.toBe(h.name);
    const hints = [370, 500, 700, 730].flatMap((worked) => liveHints(worked, 0, DEFAULT_RULES, false));
    expect(hints.length).toBeGreaterThan(3);
    for (const h of hints) expect(x.msg(h), h).not.toBe(h);
  });
});

describe('language of the browser', () => {
  it('takes the first one we have', () => {
    expect(browserLang('sr-RS,sr;q=0.9,en;q=0.8')).toBe('bks');
    expect(browserLang('bs')).toBe('bks');
    expect(browserLang('pl,fr;q=0.9,hu;q=0.8,de;q=0.7')).toBe('hu');
    expect(browserLang('en;q=0.5,ro;q=0.9')).toBe('ro');
  });
  it('is null without one', () => {
    expect(browserLang('pl-PL')).toBeNull();
    expect(browserLang('de;q=0')).toBeNull();
    expect(browserLang('')).toBeNull();
    expect(browserLang(null)).toBeNull();
  });
});

describe('dates', () => {
  it('short ones stay as in Austria, long ones are written as the language does', async () => {
    expect(fmtDateLong('2026-12-25')).toBe('Freitag, 25. Dezember 2026');
    expect(await Promise.all(OTHERS.map(async (l) => fmtDateLong('2026-12-25', await t(l))))).toEqual(['Friday, 25 December 2026', 'petak, 25. decembra 2026.', '25 Aralık 2026 Cuma', '2026. december 25., péntek', 'vineri, 25 decembrie 2026']);
    expect(fmtMonth(2026, 1, await t('hu'))).toBe('2026. január');
    expect(fmtMonth(2026, 1)).toBe('Jänner 2026');
    expect(fmtMonth(2026, 1, await t('tr'))).toBe('Ocak 2026');
    expect(fmtDate('2026-10-12', { weekday: true }, await t('hu'))).toMatch(/^H\S* 12\.10\.2026$/);
    expect(fmtDate('2026-10-12', { weekday: true })).toMatch(/^Mo\S* 12\.10\.2026$/);
  });
  it('names are those of Intl, where it has the language', async () => {
    for (const lang of ['en', 'tr', 'hu', 'ro'] as const) {
      const x = await t(lang);
      for (let m = 0; m < 12; m++) expect(fmtMonth(2026, m + 1, x)).toContain(new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, m, 15))));
    }
  });
  it('one day and several', async () => {
    expect([1, 2.5].map((n) => fmtDays(n))).toEqual(['1 Tag', '2,5 Tage']);
    const ro = await t('ro');
    expect([1, 25].map((n) => fmtDays(n, ro))).toEqual(['1 zi', 'zile: 25']);
  });
});
