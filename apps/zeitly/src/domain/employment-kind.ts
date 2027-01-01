/** How somebody is employed, the way lists say it. */
const WITH_JOB = '(?:[- ]?beschäftigt(?:er?|e[:*]r)?| beschäftigung)?';
export const CASUAL = new RegExp(`^fallweise${WITH_JOB}$`, 'i');
const MARGINAL = new RegExp(`^(?:gfb,? ?)?geringfügige?r?${WITH_JOB}$`, 'i');
const SHARE = /^(?:vollzeit|teilzeit|vz|tz)$/i;
export const isMarginal = (text: string): boolean => MARGINAL.test(text.trim());
/** A cell that says nothing else: a column of these is understood without a place of its own. */
export const isKind = (text: string): boolean => [CASUAL, MARGINAL, SHARE].some((r) => r.test(text.trim()));
