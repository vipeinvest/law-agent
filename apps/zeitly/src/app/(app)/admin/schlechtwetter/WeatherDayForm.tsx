'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Field, Spinner } from '@/components/ui';
import { WEATHER, type Weather } from '@/domain/bad-weather';
import { projectLabel } from '@/domain/project-label';
import type { WeatherPerson } from '@/lib/bad-weather';
import { fmtH } from '@/lib/format';

/** The same weather for everybody on site, but each of them gets what is missing of the own day. */
export function WeatherDayForm({ date, today, people, projects }: { date: string; today: string; people: WeatherPerson[]; projects: Array<{ id: string; code: string; name: string }> }) {
  const router = useRouter();
  const free = people.filter((p) => !p.state);
  const [who, setWho] = useState<string[]>([]);
  const [hours, setHours] = useState('');
  const [rest, setRest] = useState(true);
  const [reason, setReason] = useState<Weather>('rain');
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const chosen = free.filter((p) => who.includes(p.id));
  const typed = Number(hours.replace(',', '.'));
  const minutes = rest ? null : hours.trim() && typed > 0 && typed <= 12 ? Math.round(typed * 60) : undefined;
  const share = (p: WeatherPerson) => Math.min(minutes ?? p.open, p.open);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (minutes === undefined) return setError('Bitte die ausgefallenen Stunden angeben, z. B. 3,5.');
    setBusy(true);
    const res = await fetch('/api/admin/bad-weather', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ date, userIds: chosen.map((p) => p.id), minutes, reason, projectId: projectId || null }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gespeichert: Keine Verbindung.');
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error || 'Speichern fehlgeschlagen.');
    setDone(`Eingetragen für ${chosen.map((p) => `${p.name} (${fmtH(share(p))})`).join(', ')}.`);
    setWho([]);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-4 max-w-3xl" noValidate>
      <Card title="Was ist ausgefallen?">
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Datum" htmlFor="weather-date">
            <input id="weather-date" type="date" className="input" defaultValue={date} max={today} onChange={(e) => e.target.value > '2000' && e.target.value <= today && router.push(`/admin/schlechtwetter?d=${e.target.value}`)} />
          </Field>
          <Field label="Wetter" htmlFor="weather-reason">
            <select id="weather-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value as Weather)}>
              {Object.entries(WEATHER).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Baustelle" htmlFor="weather-site">
            <select id="weather-site" className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Keine Angabe</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <fieldset className="mt-3 text-sm">
          <legend className="font-medium">Wie lange?</legend>
          <label className="flex items-center gap-2 py-1.5 cursor-pointer">
            <input type="radio" name="weather-length" checked={rest} onChange={() => setRest(true)} /> Was vom Tag noch fehlt
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 py-1.5 cursor-pointer">
              <input type="radio" name="weather-length" checked={!rest} onChange={() => setRest(false)} /> Nur einige Stunden:
            </label>
            <input aria-label="Stunden" className="input !w-20" inputMode="decimal" placeholder="3,5" value={hours} onFocus={() => setRest(false)} onChange={(e) => setHours(e.target.value)} />
          </div>
        </fieldset>
      </Card>
      <Card
        title="Wer war betroffen?"
        action={
          free.length > 1 && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setWho(chosen.length === free.length ? [] : free.map((p) => p.id))}>
              {chosen.length === free.length ? 'Niemand' : 'Alle'}
            </button>
          )
        }
      >
        <p className="text-sm text-muted mb-1">Zuerst sollen die gearbeiteten Stunden eingetragen sein, dann stimmt auch der Rest. Die Entschädigung gibt es für Arbeiter:innen und Lehrlinge am Bau, nicht für Angestellte.</p>
        <ul className="grid sm:grid-cols-2 gap-x-4 text-sm" data-testid="weather-people">
          {people.map((p) => (
            <li key={p.id}>
              <label className={`flex items-start gap-2 py-2 ${p.state ? 'text-muted' : 'cursor-pointer'}`}>
                <input type="checkbox" className="mt-1" disabled={!!p.state} checked={!p.state && who.includes(p.id)} onChange={(e) => setWho(e.target.checked ? [...who, p.id] : who.filter((x) => x !== p.id))} />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {p.name}
                  <span className="block text-xs text-muted">{p.state ?? `${p.worked ? `${fmtH(p.worked)} gearbeitet` : 'nicht gearbeitet'}${p.lost ? `, ${fmtH(p.lost)} schon eingetragen` : ''}, es ${minutes ? 'fallen' : 'fehlen'} ${fmtH(share(p))}${minutes ? ' aus' : ''}`}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </Card>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {done && <p role="status" className="text-sm bg-emerald-50 text-emerald-900 rounded-lg p-3">{done}</p>}
      <button className="btn-primary w-full sm:w-auto" disabled={busy || !chosen.length}>
        {busy ? <Spinner /> : !chosen.length ? 'Bitte auswählen, wer betroffen war' : chosen.length === 1 ? 'Für 1 Person eintragen' : `Für ${chosen.length} Personen eintragen`}
      </button>
    </form>
  );
}
