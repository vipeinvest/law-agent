import 'server-only';
import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ApiError } from './api';
import type { PdfDone, PdfJob } from './pdf-worker';

/** The container has 512 MB; a file must not take the whole app with it. */
export const PDF_LIMITS = { seconds: 60, bytes: 280 * 1024 * 1024, waiting: 4 };
const TOO_MUCH = 'Diese Dateien brauchen zu viel Speicher oder Zeit. Bitte weniger auf einmal hochladen oder die Datei über „Drucken“ neu als PDF speichern.';

let waiting = 0;
let last: Promise<unknown> = Promise.resolve();

/** Reads PDFs and takes them apart, one job after the other, in a process that is ended when it needs too much. */
export async function pdfJob(job: PdfJob, limits = PDF_LIMITS): Promise<PdfDone> {
  if (waiting >= limits.waiting) throw new ApiError(503, 'Gerade werden andere Dateien verarbeitet. Bitte in einer Minute nochmals versuchen.');
  waiting++;
  const turn = last.then(() => run(job, limits));
  last = turn.catch(() => null);
  return turn.finally(() => waiting--);
}

/** Memory in use by a process; 0 where the system does not say (only Linux does, and that is where the app runs). */
function memoryOf(pid: number | undefined): number {
  try {
    return Number(readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0) * 1024;
  } catch {
    return 0;
  }
}

/** A process and not a thread: the memory of a thread that was stopped stays with the app. It gets none of the app's settings and secrets. */
function run(job: PdfJob, limits: typeof PDF_LIMITS): Promise<PdfDone> {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(process.cwd(), 'src/lib/pdf-worker.ts'), [], {
      env: { PDF_JOB: '1', NODE_ENV: process.env.NODE_ENV },
      execArgv: ['--experimental-strip-types', '--no-warnings', '--max-old-space-size=224'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const began = Date.now();
    let over = false;
    const end = (f: () => void) => {
      if (over) return; // the process ends after its answer, too
      over = true;
      clearInterval(watch);
      child.kill('SIGKILL');
      f();
    };
    const stop = (why: string) => {
      if (!over) console.warn('[documents] stopped reading:', why);
      end(() => reject(new ApiError(422, TOO_MUCH)));
    };
    const watch = setInterval(() => {
      if (Date.now() - began >= limits.seconds * 1000) stop('too long');
      else if (memoryOf(child.pid) > limits.bytes) stop('too much memory');
    }, 25);
    child.on('message', (m: { done?: PdfDone; error?: { status: number; message: string } }) => {
      if (m.done) return end(() => resolve(m.done!));
      const { status, message } = m.error!;
      if (status === 500) console.warn('[documents] reading failed', message);
      end(() => reject(status === 500 ? new ApiError(422, 'Diese Dateien lassen sich nicht verarbeiten. Bitte über „Drucken“ neu als PDF speichern.') : new ApiError(status, message)));
    });
    child.on('error', (e) => stop(e.message));
    child.on('exit', (code, signal) => stop(`ended with ${signal ?? code}`));
    child.send(job, (e) => e && stop(e.message));
  });
}
