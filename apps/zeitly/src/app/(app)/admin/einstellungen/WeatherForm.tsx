'use client';
import Link from 'next/link';
import { Switch } from './RemindForm';

/** Building companies only: everybody else would not know what it is for. */
export function WeatherForm({ on }: { on: boolean }) {
  return (
    <div className="space-y-3">
      <Switch name="badWeather" on={on} title="Ausgefallene Stunden eigens erfassen">
        Wer die Partie leitet, trägt Stunden, die wegen Regen, Schnee, Frost, Sturm oder Hitze ausfallen, einmal für alle ein. Am Zeitkonto fehlen sie niemandem. Die Lohnverrechnung bekommt sie als eigene Lohnart mit 60 %, und für den Antrag bei der BUAK gibt es eine Liste mit Baustelle und Grund.
      </Switch>
      {on && (
        <p className="text-sm">
          <Link className="text-brand font-medium hover:underline" href="/admin/schlechtwetter">Zum Schlechtwetter</Link>
        </p>
      )}
    </div>
  );
}
