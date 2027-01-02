import { expect, it } from 'vitest';
import { whatsappLink, whatsappNumber } from '@/domain/whatsapp';

it('knows how people write their number', () => {
  for (const s of ['0664 123 45 67', '+43 664 1234567', '0043/664/1234567', '+43 (0)664 123-4567', '(0664) 1234567']) expect(whatsappNumber(s), s).toBe('436641234567');
  expect(whatsappNumber('+49 151 23456789')).toBe('4915123456789');
  for (const s of ['', null, undefined, '12345', 'Durchwahl 12', '0664', '+43', '664 1234567']) expect(whatsappNumber(s), String(s)).toBeNull();
});

it('without a number WhatsApp asks for the chat', () => {
  expect(whatsappLink(null, 'Hallo Ä & B\nhttps://x.at/einladung#t')).toBe('https://wa.me/?text=Hallo%20%C3%84%20%26%20B%0Ahttps%3A%2F%2Fx.at%2Feinladung%23t');
});
