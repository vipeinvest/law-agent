import { tk } from '@/i18n/core';

export interface NavItem {
  href: string;
  label: string;
  icon: 'clock' | 'week' | 'month' | 'palm' | 'user' | 'dash' | 'users' | 'approvals' | 'projects' | 'export' | 'import' | 'settings' | 'audit' | 'plan' | 'costs' | 'notices' | 'documents';
  badge?: number;
  /** Heading it stands under; none for what is needed every day. */
  group?: string;
}

/** The entries at the edge of the menu: the other half of the app, and the own accounts in other companies. */
export interface EdgeLink {
  href: string;
  label: string;
  icon: 'clock' | 'firms';
}

export function employeeNav(): NavItem[] {
  return [
    { href: '/app', label: tk('Heute'), icon: 'clock' },
    { href: '/app/woche', label: tk('Woche'), icon: 'week' },
    { href: '/app/monat', label: tk('Monat'), icon: 'month' },
    { href: '/app/abwesenheiten', label: tk('Abwesenheit'), icon: 'palm' },
    { href: '/app/profil', label: tk('Profil'), icon: 'user' },
  ];
}
export function adminNav(role: string, pending = 0): NavItem[] {
  const items: NavItem[] = [
    { href: '/admin', label: 'Team', icon: 'dash' },
    // payroll decides nothing and has no page of these
    ...(role === 'payroll' ? [] : ([{ href: '/admin/freigaben', label: 'Freigaben', icon: 'approvals', badge: pending }, { href: '/admin/dienstplan', label: 'Dienstplan', icon: 'plan' }] satisfies NavItem[])),
    { href: '/admin/export', label: 'Export', icon: 'export', group: 'Auswerten' },
  ];
  if (role !== 'payroll') items.push({ href: '/admin/abwesenheiten', label: 'Abwesenheiten', icon: 'palm' }, { href: '/admin/mitteilungen', label: 'Mitteilungen', icon: 'notices' });
  const admin = role === 'owner' || role === 'admin';
  if (role === 'manager') items.push({ href: '/admin/projekte', label: 'Projekte', icon: 'projects', group: 'Auswerten' });
  if (admin) items.push({ href: '/admin/mitarbeiter', label: 'Mitarbeiter', icon: 'users', group: 'Verwalten' });
  if (role !== 'manager') items.push({ href: '/admin/dokumente', label: 'Dokumente', icon: 'documents', group: 'Verwalten' });
  if (admin) items.push({ href: '/admin/kosten', label: 'Kosten', icon: 'costs', group: 'Auswerten' }, { href: '/admin/projekte', label: 'Projekte', icon: 'projects', group: 'Auswerten' }, { href: '/admin/import', label: 'Import', icon: 'import', group: 'Verwalten' }, { href: '/admin/einstellungen', label: 'Einstellungen', icon: 'settings', group: 'Verwalten' }, { href: '/admin/protokoll', label: 'Protokoll', icon: 'audit', group: 'Verwalten' });
  return items;
}

/** The entries under their headings, those of every day first; the phone takes its four tabs from the plain list. */
export function byGroup(items: NavItem[]): Array<{ group?: string; items: NavItem[] }> {
  const groups = new Map<string | undefined, NavItem[]>([[undefined, []], ['Auswerten', []], ['Verwalten', []]]);
  for (const it of items) groups.set(it.group, [...(groups.get(it.group) ?? []), it]);
  return [...groups].filter(([, list]) => list.length).map(([group, list]) => ({ group, items: list }));
}
