/** A calendar file (RFC 5545) that calendars fetch again and again. */
export interface CalendarEvent {
  /** Stays the same while the event is the same one, so that a change moves it instead of adding another. */
  uid: string;
  startAt: string;
  endAt: string;
  title: string;
  place?: string;
  text?: string;
}

const utc = (iso: string) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');
const escape = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r\n|\r|\n/g, '\\n');

/** Lines have at most 75 bytes; a longer one goes on after a line break and a space, never within a character. */
function fold(line: string): string {
  const out: string[] = [];
  let part = '';
  let bytes = 0;
  for (const ch of line) {
    const size = new TextEncoder().encode(ch).length;
    if (bytes + size > 75) {
      out.push(part);
      part = ' ';
      bytes = 1;
    }
    part += ch;
    bytes += size;
  }
  return [...out, part].join('\r\n');
}

export function calendarFile(name: string, events: CalendarEvent[], now: string): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fairhours//Dienstplan//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${escape(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${utc(now)}`, `DTSTART:${utc(e.startAt)}`, `DTEND:${utc(e.endAt)}`, `SUMMARY:${escape(e.title)}`);
    if (e.place) lines.push(`LOCATION:${escape(e.place)}`);
    if (e.text) lines.push(`DESCRIPTION:${escape(e.text)}`);
    lines.push('END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR', ''].map(fold).join('\r\n');
}
