'use client';
import { useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Card, Field, Spinner } from '@/components/ui';
import { fmtDate, fmtMonth } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import { monthHref } from '@/lib/month-days';
import type { PayrollQuestion } from '@/lib/payroll-questions';
import { useAfterTrial } from '@/components/after-trial';

interface Props {
  year: number;
  month: number;
  questions: PayrollQuestion[];
  people: Array<{ id: string; name: string }>;
  /** Payroll asks, admins answer. */
  asks: boolean;
  /** On the page of one person: every question is about them, and one can be begun with a day. */
  about?: { id: string; name: string; begin: { text: string; n: number } };
}

async function call(method: 'POST' | 'PATCH' | 'DELETE', body: object): Promise<{ error?: string; stale?: boolean }> {
  const r = await fetch('/api/admin/payroll-questions', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  return r?.ok ? {} : { error: (await r?.json().catch(() => null))?.error ?? 'Keine Verbindung.', stale: r?.status === 404 || r?.status === 409 };
}
const signed = (name: string | null, at: string) => [name, fmtDate(at)].filter(Boolean).join(', ');

/** What payroll wants to know about the month, next to the figures it is about. */
export function PayrollQuestions({ year, month, questions, people, asks, about }: Props) {
  const router = useRouter();
  const over = useAfterTrial();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(key: string, method: 'POST' | 'PATCH' | 'DELETE', body: object, done: string): Promise<boolean> {
    setBusy(key);
    setMessage(null);
    const { error, stale } = await call(method, body);
    setBusy(null);
    setMessage(error ? { ok: false, text: error } : { ok: true, text: done });
    // without a connection a refresh would load the page anew, and the text typed would be gone
    if (!error || stale) router.refresh();
    return !error;
  }

  return (
    <Card title={asks ? 'Rückfragen an die Firma' : 'Rückfragen der Lohnverrechnung'} id="rueckfragen" className="mt-4 scroll-mt-20">
      <p className="text-sm text-muted">{asks ? 'Fehlt etwas oder ist etwas unklar? Die Admins der Firma bekommen eine E-Mail und antworten hier.' : 'Deine Antwort steht hier, und die Lohnverrechnung bekommt eine E-Mail, dass sie da ist. Vorgesetzte sehen weder Fragen noch Antworten.'}</p>
      {questions.length > 0 && (
        <ul className="divide-y divide-line mt-2" data-testid="payroll-questions">
          {questions.map((q) => (
            <li key={q.id} className="py-3 text-sm [overflow-wrap:anywhere]">
              <div className="font-medium">
                {q.userId && !about ? (
                  <Link className="underline" href={monthHref(q.userId, q.year, q.month, asks)}>
                    {q.name}
                  </Link>
                ) : (
                  (q.name ?? 'Allgemein')
                )}
                {(q.year !== year || q.month !== month) && `, ${fmtMonth(q.year, q.month)}`}
              </div>
              <p className="whitespace-pre-wrap mt-0.5">{q.question}</p>
              <p className="text-xs text-muted">{signed(q.askedBy, q.askedAt)}</p>
              {q.answer !== null ? (
                <div className="mt-2 rounded-lg bg-paper px-3 py-2">
                  <p className="whitespace-pre-wrap">{q.answer}</p>
                  <p className="text-xs text-muted">Antwort: {signed(q.answeredBy, q.answeredAt!)}</p>
                </div>
              ) : asks ? (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="text-muted">Noch keine Antwort</span>
                  {q.own && !over && (
                    <button className="btn-ghost btn-sm" disabled={!!busy} onClick={() => confirm('Diese Rückfrage zurücknehmen?') && void run(q.id, 'DELETE', { id: q.id }, 'Rückfrage zurückgenommen.')}>
                      {busy === q.id ? <Spinner /> : 'Zurücknehmen'}
                    </button>
                  )}
                </div>
              ) : over ? null : (
                <Answer q={q} busy={busy} send={(answer) => run(q.id, 'PATCH', { id: q.id, answer }, 'Antwort gesendet.')} />
              )}
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p role="status" className={`text-sm mt-3 ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      {asks && !over && <Ask key={`${year}-${month}-${about?.begin.n ?? 0}`} {...{ year, month, people, busy, about }} send={(body) => run('ask', 'POST', body, 'Rückfrage gesendet.')} />}
    </Card>
  );
}

const PRIVATE = 'Bitte keine Diagnosen oder andere Angaben zur Gesundheit. Betroffene können Frage und Antwort in ihrer Datenauskunft lesen.';

function Answer({ q, busy, send }: { q: PayrollQuestion; busy: string | null; send: (answer: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  if (sent) return null;
  return (
    <form className="mt-2" onSubmit={(e) => {
        e.preventDefault();
        void send(text.trim()).then(setSent);
      }}>
      <Field label={q.name ? `Antwort zu ${q.name}` : 'Antwort'} htmlFor={`pq-${q.id}`} hint={PRIVATE}>
        <textarea id={`pq-${q.id}`} className="input min-h-20" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} />
      </Field>
      <button className="btn-primary btn-sm mt-2" disabled={!!busy || !text.trim()}>
        {busy === q.id ? <Spinner /> : 'Antworten'}
      </button>
    </form>
  );
}

function Ask({ year, month, people, busy, about, send }: Pick<Props, 'year' | 'month' | 'people' | 'about'> & { busy: string | null; send: (body: object) => Promise<boolean> }) {
  const [v, set] = useState({ who: about?.id ?? '', question: about?.begin.text ?? '' });
  const request = useRef(newId());
  const setV = (next: typeof v) => {
    request.current = newId();
    set(next);
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    if (await send({ year, month, userId: v.who || null, question: v.question.trim(), request: request.current })) setV({ who: about?.id ?? '', question: '' });
  }
  return (
    <form onSubmit={save} className="mt-3 space-y-3">
      {!about && (
        <Field label={`Zu wem im ${fmtMonth(year, month)}`} htmlFor="pq-who">
          <select id="pq-who" className="input" value={v.who} onChange={(e) => setV({ ...v, who: e.target.value })}>
            <option value="">Allgemein, zu keiner bestimmten Person</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={about ? `Rückfrage zu ${about.name}` : 'Rückfrage'} htmlFor="pq-text" hint={PRIVATE}>
        <textarea id="pq-text" autoFocus={!!about?.begin.n} className="input min-h-20" value={v.question} onChange={(e) => setV({ ...v, question: e.target.value })} maxLength={1000} />
      </Field>
      <button className="btn-primary" disabled={!!busy || !v.question.trim()}>
        {busy === 'ask' ? <Spinner /> : 'Rückfrage senden'}
      </button>
    </form>
  );
}
