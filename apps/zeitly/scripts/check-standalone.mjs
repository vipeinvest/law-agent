/** After `next build`: loads what the server loads at run time from the standalone build, so a missing file stops the build and not a page. */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const dir = path.resolve('.next/standalone');
if (!existsSync(path.join(dir, 'server.js'))) throw new Error('no standalone build');
const require = createRequire(path.join(dir, 'server.js'));
for (const name of ['exceljs', 'pdf-lib', 'pg', '@electric-sql/pglite']) {
  require(name);
  console.log(`standalone: ${name} ok`);
}

// the thread that reads PDFs, started as the app does
const doc = await require('pdf-lib').PDFDocument.create();
doc.addPage().drawText('Probe');
const files = [{ name: 'probe.pdf', bytes: await doc.save() }];
await new Promise((resolve, reject) => {
  const worker = new Worker(path.join(dir, 'src/lib/pdf-worker.ts'), { workerData: { pdfJob: { files, maxPages: 1 } }, execArgv: ['--experimental-strip-types', '--no-warnings'] });
  worker.on('error', reject);
  worker.on('message', (m) => (m.done?.files[0].pages?.[0] === 'Probe' ? resolve() : reject(new Error(JSON.stringify(m)))));
});
console.log('standalone: PDF thread ok');
process.exit(0);
