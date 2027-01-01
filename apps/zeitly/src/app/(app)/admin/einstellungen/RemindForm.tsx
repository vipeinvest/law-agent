'use client';
import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';

/** What the app writes to people by itself. */
export function RemindForm({ times, late, vacation, payroll }: { times: boolean; late: boolean; vacation: boolean; payroll: boolean }) {
  return (
    <div className="space-y-4">
      <Switch name="autoRemind" on={times} title="Per E-Mail an offene Zeiten erinnern">
        Wer aus der Woche davor Tage ohne Zeiten hat oder den Vormonat nicht eingereicht hat, bekommt am ersten Arbeitstag der Woche und des Monats in der Früh eine E-Mail. An freien Tagen, im Urlaub und im Krankenstand kommt nichts, sie geht dann am ersten Tag danach hinaus. Wer noch nicht eingeladen ist, bekommt keine.
      </Switch>
      <Switch name="tellLate" on={late} title="Melden, wenn jemand zu Schichtbeginn nicht eingestempelt ist">
        15 Minuten nach Beginn einer veröffentlichten Schicht bekommen die Person und ihre Führungskraft eine E-Mail, je Schicht einmal und auch in der Nacht. Nicht gemeldet wird, wer an dem Tag eine Abwesenheit hat oder beantragt hat, die Zeiten von Hand einträgt oder den Dienstplan automatisch übernimmt.
      </Switch>
      <Switch name="autoVacation" on={vacation} title="An alten Urlaub erinnern">
        Wer noch Urlaub aus dem vorletzten Jahr oder davor hat, wird Anfang Februar aufgefordert, ihn zu nehmen, und bei offenen Tagen nochmals Anfang Oktober. Der Hinweis auf die Verjährung kommt im Namen des Betriebs in die App und per E-Mail. Wer ein Gespräch braucht (zu wenige Arbeitstage übrig, schon in einem früheren Jahr hingewiesen, nicht erreichbar), bleibt auf der Startseite der Führungskräfte. Prüft vorher die Urlaubskonten: Der erste Hinweis geht am nächsten Arbeitstag weg, im Jänner erst im Februar.
      </Switch>
      <Switch name="payrollReady" on={payroll} title="Der Lohnverrechnung melden, wenn ein Monat fertig ist">
        Ist der Vormonat für alle freigegeben, bekommen Personen mit der Rolle „Lohnverrechnung“ am nächsten Werktag in der Früh eine E-Mail mit dem Link zu den Dateien. Wer mehrere Firmen betreut, bekommt eine E-Mail für alle. Habt ihr den Monat selbst schon gesendet oder als übernommen markiert, kommt nichts.
      </Switch>
    </div>
  );
}

export function Switch({ name, on, title, children }: { name: 'autoRemind' | 'tellLate' | 'autoVacation' | 'payrollReady' | 'badWeather'; on: boolean; title: string; children: ReactNode }) {
  const router = useRouter();
  const [checked, setChecked] = useState(on);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(value: boolean) {
    setBusy(true);
    setChecked(value);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [name]: value }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setChecked(!value);
      return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    }
    setMsg({ ok: true, text: value ? 'Eingeschaltet.' : 'Ausgeschaltet.' });
    router.refresh();
  }

  return (
    <div className="space-y-2">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={checked} aria-disabled={busy} onChange={(e) => !busy && save(e.target.checked)} />
        <span>
          <span className="font-medium">{title}</span>
          <span className="block text-muted">
            {children}
          </span>
        </span>
      </label>
      <p role="status" className={`text-sm ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>{msg?.text}</p>
    </div>
  );
}
