// The dial: a half-circle gauge whose needle eases to the odds of the draft. A small mark stays where the odds started,
// and a second one shows the goal, so the distance covered and the distance left are both on the dial.
import { chanceWords, percentWords } from '@shared/tradedesk.ts';

const R = 118; const CX = 150; const CY = 140;
const at = (odds: number, r: number) => { const a = Math.PI * (1 - odds); return { x: CX + r * Math.cos(a), y: CY - r * Math.sin(a) }; };
const ARC = `M ${CX - R} ${CY} A ${R} ${R} 0 0 1 ${CX + R} ${CY}`;

export function Dial({ odds, start, goal, moving }: { odds: number; start: number; goal: number; moving: boolean }) {
  const mark = (v: number, from: number, to: number, cls: string) => { const a = at(v, from); const b = at(v, to); return <line className={cls} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />; };
  const goalText = at(goal, R + 24); const startText = at(start, R - 38);
  const apart = Math.abs(odds - start) > 0.035;
  return (
    <svg className={`td-dial ${moving ? 'moving' : ''}`} viewBox="0 0 300 164" role="meter" aria-label="Odds of hitting the date" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(odds * 20) * 5} aria-valuetext={`${percentWords(odds)}. ${chanceWords(odds)}. Started at ${percentWords(start)}.`} data-testid="td-dial" data-odds={odds} data-start={start}>
      <path className="track" d={ARC} />
      <path className="value" d={ARC} pathLength={1} style={{ strokeDasharray: `${odds} 1` }} />
      {Array.from({ length: 21 }, (_, i) => <g key={i}>{mark(i / 20, R - 13, R - (i % 5 ? 17 : 22), i % 5 ? 'tick' : 'tick big')}</g>)}
      {mark(goal, R - 10, R + 13, 'goal')}
      <text className="goal-t" x={goalText.x} y={goalText.y + 4} textAnchor={goal > 0.55 ? 'start' : goal < 0.45 ? 'end' : 'middle'} dx={goal > 0.55 ? -8 : 0}>Goal</text>
      {mark(start, R - 10, R + 10, 'start')}
      {apart && <text className="start-t" x={startText.x} y={startText.y + 4} textAnchor="middle">Start</text>}
      <text className="end-t" x={CX - R} y={CY + 20} textAnchor="middle">0%</text>
      <text className="end-t" x={CX + R} y={CY + 20} textAnchor="middle">100%</text>
      <g className="needle" style={{ transform: `rotate(${odds * 180 - 90}deg)`, transformOrigin: `${CX}px ${CY}px` }}>
        <path d={`M ${CX - 4.5} ${CY} L ${CX} ${CY - R + 24} L ${CX + 4.5} ${CY} Z`} />
      </g>
      <circle className="hub" cx={CX} cy={CY} r={9} />
    </svg>
  );
}
