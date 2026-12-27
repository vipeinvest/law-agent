'use client';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { AbsenceForm } from '@/app/(app)/app/abwesenheiten/AbsenceForm';
import { whileOpen } from '@/components/after-trial';
import { Card, Field } from '@/components/ui';

/** Sick leave by phone, a day off agreed in passing: entered where one sees who is away. */
export const EnterAbsence = whileOpen(EnterAbsenceNow);
function EnterAbsenceNow({ people, today }: { people: Array<{ id: string; name: string }>; today: string }) {
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState('');
  if (!people.length) return null;
  // whoever left the list in the meantime is not entered for any more
  const person = people.find((p) => p.id === userId);
  if (!open)
    return (
      <button className="btn-primary mb-4" onClick={() => setOpen(true)}>
        <Plus className="w-4 h-4" /> Abwesenheit eintragen
      </button>
    );
  return (
    <Card
      className="mb-4"
      title="Abwesenheit eintragen"
      action={
        <button className="btn-ghost btn-sm" onClick={() => setOpen(false)}>
          Schließen
        </button>
      }
    >
      <div className="mb-3 sm:max-w-sm">
        <Field label="Für wen?" htmlFor="absence-person">
          <select id="absence-person" className="input" value={person?.id ?? ''} onChange={(e) => setUserId(e.target.value)} autoFocus>
            <option value="">bitte auswählen</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {person && <AbsenceForm key={person.id} today={today} userId={person.id} />}
    </Card>
  );
}
