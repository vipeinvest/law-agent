import 'server-only';
import { createHash } from 'node:crypto';
import type { Lang } from '@/i18n/core';
import type { DbClient } from '@/db/client';
import { DEFAULT_EMPLOYMENT, DEFAULT_RULES, type Employment, type ISODate, type OrgRules, type Role } from '@/domain/types';

export interface OrgTheme {
  primary: string; // hex
  accent: string; // hex
  logoDataUrl: string | null;
  logoText: string | null;
  appName: string | null;
  radius: 'soft' | 'round' | 'square';
}

export const DEFAULT_THEME: OrgTheme = {
  primary: '#1f5f5b',
  accent: '#e07a2f',
  logoDataUrl: null,
  logoText: null,
  appName: null,
  radius: 'round',
};

export interface OrgRow {
  id: string;
  slug: string;
  name: string;
  legal_name: string | null;
  address: string | null;
  uid_number: string | null;
  contact_email: string | null;
  /** Announced to be deleted from this moment on, see lib/closing.ts. */
  closes_at: string | null;
  closing_by: string | null;
  payroll_email: string | null;
  settings: Partial<OrgRules> & Record<string, unknown>;
  theme: Partial<OrgTheme>;
  time_zone: string;
  plan: string;
  /** End of the trial of a company that registered itself; null = no limit. */
  trial_ends_at: string | null;
  created_at: string;
}

export interface UserRow {
  id: string;
  org_id: string;
  /** Null for people who only clock at the shared tablet; they cannot sign in and get no mail. */
  email: string | null;
  name: string;
  role: Role;
  employment: Partial<Employment>;
  manager_id: string | null;
  department_id: string | null;
  /** Earlier ones, each with the day from which it was over; kept by the database. */
  department_history?: Array<{ id: string; until: ISODate }>;
  personnel_no: string | null;
  /** Voluntary; for whoever plans and leads, never shown to colleagues. */
  phone?: string | null;
  /** Language of the app; empty until somebody chooses one. */
  lang?: Lang | null;
  /** Why the retention run leaves this person's records alone; empty: it does not. */
  retention_hold?: string | null;
  active: boolean;
  invited_at: string | null;
  last_login_at: string | null;
  consent_at: string | null;
  created_at: string;
  deleted_at: string | null;
}

/** Changes with whatever is stored of the contract: a form that was opened before must not take it back. */
export const contractVersion = (u: Pick<UserRow, 'employment'>): string => createHash('sha256').update(JSON.stringify(u.employment ?? {})).digest('hex').slice(0, 24);

export function orgRules(org: Pick<OrgRow, 'settings' | 'time_zone'>): OrgRules {
  const s = org.settings || {};
  const rules: OrgRules = { ...DEFAULT_RULES, ...pickRules(s), timeZone: org.time_zone || DEFAULT_RULES.timeZone };
  if (!s.overtimeThresholdDailyMinutes) rules.overtimeThresholdDailyMinutes = rules.normalDailyMinutes;
  if (!s.overtimeThresholdWeeklyMinutes) rules.overtimeThresholdWeeklyMinutes = rules.normalWeeklyMinutes;
  if (!s.fullTimeWeeklyMinutes) rules.fullTimeWeeklyMinutes = rules.normalWeeklyMinutes;
  return rules;
}

function pickRules(s: Record<string, unknown>): Partial<OrgRules> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(DEFAULT_RULES) as Array<keyof OrgRules>) {
    if (s[k] !== undefined && s[k] !== null && s[k] !== '') out[k] = s[k];
  }
  return out as Partial<OrgRules>;
}

export function orgTheme(org: Pick<OrgRow, 'theme' | 'name'>): OrgTheme {
  return { ...DEFAULT_THEME, ...(org.theme || {}) };
}

export function userEmployment(u: Pick<UserRow, 'employment'> & Partial<Pick<UserRow, 'department_id'>>, rules?: OrgRules): Employment {
  const base: Employment = { ...DEFAULT_EMPLOYMENT, workDays: rules?.defaultWorkDays ?? DEFAULT_EMPLOYMENT.workDays, weeklyMinutes: rules?.normalWeeklyMinutes ?? DEFAULT_EMPLOYMENT.weeklyMinutes };
  // whether split shifts are the rule is up to the department, whatever is stored
  const { splitRest: _, ...e } = u.employment || {};
  const workDays = (days: unknown) => (Array.isArray(days) && days.length ? (days as number[]) : base.workDays);
  const splitRest = !!rules?.splitRestFor.some((d) => d === 'all' || d === u.department_id);
  return { ...base, ...e, ...(splitRest && { splitRest }), workDays: workDays(e.workDays), ...(e.earlier ? { earlier: e.earlier.map((x) => ({ ...x, workDays: workDays(x.workDays) })) } : {}) };
}

export async function getOrgById(db: DbClient, id: string): Promise<OrgRow | null> {
  const { rows } = await db.query<OrgRow>(`select * from zt_orgs where id = $1 and deleted_at is null`, [id]);
  return rows[0] ?? null;
}

export async function getOrgBySlug(db: DbClient, slug: string): Promise<OrgRow | null> {
  const { rows } = await db.query<OrgRow>(`select * from zt_orgs where slug = $1 and deleted_at is null`, [slug.toLowerCase()]);
  return rows[0] ?? null;
}

/** CSS custom properties for the tenant theme (RGB triplets for Tailwind alpha support). */
export function themeCss(theme: OrgTheme): string {
  const p = hexToRgb(theme.primary) ?? [31, 95, 91];
  const a = hexToRgb(theme.accent) ?? [224, 122, 47];
  const fg = luminance(p) > 0.55 ? [17, 24, 39] : [255, 255, 255];
  const soft = p.map((c) => Math.round(c + (255 - c) * 0.88));
  const radius = theme.radius === 'square' ? '6px' : theme.radius === 'soft' ? '10px' : '14px';
  return `:root{--brand:${p.join(' ')};--brand-fg:${fg.join(' ')};--brand-soft:${soft.join(' ')};--accent:${a.join(' ')};--ink:17 24 39;--muted:107 114 128;--line:229 231 235;--paper:245 246 248;--card:255 255 255;--radius:${radius};}`;
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance([r, g, b]: number[]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
