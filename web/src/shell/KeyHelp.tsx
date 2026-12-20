import { Fragment } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { Kbd } from '../components/primitives.tsx';
import { useUi } from '../store/ui.ts';
import { SHORTCUTS } from './keyboard.ts';

export function KeyHelp() {
  const open = useUi((s) => s.helpOpen);
  const close = () => useUi.getState().set({ helpOpen: false });
  return (
    <Dialog open={open} onClose={close} title="Keyboard shortcuts" wide description="Everything you can do with the mouse can be done from the keyboard. Single-key shortcuts do nothing while you are typing in a field.">
      <div className="keys">
        {SHORTCUTS.map((g) => (
          <section key={g.group}>
            <h3>{g.group}</h3>
            <dl>
              {g.items.map((it) => (
                <Fragment key={it.does}>
                  <dt>{it.keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</dt>
                  <dd>{it.does}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
