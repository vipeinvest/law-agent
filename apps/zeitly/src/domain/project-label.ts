interface Named { code: string; name: string }
/** The code beside the name; null for a job that is only a number or a licence plate, nobody reads it twice. */
export const secondName = (p: Named): string | null => (p.code.toLowerCase() === p.name.toLowerCase() ? null : p.code);
/** "7 – Bremsen Berger" */
export const projectLabel = (p: Named): string => [secondName(p), p.name].filter(Boolean).join(' – ');
