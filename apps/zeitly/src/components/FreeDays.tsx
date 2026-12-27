'use client';

const DAYS = [
  ['12-24', '24. Dezember'],
  ['12-31', '31. Dezember'],
] as const;

/** 24 and 31 December are ordinary working days by law; what is free comes from the collective agreement or the company. */
export function FreeDays({ value, onChange }: { value: Record<string, number>; onChange: (v: Record<string, number>) => void }) {
  return (
    <div className="flex flex-wrap gap-3">
      {DAYS.map(([md, label]) => (
        <label key={md} className="block">
          <span className="block mb-1 text-sm font-medium text-muted">{label}</span>
          <select className="input w-auto" value={String(value[md] ?? 0)} onChange={(e) => onChange({ ...value, [md]: Number(e.target.value) })}>
            <option value="0">normaler Arbeitstag</option>
            <option value="0.5">halber Tag frei</option>
            <option value="1">ganzer Tag frei</option>
          </select>
        </label>
      ))}
    </div>
  );
}
