import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { MESSAGES } from '@/i18n/messages';

const SRC = join(__dirname, '../../src');

export function sources(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
}

/** Every German text that stands in `t('…')`, `tk('…')`, `rich(t, '…')`, with the file it was found in. */
export function collectKeys(): { keys: Map<string, string>; dynamic: string[] } {
  const keys = new Map<string, string>(MESSAGES.map((m) => [m, 'i18n/messages.ts']));
  /** Calls with something else than a text: allowed for constants marked with tk(), listed so the test can look at them. */
  const dynamic: string[] = [];
  for (const file of sources()) {
    const name = file.slice(SRC.length + 1);
    if (name.startsWith('i18n/') && name !== 'i18n/client.tsx') continue;
    const text = readFileSync(file, 'utf8');
    if (!/i18n|\btk?\(/.test(text)) continue;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const take = (n: ts.Expression) => {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        if (!keys.has(n.text)) keys.set(n.text, name);
      } else if (ts.isParenthesizedExpression(n)) take(n.expression);
      else if (ts.isConditionalExpression(n)) (take(n.whenTrue), take(n.whenFalse));
      else if (ts.isBinaryExpression(n)) take(n.right);
      else dynamic.push(`${name}: ${n.getText()}`);
    };
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const f = n.expression.text;
        if ((f === 't' || f === 'tk') && n.arguments.length) take(n.arguments[0]);
        if (f === 'rich' && n.arguments.length > 1) take(n.arguments[1]);
      }
      ts.forEachChild(n, visit);
    };
    visit(tree);
  }
  return { keys, dynamic };
}

export const placeholders = (s: string): string => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort().join(' ');
