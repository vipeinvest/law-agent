import { de, makeT, type Dict, type Lang, type T } from './core';

/** Each language is a chunk of its own, so that a browser only gets the one it needs. */
const FILES: Record<Exclude<Lang, 'de'>, () => Promise<{ default: Dict }>> = {
  en: () => import('./en'),
  bks: () => import('./bks'),
  tr: () => import('./tr'),
  hu: () => import('./hu'),
  ro: () => import('./ro'),
};

export const loadDict = async (lang: Lang): Promise<Dict> => (lang === 'de' ? {} : (await FILES[lang]()).default);
export const loadT = async (lang: Lang): Promise<T> => (lang === 'de' ? de : makeT(lang, await loadDict(lang)));
