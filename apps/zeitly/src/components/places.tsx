'use client';
import { createContext, useContext, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { placeText, type Places } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';

const Context = createContext<Places | null>(null);
export function usePlaces(): Places {
  const places = useContext(Context);
  if (!places) throw new Error('PlacesProvider fehlt');
  return places;
}

/** Stands in the page and not in the layout, which keeps its state while people move around in the app. */
export function PlacesProvider({ places, children }: { places: Places; children: ReactNode }) {
  return <Context.Provider value={places}>{children}</Context.Provider>;
}

/** The places to choose from; one that is no longer offered stays as long as it is set. */
export function PlaceSelect({ id, value, onChange }: { id?: string; value: EntryLocation; onChange: (l: EntryLocation) => void }) {
  const { list } = usePlaces();
  const t = useT();
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value as EntryLocation)}>
      {[...list, ...(list.includes(value) ? [] : [value])].map((l) => (
        <option key={l} value={l}>
          {placeText(l, t)}
        </option>
      ))}
    </select>
  );
}
