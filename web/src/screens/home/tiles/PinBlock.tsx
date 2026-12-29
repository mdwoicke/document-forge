// The "Pin to Home" button beside each block of an Ask Forge answer (ask/Blocks.tsx). Pressed means the block is on
// this person's Home page already. A row of several numbers offers the whole row or one number.
import { useEffect, useRef, useState } from 'react';
import type { AskAnswer, AskBlock } from '@shared/ask.ts';
import { isPinnable, pinKey, type PinnableBlock } from '@shared/hometiles.ts';
import { useOpener } from '../../../ask/open.ts';
import { Icon } from '../../../components/Icon.tsx';
import { Menu } from './Menu.tsx';
import { loadPins, pinBlock, removeTile, useTiles } from './tiles-store.ts';
import '../../../styles/hometiles.css';

interface Props { answer: AskAnswer; block: AskBlock; index: number; projectKey: string }
const WHAT: Record<PinnableBlock['type'], string> = { stats: 'these numbers', bars: 'chart', ring: 'chart', stacked: 'chart', line: 'chart', stages: 'the stages', table: 'this table', items: 'this list' };

export function PinBlock(p: Props) { return isPinnable(p.block) ? <Pin {...p} block={p.block} /> : null; }

function Pin({ answer, block, index, projectKey }: Props & { block: PinnableBlock }) {
  const pins = useTiles((s) => s.boards[projectKey]?.pins);
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const open = useOpener(projectKey, answer.refs);
  useEffect(() => { loadPins(projectKey); }, [projectKey]);
  const pinned = (part?: number) => { const k = pinKey(answer, index, part); return pins?.find((x) => x.keys.includes(k)); };
  const toHome = () => {
    open.route(`/p/${encodeURIComponent(projectKey)}/home`);
    window.setTimeout(() => document.getElementById('home-tiles')?.scrollIntoView({ block: 'start' }), 80); // when Home is already open and scrolled down
  };
  const press = async (part?: number) => {
    const on = pinned(part);
    // taking it off shows at once, so the next press must count too; it is saved after this one
    if (on) { void removeTile(projectKey, on.id); return; }
    if (going.current) return;
    going.current = true; setBusy(true);
    try { await pinBlock(projectKey, answer, index, part, toHome); } finally { going.current = false; setBusy(false); }
  };
  const title = 'title' in block ? block.title : undefined;
  const name = title ?? WHAT[block.type];
  // a block with no title has nothing beside which the button could sit, so there it sits just above the block
  const cls = `ht-pin ${title || block.type === 'stages' ? '' : 'above'}`;
  if (block.type === 'stats' && block.items.length > 1) {
    const any = !!pinned() || block.items.some((_, i) => !!pinned(i));
    return (
      <Menu className={cls} icon="pin" label="Pin numbers to Home" pressed={any} busy={busy} items={[
        { id: 'all', label: `All ${block.items.length} numbers`, checked: !!pinned(), run: () => void press() },
        ...block.items.map((s, i) => ({ id: String(i), label: `Only "${s.label}"`, checked: !!pinned(i), run: () => void press(i) })),
      ]} />
    );
  }
  const on = !!pinned();
  return (
    <button type="button" className={cls} aria-pressed={on} aria-busy={busy || undefined} aria-label={`Pin to Home: ${name}`} title={on ? 'On your Home page. Press to remove it.' : 'Pin to Home'} onClick={() => void press()}>
      <Icon name="pin" size={15} />
    </button>
  );
}
