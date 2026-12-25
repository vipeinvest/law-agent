/** After `next build`: loads what the server loads at run time from the standalone build, so a missing file stops the build and not a page. */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve('.next/standalone');
if (!existsSync(path.join(dir, 'server.js'))) throw new Error('no standalone build');
const require = createRequire(path.join(dir, 'server.js'));
for (const name of ['exceljs', 'pdf-lib', 'pg', '@electric-sql/pglite']) {
  require(name);
  console.log(`standalone: ${name} ok`);
}
