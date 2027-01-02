import type { OrgRow } from './org';

/** Giving away an own shift: off = not in the app; manager = whoever plans hears it; team = suitable colleagues are asked at once as well. */
export const HANDOVER = ['off', 'manager', 'team'] as const;
export type Handover = (typeof HANDOVER)[number];
export const handoverOf = (org: Pick<OrgRow, 'settings'>): Handover => HANDOVER.find((x) => x === org.settings?.shiftHandover) ?? 'manager';
