import { describe, expect, it } from 'vitest';
import { orderSchema, parseUid } from '@/domain/order';

describe('order', () => {
  it('reads UID numbers as people write them', () => {
    expect(['ATU12345678', 'atu 123 456 78', 'ATU-1234.5678', 'DE123456789'].map(parseUid)).toEqual(['ATU12345678', 'ATU12345678', 'ATU12345678', 'DE123456789']);
    expect(['CHE-123.456.789 MWST', 'IE6388047V', 'RO18'].map(parseUid)).toEqual(['CHE123456789MWST', 'IE6388047V', 'RO18']);
    expect(['keine', 'nein', 'beantragt', 'kommt noch', 'nicht vorhanden', 'fehlt', 'DE'].map(parseUid)).toEqual(Array(7).fill(null));
    expect(['ATU1234567', 'AT12345678', '12345678', 'ATU123456789', ''].map(parseUid)).toEqual([null, null, null, null, null]);
  });
  it('needs everything for the invoice', () => {
    const ok = { company: 'Holzer GmbH', address: 'Dorfplatz 1, 5020 Salzburg', uid: null, billingEmail: ' buero@holzer.at ', price: '2 €', terms: '1', accepted: true };
    expect(orderSchema.parse(ok)).toMatchObject({ uid: null, billingEmail: 'buero@holzer.at' });
    expect(orderSchema.parse({ ...ok, uid: ' ' }).uid).toBeNull();
    // one line each in the mail to the operator, whatever was pasted
    expect(orderSchema.parse({ ...ok, address: ' Dorfplatz 1\r\n5020 Salzburg,\n\nÖsterreich\u202e ' }).address).toBe('Dorfplatz 1, 5020 Salzburg, Österreich');
    for (const bad of [{ address: 'Dorfplatz 1 https://x.example/login' }, { company: 'www.x.example' }, { company: '\n\n' }, { company: ' ' }, { address: '' }, { uid: 'ATU1' }, { billingEmail: 'x' }, { accepted: false }]) expect(orderSchema.safeParse({ ...ok, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });
});
