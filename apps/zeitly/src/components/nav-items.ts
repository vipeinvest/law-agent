import { tk } from '@/i18n/core';

export interface NavItem {
  href: string;
  label: string;
  icon: 'clock' | 'week' | 'month' | 'palm' | 'user' | 'dash' | 'users' | 'approvals' | 'projects' | 'export' | 'import' | 'settings' | 'audit' | 'plan' | 'costs' | 'notices' | 'documents';
  badge?: number;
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
    { href: '/admin/freigaben', label: 'Freigaben', icon: 'approvals', badge: pending },
    { href: '/admin/dienstplan', label: 'Dienstplan', icon: 'plan' },
    { href: '/admin/export', label: 'Export', icon: 'export' },
  ];
  if (role !== 'payroll') items.push({ href: '/admin/abwesenheiten', label: 'Abwesenheiten', icon: 'palm' }, { href: '/admin/mitteilungen', label: 'Mitteilungen', icon: 'notices' });
  if (role !== 'manager') items.push({ href: '/admin/dokumente', label: 'Dokumente', icon: 'documents' });
  if (role === 'owner' || role === 'admin') {
    items.push({ href: '/admin/mitarbeiter', label: 'Mitarbeiter', icon: 'users' }, { href: '/admin/kosten', label: 'Kosten', icon: 'costs' }, { href: '/admin/projekte', label: 'Projekte', icon: 'projects' }, { href: '/admin/import', label: 'Import', icon: 'import' }, { href: '/admin/einstellungen', label: 'Einstellungen', icon: 'settings' }, { href: '/admin/protokoll', label: 'Protokoll', icon: 'audit' });
  }
  return items;
}
