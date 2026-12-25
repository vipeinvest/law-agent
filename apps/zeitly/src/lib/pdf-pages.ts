import 'server-only';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { ApiError } from './api';
import type { PdfDone, PdfJob } from './pdf-worker';

/** The container has 512 MB; a file must not take the whole app with it. */
export const PDF_LIMITS = { seconds: 60, growthBytes: 250 * 1024 * 1024, waiting: 4 };
const TOO_MUCH = 'Diese Dateien brauchen zu viel Speicher oder Zeit. Bitte weniger auf einmal hochladen oder die Datei über „Drucken“ neu als PDF speichern.';

let waiting = 0;
let last: Promise<unknown> = Promise.resolve();

/** Reads PDFs and takes them apart, one job after the other, in a thread that is stopped when it needs too much. Takes the bytes over. */
export async function pdfJob(job: PdfJob, limits = PDF_LIMITS): Promise<PdfDone> {
  if (waiting >= limits.waiting) throw new ApiError(503, 'Gerade werden andere Dateien verarbeitet. Bitte in einer Minute nochmals versuchen.');
  waiting++;
  const turn = last.then(() => run(job, limits));
  last = turn.catch(() => null);
  return turn.finally(() => waiting--);
}

function run(job: PdfJob, limits: typeof PDF_LIMITS): Promise<PdfDone> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(process.cwd(), 'src/lib/pdf-worker.ts'), {
      workerData: { pdfJob: job },
      transferList: [...new Set(job.files.map((f) => f.bytes.buffer as ArrayBuffer))],
      execArgv: ['--experimental-strip-types', '--no-warnings'],
      resourceLimits: { maxOldGenerationSizeMb: 224 },
    });
    const start = process.memoryUsage.rss();
    const began = Date.now();
    let over = false;
    const end = (f: () => void) => {
      if (over) return; // the thread ends after its answer, too
      over = true;
      clearInterval(watch);
      worker.terminate().catch(() => null).then(f);
    };
    const watch = setInterval(() => {
      if (Date.now() - began < limits.seconds * 1000 && process.memoryUsage.rss() - start < limits.growthBytes) return;
      console.warn('[documents] stopped a file that needs too much');
      end(() => reject(new ApiError(422, TOO_MUCH)));
    }, 25);
    worker.on('message', (m: { done?: PdfDone; error?: { status: number; message: string } }) => {
      if (m.done) return end(() => resolve(m.done!));
      const { status, message } = m.error!;
      if (status === 500) console.warn('[documents] reading failed', message);
      end(() => reject(status === 500 ? new ApiError(422, 'Diese Dateien lassen sich nicht verarbeiten. Bitte über „Drucken“ neu als PDF speichern.') : new ApiError(status, message)));
    });
    worker.on('error', (e) => {
      console.warn('[documents] reading stopped', e.message);
      end(() => reject(new ApiError(422, TOO_MUCH)));
    });
    worker.on('exit', () => end(() => reject(new ApiError(422, TOO_MUCH))));
  });
}
