// Takes the person to a view that holds some of an answer's items and turns the spotlight on, or moves it there.
import { useCallback } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router-dom';
import type { AskAnswer } from '@shared/ask.ts';
import { arrive, putAway } from '../ask/open.ts';
import { useTrace } from '../store/trace.ts';
import { itemsOf, placesOf, type Place } from './logic.ts';
import { moveSpotlight, startSpotlight, useSpotlight } from './store.ts';

const go = (nav: NavigateFunction, key: string, p: Place, then: () => void) => arrive(nav, key, p.screen, () => { useTrace.getState().clear(); then(); }, p.query);

export function useShowMe(key: string): (a: AskAnswer) => void {
  const nav = useNavigate();
  return useCallback((a) => {
    const items = itemsOf(a);
    const [first] = placesOf(items);
    if (!first) return;
    go(nav, key, first, () => startSpotlight({ items, projectKey: key, answerId: a.id, question: a.question, reveal: first.tab }));
    putAway();
  }, [nav, key]);
}

/** Another view for the same items. */
export function useHop(): (p: Place) => void {
  const nav = useNavigate();
  return useCallback((p) => {
    const { projectKey, answerId } = useSpotlight.getState();
    if (projectKey) go(nav, projectKey, p, () => { if (useSpotlight.getState().answerId === answerId) moveSpotlight(p.tab); });
  }, [nav]);
}
