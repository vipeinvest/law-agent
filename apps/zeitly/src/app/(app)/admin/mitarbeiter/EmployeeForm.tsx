'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { HoursInput } from '@/components/HourInputs';
import { ROLE_LABELS, WEEKDAYS_SHORT } from '@/lib/format';
import { formatHoursInput, parseHours } from '@/domain/hours';
import { formatMinutes, toISODate } from '@/domain/time';
import { fmtDate } from '@/lib/format';
import type { Employment, Role } from '@/domain/types';

export interface EmployeeFormValue {
  id?: string;
  email: string;
  name: string;
  role: Role;
  personnelNo: string;
  managerId: string;
  active: boolean;
  employment: Employment;
}

export function EmployeeForm({ initial, managers, isOwner, selfId, questionnaire = true }: { initial: EmployeeFormValue; managers: Array<{ id: string; name: string }>; isOwner: boolean; selfId: string; /** personnel questionnaire available */ questionnaire?: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [sendInvite, setSendInvite] = useState(true);
  const [sendOnboarding, setSendOnboarding] = useState(questionnaire);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const emp = v.employment;
  const setEmp = (patch: Partial<Employment>) => setV({ ...v, employment: { ...emp, ...patch } });
  const [hours, setHours] = useState({ weekly: formatHoursInput(emp.weeklyMinutes), balance: formatHoursInput(emp.openingBalanceMinutes) });

  function refuse(id: string, text: string) {
    setMsg({ ok: false, text });
    document.getElementById(id)?.focus();
  }

  /** Without a last day the target would go on after somebody left, and the last payslip would show missing hours. */
  function setActive(active: boolean) {
    const today = toISODate(new Date(), 'Europe/Vienna');
    const endDate = active ? (emp.endDate && emp.endDate <= today ? null : emp.endDate) : emp.endDate || today;
    setV({ ...v, active, employment: { ...emp, endDate } });
  }

  /** Switched on for somebody who had none, the account starts today: the time before was not recorded. */
  function setRecordsTime(recordsTime: boolean) {
    setEmp({ recordsTime, ...(recordsTime && v.id && initial.employment.recordsTime === false ? { trackingStart: toISODate(new Date(), 'Europe/Vienna') } : {}) });
  }

  /** Contract data also changes the past of the account: say by how much before it is saved. */
  async function balanceChangeWanted(id: string, employment: object): Promise<boolean> {
    const res = await fetch('/api/admin/users/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, employment }) }).catch(() => null);
    const d = res?.ok ? ((await res.json().catch(() => null)) as { before: number; after: number; waiting: string[] } | null) : null;
    if (!d) return true; // saving itself reports a missing connection or a wrong value
    const text = [];
    if (d.before !== d.after) text.push(`Das Zeitkonto von ${v.name} (Stand gestern) ändert sich von ${formatMinutes(d.before, { sign: true })} h auf ${formatMinutes(d.after, { sign: true })} h.`);
    if (d.waiting.length) text.push(`Diese Monate zählen erst nach ihrer Freigabe, weil ein späterer Monat schon freigegeben ist: ${d.waiting.slice(0, 6).join(', ')}${d.waiting.length > 6 ? ` und ${d.waiting.length - 6} weitere` : ''}.`);
    return !text.length || confirm(`${text.join('\n\n')}\n\nSo speichern?`);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const weeklyMinutes = parseHours(hours.weekly);
    if (weeklyMinutes === null || weeklyMinutes > 3600) return refuse('e-wh', 'Nicht gespeichert: Bitte bei „Wochenstunden laut Vertrag“ eine Zahl von 0 bis 60 angeben, z. B. 38,5.');
    const openingBalanceMinutes = parseHours(hours.balance, { signed: true });
    if (openingBalanceMinutes === null || Math.abs(openingBalanceMinutes) > 60000) return refuse('e-ob', 'Nicht gespeichert: Bitte beim Startsaldo Stunden angeben, z. B. 12,5 oder -3. Ohne Übertrag 0.');
    setBusy(true);
    setMsg(null);
    const employment = { ...emp, weeklyMinutes, openingBalanceMinutes, startDate: emp.startDate || null, endDate: emp.endDate || null, trackingStart: emp.trackingStart || null };
    if (v.id && !(await balanceChangeWanted(v.id, employment))) return setBusy(false);
    const body = { ...(v.id ? { id: v.id, active: v.active } : { sendInvite, sendOnboarding }), email: v.email, name: v.name, role: v.role, personnelNo: v.personnelNo || null, managerId: v.managerId || null, employment };
    const res = await fetch('/api/admin/users', { method: v.id ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!res) {
      setBusy(false);
      return setMsg({ ok: false, text: 'Nicht gespeichert: Keine Verbindung zum Server.' });
    }
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: d.error || 'Fehler' });
    setHours({ weekly: formatHoursInput(weeklyMinutes), balance: formatHoursInput(openingBalanceMinutes) });
    setMsg({ ok: true, text: v.id ? 'Gespeichert.' : 'Angelegt' + (sendInvite ? ' und Einladung gesendet.' : '.') });
    if (!v.id) router.push(`/admin/mitarbeiter/${d.user.id}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <section className="card p-4 sm:p-5">
        <h2 className="font-semibold mb-3">Person</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Name" htmlFor="e-name">
            <input id="e-name" className="input" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} required />
          </Field>
          <Field label="Dienstliche E-Mail (Login)" htmlFor="e-email">
            <input id="e-email" type="email" className="input" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} required />
          </Field>
          <Field label="Rolle" htmlFor="e-role" hint="Mitarbeiter sehen nur eigene Zeiten. Vorgesetzte ihr Team. Lohnverrechnung nur Exporte.">
            <select id="e-role" className="input" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role, employment: v.id || (v.role === 'owner') === (e.target.value === 'owner') ? emp : { ...emp, recordsTime: e.target.value !== 'owner' } })} disabled={v.id === selfId}>
              {(Object.keys(ROLE_LABELS) as Role[]).filter((r) => r !== 'owner' || isOwner || v.role === 'owner').map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Personalnummer" htmlFor="e-pn" hint="Für den Lohn-Export">
            <input id="e-pn" className="input" value={v.personnelNo} onChange={(e) => setV({ ...v, personnelNo: e.target.value })} />
          </Field>
          <Field label="Vorgesetzte:r" htmlFor="e-mgr">
            <select id="e-mgr" className="input" value={v.managerId} onChange={(e) => setV({ ...v, managerId: e.target.value })}>
              <option value="">– keine Zuordnung –</option>
              {managers
                .filter((m) => m.id !== v.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </Field>
          {v.id && v.id !== selfId && (
            <Field label="Status">
              <label className="flex items-center gap-2 h-11 text-sm">
                <input type="checkbox" checked={v.active} onChange={(e) => setActive(e.target.checked)} /> aktiv (deaktivierte Konten können sich nicht anmelden; Daten bleiben erhalten{!v.active && emp.endDate ? `; Soll und Zeitkonto enden mit dem Austritt am ${fmtDate(emp.endDate)}` : ''})
              </label>
            </Field>
          )}
        </div>
      </section>

      {v.role !== 'payroll' && (
        <section className="card p-4 sm:p-5">
          <h2 className="font-semibold mb-3">Arbeitszeitmodell</h2>
          <label className="flex items-center gap-2 text-sm mb-3">
            <input type="checkbox" checked={emp.recordsTime !== false} onChange={(e) => setRecordsTime(e.target.checked)} /> Erfasst Arbeitszeit (sonst kein Soll, kein Zeitkonto, nicht in Teamlisten und Exporten)
          </label>
          <div className={emp.recordsTime === false ? 'hidden' : 'grid sm:grid-cols-2 gap-3'}>
            <Field label="Wochenstunden laut Vertrag" htmlFor="e-wh">
              <HoursInput id="e-wh" value={hours.weekly} onChange={(weekly) => setHours({ ...hours, weekly })} />
            </Field>
            <Field label="Arbeitstage">
              <div className="flex gap-1 flex-wrap">
                {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                  <button type="button" key={d} className={`btn btn-sm ${emp.workDays.includes(d) ? 'btn-secondary' : 'btn-ghost border border-line'}`} onClick={() => setEmp({ workDays: emp.workDays.includes(d) ? emp.workDays.filter((x) => x !== d) : [...emp.workDays, d].sort() })}>
                    {WEEKDAYS_SHORT[d - 1]}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Erfassungsart" htmlFor="e-rm" hint="„Nur Dauer“ nur bei weitgehend selbstbestimmter Arbeitszeit/Arbeitsort (§ 26 Abs 3 AZG).">
              <select id="e-rm" className="input" value={emp.recordMode} onChange={(e) => setEmp({ recordMode: e.target.value as Employment['recordMode'] })}>
                <option value="full">Beginn, Ende, Pausen</option>
                <option value="duration_only">Nur Dauer der Tagesarbeitszeit</option>
              </select>
            </Field>
            <Field label="Kostensatz je Stunde (EUR)" htmlFor="e-cost" hint="Inklusive Lohnnebenkosten. Grundlage für das Personalkosten-Budget im Dienstplan, nur für Admin und Inhaber sichtbar.">
              <input id="e-cost" type="number" step="0.01" min="0" className="input" value={emp.hourlyCost ?? ''} onChange={(e) => setEmp({ hourlyCost: e.target.value === '' ? null : Number(e.target.value) })} placeholder="z. B. 28,50" />
            </Field>
            <Field label="Urlaubsanspruch (Arbeitstage/Jahr)" htmlFor="e-vac">
              <input id="e-vac" type="number" step="0.5" className="input" value={emp.vacationDaysPerYear} onChange={(e) => setEmp({ vacationDaysPerYear: Number(e.target.value) })} />
            </Field>
            <Field label="Eintritt" htmlFor="e-start">
              <input id="e-start" type="date" className="input" value={emp.startDate ?? ''} onChange={(e) => setEmp({ startDate: e.target.value || undefined })} />
            </Field>
            <Field label="Zeiterfassung ab" htmlFor="e-track" hint={emp.trackingStart ? 'Ab diesem Tag zählt das Zeitkonto. Der Startsaldo ist der Stand am Morgen dieses Tages.' : 'Leer: Das Zeitkonto zählt ab dem Eintritt.'}>
              <input id="e-track" type="date" className="input" value={emp.trackingStart ?? ''} onChange={(e) => setEmp({ trackingStart: e.target.value || null })} />
            </Field>
            <Field label="Austritt (optional)" htmlFor="e-end">
              <input id="e-end" type="date" className="input" value={emp.endDate ?? ''} onChange={(e) => setEmp({ endDate: e.target.value || null })} />
            </Field>
            <Field label="Zeitkonto-Startsaldo (Stunden)" htmlFor="e-ob" hint="Übertrag aus dem bisherigen System, z. B. 12,5 oder -3">
              <HoursInput id="e-ob" signed value={hours.balance} onChange={(balance) => setHours({ ...hours, balance })} />
            </Field>
            <div className="space-y-2 text-sm pt-6">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={emp.gleitzeit} onChange={(e) => setEmp({ gleitzeit: e.target.checked })} /> Gleitzeitvereinbarung (§ 4b AZG, Normalarbeitszeit bis 10 h)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={emp.allIn} onChange={(e) => setEmp({ allIn: e.target.checked })} /> All-in / Überstundenpauschale (ÜSt werden ausgewiesen, als abgegolten markiert)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={!!emp.teleworkAgreement} onChange={(e) => setEmp({ teleworkAgreement: e.target.checked })} /> Schriftliche Telearbeitsvereinbarung liegt vor (§ 2h AVRAG)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={!!emp.azgExempt} onChange={(e) => setEmp({ azgExempt: e.target.checked })} /> Vom AZG ausgenommen (leitende Angestellte, § 1 Abs 2 Z 8) – keine Grenzwertprüfung
              </label>
              <div className="pt-2 border-t border-line mt-2">
                <div className="font-medium mb-1">Dienstplan</div>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={emp.targetMode === 'plan'} onChange={(e) => setEmp({ targetMode: e.target.checked ? 'plan' : 'contract' })} /> Soll-Zeit aus veröffentlichtem Dienstplan (statt Vertragsmuster) – für Teilzeit mit wechselnden Tagen
                </label>
                <label className="flex items-center gap-2 mt-1">
                  <input type="checkbox" checked={!!emp.autoAdoptPlan} onChange={(e) => setEmp({ autoAdoptPlan: e.target.checked })} /> Geplante Schichten nachts automatisch als Ist übernehmen, wenn nichts gebucht wurde (Negativzeiterfassung; Korrektur durch MA bleibt möglich)
                </label>
              </div>
            </div>
          </div>
        </section>
      )}

      {!v.id && (
        <div className="space-y-1 text-sm">
          {questionnaire && <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={sendOnboarding} onChange={(e) => setSendOnboarding(e.target.checked)} />
            <span>
              <strong>Onboarding-Fragebogen senden</strong> (empfohlen): Die Person ergänzt Stammdaten für ÖGK-Anmeldung und Lohnverrechnung selbst – per Foto von Ausweis/e-card/Meldezettel, Spracheingabe, Dokumenten-Upload. Nach dem Absenden erhält sie automatisch ihren Zugang zur Zeiterfassung.
            </span>
          </label>}
          {!sendOnboarding && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} /> {questionnaire ? 'Nur Einladungs-E-Mail' : 'Einladung per E-Mail'} mit Login-Anleitung senden
            </label>
          )}
        </div>
      )}
      {msg && <p data-testid="form-message" role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</p>}
      <button className="btn-primary" disabled={busy}>
        {busy ? <Spinner /> : v.id ? 'Speichern' : 'Anlegen'}
      </button>
    </form>
  );
}
