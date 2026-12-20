// What could be sent right now: per kind of pack, every audience that currently has something to ask. Audiences
// with nothing to ask are left out; a kind with no audience is still listed (with an empty list) so the screen can
// say why there is nothing to send.
import type { PackKind, PackOffer, SharePack } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import { candidates, PACK_KINDS } from './build.ts';
import { sectionCounts } from './combined.ts';

export const OFFER_TEXT: Record<PackKind, { title: string; description: string }> = {
  combined: { title: 'Everything for one person', description: 'One document per role with all its open questions, assumptions to confirm and decisions, under one reply-by date. Usually the best pack to send.' },
  questions: { title: 'Open questions', description: 'Questions still waiting for an answer, one pack per role they are addressed to.' },
  assumptions: { title: 'Working assumptions to confirm', description: 'Assumptions recorded on a question while it waits for an answer, for the role to confirm or correct. Suggestions drafted by the model are never included.' },
  decisions: { title: 'Decisions on conflicting or duplicate requirements', description: 'Pairs of requirements that disagree or say the same thing twice, for the owner to choose between.' },
  wording: { title: 'Requirement wording', description: 'Requirements scored low in the quality review that have a proposed rewrite, for the author to accept or correct.' },
  partner: { title: 'Interfaces with another party or team', description: 'For one system owner, organisation or team at the other end of an interface: the interfaces with them, what we assume about each, and the questions for them.' },
};

/** Which pack not yet closed already carries each item reference (the newest one). */
export function itemsOut(packs: SharePack[], exceptId?: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of [...packs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (p.status === 'closed' || p.id === exceptId) continue;
    for (const it of p.items) out.set(it.ref.toUpperCase(), p.id);
  }
  return out;
}

export function packOffers(g: Graph, packs: SharePack[] = []): PackOffer[] {
  const out = itemsOut(packs);
  return PACK_KINDS.map((kind) => ({
    kind, ...OFFER_TEXT[kind],
    audiences: candidates(g, kind).map((c) => {
      const already = c.items.filter((i) => out.has(i.ref.toUpperCase())).map((i) => ({ ref: i.ref, packId: out.get(i.ref.toUpperCase())! }));
      return {
        key: c.key, label: c.label, kind: c.kind, items: c.items.length, blocking: c.blocking.length,
        ...(already.length ? { alreadyOut: already } : {}), ...(kind === 'combined' ? { sections: sectionCounts(c.items) } : {}),
      };
    }),
  }));
}
