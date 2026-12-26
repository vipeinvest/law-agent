import { expect, it } from 'vitest';
import { phoneHref, readPhone } from '@/domain/phone';

it('keeps a number as people write it, and nothing that cannot be dialled', () => {
  expect(['  +43 664  123 45 67 ', '0664/1234567', '(01) 234 56-78', '0043 664 1234567'].map(readPhone)).toEqual(['+43 664 123 45 67', '0664/1234567', '(01) 234 56-78', '0043 664 1234567']);
  expect(['', '1234', 'nur per Mail', '0664 1234567 oder 01 2345678', '+43 664 +1234567', '12345678901234567', 'javascript:1234567'].map(readPhone)).toEqual(Array(7).fill(null));
});

it('knows an extension in words and two numbers in one field', () => {
  expect(['01 234 56 DW 23', '01/23456 Kl. 7', '(+43) 664 1234567', '\u202a+43 664 1234567\u202c', '+43 5412 / 123456'].map(readPhone)).toEqual(['01 234 56-23', '01/23456-7', '(+43) 664 1234567', '+43 664 1234567', '+43 5412 / 123456']);
  expect(['5123456 / 5123457', '0664 1234567 / 01 2345678', '+43 664 1234567 / 2345678'].map(readPhone)).toEqual([null, null, null]);
});

it('dials it, also with the zero in brackets', () => {
  expect(['+43 (0) 664 123-45', '0043(0)664 12345', '(01) 234 56-78', '0664/1234567', '+43/(0)664/1234567', '(+43) 664 1234567'].map(phoneHref)).toEqual(['tel:+4366412345', 'tel:004366412345', 'tel:012345678', 'tel:06641234567', 'tel:+436641234567', 'tel:+436641234567']);
});
