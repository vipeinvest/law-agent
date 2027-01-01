import { describe, expect, it } from 'vitest';
import { currentPlace, DEFAULT_PLACES, formerNames, placeKind, placeLabel, placeSchema, placesOf, saysPlace, siteLocation, whereOf, siteName, suggestedPlace, usualPlace, type Places } from '@/domain/places';

const [werkstatt, halle, kueche] = ['Werkstatt', 'Halle', 'Küche'].map(siteLocation);
const places = (over: Partial<Places> = {}): Places => ({ list: [werkstatt, 'office', 'remote'], standard: werkstatt, former: [], ...over });

describe('places of work', () => {
  it('have a name to show and one of three kinds', () => {
    expect([werkstatt, 'office', 'remote', 'field'].map(placeLabel)).toEqual(['Werkstatt', 'Büro', 'Telearbeit', 'Außendienst']);
    expect((['office', 'remote', 'field', werkstatt] as const).map(placeKind)).toEqual(['office', 'remote', 'field', 'office']);
    expect([siteName(werkstatt), siteName('office')]).toEqual(['Werkstatt', null]);
  });
  it('are read from the settings, with the usual three when there are none or the entry is damaged', () => {
    expect(placesOf({})).toEqual(DEFAULT_PLACES);
    expect(placesOf(null)).toEqual(DEFAULT_PLACES);
    expect(placesOf({ places: { list: [], standard: 'office' } })).toEqual(DEFAULT_PLACES);
    expect(placesOf({ places: { list: ['kitchen'], standard: 'kitchen' } })).toEqual(DEFAULT_PLACES);
    expect(placesOf({ places: { list: [werkstatt], standard: 'office' } })).toEqual({ list: [werkstatt], standard: werkstatt, former: [] });
  });
  it('accept no other text than the three and named ones of up to 40 letters', () => {
    const ok = (x: unknown) => placeSchema.safeParse(x).success;
    expect([ok('office'), ok(werkstatt), ok(`site:${'x'.repeat(40)}`)]).toEqual([true, true, true]);
    expect([ok('site:'), ok(`site:${'x'.repeat(41)}`), ok('home'), ok(3), ok(null)]).toEqual([false, false, false, false, false]);
  });
  it('keep working under an earlier name', () => {
    const p = places({ former: [[halle, werkstatt]] });
    expect([currentPlace(p, halle), currentPlace(p, werkstatt), currentPlace(p, kueche), currentPlace(p, 'field')]).toEqual([werkstatt, werkstatt, null, 'field']);
  });
  it('suggest the first one that is still offered', () => {
    const p = places({ former: [[halle, 'office']] });
    expect(usualPlace(p, undefined, 'remote', werkstatt)).toBe('remote');
    expect(usualPlace(p, halle)).toBe('office');
    expect(usualPlace(p, 'field', kueche, null)).toBe(werkstatt);
  });
  it('suggest the last own place, but neither telework nor anything in a company without own places', () => {
    const p = places({ list: [werkstatt, halle, 'office', 'remote'], standard: 'office' });
    expect(suggestedPlace(p, null, ['remote', halle, werkstatt])).toBe(halle);
    expect(suggestedPlace(p, 'remote', [halle])).toBe('remote');
    expect(suggestedPlace(DEFAULT_PLACES, null, ['remote', 'field'])).toBe('office');
    expect(suggestedPlace(places({ standard: 'remote' }), null, [werkstatt])).toBe('remote');
  });
  it('remember names over several changes and forget them with the place', () => {
    const first = formerNames(places(), [{ from: werkstatt, to: halle }], [halle, 'office']);
    expect(first).toEqual([[werkstatt, halle]]);
    const before = places({ list: [halle, 'office'], former: first });
    expect(formerNames(before, [{ from: halle, to: kueche }], [kueche, 'office'])).toEqual([[werkstatt, kueche], [halle, kueche]]);
    expect(formerNames(before, [], ['office'])).toEqual([]);
    // the old name was given to a place again
    expect(formerNames(before, [], [halle, werkstatt])).toEqual([]);
    // two places swap their names
    expect(formerNames(places({ list: [werkstatt, halle] }), [{ from: werkstatt, to: halle }, { from: halle, to: werkstatt }], [halle, werkstatt])).toEqual([]);
  });
});

it('a plan names the place beside a project only where it says something', () => {
  const at = (l: string, project: boolean) => saysPlace(l, project, 'office');
  expect([at('field', true), at('office', true), at(werkstatt, true), at('remote', true)]).toEqual([false, false, true, true]); // at the customer's: the project says where
  expect([at('field', false), at('office', false)]).toEqual([true, false]);
  expect(saysPlace('office', true, 'field')).toBe(true);
});

it('a shift is at the customer named by its project, with the place where that says more', () => {
  expect([whereOf('field', 'Schule'), whereOf('office', 'Schule'), whereOf(werkstatt, null), whereOf('field', undefined)]).toEqual(['Schule', 'Schule · Büro', 'Werkstatt', 'Außendienst']);
});
