/** The number as wa.me wants it: digits with the country code. Numbers without one are Austrian. Null when it is none. */
export function whatsappNumber(phone: string | null | undefined): string | null {
  const s = (phone ?? '').replace(/\(0\)/g, '').replace(/[\s()/.\-]/g, '');
  const m = /^(?:\+|00)([1-9]\d{7,14})$/.exec(s) ?? /^0([1-9]\d{6,12})$/.exec(s);
  if (!m) return null;
  return s.startsWith('+') || s.startsWith('00') ? m[1] : `43${m[1]}`;
}

/** Opens the chat with the message written; without a number WhatsApp asks whom to send it to. */
export const whatsappLink = (phone: string | null | undefined, text: string) => `https://wa.me/${whatsappNumber(phone) ?? ''}?text=${encodeURIComponent(text)}`;
