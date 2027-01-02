import { placeLabel, saysPlace, type Places } from '@/domain/places';
import type { ISODate } from '@/domain/types';
import { fmtDate, WEEKDAYS_SHORT } from '@/lib/format';

interface PrintShift {
  id: string;
  userId: string;
  date: ISODate;
  start: string;
  end: string;
  location: string;
  project?: string;
}

/**
 * The week for the notice board, shown on paper only. Everybody reads it there: it has names, times and
 * places, but no hours, notes, open shifts or reasons why somebody is off.
 */
export function PrintPlan({ company, title, department, days, holidays, users, shifts, unpublished, printedAt, places }: { company: string; title: string; department: string | null; days: ISODate[]; holidays: Record<ISODate, { name: string }>; users: Array<{ id: string; name: string }>; shifts: PrintShift[]; unpublished: boolean; printedAt: string; places: Places }) {
  const rows = users.map((u) => ({ key: u.id, name: u.name, shifts: shifts.filter((x) => x.userId === u.id) })).filter((r) => r.shifts.length);
  return (
    <div data-print data-testid="print-plan" className="print-landscape hidden print:block text-black">
      <h1 className="text-xl font-bold">{title}</h1>
      <p className="text-sm mb-3">
        {company}
        {department && `, ${department}`}
        {unpublished && <strong>. Entwurf: noch nicht alles veröffentlicht</strong>}
      </p>
      <table className="w-full table-fixed border-collapse text-xs [&_td]:border [&_td]:border-gray-400 [&_td]:p-1 [&_td]:align-top [&_td]:break-words [&_th]:border [&_th]:border-gray-400 [&_th]:p-1 [&_tr]:break-inside-avoid">
        <thead>
          <tr>
            <th scope="col" className="text-left w-[16%]">Name</th>
            {days.map((d, i) => (
              <th key={d} scope="col">
                {WEEKDAYS_SHORT[i]} {fmtDate(d, { year: false })}
                {holidays[d] && <span className="block font-normal">{holidays[d].name}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="text-left font-semibold">{r.name}</th>
              {days.map((d) => (
                <td key={d}>
                  {r.shifts
                    .filter((x) => x.date === d)
                    .sort((a, b) => a.start.localeCompare(b.start))
                    .map((x) => (
                      <div key={x.id} className="tabular-nums">
                        <span className="font-semibold whitespace-nowrap">{x.start}–{x.end}</span>
                        {x.project && <span className="block">{x.project}</span>}
                        {saysPlace(x.location, !!x.project, places.standard) && <span className="block">{placeLabel(x.location)}</span>}
                      </div>
                    ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs mt-2">Stand {printedAt}. Es gilt der Plan in der App.</p>
    </div>
  );
}
