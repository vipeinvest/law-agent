import Link from 'next/link';
import clsx from 'clsx';

/** Chooses one department; nothing is shown while nobody on the page belongs to one. */
export function DepartmentTabs({ departments, current, href, className }: { departments: Array<{ id: string; name: string }>; current: string | null; href: (id: string | null) => string; className?: string }) {
  if (!departments.length) return null;
  return (
    <nav aria-label="Abteilung" className={clsx('flex flex-wrap items-center gap-1', className)}>
      {[{ id: null, name: 'Alle' }, ...departments].map((d) => (
        <Link key={d.id ?? 'all'} href={href(d.id)} scroll={false} aria-current={current === d.id ? 'true' : undefined} className={clsx('tab', current === d.id && 'tab-active')}>
          {d.name}
        </Link>
      ))}
    </nav>
  );
}
