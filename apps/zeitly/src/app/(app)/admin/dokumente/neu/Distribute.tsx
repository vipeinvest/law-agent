'use client';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { DocumentKind, PageGuess } from '@/domain/documents';
import type { Proposal, Recipient } from '@/lib/documents';
import { fmtMonth, MONTHS } from '@/lib/format';
import { Card, Field, Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

const KIND_LABELS: Record<DocumentKind, string> = { payslip: 'Lohnzettel', annual: 'Jahreslohnzettel', other: 'Anderes Dokument' };
const BY: Record<NonNullable<PageGuess['by']>, string> = { sv: 'SV-Nummer', number: 'Name und Personalnummer', name: 'Name', file: 'Dateiname' };
const WHOLE: Record<NonNullable<Proposal['files'][number]['whole']>, string> = {
  locked: 'Mit Kennwort geschützt: Die Datei geht unverändert an eine Person, sie braucht das Kennwort.',
  protected: 'Gegen Änderungen geschützt: Die Datei geht unverändert an eine Person. Zum Aufteilen bitte ohne Schutz speichern.',
  signed: 'Digital signiert: Die Datei geht unverändert an eine Person. Zum Aufteilen bitte im Lohnprogramm ohne Signatur ausgeben.',
  fixed: 'Lässt sich nicht sicher aufteilen und wird nicht verteilt, zum Beispiel weil Teile der Seiten verdeckt sind. Bitte im Lohnprogramm neu als PDF ausgeben, am besten eine Datei je Person.',
};
const SKIP = 'skip';
const NO_ANSWER = 'Keine Antwort vom Server. Bitte Verbindung prüfen und nochmals versuchen.';

interface Props {
  kinds: DocumentKind[];
  year: number;
  month: number;
  maxBytes: number;
}

function DistributeOpen({ kinds, year, month, maxBytes }: Props) {
  const router = useRouter();
  const [v, setV] = useState({ kind: kinds[0], year, month, label: '' });
  const [files, setFiles] = useState<File[]>([]);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  /** Per file and page: a person, SKIP, or '' as long as nobody decided. */
  const [who, setWho] = useState<string[][]>([]);
  const [mail, setMail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** After the files are read the focus goes to the new content, also for screen readers. */
  const shown = useRef(false);
  const main = useRef<HTMLButtonElement>(null);

  const data = { kind: v.kind, month: v.kind === 'other' ? null : `${v.year}-${String(v.kind === 'annual' ? 1 : v.month).padStart(2, '0')}`, label: v.kind === 'annual' ? '' : v.label };

  async function post(url: string, more: object): Promise<any> {
    const form = new FormData();
    form.set('data', JSON.stringify({ ...data, ...more }));
    for (const f of files) form.append('files', f);
    const r = await fetch(url, { method: 'POST', body: form }).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (!r?.ok) throw new Error(d?.error || NO_ANSWER);
    return d;
  }

  async function check(e: FormEvent) {
    e.preventDefault();
    if (files.reduce((n, f) => n + f.size, 0) > maxBytes) return setError(`Zusammen höchstens ${maxBytes / 1024 / 1024} MB auf einmal.`);
    setBusy(true);
    setError(null);
    try {
      const p: Proposal = await post('/api/documents/preview', {});
      setProposal(p);
      setWho(p.files.map((f) => f.pages.map((g) => (f.whole === 'fixed' ? SKIP : g.userId ?? ''))));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  const parts = useMemo(() => {
    if (!proposal) return [];
    return who.flatMap((pages, file) => [...new Set(pages)].filter((u) => u && u !== SKIP).map((userId) => ({ file, userId, pages: proposal.files[file].whole ? null : pages.flatMap((u, i) => (u === userId ? [i] : [])) })));
  }, [who, proposal]);

  async function give() {
    setBusy(true);
    setError(null);
    try {
      const d = await post('/api/documents', { mail, parts, hashes: proposal!.files.map((f) => f.hash) });
      router.push(`/admin/dokumente?verteilt=${d.count}${d.already ? `&schon=${d.already}` : ''}`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const title = v.kind === 'other' ? v.label : (v.kind === 'annual' ? `Jahreslohnzettel ${v.year}` : `Lohnzettel ${fmtMonth(v.year, v.month)}`) + (data.label ? `, ${data.label}` : '');
  const problem = error && (
    <p className="text-sm text-red-700" role="alert">
      {error}
    </p>
  );

  if (!proposal) {
    return (
      <Card>
        <form onSubmit={check}>
          {/* locked while the files are read: what is shown afterwards has to belong to what stands here */}
          <fieldset disabled={busy} className="space-y-3 max-w-lg min-w-0">
            <Field label="Was wird verteilt?" htmlFor="d-kind">
              <select id="d-kind" className="input" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as DocumentKind, label: '' })}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </Field>
            {v.kind !== 'other' && (
              <div className="grid grid-cols-2 gap-3">
                {v.kind === 'payslip' && (
                  <Field label="Monat" htmlFor="d-month">
                    <select id="d-month" className="input" value={v.month} onChange={(e) => setV({ ...v, month: Number(e.target.value) })}>
                      {MONTHS.map((m, i) => (
                        <option key={m} value={i + 1}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <Field label="Jahr" htmlFor="d-year">
                  <select id="d-year" className="input" value={v.year} onChange={(e) => setV({ ...v, year: Number(e.target.value) })}>
                    {[year + 1, year, year - 1, year - 2, year - 3].map((y) => (
                      <option key={y}>{y}</option>
                    ))}
                  </select>
                </Field>
              </div>
            )}
            {v.kind !== 'annual' && (
              <Field label={v.kind === 'other' ? 'Bezeichnung' : 'Zusatz (optional)'} htmlFor="d-label" hint={v.kind === 'other' ? 'So heißt das Dokument für die Empfänger:innen, auch in der E-Mail.' : 'Für eine eigene Abrechnung im selben Monat, z. B. Urlaubszuschuss.'}>
                <input id="d-label" className="input" maxLength={80} required={v.kind === 'other'} value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} />
              </Field>
            )}
            <Field label="PDF-Dateien" htmlFor="d-files" hint="Eine Sammel-PDF mit allen Personen oder mehrere einzelne PDFs. Die Seiten werden automatisch zugeordnet, verteilt wird erst nach deiner Kontrolle.">
              <input id="d-files" type="file" accept="application/pdf,.pdf" multiple required className="input py-2" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
            </Field>
            {problem}
            <button className="btn-primary" disabled={busy || !files.length}>
              {busy ? <Spinner /> : 'Seiten zuordnen'}
            </button>
          </fieldset>
        </form>
      </Card>
    );
  }

  const set = (file: number, pages: number[], userId: string) => setWho(who.map((f, i) => (i === file ? f.map((u, k) => (pages.includes(k) ? userId : u)) : f)));
  const open = who.flat().filter((u) => !u).length;
  const total = who.flat().length;
  const people = [...new Set(parts.map((p) => p.userId))].map((id) => proposal.recipients.find((r) => r.id === id)!);
  const noAccess = people.filter((p) => !p.access);
  const twice = people.filter((p) => proposal.has.includes(p.id));
  // second pages without a name
  const likely = who.flatMap((f, i) => f.filter((u, k) => !u && proposal.files[i].pages[k].likely)).length;
  const following = who.flatMap((f, i) => f.flatMap((u, k) => (!u && k > 0 && f[k - 1] && f[k - 1] !== SKIP && proposal.files[i].pages[k].follows ? [[i, k]] : [])));
  const follow = () =>
    setWho(
      who.map((f, i) => {
        const next = [...f];
        next.forEach((u, k) => !u && k > 0 && proposal.files[i].pages[k].follows && next[k - 1] !== SKIP && (next[k] = next[k - 1]));
        return next;
      }),
    );

  return (
    <div className="space-y-4 pb-4">
      <Card>
        <div className="text-sm space-y-2">
          <h2 ref={(e) => (e && !shown.current ? ((shown.current = true), e.focus()) : undefined)} tabIndex={-1} className="font-semibold text-base outline-none [overflow-wrap:anywhere]">{title}</h2>
          <p>
            {total - open} von {total} {total === 1 ? 'Seite' : 'Seiten'} zugeordnet, {people.length} {people.length === 1 ? 'Person' : 'Personen'}. Bitte kontrolliere die Zuordnung, bevor du verteilst.
          </p>
          {proposal.otherMonths.length > 0 && (
            <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              Stimmt der Zeitraum? Gewählt ist {v.kind === 'annual' ? v.year : fmtMonth(v.year, v.month)}, in den Dateien steht {proposal.otherMonths.map((m) => fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5)))).join(', ')}.
            </p>
          )}
          {twice.length > 0 && <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 [overflow-wrap:anywhere]">Haben „{title}“ schon: {twice.map((p) => p.name).join(', ')}. Eine geänderte Fassung kommt dazu, dieselbe nicht nochmals. Eine falsche Fassung löschst du unter „Dokumente“.</p>}
          {proposal.steps > 1 && (
            <p>
              Jede Seite bringt große Bilder mit, zusammen zu viel für einmal. Verteile in {proposal.steps} Schritten: Stelle zuerst einen Teil der Personen auf „Nicht verteilen“ und lade die Datei danach für die anderen nochmals hoch.
            </p>
          )}
          {likely > 1 && (
            <p>
              Auf {likely} Seiten steht ein Name aus dem Team, die SV-Nummer dazu fehlt aber in der App. Bitte vergleiche die Namen unten.{' '}
              <button type="button" className="underline py-1.5" onClick={() => setWho(who.map((f, i) => f.map((u, k) => u || (proposal.files[i].pages[k].likely ? proposal.files[i].pages[k].people[0] : ''))))}>
                Alle {likely} Namen stimmen
              </button>
            </p>
          )}
          {following.length > 0 && (
            <p>
              {following.length} {following.length === 1 ? 'Seite sieht' : 'Seiten sehen'} aus wie eine Folgeseite ohne Namen.{' '}
              <button type="button" className="underline py-1.5" onClick={follow}>
                Der Person der Seite davor geben
              </button>
            </p>
          )}
        </div>
      </Card>
      {proposal.files.map((f, i) => (
        <FilePages key={i} file={files[i]} proposal={f} who={who[i]} recipients={proposal.recipients} onSet={(pages, u) => set(i, pages, u)} />
      ))}
      <Card>
        <div className="space-y-3 text-sm">
          <label className="flex items-center gap-3 py-1.5">
            <input type="checkbox" className="h-5 w-5 shrink-0" checked={mail} onChange={(e) => setMail(e.target.checked)} />
            Per E-Mail Bescheid geben (ohne Anhang, nur mit Link zur App)
          </label>
          {noAccess.length > 0 && <p className="text-amber-800 [overflow-wrap:anywhere]">Ohne Zugang zur App: {noAccess.map((p) => p.name).join(', ')}. Diese Dokumente kannst du danach öffnen und ausdrucken.</p>}
          {open > 0 && (
            <p>
              {open} {open === 1 ? 'Seite ist' : 'Seiten sind'} noch offen.{' '}
              <button type="button" className="underline py-1.5" onClick={() => (setWho(who.map((f) => f.map((u) => u || SKIP))), setTimeout(() => main.current?.focus()))}>
                Offene Seiten nicht verteilen
              </button>
            </p>
          )}
          {problem}
          <div className="flex flex-wrap gap-2">
            <button ref={main} className="btn-primary" onClick={give} disabled={busy || open > 0 || !parts.length}>
              {busy ? <Spinner /> : `An ${people.length} ${people.length === 1 ? 'Person' : 'Personen'} verteilen`}
            </button>
            <button className="btn-ghost" onClick={() => (setProposal(null), setFiles([]), setError(null), (shown.current = false))} disabled={busy}>
              Zurück
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}

/** Pages in a row recognised by the same sign are one line; those that need a decision come first. The lines stay where they are when somebody chooses. */
function FilePages({ file, proposal, who, recipients, onSet }: { file: File; proposal: Proposal['files'][number]; who: string[]; recipients: Recipient[]; onSet: (pages: number[], userId: string) => void }) {
  const url = useObjectUrl(file);
  const lines = useMemo(() => {
    const g = proposal.pages;
    const out: number[][] = [];
    g.forEach((x, i) => {
      const last = g[i - 1];
      if (x.userId && last?.userId === x.userId && last.by === x.by && last.found === x.found) out[out.length - 1].push(i);
      else out.push([i]);
    });
    return out.sort((a, b) => Number(!!g[a[0]].userId) - Number(!!g[b[0]].userId) || a[0] - b[0]);
  }, [proposal]);
  const name = (id: string) => recipients.find((r) => r.id === id)?.name ?? '';
  return (
    <Card>
      <h2 className="font-semibold text-sm mb-1 [overflow-wrap:anywhere]">{file.name}</h2>
      {proposal.whole && <p className="text-sm text-muted mb-1">{WHOLE[proposal.whole]}</p>}
      <ul className="divide-y divide-line text-sm">
        {lines.map((pages) => {
          const g = proposal.pages[pages[0]];
          const user = who[pages[0]];
          const label = proposal.whole && !(proposal.count === 1) ? 'Ganze Datei' : pages.length === 1 ? `Seite ${pages[0] + 1}` : `Seiten ${pages[0] + 1}–${pages[pages.length - 1] + 1}`;
          return (
            <li key={pages[0]} className="py-2.5 grid sm:grid-cols-[7rem_minmax(0,1fr)_16rem] gap-x-4 gap-y-1.5 sm:items-center" data-testid="page-line">
              <a className="underline py-1.5" href={url ? `${url}#page=${pages[0] + 1}` : undefined} target="_blank" rel="noreferrer">
                {label}
              </a>
              <p className="text-muted [overflow-wrap:anywhere]">
                {proposal.whole !== 'fixed' && reason(g, user, name)}
                {!user && g.people.length === 1 && (
                  <>
                    {' '}
                    <button type="button" className="underline text-ink py-1.5" onClick={() => onSet(pages, g.people[0])}>
                      {name(g.people[0])} stimmt
                    </button>
                  </>
                )}
              </p>
              {proposal.whole !== 'fixed' && <select className={`input ${user ? '' : 'border-amber-500'}`} aria-label={`${label} von ${file.name} geht an`} value={user} onChange={(e) => onSet(pages, e.target.value)}>
                <option value="">Bitte auswählen</option>
                <option value={SKIP}>Nicht verteilen</option>
                {recipients.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function reason(g: PageGuess, user: string, name: (id: string) => string): string {
  if (user && user !== g.userId) return user === SKIP ? '' : 'Von dir ausgewählt';
  if (g.by) return `Erkannt am ${BY[g.by]}${g.found ? `: „${g.found}“` : ''}`.replace('am SV-Nummer', 'an der SV-Nummer');
  if (g.likely) return `Der Name ${name(g.people[0])} passt${g.found ? ` („${g.found}“)` : ''}, die SV-Nummer ist nicht in der App.`;
  if (g.people.length === 1) return `Vielleicht ${name(g.people[0])}. Bitte ansehen.`;
  if (g.people.length) return `Mehrere Personen auf der Seite: ${g.people.map(name).join(', ')}`;
  return g.follows ? 'Kein Name, vielleicht eine Folgeseite' : 'Kein bekannter Name gefunden. Bitte ansehen.';
}

function useObjectUrl(file: File): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const made = useRef<string | null>(null);
  useEffect(() => {
    made.current = URL.createObjectURL(file);
    setUrl(made.current);
    return () => {
      if (made.current) URL.revokeObjectURL(made.current);
    };
  }, [file]);
  return url;
}

export const Distribute = whileOpen(DistributeOpen);
