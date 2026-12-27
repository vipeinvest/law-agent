'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import clsx from 'clsx';
import { Building2, CalendarClock, CalendarDays, CalendarRange, ClipboardCheck, Clock, Download, Euro, FileSpreadsheet, FileText, FolderKanban, LayoutDashboard, LogOut, Megaphone, Menu, Palmtree, Settings, ShieldCheck, UserRound, Users } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { byGroup, type EdgeLink, type NavItem } from './nav-items';
const ICONS = { clock: Clock, week: CalendarRange, month: CalendarDays, palm: Palmtree, user: UserRound, dash: LayoutDashboard, users: Users, approvals: ClipboardCheck, projects: FolderKanban, export: Download, import: FileSpreadsheet, settings: Settings, audit: ShieldCheck, plan: CalendarClock, costs: Euro, notices: Megaphone, documents: FileText };

const EDGE_ICONS = { clock: Clock, firms: Building2 };

function isActive(pathname: string, href: string): boolean {
  if (href === '/app' || href === '/admin') return pathname === href;
  return pathname === href || pathname.startsWith(href + '/');
}

export function SideNav({ items, brand, user, edge }: { items: NavItem[]; brand: ReactNode; user: { name: string; email: string; roleLabel: string }; edge: EdgeLink[] }) {
  const t = useT();
  const pathname = usePathname();
  return (
    <aside className="hidden lg:flex lg:flex-col w-60 shrink-0 border-r border-line bg-card min-h-dvh sticky top-0 h-dvh">
      <div className="p-4 border-b border-line">{brand}</div>
      <nav className="p-2 flex-1 overflow-auto">
        {byGroup(items).map(({ group, items: list }) => (
          <div key={group ?? ''} role="group" aria-label={group}>
            {group && <div aria-hidden className="px-3 pt-3 pb-1 text-xs font-medium text-muted">{group}</div>}
            {list.map((it) => {
              const Icon = ICONS[it.icon];
              const active = isActive(pathname, it.href);
              return (
                <Link key={it.href} href={it.href} className={clsx('flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium mb-0.5', active ? 'bg-brand-soft text-brand' : 'text-ink hover:bg-black/5')}>
                  <Icon className="w-5 h-5" />
                  <span className="flex-1">{t(it.label)}</span>
                  {it.badge ? <span className="badge bg-accent text-white">{it.badge}</span> : null}
                </Link>
              );
            })}
          </div>
        ))}
        {/* a full load: the menu and its language belong to the layout, which stays on a change within the app */}
        {edge.map((it) => {
          const Icon = EDGE_ICONS[it.icon];
          return (
            <a key={it.href} href={it.href} className={clsx('mt-3 flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium border border-dashed border-line', it.icon === 'firms' && isActive(pathname, it.href) ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-black/5')}>
              <Icon className="w-5 h-5" /> {t(it.label)}
            </a>
          );
        })}
      </nav>
      <div className="p-3 border-t border-line text-sm">
        <div className="font-medium truncate">{user.name}</div>
        <div className="text-xs text-muted truncate">{user.roleLabel}</div>
        <form action="/api/auth/logout" method="post" className="mt-2">
          <button className="btn-ghost btn-sm w-full justify-start text-muted">
            <LogOut className="w-4 h-4" /> {t('Abmelden')}
          </button>
        </form>
      </div>
    </aside>
  );
}

const TAB = 'w-full flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] max-[340px]:tracking-tighter font-medium relative';

/** Phone navigation. With `more` it shows four items and opens the rest, the area switch and the logout as a sheet. */
export function BottomNav({ items, more, edge }: { items: NavItem[]; more?: boolean; edge: EdgeLink[] }) {
  const t = useT();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const shown = more ? items.slice(0, 4) : items.slice(0, 5);
  const rest = more ? items.slice(4) : [];
  const restActive = rest.some((it) => isActive(pathname, it.href));
  const restBadge = rest.reduce((n, it) => n + (it.badge ?? 0), 0);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);
  const row = 'w-full flex items-center gap-3 px-3 min-h-12 rounded-lg text-sm font-medium';
  return (
    <>
      {open && (
        <div className="lg:hidden fixed inset-0 z-20 bg-black/40 flex flex-col justify-end no-print" onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label={t('Weitere Bereiche')} className="bg-card rounded-t-2xl p-3 pb-20 max-h-[85dvh] overflow-auto" onClick={(e) => e.stopPropagation()}>
            {byGroup(rest).map(({ group, items: list }) => (
              <div key={group ?? ''} role="group" aria-label={group}>
                {group && <div aria-hidden className="px-3 pt-3 pb-1 text-xs font-medium text-muted">{group}</div>}
                {list.map((it) => {
                  const Icon = ICONS[it.icon];
                  return (
                    <Link key={it.href} href={it.href} onClick={() => setOpen(false)} className={clsx(row, isActive(pathname, it.href) ? 'bg-brand-soft text-brand' : 'text-ink')}>
                      <Icon className="w-5 h-5" />
                      <span className="flex-1">{t(it.label)}</span>
                      {it.badge ? <span className="badge bg-accent text-white">{it.badge}</span> : null}
                    </Link>
                  );
                })}
              </div>
            ))}
            {edge.map((it) => {
              const Icon = EDGE_ICONS[it.icon];
              return (
                <a key={it.href} href={it.href} className={clsx(row, 'text-ink')}>
                  <Icon className="w-5 h-5" /> {t(it.label)}
                </a>
              );
            })}
            <form action="/api/auth/logout" method="post" className="border-t border-line mt-2 pt-2">
              <button className={clsx(row, 'text-muted')}>
                <LogOut className="w-5 h-5" /> {t('Abmelden')}
              </button>
            </form>
          </div>
        </div>
      )}
      <nav aria-label={t('Hauptmenü')} className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-card border-t border-line safe-bottom no-print">
        <ul className="grid" style={{ gridTemplateColumns: `repeat(${shown.length + (more ? 1 : 0)}, minmax(0, 1fr))` }}>
          {shown.map((it) => {
            const Icon = ICONS[it.icon];
            const active = isActive(pathname, it.href);
            return (
              <li key={it.href}>
                <Link href={it.href} onClick={() => setOpen(false)} className={clsx(TAB, active ? 'text-brand' : 'text-muted')}>
                  <Icon className="w-5 h-5" />
                  {t(it.label)}
                  {it.badge ? <span className="absolute top-1 right-1/4 badge bg-accent text-white px-1.5">{it.badge}</span> : null}
                </Link>
              </li>
            );
          })}
          {more && (
            <li>
              <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="dialog" className={clsx(TAB, open || restActive ? 'text-brand' : 'text-muted')}>
                <Menu className="w-5 h-5" />
                {t('Mehr')}
                {restBadge ? <span className="absolute top-1 right-1/4 badge bg-accent text-white px-1.5">{restBadge}</span> : null}
              </button>
            </li>
          )}
        </ul>
      </nav>
    </>
  );
}

export function TopBar({ brand, title, right }: { brand: ReactNode; title?: string; right?: ReactNode }) {
  return (
    <header className="lg:hidden sticky top-0 z-20 bg-card/95 backdrop-blur border-b border-line px-4 h-14 flex items-center justify-between no-print">
      <div className="flex items-center gap-3 min-w-0">
        {brand}
        {title && <span className="text-sm font-semibold truncate">{title}</span>}
      </div>
      {right}
    </header>
  );
}
