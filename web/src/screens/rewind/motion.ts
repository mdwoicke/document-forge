// Motion for the rewind screen: whether the reader wants any, and numbers that count to their new value.
import { useEffect, useRef, useState } from 'react';

const ask = () => window.matchMedia('(prefers-reduced-motion: reduce)');
export function useStill(): boolean {
  const [still, set] = useState(() => ask().matches);
  useEffect(() => { const q = ask(); const on = () => set(q.matches); q.addEventListener('change', on); return () => q.removeEventListener('change', on); }, []);
  return still;
}

/** Counts from the number on show to the new one. With `ms` 0 it is simply the new one. */
export function useCount(value: number, ms: number): number {
  const [shown, set] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (!ms || start === value) { from.current = value; set(value); return; }
    let raf = 0; const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, Math.max(0, (t - t0) / ms)); const n = Math.round(start + (value - start) * (1 - (1 - p) ** 3));
      from.current = n; set(n);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return ms ? shown : value;
}
