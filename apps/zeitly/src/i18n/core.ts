/**
 * Texts in the language of the reader. The German text is the key, so the code stays readable and a text without a
 * translation simply shows in German. Pure: used on the server, in the browser and in tests.
 */
import { MESSAGES } from './messages';

/** `bks` is Bosnian, Croatian and Serbian in one version (Latin script), as is usual on Austrian forms. */
export const LANGS = ['de', 'en', 'bks', 'tr', 'hu', 'ro'] as const;
export type Lang = (typeof LANGS)[number];
/** Each in its own language: whoever needs the choice cannot read the others. */
export const LANG_NAMES: Record<Lang, string> = { de: 'Deutsch', en: 'English', bks: 'Bosanski / Hrvatski / Srpski', tr: 'Türkçe', hu: 'Magyar', ro: 'Română' };
/** For `<html lang>`: a code that browsers and screen readers know. */
export const HTML_LANG: Record<Lang, string> = { de: 'de-AT', en: 'en', bks: 'hr', tr: 'tr', hu: 'hu', ro: 'ro' };
/** Remembers the language on a device where nobody is signed in. */
export const LANG_COOKIE = 'zt_lang';

export const isLang = (v: unknown): v is Lang => LANGS.includes(v as Lang);

/** The first language of the browser that we have ("sr-RS,sr;q=0.9,en;q=0.8"), null when there is none. */
export function browserLang(accept: string | null | undefined): Lang | null {
  const wanted = (accept ?? '')
    .split(',')
    .map((part) => {
      const [tag, q] = part.trim().toLowerCase().split(/\s*;\s*q=/);
      return { code: tag.split('-')[0], q: q === undefined ? 1 : Number(q) || 0 };
    })
    .filter((x) => x.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { code } of wanted) {
    const lang = ['bs', 'hr', 'sr', 'sh'].includes(code) ? 'bks' : code;
    if (isLang(lang)) return lang;
  }
  return null;
}

export type Dict = Record<string, string>;
export type Params = Record<string, string | number>;
export type Translate = (key: string, params?: Params) => string;
export interface T extends Translate {
  lang: Lang;
  /** Translates a finished German message of the server; one we do not know stays German. */
  msg: (message: string) => string;
}

const fill = (text: string, params?: Params): string => (params ? text.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : all)) : text);
/** Marks a text that is translated later, where it is shown; the test for the dictionaries finds it by this. */
export const tk = <K extends string>(key: K): K => key;

const MONTH = /(Jänner|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember) (20\d\d)/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Placeholders that hold a name somebody gave: a company may call a place "Urlaub". */
const NAMES = new Set(['place']);
let templates: Array<{ key: string; names: string[]; pattern: RegExp }> | null = null;

/** Messages with placeholders as patterns, the most precise ones first. Built once, when the first message is translated. */
function patterns() {
  templates ??= MESSAGES.filter((key) => key.includes('{'))
    .map((key) => {
      const names: string[] = [];
      const parts = key.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? (names.push(part), '([\\s\\S]+?)') : escape(part)));
      return { key, names, pattern: new RegExp(`^${parts.join('')}$`) };
    })
    .sort((a, b) => b.key.replace(/\{\w+\}/g, '').length - a.key.replace(/\{\w+\}/g, '').length);
  return templates;
}

export function makeT(lang: Lang, dict: Dict): T {
  // a place or a note can be called "constructor": only what the dictionary itself holds counts
  const text = (key: string): string | undefined => (Object.hasOwn(dict, key) ? dict[key] : undefined);
  const t = ((key, params) => fill(text(key) ?? key, params)) as T;
  t.lang = lang;
  t.msg = (message) => {
    if (lang === 'de') return message;
    const whole = text(message);
    if (whole) return whole;
    for (const { key, names, pattern } of patterns()) {
      const found = dict[key] && pattern.exec(message);
      // what stands in the placeholders can be a text of ours again: "Urlaub", "in 5 Minuten", "November 2026"
      if (found) return fill(dict[key], Object.fromEntries(names.map((name, i) => [name, NAMES.has(name) ? found[i + 1] : t.msg(found[i + 1])])));
    }
    return message.replace(MONTH, (_, month: string, y: string) => t('{month} {y}', { month: t(month), y }));
  };
  return t;
}

/** German, the default everywhere: admin pages, exports and mails need no language. */
export const de: T = makeT('de', {});
