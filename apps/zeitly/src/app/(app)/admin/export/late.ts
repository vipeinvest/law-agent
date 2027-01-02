import type { LateItems } from '@/lib/pay-items';

const LATE = {
  next: ' Der Monat ist schon gemeldet: Der Betrag geht als Nachtrag mit den nächsten Dateien mit.',
  again: ' Hast du die Dateien dieses Monats schon weitergegeben, lade sie bitte noch einmal und gib sie der Lohnverrechnung.',
};
/** What becomes of items that were taken over after the files of their month. */
export const lateText = (late: LateItems | undefined): string => (late ? LATE[late] : '');
