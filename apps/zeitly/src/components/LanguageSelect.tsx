'use client';
import { Languages } from 'lucide-react';
import { useT } from '@/i18n/client';
import { HTML_LANG, LANG_NAMES, LANGS, type Lang } from '@/i18n/core';

/** The names stand in their own language, and the sign helps whoever cannot read the page as it is now. */
export function LanguageSelect({ value, onChange, disabled }: { value: Lang; onChange: (lang: Lang) => void; disabled?: boolean }) {
  const t = useT();
  return (
    <label className="flex items-center gap-3">
      <Languages className="w-5 h-5 text-muted shrink-0" aria-hidden />
      <select className="input min-w-0" value={value} onChange={(e) => onChange(e.target.value as Lang)} disabled={disabled} aria-label={t('Sprache')} data-testid="language">
        {LANGS.map((l) => (
          <option key={l} value={l} lang={HTML_LANG[l]}>
            {LANG_NAMES[l]}
          </option>
        ))}
      </select>
    </label>
  );
}
