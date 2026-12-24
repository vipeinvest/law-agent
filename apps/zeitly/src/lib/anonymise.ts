/**
 * Removes the reference to a person from stored JSON (month snapshots) and keeps figures and labels.
 * Works on the key names, so it does not depend on one version of the structure.
 */
const PERSONAL_KEY = /^((user|employee|person|first|last|full|display)?_?name|email|e_?mail|personnel_?(no|number)|phone|(employee|user|absence|entry)?_?notes?|comment|(submitted|approved)?_?ip|sv_?number|iban|birth_?date|submitted_?by_?name|approved_?by_?name)$/i;
/** Below these keys a "name" is a label of the company (project, holiday, rule set), not of a person. */
const LABELS = /^(projects?|project_?labels?|by_?project|holidays?|rules|org|organisation)$/i;

export function scrubPersonal(value: unknown, knownValues: string[]): unknown {
  const known = knownValues.filter(Boolean);
  const isKnown = (s: string) => known.some((k) => s === k || (k.length > 5 && s.includes(k)));
  const walk = (v: unknown, labels: boolean): unknown => {
    if (typeof v === 'string') return isKnown(v) ? null : v;
    if (Array.isArray(v)) return v.map((x) => walk(x, labels));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, PERSONAL_KEY.test(k) && !(labels && k === 'name') ? null : walk(x, labels || LABELS.test(k))]));
  };
  return walk(value, false);
}
