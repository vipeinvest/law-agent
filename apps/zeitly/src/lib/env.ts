import 'server-only';
import { trustedProxyCount } from './client-ip';

function bool(v: string | undefined, def = false): boolean {
  if (v == null || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export const env = {
  appUrl: (process.env.APP_URL || 'http://localhost:3100').replace(/\/$/, ''),
  demo: bool(process.env.ZEITLY_DEMO),
  dbKind: (process.env.ZEITLY_DB || (process.env.DATABASE_URL ? 'postgres' : 'pglite')) as 'postgres' | 'pglite',
  sessionSecret: process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' && !bool(process.env.ZEITLY_DEMO) ? '' : 'dev-secret-change-me-please-0123456789'),
  resendApiKey: process.env.RESEND_API_KEY || '',
  mailFrom: process.env.MAIL_FROM || 'Fairhours <notify@malelu.io>',
  mailReplyTo: process.env.MAIL_REPLY_TO || 'office@malelu.io',
  operatorName: process.env.OPERATOR_NAME || 'MALELU AI – Peter Vitzthum',
  operatorAddress: process.env.OPERATOR_ADDRESS || 'Salzburg, Österreich',
  operatorUid: process.env.OPERATOR_UID || '',
  operatorAuthority: process.env.OPERATOR_AUTHORITY || '',
  operatorEmail: process.env.OPERATOR_EMAIL || 'office@malelu.io',
  /** Companies may register themselves; see signupOpen(). */
  signup: bool(process.env.ZEITLY_SIGNUP),
  signupTermsUrl: process.env.SIGNUP_TERMS_URL || '',
  signupDpaUrl: process.env.SIGNUP_DPA_URL || '',
  signupTermsVersion: process.env.SIGNUP_TERMS_VERSION || '',
  /** What it costs after the trial, as one sentence; empty: nothing is said about it. */
  priceText: process.env.PRICE_TEXT?.trim() || '',
  /** So many days after its end a trial without an order is announced for deletion; 0: never by itself. */
  trialCloseDays: Math.max(0, Math.floor(Number(process.env.TRIAL_CLOSE_DAYS)) || 0),
  sessionDays: Number(process.env.SESSION_DAYS || 30),
  trustedProxies: trustedProxyCount(process.env.TRUSTED_PROXY_COUNT),
  codeTtlMinutes: Number(process.env.LOGIN_CODE_TTL_MINUTES || 10),
  version: process.env.ZEITLY_VERSION || process.env.npm_package_version || '0.1.0',
  buildSha: process.env.GIT_SHA || '',
};

const signupDocs = () => !!env.signupTermsUrl && !!env.signupDpaUrl && !!env.signupTermsVersion;
/** Registration needs the operator's own terms and data-processing agreement: without them it stays closed. */
export const signupOpen = () => env.signup && (env.demo || signupDocs());

/** Whoever orders needs to see a price and the terms; without them the app names the operator's address. */
export const orderOpen = () => !!env.priceText && (env.demo || signupDocs());

/** For the health page; the app itself works without it. */
export const signupWarning = () => (env.signup && !signupOpen() ? 'ZEITLY_SIGNUP is on, but SIGNUP_TERMS_URL, SIGNUP_DPA_URL or SIGNUP_TERMS_VERSION is missing (registration stays closed)' : null);

export function assertProdConfig(): string[] {
  const problems: string[] = [];
  if (process.env.NODE_ENV === 'production' && !env.demo) {
    if (!env.sessionSecret || env.sessionSecret.length < 32) problems.push('SESSION_SECRET missing or shorter than 32 chars');
    if (!env.resendApiKey) problems.push('RESEND_API_KEY missing (login codes cannot be sent)');
    if (env.dbKind === 'postgres' && !process.env.DATABASE_URL) problems.push('DATABASE_URL missing');
    if (!/^https:\/\//.test(env.appUrl)) problems.push('APP_URL should be https://');
  }
  return problems;
}
