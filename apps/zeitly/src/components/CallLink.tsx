import { Phone } from 'lucide-react';
import { phoneHref } from '@/domain/phone';

/** Starts the call on a phone; the number itself stays readable next to a computer. */
export function CallLink({ phone, name }: { phone: string; name: string }) {
  return (
    <a href={phoneHref(phone)} className="inline-flex items-center gap-1 whitespace-nowrap underline" aria-label={`${name} anrufen: ${phone}`}>
      <Phone className="h-3.5 w-3.5" aria-hidden />
      {phone}
    </a>
  );
}
