'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { forget, recall } from '@/lib/tab-memory';

/** The timesheet somebody has checked before registering is still in this tab. */
export function KeptList() {
  const [there, setThere] = useState(false);
  useEffect(() => setThere(!!recall('list', 720)), []);
  if (!there) return null;
  return (
    <div className="card p-4 mb-4 flex flex-col sm:flex-row sm:items-center gap-3" data-testid="kept-list">
      <p className="text-sm flex-1">
        <span className="block font-semibold">Deine geprüfte Stundenliste ist noch da</span>
        Personen und Zeiten daraus kannst du gleich übernehmen.
      </p>
      <div className="flex gap-2">
        <Link href="/admin/import" className="btn-primary btn-sm">
          Übernehmen
        </Link>
        <button
          className="btn-ghost btn-sm"
          onClick={() => {
            forget('list');
            setThere(false);
          }}
        >
          Verwerfen
        </button>
      </div>
    </div>
  );
}
