/** After `next build`: loads what the server loads at run time from the standalone build, so a missing file stops the build and not a page. */
import { fork } from 'node:child_process';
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

// the process that reads PDFs, started as the app does
const doc = await require('pdf-lib').PDFDocument.create();
doc.addPage().drawText('Probe');
const files = [{ name: 'probe.pdf', bytes: await doc.save() }];
await new Promise((resolve, reject) => {
  const worker = fork(path.join(dir, 'src/lib/pdf-worker.ts'), [], { env: { PDF_JOB: '1' }, execArgv: ['--experimental-strip-types', '--no-warnings'], serialization: 'advanced' });
  worker.on('error', reject);
  worker.on('exit', () => reject(new Error('no answer')));
  worker.on('message', (m) => (m.done?.files[0].pages?.[0] === 'Probe' ? resolve() : reject(new Error(JSON.stringify(m)))));
  worker.send({ files, maxPages: 1 });
});
console.log('standalone: PDF process ok');
process.exit(0);
