// A copyable block of commands or text, shared by Automation (Run it) and Test progress (ingestion).
import '../../styles/screens-automation.css';
import { useState } from 'react';
import { Button } from '../../components/primitives.tsx';
import { toast } from '../../store/ui.ts';

export function CommandBlock({ label, text, lang = 'PowerShell' }: { label: string; text: string; lang?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true); window.setTimeout(() => setDone(false), 1600);
    } catch {
      toast('The browser did not allow copying. Select the text and copy it by hand.', 'amber');
    }
  };
  return (
    <figure className="cmd">
      <figcaption>
        <span className="eyebrow">{lang}</span>
        <span className="cmd-label">{label}</span>
        <Button size="sm" variant="ghost" icon={done ? 'check' : 'copy'} onClick={() => void copy()} aria-label={`Copy: ${label}`}>{done ? 'Copied' : 'Copy'}</Button>
      </figcaption>
      <pre tabIndex={0}><code>{text}</code></pre>
    </figure>
  );
}

/** Add a group to the shortcut help overlay once (the overlay reads SHORTCUTS when it opens). */
export function addShortcutGroup(list: { group: string; items: { keys: string[]; does: string }[] }[], group: string, items: { keys: string[]; does: string }[]) {
  if (!list.some((g) => g.group === group)) list.push({ group, items });
}
