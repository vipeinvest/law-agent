/** How somebody is employed, the way lists say it. */
const WITH_JOB = '(?:[- ]?beschäftigt(?:er?|e[:*]r)?| beschäftigung)?';
export const CASUAL = new RegExp(`^fallweise${WITH_JOB}$`, 'i');
const MARGINAL = new RegExp(`^(?:(?:gfb,? ?)?geringf(?:\\.|ügige?r?${WITH_JOB})|gfb|gfg\\.?)$`, 'i');
/** What somebody may earn in a month and still be marginally employed (§ 5 Abs 2 ASVG), the same since 2025. */
const MARGINAL_PAY = 551.1;
/** A column with the pay by the hour. */
export const isWageColumn = (heading: string): boolean => /^(?:brutto-?)?(?:stunden-?(?:brutto-?)?lohn|lohn ?(?:pro|je|\/) ?(?:stunde|std\.?|h))(?: ?\(?(?:brutto|€|eur|euro)(?: ?\/ ?(?:h|std\.?))?\)?)?$/i.test(heading.trim());
/** Hours a month that go with an hourly pay, down to the quarter of an hour, in minutes. Null where it cannot be the pay of an hour. */
export const marginalMinutes = (pay: number | null): number | null => (pay !== null && pay >= 8 && pay <= 60 ? Math.floor(((MARGINAL_PAY / pay) * 60) / 15) * 15 : null);
/** A free contract or a contract for work: no employee, so vacation by law does not go with it. */
const FREE = /^(?:(?:freier?|fr\.?) ?(?:dienst(?:nehmer(?:[:*/]?in)?|vertrag|verhältnis)|mitarbeiter(?:[:*/]?in)?|dn)|fdv|(?:auf )?honorar(?:basis|kraft)?|werkvertrag(?:snehmer(?:[:*/]?in)?)?)$/i;
export const isFree = (text: string): boolean => FREE.test(text.trim());
const SHARE = /^(?:vollzeit|teilzeit|vz|tz|(?:fix ?)?angestellt(?:er?|e[:*/]r)?|arbeiter(?:[:*/]?in)?)$/i;
export const isMarginal = (text: string): boolean => MARGINAL.test(text.trim());
/** A cell that says nothing else: a column of these is understood without a place of its own. */
export const isKind = (text: string): boolean => [CASUAL, MARGINAL, SHARE, FREE].some((r) => r.test(text.trim()));
