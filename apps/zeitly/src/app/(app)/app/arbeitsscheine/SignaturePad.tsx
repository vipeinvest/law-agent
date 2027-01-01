'use client';
import { useRef, useState, type PointerEvent } from 'react';
import { PAD, strokePath, type Stroke } from '@/domain/work-slip';

/** A field to sign in with the finger. Kept as lines, not as a picture, so it is sharp on paper and small on the way. */
export function SignaturePad({ label, strokes, onChange }: { label: string; strokes: Stroke[]; onChange: (s: Stroke[]) => void }) {
  const field = useRef<SVGSVGElement>(null);
  const [line, setLine] = useState<Stroke | null>(null);
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const box = field.current!.getBoundingClientRect();
    const inside = (n: number, most: number) => Math.round(Math.min(Math.max(n, 0), 1) * most);
    return [inside((e.clientX - box.left) / box.width, PAD.width), inside((e.clientY - box.top) / box.height, PAD.height)];
  };
  function down(e: PointerEvent<SVGSVGElement>) {
    if (line) return; // the ball of the hand
    e.currentTarget.setPointerCapture(e.pointerId);
    setLine(at(e));
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (!line || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    // a fast finger leaves points between two events
    const points = [...(e.nativeEvent.getCoalescedEvents?.() ?? []), e.nativeEvent].map(at);
    setLine((l) => l && points.reduce((s, [x, y]) => (Math.hypot(x - s[s.length - 2], y - s[s.length - 1]) < 3 ? s : [...s, x, y]), l));
  }
  function up() {
    if (line) onChange([...strokes, line]);
    setLine(null);
  }
  return (
    <svg ref={field} role="img" aria-label={label} viewBox={`0 0 ${PAD.width} ${PAD.height}`} className="w-full rounded-lg border-2 border-dashed border-line bg-white touch-none select-none cursor-crosshair" data-testid="signature" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <line x1="40" x2={PAD.width - 40} y1="160" y2="160" stroke="#c9ced6" strokeWidth="1.5" />
      <path d={strokePath(line ? [...strokes, line] : strokes)} fill="none" stroke="#101c4a" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
