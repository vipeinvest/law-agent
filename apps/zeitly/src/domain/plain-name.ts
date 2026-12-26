/** Names end up in mails to others, so they may not carry links or line breaks. */
export const cleanName = (s: string) => s.normalize('NFC').replace(/[\s\p{C}]+/gu, ' ').trim();
export const isPlainName = (s: string) => !/:\/\/|www\.|[<>]|\w\.[a-z]{2,}\//i.test(s);
