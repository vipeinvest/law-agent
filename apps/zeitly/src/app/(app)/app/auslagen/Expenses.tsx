'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Camera, FileText, Paperclip, Pencil, Plus, X } from 'lucide-react';
import { Sheet } from '@/components/Sheet';
import { Badge, Field, Spinner } from '@/components/ui';
import { parseEuro } from '@/domain/costs';
import { EXPENSE_KINDS, MAX_EXPENSE, MAX_RECEIPT, type Expense, type ExpenseKind } from '@/domain/expenses';
import { fmtAmount } from '@/domain/pay-items';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { fmtDate } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import { receiptPhoto } from '@/lib/photo';
import { useAfterTrial } from '@/components/after-trial';

interface Form {
  id?: string;
  date: string;
  kind: ExpenseKind | '';
  purpose: string;
  amount: string;
  /** The receipt that is there already stays. */
  keep: boolean;
}
interface Picked {
  file: Blob;
  name: string;
  /** To look at before it is sent; null for a PDF. */
  preview: string | null;
}
const TYPES = 'image/jpeg,image/png,image/webp';

async function call(init: RequestInit): Promise<{ error?: string }> {
  const r = await fetch('/api/expenses', init).catch(() => null);
  const d = await r?.json().catch(() => null);
  if (r?.ok) return {};
  return { error: d?.error || (r ? tk('Das Speichern hat nicht geklappt. Bitte nochmals versuchen.') : tk('Keine Verbindung. Bitte nochmals versuchen.')) };
}

/** The own expenses of a month, and the form for one with a photo of the receipt. */
export function Expenses({ expenses, on, day, first, last }: { expenses: Expense[]; on: boolean; /** What a new expense is dated. */ day: string; first: string; last: string }) {
  const t = useT();
  const router = useRouter();
  const over = useAfterTrial();
  const [form, setForm] = useState<Form | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [large, setLarge] = useState(false);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string; /** Where it is shown. */ month: string } | null>(null);
  const request = useRef('');
  // of several photos in a row the last one counts, however long each takes
  const turn = useRef(0);
  // the field that was used is gone once a file is there, or gone again: the keyboard goes on from what took its place
  const receipt = useRef<HTMLFieldSetElement>(null);
  const moved = useRef(false);
  const goOn = () => void (moved.current = true);
  useEffect(() => {
    if (moved.current && document.activeElement === document.body) receipt.current?.querySelector<HTMLElement>('input, button')?.focus();
    moved.current = false;
  });
  const preview = picked?.preview;
  useEffect(() => (preview ? () => URL.revokeObjectURL(preview) : undefined), [preview]);

  function open(f: Form) {
    request.current = newId();
    turn.current++;
    setReading(false);
    setPicked(null);
    setError(null);
    setMessage(null);
    setForm(f);
  }
  const set = (p: Partial<Form>) => {
    setError(null);
    setForm((f) => f && { ...f, ...p });
  };
  async function pick(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = ''; // the same file can be picked again
    if (!file) return;
    const mine = ++turn.current;
    setError(null);
    setReading(true);
    const small = await receiptPhoto(file).catch(() => null);
    if (mine !== turn.current) return;
    setReading(false);
    if (!small) return setError(t('Diese Datei lässt sich nicht als Beleg speichern. Bitte nimm ein Foto (JPEG, PNG) oder ein PDF.'));
    if (small.size > MAX_RECEIPT) return setError(t('Der Beleg ist größer als 8 MB. Bitte nimm eine kleinere Datei oder ein Foto.'));
    setPicked({ file: small, name: file.name, preview: small.type.startsWith('image/') ? URL.createObjectURL(small) : null });
    setLarge(false);
    goOn();
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const amount = parseEuro(form.amount);
    if (!amount || amount > MAX_EXPENSE) return setError(t('Bitte trag den Betrag vom Beleg ein, z. B. 24,90.'));
    if (!form.date) return setError(t('Bitte trag das Datum vom Beleg ein.'));
    if (!form.kind) return setError(t('Bitte wähle aus, was es war.'));
    if (!form.purpose.trim()) return setError(t('Bitte trag ein, wofür du das gebraucht hast.'));
    setBusy(true);
    setError(null);
    const body = new FormData();
    body.set('data', JSON.stringify({ date: form.date, kind: form.kind, purpose: form.purpose, amount, ...(form.id ? { id: form.id, keep: form.keep } : { request: request.current, keep: false }) }));
    if (picked) body.set('file', picked.file, picked.name);
    const d = await call({ method: 'POST', body });
    setBusy(false);
    if (d.error) {
      setForm((f) => f ?? form); // closed meanwhile: nothing that was entered gets lost
      setError(t.msg(d.error));
      return router.refresh(); // it may have been saved, with only the answer lost
    }
    setForm(null);
    setPicked(null);
    // it stands in the month of its receipt
    const month = form.date.slice(0, 7);
    setMessage({ ok: true, month, text: t('Auslage über {amount} gespeichert.', { amount: fmtAmount(amount, 'eur') }) });
    if (month !== day.slice(0, 7)) router.push(`/app/auslagen?m=${month}`);
    router.refresh();
  }
  async function remove(x: Expense) {
    if (!confirm(t('Auslage über {amount} löschen?', { amount: fmtAmount(x.amount, 'eur') }))) return;
    setBusy(true);
    const d = await call({ method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: x.id }) });
    setBusy(false);
    setMessage(d.error ? { ok: false, month: day.slice(0, 7), text: t.msg(d.error) } : { ok: true, month: day.slice(0, 7), text: t('Auslage über {amount} gelöscht.', { amount: fmtAmount(x.amount, 'eur') }) });
    router.refresh();
  }
  const stored = form?.id && form.keep ? expenses.find((x) => x.id === form.id && x.receipt) : undefined;

  return (
    <div className="space-y-3">
      {expenses.length === 0 && <p className="text-sm text-muted">{on ? t('In diesem Monat ist noch keine Auslage eingetragen.') : t('Auslagen werden in deinem Betrieb hier nicht eingetragen.')}</p>}
      {expenses.length > 0 && (
        <ul className="divide-y divide-line text-sm" data-testid="expenses">
          {expenses.map((x) => {
            const changeable = x.state === 'open' || x.state === 'refused';
            return (
              <li key={x.id} className="py-2.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <div className="font-medium">{x.purpose}</div>
                    <div className="text-muted">
                      <span className="tabular-nums">{fmtDate(x.date, { weekday: true, year: false }, t)}</span> · {t(EXPENSE_KINDS[x.kind])}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className={`tabular-nums ${x.refused ? 'line-through text-muted' : ''}`}>{fmtAmount(x.amount, 'eur')}</div>
                    {x.state === 'paid' && <Badge tone="green">{t('abgerechnet')}</Badge>}
                    {x.state === 'settled' && <Badge tone="green">{t('ausbezahlt')}</Badge>}
                    {!x.receipt && changeable && <Badge tone="amber">{t('Beleg fehlt')}</Badge>}
                  </div>
                </div>
                {x.refused && (
                  <p className="text-red-700 mt-1 [overflow-wrap:anywhere]">
                    {t('Nicht übernommen:')} {x.refused}
                  </p>
                )}
                {(x.receipt || (changeable && !over)) && (
                  <div className="flex flex-wrap gap-1 -ml-2">
                    {x.receipt && (
                      <a className="btn-ghost btn-sm" href={`/api/expenses/${x.id}`} target="_blank" rel="noopener">
                        <Paperclip className="w-4 h-4" /> {t('Beleg')}
                      </a>
                    )}
                    {changeable && !over && (
                      <>
                        <button className="btn-ghost btn-sm" onClick={() => open({ id: x.id, date: x.date, kind: x.kind, purpose: x.purpose, amount: x.amount.toFixed(2).replace('.', ','), keep: true })} disabled={busy}>
                          <Pencil className="w-4 h-4" /> {t('Bearbeiten')}
                        </button>
                        <button className="btn-ghost btn-sm" onClick={() => remove(x)} disabled={busy} aria-label={t('Auslage über {amount} löschen', { amount: fmtAmount(x.amount, 'eur') })}>
                          <X className="w-4 h-4" /> {t('Löschen')}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {message?.month === day.slice(0, 7) && (
        <p role="status" className={`text-sm ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      {on && !over && (
        <button className="btn-primary w-full sm:w-auto" onClick={() => open({ date: day, kind: '', purpose: '', amount: '', keep: true })} disabled={busy}>
          <Plus className="w-4 h-4" /> {t('Auslage eintragen')}
        </button>
      )}
      {form && (
        <Sheet title={form.id ? t('Auslage ändern') : t('Auslage eintragen')} onClose={() => setForm(null)}>
          <form onSubmit={save} className="space-y-3" noValidate>
            <fieldset ref={receipt}>
              <legend className="label">{t('Beleg')}</legend>
              {picked ? (
                <div className={`flex items-center gap-3 text-sm ${large ? 'flex-wrap' : ''}`} data-testid="receipt">
                  {picked.preview ? (
                    <button type="button" className={large ? 'w-full' : 'shrink-0'} onClick={() => setLarge(!large)} aria-expanded={large}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- a file of the phone, not of the site */}
                      <img src={picked.preview} alt={t('Foto vom Beleg')} className={`rounded-lg border border-line bg-white ${large ? 'w-full' : 'h-28 w-28 object-contain'}`} />
                      <span className="block text-xs text-muted mt-1">{large ? t('Kleiner anzeigen') : t('Größer anzeigen')}</span>
                    </button>
                  ) : (
                    <FileText className="w-6 h-6 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{picked.name}</span>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      setPicked(null);
                      goOn();
                    }}
                    disabled={busy}
                  >
                    <X className="w-4 h-4" /> {t('Entfernen')}
                  </button>
                </div>
              ) : stored ? (
                <div className="flex items-center gap-1 text-sm">
                  <a className="btn-ghost btn-sm -ml-3" href={`/api/expenses/${stored.id}`} target="_blank" rel="noopener">
                    <Paperclip className="w-4 h-4" /> {t('Beleg ansehen')}
                  </a>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => (set({ keep: false }), goOn())} disabled={busy}>
                    <X className="w-4 h-4" /> {t('Entfernen')}
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <label className="btn-secondary cursor-pointer focus-within:ring-2 focus-within:ring-brand">
                    <Camera className="w-4 h-4 shrink-0" /> {t('Foto')}
                    <input type="file" accept={TYPES} capture="environment" className="sr-only" onChange={(e) => pick(e.target)} disabled={busy} />
                  </label>
                  <label className="btn-secondary cursor-pointer focus-within:ring-2 focus-within:ring-brand">
                    <Paperclip className="w-4 h-4 shrink-0" /> {t('Datei')}
                    <input type="file" accept={`${TYPES},application/pdf`} className="sr-only" onChange={(e) => pick(e.target)} disabled={busy} />
                  </label>
                </div>
              )}
              {reading && (
                <p role="status" className="text-sm text-muted mt-2">
                  {t('Das Foto wird vorbereitet …')}
                </p>
              )}
              {!picked && !stored && !reading && <p className="text-xs text-muted mt-2">{t('Betrag und Datum müssen gut lesbar sein. Du kannst den Beleg auch später dazugeben.')}</p>}
            </fieldset>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Betrag in €')} htmlFor="expense-amount">
                <input id="expense-amount" className="input" inputMode="decimal" value={form.amount} placeholder="24,90" onChange={(e) => set({ amount: e.target.value })} />
              </Field>
              <Field label={t('Datum')} htmlFor="expense-date">
                <input id="expense-date" type="date" className="input" value={form.date} min={first} max={last} onChange={(e) => set({ date: e.target.value })} />
              </Field>
            </div>
            <Field label={t('Was war es?')} htmlFor="expense-kind">
              <select id="expense-kind" className="input" value={form.kind} onChange={(e) => set({ kind: e.target.value as ExpenseKind })}>
                <option value="" disabled>
                  {t('Bitte auswählen')}
                </option>
                {(Object.keys(EXPENSE_KINDS) as ExpenseKind[]).map((k) => (
                  <option key={k} value={k}>
                    {t(EXPENSE_KINDS[k])}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('Wofür?')} htmlFor="expense-purpose" hint={form.kind === 'food' ? t('Bei einer Bewirtung bitte auch, wer dabei war.') : undefined}>
              <input id="expense-purpose" className="input" value={form.purpose} maxLength={200} placeholder={t('z. B. Schrauben für Kunde Huber')} onChange={(e) => set({ purpose: e.target.value })} />
            </Field>
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            )}
            <button className="btn-primary w-full" disabled={busy || reading}>
              {busy ? <Spinner /> : t('Speichern')}
            </button>
          </form>
        </Sheet>
      )}
    </div>
  );
}
