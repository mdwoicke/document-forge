// Opens what an answer points at: an item's trace, a screen, or a sentence in the source panel, going to the project first.
import { useCallback } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router-dom';
import type { AskRef } from '@shared/ask.ts';
import type { NodeKind, Sentence } from '@shared/types.ts';
import { stageOfKind } from '../lib/stages.ts';
import { useProject } from '../store/project.ts';
import { useTrace } from '../store/trace.ts';
import { toast, useUi } from '../store/ui.ts';
import { PHONE } from './dock.ts';
import { kindOfId } from './ids.ts';
import { closeAsk } from './store.ts';

const here = () => location.hash.replace(/^#/, '').split('?')[0];
const isRoute = (r?: string): r is string => !!r && /^\/(?!\/)/.test(r);
export const putAway = () => { if (window.innerWidth <= PHONE) closeAsk(); };
let trip = 0;

/** Goes to a project screen (`query`: what must also be in its address, such as a tab), then runs `then` once that project is open and the screen's own arrival effects (which clear the trace) are over. */
export function arrive(nav: NavigateFunction, key: string, screen: string, then: () => void, query?: string) {
  const mine = ++trip;
  const path = `/p/${encodeURIComponent(key)}/${screen}`;
  const at = () => here() === path || here().startsWith(`${path}/`);
  const now = new URLSearchParams(location.hash.split('?')[1] ?? '');
  if (query ? here() !== path || [...new URLSearchParams(query)].some(([k, v]) => now.get(k) !== v) : !at()) nav(query ? `${path}?${query}` : path);
  const until = Date.now() + 15_000;
  const look = () => {
    if (mine !== trip) return;
    const p = useProject.getState();
    if (at() && p.key === key && p.project) { window.setTimeout(() => { if (mine === trip && at()) then(); }, 60); return; }
    if (p.key === key && p.error) return; // the shell says why the project could not be opened
    if (Date.now() < until) window.setTimeout(look, 60);
  };
  window.setTimeout(look, 0);
}

export interface Quoted { sentenceId: string; text: string; section?: string; idx?: number }
export interface Opener { item(id: string, seed?: { kind?: NodeKind; title?: string }): void; route(route: string): void; ref(ref: string, title?: string): void; quote(q: Quoted): void }

/** `key`: the project the answer is about. `refs`: what the answer listed, for kinds and titles the id alone does not give. */
export function useOpener(key: string, refs: AskRef[]): Opener {
  const nav = useNavigate();
  const route = useCallback((r: string) => { if (!isRoute(r)) return; trip++; if (here() !== r) nav(r); putAway(); }, [nav]);
  const item = useCallback<Opener['item']>((id, seed) => {
    const ref = refs.find((r) => r.id === id);
    if (ref && (ref.kind === 'screen' || ref.kind === 'doc' || ref.kind === 'sentence')) { if (isRoute(ref.route)) route(ref.route); return; }
    const kind = seed?.kind ?? (ref?.kind as NodeKind | undefined) ?? kindOfId(id);
    if (!kind) { toast(`${id} could not be opened from here.`); return; }
    arrive(nav, key, stageOfKind(kind), () => void useTrace.getState().select(id, { kind, title: seed?.title ?? ref?.title }));
    putAway();
  }, [nav, key, refs, route]);
  const ref = useCallback<Opener['ref']>((r, title) => { if (isRoute(r)) route(r); else item(r, { title }); }, [route, item]);
  const quote = useCallback<Opener['quote']>((q) => {
    const show = () => {
      // the source panel finds the document (and version) from the sentence, whichever document it is in
      const docVersionId = q.sentenceId.replace(/:\d+$/, '');
      const s: Sentence = {
        id: q.sentenceId, docId: docVersionId.replace(/[_-]v\d+$/, ''), docVersionId, idx: q.idx ?? (Number(q.sentenceId.split(':').pop()) || 0),
        sectionPath: q.section ? [q.section] : [], kind: 'prose', text: q.text, hash: '',
      };
      useUi.getState().toggleSource(true);
      useTrace.setState({ focusId: s.id, seed: undefined, trace: { focus: s.id, upstream: [], downstream: [], sentences: [s] }, loading: false, error: undefined, lineage: new Set([s.id]), focusSentence: s.id, stripOpen: false });
    };
    // the panel is beside every screen of the project, so the page only changes when another project is open
    const [, , k, screen] = here().split('/');
    arrive(nav, key, k === encodeURIComponent(key) && screen ? screen : 'intake', show);
    putAway();
  }, [nav, key]);
  return { item, route, ref, quote };
}
