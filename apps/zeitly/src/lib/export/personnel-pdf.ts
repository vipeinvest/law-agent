import 'server-only';
import { PDFDocument, rgb } from 'pdf-lib';
import type { Profile } from '@/domain/onboarding';
import { oegkMinimalRegistration, validateSvNumber } from '@/domain/onboarding';
import { fmtDate, fmtDateTime } from '../format';
import type { OrgRow, UserRow } from '../org';
import { hexToRgb } from '../org';
import type { FileRow, ProfileRow } from '../repo-v2';
import { DOC_LABELS } from '@/domain/onboarding';
import { embedFonts, fit, printable, wrap } from './pdf-text';

const A4: [number, number] = [595.28, 841.89];
const M = 44;

const GENDER: Record<string, string> = { w: 'weiblich', m: 'männlich', d: 'divers', k: 'keine Angabe' };
const MARITAL: Record<string, string> = { ledig: 'ledig', verheiratet: 'verheiratet', eingetragene_partnerschaft: 'eingetragene Partnerschaft', geschieden: 'geschieden', verwitwet: 'verwitwet', lebensgemeinschaft: 'Lebensgemeinschaft' };

/** Personalstammblatt (für die Lohnverrechnung) + ÖGK-Mindestangaben auf Seite 2. */
export async function buildPersonnelSheetPdf(org: OrgRow, user: UserRow, profile: ProfileRow, files: FileRow[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { font, bold } = await embedFonts(doc);
  const p = profile.data as Profile;
  const brandRgb = hexToRgb((org.theme as { primary?: string })?.primary || '#1f5f5b') ?? [31, 95, 91];
  const brand = rgb(brandRgb[0] / 255, brandRgb[1] / 255, brandRgb[2] / 255);
  doc.setTitle(`Personalstammblatt ${user.name}`);
  doc.setCreator('Fairhours');

  const WIDTH = A4[0] - 2 * M;
  const grey = (v: number) => rgb(v, v, v);
  let page = doc.addPage(A4);
  let y = A4[1] - M;
  let pageNo = 1;
  let title = '';
  const header = (t: string) => {
    title = t;
    const right = printable(bold, t);
    const x = A4[0] - M - bold.widthOfTextAtSize(right, 9);
    page.drawRectangle({ x: 0, y: A4[1] - 26, width: A4[0], height: 26, color: brand });
    page.drawText(fit(bold, 10, org.legal_name || org.name, x - M - 12), { x: M, y: A4[1] - 17, size: 10, font: bold, color: rgb(1, 1, 1) });
    page.drawText(right, { x, y: A4[1] - 17, size: 9, font: bold, color: rgb(1, 1, 1) });
    y = A4[1] - 52;
  };
  const footer = () => {
    const no = `Seite ${pageNo}`;
    const x = A4[0] - M - font.widthOfTextAtSize(no, 7);
    page.drawText(no, { x, y: 22, size: 7, font, color: grey(0.45) });
    page.drawText(fit(font, 7, `${org.name} · ${user.name} · vertraulich – nur für Personalverwaltung und Lohnverrechnung · erstellt ${fmtDateTime(new Date().toISOString(), org.time_zone)} mit Fairhours`, x - M - 10), { x: M, y: 22, size: 7, font, color: grey(0.45) });
  };
  const nextPage = (t: string) => {
    footer();
    page = doc.addPage(A4);
    pageNo++;
    header(t);
  };
  const ensure = (needed: number) => {
    if (y - needed < 40) nextPage(title);
  };
  /** Text over the full width, wrapped. */
  const para = (t: string, size: number, color = grey(0.35), lineHeight = size + 3) => {
    for (const line of wrap(font, size, t, WIDTH)) {
      ensure(lineHeight);
      page.drawText(line, { x: M, y, size, font, color });
      y -= lineHeight;
    }
  };
  const section = (t: string) => {
    ensure(40); // never a heading alone at the end of a page
    y -= 6;
    page.drawText(printable(bold, t), { x: M, y, size: 10.5, font: bold, color: brand });
    y -= 4;
    page.drawLine({ start: { x: M, y }, end: { x: A4[0] - M, y }, thickness: 0.6, color: brand });
    y -= 13;
  };
  type Value = string | number | null | undefined;
  /** One or two fields side by side; long values continue below in their own column. */
  const row = (k: string, v: Value, k2?: string, v2?: Value) => {
    const cells = [{ k, v, x: M, w: k2 ? 145 : WIDTH - 120, label: 115 }, ...(k2 ? [{ k: k2, v: v2, x: M + 270, w: WIDTH - 385, label: 110 }] : [])].map((c) => ({ ...c, keys: wrap(font, 8, c.k, c.label), lines: wrap(bold, 9, String(c.v ?? '–') || '–', c.w) }));
    const height = Math.max(...cells.map((c) => Math.max(c.lines.length, c.keys.length)));
    ensure(3 + height * 11);
    for (const c of cells) {
      c.keys.forEach((line, i) => page.drawText(line, { x: c.x, y: y - i * 11, size: 8, font, color: grey(0.4) }));
      c.lines.forEach((line, i) => page.drawText(line, { x: c.x + c.label + 5, y: y - i * 11, size: 9, font: bold }));
    }
    y -= 3 + height * 11;
  };

  header('Personalstammblatt');
  page.drawText(fit(bold, 16, `Personalstammblatt – ${user.name}`, WIDTH), { x: M, y, size: 16, font: bold });
  y -= 16;
  para(`Personalnummer ${user.personnel_no || '–'} · erhoben per Onboarding-Fragebogen am ${profile.submitted_at ? fmtDateTime(profile.submitted_at, org.time_zone) : '–'} · Vollständigkeit ${profile.completeness} %`, 8.5);

  section('1. Person');
  row('Vorname', `${p.person?.title ? p.person.title + ' ' : ''}${p.person?.firstName ?? ''}`, 'Nachname', p.person?.lastName);
  row('Geburtsdatum', p.person?.birthDate ? fmtDate(p.person.birthDate) : null, 'Geburtsort', p.person?.birthPlace);
  const sv = p.person?.svNumber ? validateSvNumber(p.person.svNumber) : null;
  row('SV-Nummer', p.person?.svNumber ? `${p.person.svNumber.slice(0, 4)} ${p.person.svNumber.slice(4)}${sv && !sv.ok ? ' (!)' : ''}` : null, 'Staatsbürgerschaft', p.person?.nationality);
  row('Geschlecht', p.person?.gender ? GENDER[p.person.gender] : null, 'Familienstand', p.person?.maritalStatus ? MARITAL[p.person.maritalStatus] : null);

  section('2. Kontakt');
  row('Adresse', `${p.contact?.street ?? ''}, ${p.contact?.zip ?? ''} ${p.contact?.city ?? ''}`, 'Land', p.contact?.country);
  row('Telefon', p.contact?.phone, 'Private E-Mail', p.contact?.privateEmail);
  row('Dienstliche E-Mail', user.email, 'Notfallkontakt', p.contact?.emergencyName ? `${p.contact.emergencyName} ${p.contact.emergencyPhone ?? ''}` : null);

  section('3. Bankverbindung');
  row('IBAN', p.bank?.iban?.replace(/(.{4})/g, '$1 ').trim(), 'BIC', p.bank?.bic);
  row('Kontoinhaber:in', p.bank?.accountHolder || `${p.person?.firstName ?? ''} ${p.person?.lastName ?? ''}`);

  section('4. Beschäftigung');
  row('Eintritt', p.employment?.startDate ? fmtDate(p.employment.startDate) : null, 'Wochenstunden', p.employment?.weeklyHours != null ? String(p.employment.weeklyHours).replace('.', ',') : null);
  row('Tätigkeit', p.employment?.jobTitle, 'Ausbildung', p.employment?.education);
  row('Vordienstzeiten', p.employment?.previousServiceNote, 'Erste Beschäftigung in AT', p.employment?.firstJobInAustria ? 'ja' : 'nein');
  row('Aufenthaltstitel', p.employment?.workPermitType, 'gültig bis', p.employment?.workPermitValidUntil ? fmtDate(p.employment.workPermitValidUntil) : null);
  row('Begünstigtenstatus (freiwillig)', p.employment?.disabilityStatus === 'ja' ? 'ja' : p.employment?.disabilityStatus === 'nein' ? 'nein' : 'keine Angabe', 'Bisherige Versicherung', p.employment?.previousInsurer);
  row('Weitere Beschäftigung', p.tax?.otherEmployment ? 'ja (Mehrfachversicherung prüfen)' : 'nein');

  section('5. Steuer / Familie (Angaben für Lohnsteuer)');
  row('AVAB/AEAB beantragt', p.tax?.avabRequested ? 'ja (Formular E 30 nachreichen)' : 'nein', 'Kinder', String(p.tax?.children?.length ?? 0));
  for (const c of p.tax?.children ?? []) row('  Kind', `${c.name || ''} ${c.birthDate ? fmtDate(c.birthDate) : ''}`.trim(), 'Familienbonus Plus', c.familienbonus ? 'ja (E 30)' : 'nein');
  row('Pendlerpauschale', p.tax?.commuteKm != null ? `${p.tax.commuteKm} km, Öffi zumutbar: ${p.tax.publicTransportReasonable ?? 'unbekannt'}, Pendlerrechner: ${p.tax.pendlerrechnerDone ? 'liegt vor' : 'offen'}` : 'keine Angabe');
  if (p.tax?.notes) row('Anmerkung', p.tax.notes);

  section('6. Dokumente (digital hinterlegt in Fairhours)');
  if (files.length === 0) row('–', 'keine Dokumente hochgeladen');
  for (const f of files) row(DOC_LABELS[f.kind].split(' (')[0], `${f.filename} · ${Math.round(f.size_bytes / 1024)} KB · SHA-256 ${f.sha256.slice(0, 12)}…`);

  section('7. Prüfung und Bestätigungen');
  const issues = profile.validation || [];
  if (issues.length === 0) row('Automatische Prüfung', 'keine Auffälligkeiten');
  for (const i of issues.slice(0, 12)) {
    para(`${i.severity === 'error' ? '!' : i.severity === 'warn' ? '*' : 'i'} ${i.message}`, 7.5, i.severity === 'error' ? rgb(0.7, 0.1, 0.1) : grey(0.3), 10);
  }
  const c = profile.consents as Record<string, unknown>;
  row('Bestätigungen', c?.at ? `Datenschutzinfo gelesen, Zustimmung Zeiterfassung (§ 10 AVRAG), Richtigkeit bestätigt – ${fmtDateTime(String(c.at), org.time_zone)}${c.ip ? ' · IP ' + c.ip : ''}` : 'noch nicht bestätigt');

  // ÖGK Mindestangaben on a page of their own
  nextPage('ÖGK-Anmeldung – Mindestangaben');
  const m = oegkMinimalRegistration(p, { legalName: org.legal_name || org.name, dienstgeberkonto: (org.settings as { dienstgeberkonto?: string }).dienstgeberkonto ?? null });
  page.drawText('Anmeldung zur Sozialversicherung – Mindestangaben (§ 33 Abs 1a ASVG)', { x: M, y, size: 14, font: bold });
  y -= 18;
  para('Vorlage für die Lohnverrechnung zur Übermittlung per ELDA. Die Mindestangaben-Anmeldung muss VOR Arbeitsantritt erfolgen, die vollständige Anmeldung binnen 7 Tagen.', 8.5);
  y -= 4;
  section('Dienstgeber');
  row('Dienstgeber', m.dienstgeber, 'Beitragskontonummer', m.beitragskontonummer);
  row('Adresse', org.address, 'UID', org.uid_number);
  section('Dienstnehmer:in');
  row('Nachname', m.nachname, 'Vorname', m.vorname);
  row('SV-Nummer', m.svNummer, 'Geburtsdatum', m.geburtsdatum ? fmtDate(m.geburtsdatum) : null);
  row('Beschäftigungsbeginn', m.beschaeftigungsbeginn ? fmtDate(m.beschaeftigungsbeginn) : null, 'Beschäftigungsort', m.beschaeftigungsort);
  row('Beschäftigtengruppe', m.beschaeftigtengruppe, 'Versicherung', m.vollversicherung);
  row('Wochenstunden', p.employment?.weeklyHours != null ? String(p.employment.weeklyHours).replace('.', ',') : null, 'Tätigkeit', p.employment?.jobTitle);
  y -= 6;
  para(m.hinweis, 8, grey(0.3));
  y -= 8;
  section('Checkliste Lohnverrechnung');
  for (const t of ['Mindestangaben-Anmeldung per ELDA vor Arbeitsantritt', 'Vollständige Anmeldung binnen 7 Tagen (Entgelt, Beitragsgruppe, KV-Einstufung)', 'Dienstzettel/Dienstvertrag ausgehändigt (§ 2 AVRAG)', 'Formular E 30 (AVAB/Familienbonus) und L 34 EDV (Pendlerpauschale) falls zutreffend', 'Bei Drittstaatsangehörigen: Aufenthaltstitel/Beschäftigungsbewilligung geprüft und kopiert', 'Lohnkonto angelegt (§ 76 EStG), Aufbewahrung 7 Jahre']) {
    page.drawRectangle({ x: M, y: y - 1, width: 9, height: 9, borderWidth: 0.8, borderColor: rgb(0.3, 0.3, 0.3) });
    page.drawText(printable(font, t), { x: M + 14, y, size: 8.5, font });
    y -= 14;
  }
  footer();
  return doc.save();
}
