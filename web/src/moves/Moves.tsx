// Connected screen moves: when a click on an item takes the person to another screen that shows the same item, a chip
// carries it from where it was to where it is now. Mounted once in the shell's overlays; no screen knows about it.
// It draws nothing through React. The listeners only read: they never stop, delay or change what a click does.
import { useEffect, useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { cancelMove, endMove, onClick, onKeyDown, onRoute } from './chip.ts';
import '../styles/moves.css';

export function Moves() {
  const { pathname, search, key } = useLocation();
  const how = useNavigationType();
  useEffect(() => {
    // the capture phase, because a palette row or a drawer that is chosen is gone before the event has travelled up
    const quiet = { capture: true, passive: true };
    const hidden = () => { if (document.hidden) endMove(); };
    document.addEventListener('click', onClick, quiet);
    document.addEventListener('keydown', onKeyDown, quiet);
    for (const ev of ['pointerdown', 'wheel', 'touchstart'] as const) document.addEventListener(ev, cancelMove, quiet);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('click', onClick, quiet);
      document.removeEventListener('keydown', onKeyDown, quiet);
      for (const ev of ['pointerdown', 'wheel', 'touchstart'] as const) document.removeEventListener(ev, cancelMove, quiet);
      document.removeEventListener('visibilitychange', hidden);
      endMove();
    };
  }, []);
  // a layout effect, so the chip is there in the first picture of the new screen
  useLayoutEffect(() => onRoute(pathname, search, how), [pathname, search, how, key]);
  return null;
}
