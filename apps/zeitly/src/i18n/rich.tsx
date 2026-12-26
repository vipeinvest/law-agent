import { Fragment, type ReactNode } from 'react';
import type { Translate } from './core';

/** A text with a link or bold words in it: `rich(t, 'Schreib an {contact}.', { contact: <a …/> })`. The place in the sentence differs by language. */
export function rich(t: Translate, key: string, parts: Record<string, ReactNode>): ReactNode {
  return t(key)
    .split(/\{(\w+)\}/)
    .map((part, i) => <Fragment key={i}>{i % 2 ? (parts[part] ?? `{${part}}`) : part}</Fragment>);
}
