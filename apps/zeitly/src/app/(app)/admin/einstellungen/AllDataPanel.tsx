'use client';
import { useEffect, useState } from 'react';
import { Spinner } from '@/components/ui';

interface Info {
  people: number;
  documents: number;
  bytes: number;
  busy: boolean;
}
const size = (bytes: number) => (bytes < 1024 * 1024 ? 'unter 1 MB' : bytes < 1024 ** 3 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${(bytes / 1024 ** 3).toFixed(1).replace('.', ',')} GB`);
const load = () => fetch('/api/export/all?info=1').then(async (r) => (r.ok ? ((await r.json()) as Info) : null), () => null);

/** The download runs as a normal one of the browser: it can be far larger than what fits into this page. */
export function AllDataPanel({ isOwner }: { isOwner: boolean }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [checking, setChecking] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (isOwner) load().then(setInfo);
  }, [isOwner]);
  async function start() {
    setChecking(true);
    setMsg(null);
    const now = await load(); // also notices a login that has ended, before the browser leaves for an error page
    setChecking(false);
    if (!now) return setMsg({ ok: false, text: 'Der Server ist gerade nicht erreichbar. Bitte in ein paar Minuten nochmals versuchen.' });
    if (now.busy) return setMsg({ ok: false, text: 'Es läuft schon ein Download. Bitte abwarten, bis er fertig ist.' });
    setInfo(now);
    window.location.assign('/api/export/all');
    setMsg({ ok: true, text: 'Der Download hat begonnen. Den Fortschritt zeigt der Browser.' });
  }
  return (
    <section className="card p-4 sm:p-5 scroll-mt-20" id="alle-daten">
      <h2 className="font-semibold mb-1">Alle Daten herunterladen</h2>
      <p className="text-sm text-muted mb-3">
        Eine ZIP-Datei mit allem, was hier gespeichert ist: Tabellen für Excel, je Person ein Ordner mit Lohnzetteln und Unterlagen, und alle Datensätze als JSON. Zum Sichern oder für den Wechsel zu einem anderen Programm. Die Datei enthält Gesundheits-, Bank- und Lohndaten, bitte entsprechend aufbewahren.
      </p>
      {isOwner ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <button className="btn-secondary btn-sm" onClick={start} disabled={checking}>
            {checking ? <Spinner /> : 'ZIP herunterladen'}
          </button>
          {info && (
            <span className="text-muted">
              {info.people} {info.people === 1 ? 'Person' : 'Personen'}, {info.documents} {info.documents === 1 ? 'Datei' : 'Dateien'}
              {info.documents > 0 && ` (${size(info.bytes)})`}
            </span>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">Das können nur Inhaber:innen.</p>
      )}
      {msg && (
        <p className={`text-sm mt-2 ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`} role="status">
          {msg.text}
        </p>
      )}
    </section>
  );
}
