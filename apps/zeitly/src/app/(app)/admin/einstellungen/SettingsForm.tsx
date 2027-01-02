'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAfterTrial } from '@/components/after-trial';
import { FreeDays } from '@/components/FreeDays';
import { peakText, readPeakDay } from '@/domain/farm';
import { Field, Spinner } from '@/components/ui';
import { DayHoursFields, dayHoursProblem } from '@/components/DayHoursFields';
import { HoursInput } from '@/components/HourInputs';
import { dayTexts, readDays } from '@/domain/day-hours';
import { formatHoursInput, parseHours } from '@/domain/hours';
import { hasDifference, type OrgRules } from '@/domain/types';
import type { OrgTheme } from '@/lib/org';
import { MONTHS, WEEKDAYS_SHORT } from '@/lib/format';

/** Hour fields of the working-time rules with the limits the server accepts (minutes). */
const HOUR_FIELDS = {
  normalDailyMinutes: { id: 'r-nd', label: 'Normalarbeitszeit / Tag (h)', hint: 'AZG § 3: 8 h', min: 60, max: 720 },
  normalWeeklyMinutes: { id: 'r-nw', label: 'Normalarbeitszeit / Woche (h)', hint: 'AZG § 3: 40 h, KV oft 38,5 h', min: 60, max: 3600 },
  fullTimeWeeklyMinutes: { id: 'r-ft', label: 'Vollzeitgrenze für Mehrarbeit (h/Woche)', hint: 'Stunden über dem Vertrag bis hierher sind Mehrarbeit (AZG § 19d)', min: 60, max: 3600 },
  overtimeThresholdDailyMinutes: { id: 'r-otd', label: 'Überstunden ab (h/Tag)', hint: 'Standard = Normalarbeitszeit; bei Gleitzeit automatisch 10 h', min: 60, max: 720 },
  overtimeThresholdWeeklyMinutes: { id: 'r-otw', label: 'Überstunden ab (h/Woche)', hint: 'Feiertag, Urlaub und Krankenstand zählen mit, Zeitausgleich nicht', min: 60, max: 3600 },
  maxDailyMinutes: { id: 'r-md', label: 'Höchstgrenze / Tag (h)', hint: 'AZG § 9: 12 h', min: 480, max: 720 },
  maxWeeklyMinutes: { id: 'r-mw', label: 'Höchstgrenze / Woche (h)', hint: 'AZG § 9: 60 h', min: 2400, max: 3600 },
  minDailyRestMinutes: { id: 'r-rest', label: 'Tägliche Ruhezeit (h)', hint: 'AZG § 12: 11 h', min: 480, max: 720 },
  breakAfterMinutes: { id: 'r-ba', label: 'Pause nötig ab (h)', hint: 'AZG § 11: > 6 h', min: 60, max: 360 },
} as const;
type HourKey = keyof typeof HOUR_FIELDS;
const HOUR_KEYS = Object.keys(HOUR_FIELDS) as HourKey[];
const hourTexts = (r: OrgRules) => Object.fromEntries(HOUR_KEYS.map((k) => [k, formatHoursInput(r[k])])) as Record<HourKey, string>;

/** Empty: not limited. */
const limitText = (minutes: number | null) => (minutes === null ? '' : formatHoursInput(minutes));
const FLEX_FIELDS = { flexCreditMinutes: { id: 'r-fc', label: 'Gleitzeit: Guthaben übertragbar bis (h)' }, flexDebtMinutes: { id: 'r-fd', label: 'Gleitzeit: Zeitschuld übertragbar bis (h)' } } as const;

/** Hours of the flexitime agreement as they stand in the form; both fields empty: none. */
const spanText = (x: { start: string; end: string } | null | undefined) => ({ start: x?.start ?? '', end: x?.end ?? '' });
const SPAN_FIELDS = {
  frame: { id: 'r-ff', label: 'Gleitzeitrahmen', hint: 'Leer = nicht prüfen. Arbeit davor oder danach meldet Fairhours, denn das sind in der Regel Überstunden. 00:00 als Ende ist Mitternacht, unter 5 Minuten gibt es keinen Hinweis.' },
  core: { id: 'r-core', label: 'Kernzeit', hint: 'Leer = keine. Fairhours weist darauf hin, wenn jemand mindestens 5 Minuten zu spät kommt oder zu früh geht. Pausen dazwischen zählen nicht.' },
  night: { id: 'r-night', label: 'Nachtstunden', hint: 'Für die Lohnart „Nachtstunden“ und für Zulagen bei Nachtarbeit. Die Uhrzeiten stehen im Kollektivvertrag.' },
  late: { id: 'r-late', label: 'Überstunden mit 100 %', hint: 'Leer = zu denselben Zeiten wie die Nachtstunden. In vielen Kollektivverträgen beginnen sie schon um 20 Uhr. Kennt eurer nur 50 %, beides ausschalten.' },
} as const;

const SECTIONS = { org: 'Betrieb', rules: 'Arbeitszeitregeln', theme: 'Erscheinungsbild', codes: 'Lohnarten' } as const;
type Section = keyof typeof SECTIONS;

type Codes = Record<string, { code: string; label: string; unit: 'h' | 'd' }>;

/** The AZG does not hold for farms. */
const FARM_HINTS: Partial<Record<keyof typeof HOUR_FIELDS, string>> = { maxDailyMinutes: 'In Arbeitsspitzen 12 h, sonst höchstens 11 h (LAG 2021 § 160)', maxWeeklyMinutes: 'In Arbeitsspitzen 60 h, sonst höchstens 52 h (LAG 2021 § 160)' };
const peakTexts = (farm: OrgRules['farm']) => (farm?.peaks ?? []).map((p) => ({ from: peakText(p.from), to: peakText(p.to) }));

export function SettingsForm({ org, rules, theme, codes, defaultCodes, loginUrl, departments }: { org: { name: string; legalName: string; address: string; uidNumber: string; contactEmail: string; payrollEmail: string; timeZone: string; slug: string }; rules: OrgRules; theme: OrgTheme; codes: Codes; defaultCodes: Codes; loginUrl: string; departments: Array<{ id: string; name: string }> }) {
  const over = useAfterTrial();
  const router = useRouter();
  const [o, setO] = useState(org);
  const [r, setR] = useState(rules);
  const splitFor = r.splitRestFor.filter((x) => x === 'all' || departments.some((d) => d.id === x));
  const [t, setT] = useState(theme);
  const [c, setC] = useState(codes);
  const [storedCodes, setStoredCodes] = useState(codes);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [hours, setHours] = useState(() => hourTexts(rules));
  const [flex, setFlex] = useState({ flexCreditMinutes: limitText(rules.flexCreditMinutes), flexDebtMinutes: limitText(rules.flexDebtMinutes) });

  const [span, setSpan] = useState({ frame: spanText(rules.flexFrame), core: spanText(rules.flexCore), night: { start: rules.nightStart, end: rules.nightEnd }, late: spanText(rules.overtimeNight) });
  const [coreDays, setCoreDays] = useState(rules.flexCore?.days ?? [1, 2, 3, 4, 5]);

  const [days, setDays] = useState(() => dayTexts(rules.defaultDayHours));
  /** The peaks of a farm as they are typed. */
  const [peaks, setPeaks] = useState(() => peakTexts(rules.farm));
  const [freeDays, setFreeDays] = useState(rules.extraHolidays);

  /** What stands in the form, block by block, to compare with what was saved last. */
  const now = { org: JSON.stringify(o), rules: JSON.stringify([r, hours, flex, span, coreDays, days, peaks]), theme: JSON.stringify(t), codes: JSON.stringify(c) };
  const [stored, setStored] = useState(now);
  const open = (Object.keys(now) as Section[]).filter((k) => now[k] !== stored[k]);
  const unsaved = open.length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);

  function hourField(k: HourKey) {
    const f = HOUR_FIELDS[k];
    return (
      <Field label={f.label} htmlFor={f.id} hint={r.farm ? (FARM_HINTS[k] ?? f.hint?.replace(/AZG §+ ?\d+\w*(?: Abs \d+\w*)?: /, '')) : f.hint}>
        <HoursInput id={f.id} value={hours[k]} onChange={(text) => setHours({ ...hours, [k]: text })} />
      </Field>
    );
  }

  /** Many collective agreements have a shorter week than the law: what lies between is no overtime yet. */
  function differenceHours() {
    const [normal, full, from] = [parseHours(hours.normalWeeklyMinutes), parseHours(hours.fullTimeWeeklyMinutes), parseHours(hours.overtimeThresholdWeeklyMinutes)];
    if (normal === null || normal < 2100 || normal >= 2400) return null;
    const text = formatHoursInput(normal);
    const on = full === 2400 && from === 2400;
    return (
      <div className="sm:col-span-2 lg:col-span-3 rounded-lg bg-brand/5 p-3 text-sm" data-testid="difference-hours">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={on} onChange={(e) => setHours({ ...hours, fullTimeWeeklyMinutes: e.target.checked ? '40' : text, overtimeThresholdWeeklyMinutes: e.target.checked ? '40' : text })} />
          <span>
            Von {text} bis 40 Stunden ist es Mehrarbeit, noch keine Überstunde
            <span className="block text-muted">So steht es zum Beispiel im Kollektivvertrag für den Handel. Ohne Häkchen gelten sie als Überstunden mit 50 %.</span>
          </span>
        </label>
        {on && (
          <div className="mt-3 pl-6">
            <Field label="Zuschlag für diese Stunden laut Kollektivvertrag" htmlFor="r-diff" hint={{ none: 'Bis du das angibst, stehen sie unter der Lohnart Mehrarbeit, zusammen mit der Mehrarbeit bei Teilzeit.', high: 'Bei Teilzeit zählen sie erst über der vollen Wochenarbeitszeit.', low: `Bei Teilzeit gilt das dann auch für die ersten ${formatHoursInput(2400 - normal)} Stunden je Woche über dem Vertrag, erst danach kommen 25 % dazu (AZG § 19d).` }[r.differenceSurcharge ?? 'none']}>
              <select id="r-diff" className="input" value={r.differenceSurcharge ?? ''} onChange={(e) => setR({ ...r, differenceSurcharge: (e.target.value || null) as 'low' | null })}>
                <option value="">noch nicht angegeben</option>
                <option value="low">keiner oder weniger als 25 %</option>
                <option value="high">25 % oder mehr</option>
              </select>
            </Field>
            {r.differenceSurcharge && <p className="mt-2">{c.difference.code.trim() ? `Sie bekommen die Lohnart ${c.difference.code}.` : 'Für sie fehlt noch die Nummer der Lohnart.'} Die Nummer steht weiter unten bei „Lohnarten“.</p>}
          </div>
        )}
      </div>
    );
  }

  const refuse = (text: string) => {
    setMsg({ ok: false, text });
    return false;
  };
  async function saveRules(): Promise<boolean> {
    const next = { ...r };
    for (const k of HOUR_KEYS) {
      const f = HOUR_FIELDS[k];
      const minutes = parseHours(hours[k]);
      if (minutes === null || minutes < f.min || minutes > f.max) {
        document.getElementById(f.id)?.focus();
        return refuse(`Nicht gespeichert: Bitte bei „${f.label}“ einen Wert von ${formatHoursInput(f.min)} bis ${formatHoursInput(f.max)} angeben.`);
      }
      next[k] = minutes;
    }
    if (!hasDifference(next)) next.differenceSurcharge = null;
    if (r.farm) {
      const read = peaks.map((p) => ({ from: readPeakDay(p.from), to: readPeakDay(p.to) }));
      const wrong = read.findIndex((p) => !p.from || !p.to);
      if (wrong >= 0) {
        document.getElementById(`r-peak-${wrong}-${read[wrong].from ? 'to' : 'from'}`)?.focus();
        return refuse('Nicht gespeichert: Bitte bei den Arbeitsspitzen Tag und Monat angeben, z. B. 1.9. bis 15.10., oder die Zeile entfernen.');
      }
      next.farm = { peaks: read as Array<{ from: string; to: string }> };
    }
    for (const k of ['flexCreditMinutes', 'flexDebtMinutes'] as const) {
      const minutes = flex[k].trim() ? parseHours(flex[k]) : null;
      if ((flex[k].trim() && minutes === null) || (minutes !== null && (minutes < 0 || minutes > 60_000))) {
        document.getElementById(FLEX_FIELDS[k].id)?.focus();
        return refuse(`Nicht gespeichert: Bitte bei „${FLEX_FIELDS[k].label}“ Stunden bis 1000 angeben oder das Feld leer lassen.`);
      }
      next[k] = minutes;
    }
    for (const k of ['frame', 'core'] as const) {
      const { start, end } = span[k];
      const midnight = k === 'frame' && end === '00:00' && start !== '00:00';
      const wrong = !start !== !end ? 'Beginn und Ende angeben oder beides leer lassen' : start && !midnight && start >= end ? 'ein Ende nach dem Beginn angeben' : k === 'core' && start && !coreDays.length ? 'mindestens einen Tag auswählen' : null;
      if (wrong) {
        document.getElementById(`${SPAN_FIELDS[k].id}-${start ? 'end' : 'start'}`)?.focus();
        return refuse(`Nicht gespeichert: Bitte bei „${SPAN_FIELDS[k].label}“ ${wrong}.`);
      }
    }
    for (const k of ['night', 'late'] as const) {
      const { start, end } = span[k];
      const empty = k === 'late' && !start && !end;
      if (!empty && (!start || !end || start === end)) {
        document.getElementById(`${SPAN_FIELDS[k].id}-${start ? 'end' : 'start'}`)?.focus();
        return refuse(`Nicht gespeichert: Bitte bei „${SPAN_FIELDS[k].label}“ ${k === 'late' ? 'zwei verschiedene Uhrzeiten angeben oder beide leer lassen' : 'zwei verschiedene Uhrzeiten angeben'}.`);
      }
    }
    if (span.frame.start && span.core.start && (span.core.start < span.frame.start || (span.frame.end !== '00:00' && span.core.end > span.frame.end))) return refuse('Nicht gespeichert: Die Kernzeit muss im Gleitzeitrahmen liegen.');
    const wrongDays = r.defaultByRoster ? null : dayHoursProblem('r-days', r.defaultWorkDays, next.normalWeeklyMinutes, days);
    if (wrongDays) {
      document.getElementById(wrongDays.field)?.focus();
      return refuse(`Nicht gespeichert: ${wrongDays.text}`);
    }
    next.defaultDayHours = days && !r.defaultByRoster ? readDays(r.defaultWorkDays, days).hours : null;
    next.flexFrame = span.frame.start ? span.frame : null;
    next.nightStart = span.night.start;
    next.nightEnd = span.night.end;
    next.overtimeNight = span.late.start ? span.late : null;
    next.flexCore = span.core.start ? { ...span.core, days: coreDays } : null;
    setR(next);
    const texts = { hours: hourTexts(next), flex: { flexCreditMinutes: limitText(next.flexCreditMinutes), flexDebtMinutes: limitText(next.flexDebtMinutes) } };
    setHours(texts.hours);
    setFlex(texts.flex);
    setPeaks(peakTexts(next.farm));
    // saving something else is no answer to whether 24 and 31 December are free
    const free = JSON.stringify(next.extraHolidays) === JSON.stringify(freeDays);
    const ok = await save('rules', { rules: free ? { ...next, extraHolidays: undefined } : next }, JSON.stringify([next, texts.hours, texts.flex, span, coreDays, days, peakTexts(next.farm)]));
    if (ok) setFreeDays(next.extraHolidays);
    return ok;
  }
  const saveOrg = () => save('org', { name: o.name, legalName: o.legalName || null, address: o.address || null, uidNumber: o.uidNumber || null, contactEmail: o.contactEmail || null, payrollEmail: o.payrollEmail || null, timeZone: o.timeZone });
  const saveTheme = () => save('theme', { theme: t });
  async function saveCodes() {
    const sent = c; // only what was changed here: payroll can set the numbers at the same time
    const ok = await save('codes', { payrollCodes: Object.fromEntries(Object.entries(sent).filter(([k, v]) => v.code !== storedCodes[k]?.code || v.label !== storedCodes[k]?.label).map(([k, v]) => [k, { code: v.code, label: v.label }])) });
    if (ok) setStoredCodes(sent);
    return ok;
  }

  /** One after the other; stops at the first one that is refused, so that its reason stays readable. */
  async function saveOpen() {
    const how = { org: saveOrg, rules: saveRules, theme: saveTheme, codes: saveCodes };
    for (const k of open) if (!(await how[k]())) return;
  }

  async function save(section: Section, body: Record<string, unknown>, state = now[section]): Promise<boolean> {
    setBusy(section);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(null);
    if (!res) return refuse('Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.');
    if (!res.ok) return refuse(`${SECTIONS[section]}: ${(await res.json().catch(() => ({}))).error || 'Fehler'}`);
    setStored((all) => ({ ...all, [section]: state }));
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
    return true;
  }

  function onLogo(file: File | null) {
    if (!file) return setT({ ...t, logoDataUrl: null });
    if (file.size > 150_000) return setMsg({ ok: false, text: 'Logo bitte unter 150 KB (PNG/SVG, am besten quer).' });
    const reader = new FileReader();
    reader.onload = () => setT({ ...t, logoDataUrl: String(reader.result) });
    reader.readAsDataURL(file);
  }

  return (
    <div className="space-y-6">
      {msg && <p className={`text-sm sticky top-14 lg:top-2 z-10 px-3 py-2 rounded-lg ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>{msg.text}</p>}

      <section className="card p-4 sm:p-5 scroll-mt-20" id="betrieb">
        <h2 className="font-semibold mb-3">Betrieb</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Anzeigename" htmlFor="o-name">
            <input id="o-name" className="input" value={o.name} onChange={(e) => setO({ ...o, name: e.target.value })} />
          </Field>
          <Field label="Firmenwortlaut" htmlFor="o-legal">
            <input id="o-legal" className="input" value={o.legalName} onChange={(e) => setO({ ...o, legalName: e.target.value })} />
          </Field>
          <Field label="Adresse" htmlFor="o-addr">
            <input id="o-addr" className="input" value={o.address} onChange={(e) => setO({ ...o, address: e.target.value })} />
          </Field>
          <Field label="UID" htmlFor="o-uid">
            <input id="o-uid" className="input" value={o.uidNumber} onChange={(e) => setO({ ...o, uidNumber: e.target.value })} />
          </Field>
          <Field label="Kontakt-E-Mail" htmlFor="o-mail">
            <input id="o-mail" type="email" className="input" value={o.contactEmail} onChange={(e) => setO({ ...o, contactEmail: e.target.value })} />
          </Field>
          <Field label="E-Mail Lohnverrechnung / Steuerberatung" htmlFor="o-pay" hint="Empfänger für den Monatsexport">
            <input id="o-pay" type="email" className="input" value={o.payrollEmail} onChange={(e) => setO({ ...o, payrollEmail: e.target.value })} />
          </Field>
          <Field label="Zeitzone" htmlFor="o-tz">
            <input id="o-tz" className="input" value={o.timeZone} onChange={(e) => setO({ ...o, timeZone: e.target.value })} />
          </Field>
          <Field label="Login-Link für Mitarbeiter:innen" htmlFor="o-login">
            {over ? <p className="input text-xs select-all break-all">{loginUrl}</p> : <input id="o-login" className="input text-xs" readOnly value={loginUrl} onFocus={(e) => e.target.select()} />}
          </Field>
        </div>
        <button className="btn-primary btn-sm mt-4" disabled={busy !== null} onClick={saveOrg}>
          {busy === 'org' ? <Spinner /> : 'Betrieb speichern'}
        </button>
      </section>

      <section className="card p-4 sm:p-5 scroll-mt-20" id="regeln">
        <h2 className="font-semibold mb-1">Arbeitszeitregeln</h2>
        <p className="text-sm text-muted mb-3">Gesetzliche Grenzen (AZG/ARG) sind voreingestellt. Kollektivvertragliche Werte (z. B. 38,5 h) hier eintragen.</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {hourField('normalDailyMinutes')}
          {hourField('normalWeeklyMinutes')}
          {hourField('fullTimeWeeklyMinutes')}
          {hourField('overtimeThresholdDailyMinutes')}
          {hourField('overtimeThresholdWeeklyMinutes')}
          {differenceHours()}
          <Field label="Rundung (Minuten)" htmlFor="r-round" hint="0 = minutengenau">
            <select id="r-round" className="input" value={r.roundingMinutes} onChange={(e) => setR({ ...r, roundingMinutes: Number(e.target.value) as OrgRules['roundingMinutes'] })}>
              {[0, 1, 5, 10, 15].map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </Field>
          {hourField('maxDailyMinutes')}
          {hourField('maxWeeklyMinutes')}
          {hourField('minDailyRestMinutes')}
          {hourField('breakAfterMinutes')}
          <Field label="Gleitzeitperiode" htmlFor="r-fp" hint="Laut Gleitzeitvereinbarung, gerechnet ab Jänner (AZG § 4b)">
            <select id="r-fp" className="input" value={r.flexPeriodMonths} onChange={(e) => setR({ ...r, flexPeriodMonths: Number(e.target.value) as OrgRules['flexPeriodMonths'] })}>
              <option value={1}>Monat</option>
              <option value={3}>Vierteljahr</option>
              <option value={6}>Halbjahr</option>
              <option value={12}>Kalenderjahr</option>
            </select>
          </Field>
          {(['flexCreditMinutes', 'flexDebtMinutes'] as const).map((k) => (
            <Field key={k} label={FLEX_FIELDS[k].label} htmlFor={FLEX_FIELDS[k].id} hint="Leer = nicht prüfen. Darüber warnt Fairhours am Ende der Periode.">
              <HoursInput id={FLEX_FIELDS[k].id} value={flex[k]} onChange={(text) => setFlex({ ...flex, [k]: text })} />
            </Field>
          ))}
          <Field label="Durchrechnung endet jedes Jahr" htmlFor="r-average" hint="Für Verträge mit Durchrechnung (§ 4 Abs 6 AZG). Fairhours zeigt das Datum im Monat an und sagt am Ende, wer noch Plus oder Minus hat.">
            <select id="r-average" className="input" value={r.averagingEndMonth ?? ''} onChange={(e) => setR({ ...r, averagingEndMonth: e.target.value ? Number(e.target.value) : null })}>
              <option value="">nicht festgelegt</option>
              {MONTHS.map((name, i) => (
                <option key={name} value={i + 1}>
                  Ende {name}
                </option>
              ))}
            </select>
          </Field>
          {(['night', 'late', 'frame', 'core'] as const).map((k) => (
            <fieldset key={k} className="min-w-0">
              <legend className="label">{SPAN_FIELDS[k].label}</legend>
              <div className="flex items-center gap-2">
                <input id={`${SPAN_FIELDS[k].id}-start`} type="time" className="input min-w-0 px-2" aria-label={`${SPAN_FIELDS[k].label} von`} aria-describedby={`${SPAN_FIELDS[k].id}-hint`} value={span[k].start} onChange={(e) => setSpan({ ...span, [k]: { ...span[k], start: e.target.value } })} />
                <span>bis</span>
                <input id={`${SPAN_FIELDS[k].id}-end`} type="time" className="input min-w-0 px-2" aria-label={`${SPAN_FIELDS[k].label} bis`} aria-describedby={`${SPAN_FIELDS[k].id}-hint`} value={span[k].end} onChange={(e) => setSpan({ ...span, [k]: { ...span[k], end: e.target.value } })} />
              </div>
              {k === 'core' && span.core.start && (
                <div className="flex gap-1 flex-wrap mt-2" role="group" aria-label="Kernzeit an diesen Tagen">
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                    <button type="button" key={d} aria-pressed={coreDays.includes(d)} className={`btn btn-sm ${coreDays.includes(d) ? 'btn-secondary' : 'btn-ghost border border-line'}`} onClick={() => setCoreDays(coreDays.includes(d) ? coreDays.filter((x) => x !== d) : [...coreDays, d].sort())}>
                      {WEEKDAYS_SHORT[d - 1]}
                    </button>
                  ))}
                </div>
              )}
              {k === 'late' && (
                <div className="mt-2 text-sm space-y-1" role="group" aria-label="Überstunden zählen mit 100 %">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={r.doubleAtNight !== false} onChange={(e) => setR({ ...r, doubleAtNight: e.target.checked })} /> in dieser Zeit
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={r.doubleOnRestDays !== false} onChange={(e) => setR({ ...r, doubleOnRestDays: e.target.checked })} /> an Sonn- und Feiertagen
                  </label>
                </div>
              )}
              <p id={`${SPAN_FIELDS[k].id}-hint`} className="text-xs text-muted mt-1">
                {SPAN_FIELDS[k].hint}
              </p>
            </fieldset>
          ))}
          <Field label="Mindestpause (min)" htmlFor="r-bm" hint="AZG § 11: 30 min">
            <input id="r-bm" type="number" className="input" value={r.minBreakMinutes} onChange={(e) => setR({ ...r, minBreakMinutes: Number(e.target.value) })} />
          </Field>
          <Field label="Standard-Arbeitstage" hint={over ? 'Für neue Personen.' : <>Für neue Personen. Bei schon angelegten kannst du die <a href="/admin/mitarbeiter/arbeitszeit" className="underline">Arbeitszeit für mehrere ändern</a>.</>}>
            <div className="flex gap-1 flex-wrap">
              {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                <button type="button" key={d} className={`btn btn-sm ${r.defaultWorkDays.includes(d) ? 'btn-secondary' : 'btn-ghost border border-line'}`} onClick={() => setR({ ...r, defaultWorkDays: r.defaultWorkDays.includes(d) ? r.defaultWorkDays.filter((x) => x !== d) : [...r.defaultWorkDays, d].sort() })}>
                  {WEEKDAYS_SHORT[d - 1]}
                </button>
              ))}
            </div>
            {!r.defaultByRoster && <DayHoursFields id="r-days" workDays={r.defaultWorkDays} weeklyMinutes={parseHours(hours.normalWeeklyMinutes)} value={days} onChange={setDays} />}
            <label className="flex items-start gap-2 text-sm mt-2">
              <input type="checkbox" className="mt-1" checked={r.defaultByRoster} onChange={(e) => setR({ ...r, defaultByRoster: e.target.checked })} />
              <span>Wechselnde Tage: Bei neuen Personen kommt die Soll-Zeit aus dem Dienstplan.</span>
            </label>
          </Field>
          <Field label="Urlaub im Eintrittsjahr" htmlFor="r-vac" hint="Wie im Dienstvertrag oder in der Betriebsvereinbarung geregelt (§ 2 Abs 4 UrlG). Gilt auch für schon angelegte Personen, deren Urlaubskonto mit dem Eintritt beginnt. Korrekturen, die das Eintrittsjahr schon kürzen, bitte entfernen.">
            <select id="r-vac" className="input" value={r.firstYearVacation} onChange={(e) => setR({ ...r, firstYearVacation: e.target.value as OrgRules['firstYearVacation'] })}>
              <option value="full">Voller Anspruch</option>
              <option value="months">Ab Eintritt 2. Juli anteilig nach Monaten</option>
            </select>
          </Field>
          <div className="sm:col-span-2 lg:col-span-3 space-y-2 text-sm">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.fixedBreakAgreement} onChange={(e) => setR({ ...r, fixedBreakAgreement: e.target.checked })} />
              <span>Pausen sind durch Betriebsvereinbarung/schriftliche Vereinbarung fix geregelt (AZG § 26 Abs 5) – keine Pausenaufzeichnung nötig, Warnung „Pause fehlt“ entfällt.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.autoBreakDeduction} disabled={!r.fixedBreakAgreement} onChange={(e) => setR({ ...r, autoBreakDeduction: e.target.checked })} />
              <span>Fehlende Pause automatisch abziehen (30 min ab 6 h) – wird im Nachweis als „Pause lt. Vereinbarung“ ausgewiesen. Nur mit fixer Pausenregelung.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.travelCountsAsWork} onChange={(e) => setR({ ...r, travelCountsAsWork: e.target.checked })} />
              <span>Reisezeit zählt als Arbeitszeit (AZG § 20b) – eigener Bucket im Export bleibt erhalten.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.oncallByQuarter} onChange={(e) => setR({ ...r, oncallByQuarter: e.target.checked })} />
              <span>Der Kollektivvertrag erlaubt Rufbereitschaft an 30 Tagen in drei Monaten (AZG § 20a). Sonst warnt Fairhours ab dem 11. Tag im Monat.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.weekendWork} onChange={(e) => setR({ ...r, weekendWork: e.target.checked })} />
              <span>Arbeit am Wochenende ist im Betrieb erlaubt, etwa im Gastgewerbe, im Handel oder in der Pflege. Fairhours prüft dann 36 Stunden Ruhe an beliebigen Tagen der Woche, ein ganzer freier Tag eingeschlossen (ARG § 4). Sonst muss die Ruhe am Wochenende liegen. Kürzere Ruhe mit Ausgleich in Schichtplänen (ARG § 5) meldet Fairhours weiterhin.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.youthHospitality} onChange={(e) => setR({ ...r, youthHospitality: e.target.checked })} />
              <span>Gastgewerbe: Unter 18 ist ab 16 Jahren Arbeit bis 23 Uhr und an jedem zweiten Sonntag erlaubt (KJBG §§ 17, 18). Sonst warnt Fairhours ab 20 Uhr und an jedem Sonn- und Feiertag.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.youthShifts} onChange={(e) => setR({ ...r, youthShifts: e.target.checked })} />
              <span>Schichtbetrieb: Unter 18 ist ab 16 Jahren Arbeit bis 22 Uhr erlaubt, aber nur jede zweite Woche (KJBG § 17 Abs 3). Sonst warnt Fairhours ab 20 Uhr.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={r.freeSaturday} onChange={(e) => setR({ ...r, freeSaturday: e.target.checked })} />
              <span>Handel: Wer am Samstag nach 13 Uhr arbeitet, hat den nächsten Samstag frei (Kollektivvertrag). Die vier Samstage vor Weihnachten zählen nicht. Wer schriftlich etwas anderes vereinbart hat, bekommt in den Stammdaten ein Häkchen.</span>
            </label>
            <div id="landwirtschaft" className="scroll-mt-20">
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={!!r.farm} onChange={(e) => setR({ ...r, farm: e.target.checked ? { peaks: [] } : null })} />
                <span>Landwirtschaft, Weinbau, Gärtnerei: Es gilt das Landarbeitsgesetz. Fairhours warnt ab 11 Stunden am Tag und 52 in der Woche, in Arbeitsspitzen ab 12 und 60 (LAG 2021 § 160).</span>
              </label>
              {r.farm && (
                <div className="mt-2 pl-6 space-y-2" data-testid="farm-peaks">
                  <p className="text-muted">Arbeitsspitzen im Jahr, zum Beispiel die Ernte. Was als Arbeitsspitze gilt, steht im Kollektivvertrag. Unter 18 prüft Fairhours nach dem KJBG, in der Landwirtschaft können andere Grenzen gelten.</p>
                  {peaks.map((p, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      {(['from', 'to'] as const).map((k) => (
                        <label key={k} className="flex items-center gap-2">
                          {k === 'from' ? 'von' : 'bis'}
                          <input id={`r-peak-${i}-${k}`} className="input w-24" aria-label={`Arbeitsspitze ${i + 1} ${k === 'from' ? 'von' : 'bis'}`} placeholder={k === 'from' ? '1.9.' : '15.10.'} maxLength={8} autoComplete="off" value={p[k]} onChange={(e) => setPeaks(peaks.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} />
                        </label>
                      ))}
                      <button type="button" className="btn-ghost btn-sm" aria-label={`Arbeitsspitze ${i + 1} entfernen`} onClick={() => setPeaks(peaks.filter((_, j) => j !== i))}>
                        Entfernen
                      </button>
                    </div>
                  ))}
                  {peaks.length < 6 && (
                    <button type="button" className="btn-secondary btn-sm" onClick={() => setPeaks([...peaks, { from: '', to: '' }])}>
                      Arbeitsspitze hinzufügen
                    </button>
                  )}
                </div>
              )}
            </div>
            <fieldset id="geteilte-dienste" className="scroll-mt-20">
              <legend>Gastgewerbe: In Küche und Service reichen nach einem geteilten Dienst (mindestens 3 Stunden Pause) 8 statt 11 Stunden Ruhe. Was fehlt, muss innerhalb von vier Wochen durch längere Ruhezeiten ausgeglichen werden, in Saisonbetrieben spätestens nach der Saison (AZG § 12 Abs 2a). Fairhours rechnet mit, was noch offen ist. Das gilt für:</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
                {[...departments, { id: 'all', name: departments.length ? 'alle im Betrieb' : 'alle im Betrieb (oder zuerst Abteilungen anlegen)' }].map((d) => (
                  <label key={d.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={splitFor.includes(d.id)} disabled={d.id !== 'all' && splitFor.includes('all')} onChange={(e) => setR({ ...r, splitRestFor: e.target.checked ? [...splitFor, d.id] : splitFor.filter((x) => x !== d.id) })} />
                    {d.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="pt-1">
              <FreeDays value={r.extraHolidays} onChange={(extraHolidays) => setR({ ...r, extraHolidays })} />
              <p className="mt-1 text-xs text-muted">Keine gesetzlichen Feiertage. Was frei ist, steht im Kollektivvertrag oder ist im Betrieb vereinbart.</p>
            </div>
          </div>
        </div>
        <button className="btn-primary btn-sm mt-4" disabled={busy !== null} onClick={saveRules}>
          {busy === 'rules' ? <Spinner /> : 'Regeln speichern'}
        </button>
      </section>

      <section className="card p-4 sm:p-5 scroll-mt-20" id="aussehen">
        <h2 className="font-semibold mb-1">Erscheinungsbild (CI)</h2>
        <p className="text-sm text-muted mb-3">Logo, Farben und Name erscheinen in der App, in E-Mails und im PDF-Nachweis.</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <Field label="App-Name" htmlFor="t-app">
            <input id="t-app" className="input" value={t.appName ?? ''} onChange={(e) => setT({ ...t, appName: e.target.value || null })} placeholder={o.name} />
          </Field>
          <Field label="Logo-Text (ohne Logo-Datei)" htmlFor="t-lt">
            <input id="t-lt" className="input" value={t.logoText ?? ''} onChange={(e) => setT({ ...t, logoText: e.target.value || null })} />
          </Field>
          <Field label="Primärfarbe" htmlFor="t-p">
            <div className="flex gap-2">
              <input id="t-p" type="color" className="input h-11 p-1 w-16" value={t.primary} onChange={(e) => setT({ ...t, primary: e.target.value })} />
              <input className="input" value={t.primary} onChange={(e) => setT({ ...t, primary: e.target.value })} />
            </div>
          </Field>
          <Field label="Akzentfarbe" htmlFor="t-a">
            <div className="flex gap-2">
              <input id="t-a" type="color" className="input h-11 p-1 w-16" value={t.accent} onChange={(e) => setT({ ...t, accent: e.target.value })} />
              <input className="input" value={t.accent} onChange={(e) => setT({ ...t, accent: e.target.value })} />
            </div>
          </Field>
          <Field label="Ecken" htmlFor="t-r">
            <select id="t-r" className="input" value={t.radius} onChange={(e) => setT({ ...t, radius: e.target.value as OrgTheme['radius'] })}>
              <option value="round">Rund</option>
              <option value="soft">Weich</option>
              <option value="square">Eckig</option>
            </select>
          </Field>
          <Field label="Logo (PNG/SVG, max. 150 KB)" htmlFor="t-logo">
            <input id="t-logo" type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" className="input pt-2" onChange={(e) => onLogo(e.target.files?.[0] ?? null)} />
          </Field>
          <div className="lg:col-span-2 flex items-center gap-3">
            {t.logoDataUrl ? (
              <>
                <img src={t.logoDataUrl} alt="Logo" className="h-10 max-w-[180px] object-contain border border-line rounded p-1 bg-white" />
                <button className="btn-ghost btn-sm" onClick={() => setT({ ...t, logoDataUrl: null })}>
                  Logo entfernen
                </button>
              </>
            ) : (
              <span className="text-sm text-muted">Kein Logo – es wird der Logo-Text bzw. der Anfangsbuchstabe gezeigt.</span>
            )}
          </div>
        </div>
        <div className="mt-3 p-3 rounded-xl border border-line flex items-center gap-3" style={{ background: t.primary, color: '#fff' }}>
          <span className="font-bold">{t.appName || o.name}</span>
          <span className="text-xs opacity-80">Vorschau Kopfzeile</span>
          <span className="ml-auto px-3 py-1 rounded-lg text-xs font-semibold" style={{ background: t.accent }}>
            Akzent
          </span>
        </div>
        <button className="btn-primary btn-sm mt-4" disabled={busy !== null} onClick={saveTheme}>
          {busy === 'theme' ? <Spinner /> : 'Erscheinungsbild speichern'}
        </button>
      </section>

      <section className="card p-4 sm:p-5 scroll-mt-20" id="lohnarten">
        <h2 className="font-semibold mb-1">Lohnarten für den Export</h2>
        <p className="text-sm text-muted mb-3">Codes an das System der Lohnverrechnung anpassen (z. B. BMD, RZL, DPW). Sie erscheinen im Blatt „Lohnarten-Import“ und im CSV. Braucht das Lohnprogramm auch andere Spalten, hilft die <Link className="underline" href="/admin/export/importdatei">Importdatei</Link>.</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {Object.entries(c).map(([k, v]) => (
            <div key={k} className="flex gap-2 items-center text-sm">
              <input className="input w-24 shrink-0 font-mono" value={v.code} onChange={(e) => setC({ ...c, [k]: { ...v, code: e.target.value } })} aria-label={`Code ${v.label}`} />
              <input className="input flex-1 min-w-0" value={v.label} onChange={(e) => setC({ ...c, [k]: { ...v, label: e.target.value } })} aria-label="Bezeichnung" />
              <span className="text-muted w-6">{v.unit}</span>
            </div>
          ))}
        </div>
        <div className="flex gap-2 mt-4">
          <button className="btn-primary btn-sm" disabled={busy !== null} onClick={saveCodes}>
            {busy === 'codes' ? <Spinner /> : 'Lohnarten speichern'}
          </button>
          <button className="btn-ghost btn-sm" onClick={() => setC(defaultCodes)}>
            Standard wiederherstellen
          </button>
        </div>
      </section>
      {unsaved && (
        <div className="sticky bottom-20 lg:bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900" role="region" aria-label="Nicht gespeichert" data-testid="settings-unsaved">
          <span>Noch nicht gespeichert: {open.map((k) => SECTIONS[k]).join(', ')}</span>
          <button type="button" className="btn-primary btn-sm" disabled={busy !== null} onClick={saveOpen}>
            {busy ? <Spinner /> : 'Alles speichern'}
          </button>
        </div>
      )}
    </div>
  );
}
