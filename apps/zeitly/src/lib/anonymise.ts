/** Keys that hold personal data, whatever version of the structure they come from. */
const PERSONAL_KEY = /^((user|employee|person|first|last|full|display)?_?name|email|e_?mail|personnel_?(no|number)|phone|(employee|user|absence|entry)?_?notes?|comment|(submitted|approved)?_?ip|sv_?number|iban|birth_?date|submitted_?by_?name|approved_?by_?name)$/i;
/** Below these keys a "name" is a label of the company (project, holiday, rule set), not of a person. */
const LABELS = /^(projects?|project_?labels?|by_?project|holidays?|rules|org|organisation)$/i;

function matcher(knownValues: string[]): (s: string) => boolean {
  const known = knownValues.filter(Boolean).map((k) => k.toLowerCase());
  return (s) => known.some((k) => s.toLowerCase() === k || (k.length > 5 && s.toLowerCase().includes(k)));
}

/** Clears only texts that contain a known value (name, e-mail address) of the person; everything else stays. */
export function scrubKnown(value: unknown, knownValues: string[]): unknown {
  const isKnown = matcher(knownValues);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return isKnown(v) ? null : v;
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  return walk(value);
}

/**
 * Removes the reference to a person from stored JSON (month snapshots) and keeps figures and labels.
 * Works on the key names, so it does not depend on one version of the structure.
 */
export function scrubPersonal(value: unknown, knownValues: string[]): unknown {
  const isKnown = matcher(knownValues);
  const walk = (v: unknown, labels: boolean): unknown => {
    if (typeof v === 'string') return isKnown(v) ? null : v;
    if (Array.isArray(v)) return v.map((x) => walk(x, labels));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, PERSONAL_KEY.test(k) && !(labels && k === 'name') ? null : walk(x, labels || LABELS.test(k))]));
  };
  return walk(value, false);
}
