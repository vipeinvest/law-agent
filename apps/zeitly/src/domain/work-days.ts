import { parseHours } from './hours';
import { formatMinutes } from './time';

/** Work days the way people write them into a list: "Mo-Fr", "Sa, So", "Mittwoch bis Sonntag", "nach Dienstplan". */
const NAMES = ['montags?', 'dienstags?', 'mittwochs?', 'donnerstags?', 'freitags?', 'samstags?|sonnabends?', 'sonntags?'];
const SHORT = ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so'];
const ROSTER = /^(dienstplan|schichtplan|plan|dp|schichtdienst|wechseldienst|turnus|turnusdienst)$/;
const CHANGING = new RegExp(`${ROSTER.source}|^(wechselnde?|variabel|unterschiedlich|flexibel)$`);
const PART = '(?:tag|nacht|früh|spät|nachmittag)';
/** Duties that say nothing about the days: "12-Std-Dienste", "Tag/Nacht", "3-Schicht-Betrieb", "nach Bedarf". */
const DUTY = new RegExp(`^(?:nur |im )?(?:\\d{1,2}[ -]?(?:h|std\\.?|stunden)[ -]?(?:dienste?n?|schicht(?:en)?)|${PART}(?:dienste?|schicht)?-?(?:(?: ?[/,+&] ?| und | u\\.? )${PART}(?:dienste?|schicht)?-?)+|nacht(?:dienste?|schicht(?:en)?)|(?:[2-5][ -]?|zwei|drei|vier|fünf)?schicht(?:[ -]?betrieb)?|radl(?:dienst)?|rollierend|wechselschicht(?:en)?|(?:[2-5][ -]?schicht[ -]?)?voll ?konti(?:nuierlich)?)(?: ?\\(${PART}(?:(?: ?[/,+&] ?| und )${PART})+\\))?$`);
/** Somebody who only comes when called has no hours of the week either. */
const CALLED = /^(?:(?:nach|bei|n\.?|je nach) ?bedarf|auf abruf|fallweise(?: beschäftigt)?|gelegentlich)$/;
export const onlyWhenCalled = (text: string): boolean => CALLED.test(text.trim().toLowerCase().replace(/\s+/g, ' '));
const FILLER = /(?<!\p{L})(?:je|nach|laut|lt|gemäß|dem|tage)(?!\p{L})\.?/gu;
const dayOf = (word: string) => 1 + Math.max(SHORT.indexOf(word), NAMES.findIndex((re) => new RegExp(`^(?:${re})$`).test(word)));

const TIME = '(\\d{1,2})(?:[:.](\\d{2}))?';
const TIMES = new RegExp(`([^\\d]*)${TIME}\\s*(?:uhr|h)?\\s*(?:[-–—]|bis)\\s*${TIME}\\s*(?:uhr\\b|h\\b)?`, 'y');

/** Nobody works longer than that on a day: more is the time of two people who take turns, or the hours of a week. */
const DAY = 12 * 60;
const minuteOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
/** A night ends on the next day. */
export const spanLength = ({ from, to }: { from: string; to: string }): number => minuteOf(to) - minuteOf(from) + (from > to ? 1440 : 0);
const overlap = (a: { from: string; to: string }, b: { from: string; to: string }) => minuteOf(a.from) < minuteOf(b.from) + spanLength(b) && minuteOf(b.from) < minuteOf(a.from) + spanLength(a);
/** From the afternoon or evening until the morning, not two times in the wrong order. */
const isNight = (from: string, to: string) => from >= '14:00' && to <= '12:00';

export type DayTimes = Record<number, Array<{ from: string; to: string }>>;

/** Days with their times: "Mo/Mi/Fr 7:30-13:00, Di+Do 12:00-18:30", also in parts: "Mo-Fr 5-8 und 17-20". Null unless the whole text says just that, without times that overlap or are too long together. `loose`: also where it may be the time of two people who take turns; then only the days are certain. */
export function parseDayTimes(text: string, loose = false): DayTimes | null {
  const t = withoutNormal(text).trim().toLowerCase().replace(/[\s.,;]+$/, '');
  const out: DayTimes = {};
  let days: number[] | null = null;
  TIMES.lastIndex = 0;
  for (let at = 0; at < t.length; at = TIMES.lastIndex) {
    const m = TIMES.exec(t);
    if (!m) return null;
    // another part of the days before
    if (!days || !(loose ? /^\s*(?:[,;+&/]|und|u\.?)\s*$/ : /^\s*(?:[,;+&]|und|u\.?)\s*$/).test(m[1])) days = daysIn(m[1].replace(/^[\s,;:]+|[\s,;:]+$/g, ''));
    const [begin, to] = [[m[2], m[3]], [m[4], m[5]]].map(([h, min]) => `${h.padStart(2, '0')}:${min ?? '00'}`);
    const from = begin === '24:00' ? '00:00' : begin;
    if (!days || from === to || from >= '24:00' || (from > to && !isNight(from, to)) || to > '24:00' || [from, to].some((x) => x.slice(3) > '59') || days.some((d) => out[d]?.some((x) => overlap(x, { from, to })))) return null;
    for (const d of days) out[d] = [...(out[d] ?? []), { from, to }].sort((x, y) => x.from.localeCompare(y.from));
  }
  const parts = Object.values(out);
  // an hour of break may be in a day that is not split
  return parts.length && (loose || !parts.some((x) => x.reduce((n, w) => n + spanLength(w), 0) > DAY + (x.length > 1 ? 0 : 60))) ? out : null;
}

const LENGTH = /([^\d]*?)(?:\bje\s*)?(\d{1,2}(?:[.,]\d{1,2}|:[0-5]\d)?)\s*(?:h|std|stunden?)(?![\p{L}])\.?(?:\s*(?:pro|je|\/|am)\s*tag(?!\p{L})|\s*täglich)?/uy;
/** "7.30 h" is half past seven for one and 7.3 hours for another. */
const UNCLEAR = /[.,](?!00|25|50|75)[0-5]\d$/;
/** More in a week than that is none: "Mo-Fr 38,5 h" and "Mo-Fr 10 h" mean the week. */
const WEEK = 48 * 60;

/** Days with their length in minutes: "Mo, Mi, Fr 5 Std", "Mo-Do 8,5 h, Fr 4,5 h". `loose`: also where the length may be meant for the whole week; then only the days are certain. */
export function parseDayLengths(text: string, loose = false): Record<number, number> | null {
  const t = withoutNormal(text).trim().toLowerCase().replace(/[\s.,;]+$/, '');
  const out: Record<number, number> = {};
  LENGTH.lastIndex = 0;
  for (let at = 0; at < t.length; at = LENGTH.lastIndex) {
    const m = LENGTH.exec(t);
    const days = m && daysIn(m[1].replace(/^[\s,;:]+|[\s,;:]+$/g, ''));
    const minutes = m && parseHours(m[2]);
    if (!days || !minutes || minutes > (loose ? WEEK : DAY) || minutes / days.length > DAY || days.some((d) => out[d])) return null;
    if (!loose && UNCLEAR.test(m[2])) return null;
    // "Di, Do 10 Std" may well be the week
    if (!loose && days.length > 1 && !/(?<!\p{L})(je|pro|am|täglich)(?!\p{L})|\/\s*tag/u.test(m[0]) && (minutes > 600 || (minutes > 480 && minutes / days.length >= 240))) return null;
    for (const d of days) out[d] = minutes;
  }
  const all = Object.values(out).reduce((n, m) => n + m, 0);
  return all > 0 && (loose || all <= WEEK) ? out : null;
}

/** Both lengths that "7.30 h" can mean, null where there is no such text. */
export function twoLengths(text: string): [string, string] | null {
  const m = (text.match(/\d{1,2}[.,]\d{2}(?=\s*(?:h|std))/gi) ?? []).find((n) => UNCLEAR.test(n));
  return m ? [m.replace(/[.,]/, ':'), formatMinutes(parseHours(m)!)] : null;
}

/** "Mo, Mi, Fr 15 Std": nobody works that long on a day, so it is the week. */
export function weekInDays(text: string): number | null {
  const lengths = [...new Set(Object.values(parseDayLengths(text, true) ?? {}))];
  return lengths.length === 1 && lengths[0] > DAY && !twoLengths(text) ? lengths[0] : null;
}

const IN_TURN = '(?:im wechsel|abwechselnd|wechselnd)';
const SHORT_LONG = new RegExp(`^(?:${IN_TURN} )?(kurz|lang)e?(?: woche)? ?(?:[/,+&-]| und | ) ?(kurz|lang)e?(?: wochen?)?(?: ${IN_TURN})?$`);
const EVERY_OTHER = /^(?:mo-fr[, ]+)?(?:(?:jede[rn]? (?:2\.|zweite[rn]?)|alle (?:2|zwei) wochen|14-?tägig) fr(?:eitag)?|fr(?:eitag)?(?: alle (?:2|zwei) wochen| 14-?tägig)) frei$/;
const TO_FRIDAY = new RegExp(`^(?:mo-do ?/ ?mo-fr|mo-fr ?/ ?mo-do)(?: ${IN_TURN})?$`);
/** "kurze/lange Woche", "jeden 2. Freitag frei": Monday to Friday, and every other Friday off. */
export function weeksInTurn(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/\s*[–—]\s*|\s*-\s*/g, '-').replace(/\s+/g, ' ').replace(/[.,;]$/, '');
  const [, a, b] = SHORT_LONG.exec(t) ?? [];
  return (!!a && a !== b) || EVERY_OTHER.test(t) || TO_FRIDAY.test(t);
}

const PART_OF_DAY = '(?:vormittags?|nachmittags?|ganztags|halbtags|abends?|nachts?|früh|spät|(?:tag|nacht|früh|spät)(?:dienste?|schicht))';
/** "ab 4:00", "Beginn 6 Uhr": with the end open it says nothing about hours. */
const BEGINS = '(?:ab|beginn|start)[: ]\\s*(?:ca\\.?\\s*)?(?:[01]?\\d|2[0-3])(?::[0-5]\\d|\\.[0-5]\\d(?=\\s*uhr)|\\.(?:00|1[3-9]|[2-5]\\d))?(?:\\s*(?:uhr|h))?';
const ONLY_TIME = new RegExp(`(?<=\\p{L}[.,]?) \\(?(?:${PART_OF_DAY}|${BEGINS})\\)?$`, 'u');
/** Only part of a day, so that a full week would be wrong: "halbtags", "Mo-Fr vormittags". */
const HALF = '(?<!\\p{L})(?:halbtags|vormittags?|nachmittags?)(?!\\p{L})';
/** "Mo-Fr, Sa vormittag": only the last day is a short one, after a week that is full without it. */
const LAST_HALF = new RegExp(`^(.*(?:[-–—]|(?<!\\p{L})bis(?!\\p{L})).*?)\\s*(?:[,;+&/]|(?<!\\p{L})(?:und|u\\.))\\s*\\p{L}+\\.?\\s+${HALF}[\\s.,;]*$`, 'iu');
const FEW = 4;
const countOf = (text: string) => ((days) => (Array.isArray(days) ? days.length : 0))(parseWorkDays(text));
/** Evenings fill a week in a bar, two of them do not. */
export const halfDays = (text: string): boolean =>
  new RegExp(HALF, 'iu').test(text) ? ((before) => new RegExp(HALF, 'iu').test(before) || countOf(before) < FEW)(LAST_HALF.exec(text)?.[1] ?? '') : /(?<!\p{L})abends?(?!\p{L})/iu.test(text) && ((n) => n > 0 && n < FEW)(countOf(text));
/** The same hours for everybody and no turns, which says nothing about the days: "Normalschicht Mo-Do 7-16". */
const NORMAL = '(?:normal|tag)(?:schicht|dienst)|normalarbeitszeit|gleitzeit';
const withoutNormal = (text: string): string => text.replace(new RegExp(`^\\s*(?:${NORMAL})[,:]?\\s+(?=\\S)`, 'i'), '');
/** Only when on a day, not on which. */
export const saysNoDays = (text: string): boolean => new RegExp(`^(?:nur |immer )?(?:(?:früh|spät)(?:schicht|dienst)?|nachmittags?(?:schicht|dienst)|tag|nacht|normal|vormittags?|nachmittags?|ganztags|halbtags|abends?|${NORMAL}|${BEGINS})[.,;]?$`).test(text.trim().toLowerCase());

const SOME_DAYS = /(?<!\d)([1-6])[ -]?tage?(?:[ -]?woche|\s*(?:\/|pro|je|in der)\s*woche)(?!\p{L})/iu;
/** ISO weekdays, 'plan' for changing days by the roster, or null when the text names no days. */
export function parseWorkDays(text: string): number[] | 'plan' | null {
  if (weeksInTurn(text)) return [1, 2, 3, 4, 5];
  // "Mo-Sa (5-Tage-Woche)": open on six days, and everybody works on five of them
  const some = SOME_DAYS.exec(text);
  const open = some && text.replace(some[0], ' ').replace(/[()]/g, ' ').replace(/^[\s,;:]+|[\s,;:]+$/g, '');
  if (some && open) {
    const days = parseWorkDays(open);
    return !Array.isArray(days) || days.length === Number(some[1]) ? days : days.length > Number(some[1]) ? 'plan' : null;
  }
  // the part of the day says nothing about which days
  const t = withoutNormal(text).trim().toLowerCase().replace(ONLY_TIME, '');
  // only these words: "macht den Dienstplan" says something else
  const words = t.split(/[^\p{L}]+/u).filter(Boolean);
  if (words.some((w) => CHANGING.test(w)) && words.every((w) => CHANGING.test(w) || /^(je|nach|laut|lt|gemäß|dem|tage)$/.test(w))) return 'plan';
  if (onlyWhenCalled(text) || DUTY.test(text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.,;]$/, ''))) return 'plan';
  const times = /\d/.test(t) && (parseDayTimes(t, true) ?? parseDayLengths(t, true));
  if (times) return Object.keys(times).map(Number);
  const changing = words.filter((w) => CHANGING.test(w));
  if (!changing.length) return daysIn(t.replace(/^(?:nur|immer|jede[ns])\s+/, ''));
  // "Mo-Sa wechselnd" is five days out of six; on five days or fewer only the times may change
  const days = daysIn(changing.reduce((rest, w) => rest.replace(w, ' '), t).replace(FILLER, ' ').replace(/[():]/g, ' ').trim());
  return days && (days.length > 5 || changing.some((w) => ROSTER.test(w))) ? 'plan' : null;
}

/** "6 Tage" a week: five are Monday to Friday and six to Saturday. Fewer do not say which, which only matters without a roster. */
export function daysByNumber(text: string, byRoster: boolean): number[] | null {
  const n = Number(/^([1-7])(?:[ -]?tage?(?:[ -]woche|(?: ?\/ ?| pro | je | in der )woche)?)?$/i.exec(text.trim())?.[1] ?? 0);
  return n >= (byRoster ? 1 : 5) ? [1, 2, 3, 4, 5, 6, 7].slice(0, n) : null;
}

/** Days that are said with a word, or only for a part of them: that may just as well be about an extra duty. */
export const looseDays = (text: string): boolean => plainDays(text.toLowerCase()) !== text.toLowerCase();

/** Words for several days, and the part of a day after one of them: "Fr abend, Sa, So". */
const plainDays = (t: string): string =>
  t.replace(/(?<!\p{L})(?:am )?wochenenden?(?!\p{L})/gu, 'sa-so').replace(/(?<!\p{L})(?:unter der woche|wochentags)(?!\p{L})/gu, 'mo-fr').replace(new RegExp(`(?<=\\p{L}\\.?) ${PART_OF_DAY}(?=\\s*(?:[,;+&/]|und |$))`, 'gu'), '');

function daysIn(t: string): number[] | null {
  const days = new Set<number>();
  for (const part of plainDays(t).replace(/\s*(?:[-–—]|\bbis\b)\s*/g, '-').split(/[\s,;/+&]+|\bund\b|\bu\b\.?/).filter(Boolean)) {
    const ends = part.split('-').map((w) => dayOf(w.replace(/\.$/, '')));
    if (ends.length > 2 || ends.some((d) => !d)) return null;
    for (let d = ends[0]; ; d = (d % 7) + 1) {
      days.add(d);
      if (d === ends[ends.length - 1]) break;
    }
  }
  return days.size ? [...days].sort() : null;
}
