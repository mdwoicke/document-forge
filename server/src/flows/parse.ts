// The plain-words reader for "Talk to the diagram": turns the common phrasings into flow edits when no model reads
// the request (the offline mock, or a model that did not answer). Steps and lanes are matched by their names, case
// ignored, with light fuzzy matching (shared words, using the impact pins' word stems). Anything it cannot read, or a
// name that matches no step or more than one, goes to notUnderstood. Deterministic, no model.
import type { FlowData, FlowStep } from '../../../shared/types.ts';
import type { FlowEdit } from '../../../shared/flowedit.ts';
import { norm, words } from './words.ts';

export interface Parsed { edits: FlowEdit[]; notUnderstood: string[] }

const VERBS = 'rename|relabel|call|change|add|insert|put|move|send|route|point|connect|link|remove|drop|delete|skip|cut|take out|get rid of';
const CLAUSE_START = new RegExp(`^(?:${VERBS})\\b`, 'i');

/** Split the request into clauses: at ; . and new lines, then at "and" / "then" / a comma when a new instruction follows. */
export function clauses(text: string): string[] {
  const parts = String(text ?? '').split(/[;\n]+|\.(?=\s|$)/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  const startsNew = (after: string) => CLAUSE_START.test(after) || /^.+?\s+(?:should\s+go|goes|go|leads|should\s+lead)\s+(?:on\s+)?to\s+/i.test(after);
  for (const part of parts) {
    let rest = part;
    for (;;) {
      const re = /,?\s+and\s+(?:then\s+)?|,\s*(?:and\s+)?then\s+|,\s+/gi;
      let cut: { at: number; len: number } | undefined;
      for (let m = re.exec(rest); m; m = re.exec(rest)) {
        const before = rest.slice(0, m.index);
        // "between A and B": this "and" joins the two steps
        if (/\bbetween\b/i.test(before) && !/\bbetween\b.*\band\b/i.test(before) && /\band\b/i.test(m[0])) continue;
        if (startsNew(rest.slice(m.index + m[0].length))) { cut = { at: m.index, len: m[0].length }; break; }
      }
      if (!cut) { out.push(rest.trim()); break; }
      out.push(rest.slice(0, cut.at).trim());
      rest = rest.slice(cut.at + cut.len).trim();
    }
  }
  return out.map((c) => c.replace(/^(?:please|then|also)\s+/i, '').replace(/[,\s]+$/, '').trim()).filter(Boolean);
}

/** Tidy a name someone typed: quotes, "the", "step" and a trailing comma removed. */
function clean(s: string): string {
  return s.trim().replace(/^["'‘“]+|["'’”]+$/g, '').replace(/^(?:the|a|an)\s+/i, '').replace(/^step\s+(?=\D)/i, '').replace(/\s+step$/i, '').replace(/[,.\s]+$/, '').trim();
}
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

type Hit<T> = { ok: T } | { err: string };

function best<T>(name: string, items: T[], labelOf: (t: T) => string, what: string, exactKey?: (t: T) => string): Hit<T> {
  const n = norm(clean(name));
  if (!n) return { err: `No ${what} was named.` };
  if (exactKey) { const byKey = items.find((t) => exactKey(t).toLowerCase() === clean(name).toLowerCase()); if (byKey) return { ok: byKey }; }
  const exact = items.filter((t) => norm(labelOf(t)) === n);
  if (exact.length === 1) return { ok: exact[0] };
  // the start of one name only: "Poll inbound folder" for "Poll inbound folder (05:00-23:00 ET)"
  const prefix = items.filter((t) => `${norm(labelOf(t))} `.startsWith(`${n} `));
  if (prefix.length === 1) return { ok: prefix[0] };
  const want = words(n);
  if (!want.size) return { err: `No ${what} called '${clean(name)}' was found.` };
  const scored = items.map((t) => {
    const have = words(labelOf(t));
    const shared = [...want.keys()].filter((w) => have.has(w)).length;
    const union = new Set([...want.keys(), ...have.keys()]).size || 1;
    return { t, shared, cover: shared / want.size, jac: shared / union };
  }).filter((x) => x.shared > 0 && (x.cover >= 0.75 || x.jac > 0.5)).sort((a, b) => b.cover - a.cover || b.jac - a.jac);
  if (!scored.length) return { err: `No ${what} called '${clean(name)}' was found.` };
  // two names sharing as many of the words typed are not told apart by their other words: ask instead of guessing
  if (scored.length > 1 && scored[1].shared === scored[0].shared && scored[1].cover === scored[0].cover) {
    return { err: `'${clean(name)}' could mean ${scored.slice(0, 3).map((x) => `'${labelOf(x.t)}'`).join(' or ')}; name the step more fully.` };
  }
  return { ok: scored[0].t };
}

// the lane name holds no comma or slash, so "after Place file in /in/box, in the SXG lane" finds "SXG"
const LANE_TAIL = /,?\s+(?:in|on|into|to|under|within)\s+(?:the\s+)?(?:lane\s+["'‘“]?([^,/]+?)["'’”]?|["'‘“]?([^,/]+?)["'’”]?\s+lane)\s*$/i;

/** Read a request against a flow. */
export function parseRequest(flow: FlowData, text: string): Parsed {
  const out: Parsed = { edits: [], notUnderstood: [] };
  const steps = flow.steps;
  const lanes = [...new Map(steps.map((s) => [s.lane, s.laneType] as const)).entries()].map(([lane, laneType]) => ({ lane, laneType }));
  const step = (name: string) => best<FlowStep>(name, steps, (s) => s.label, 'step', (s) => s.id);
  const lane = (name: string) => best(name, lanes, (l) => l.lane, 'lane');

  for (const clause of clauses(text)) {
    const miss = (why?: string) => out.notUnderstood.push(why ? `"${clause}": ${why}` : `"${clause}"`);
    let m: RegExpExecArray | null;

    // rename X to Y / call X Y / change X to Y
    // a quoted old name may itself contain "to": 'Rename "Send to portal" to "Send to the new portal"'
    if ((m = /^(?:rename|relabel|change the (?:name|label|wording) of|change)\s+["'‘“](.+?)["'’”]\s+(?:to|as|into)\s+(.+)$/i.exec(clause))
      || (m = /^(?:rename|relabel|change the (?:name|label|wording) of|change)\s+(.+?)\s+(?:to|as|into)\s+(.+)$/i.exec(clause))
      || (m = /^(?:call)\s+(.+?)\s+["'‘“](.+)["'’”]$/i.exec(clause))) {
      const s = step(m[1]);
      if ('err' in s) { miss(s.err); continue; }
      const label = cap(m[2].trim().replace(/^["'‘“]+|["'’”]+$/g, '').replace(/[.\s]+$/, ''));
      if (!label) { miss('no new name was given.'); continue; }
      out.edits.push({ op: 'rename', step: s.ok.id, label });
      continue;
    }

    // add X after Y [in lane Z] / add X between Y and Z / add X before Z
    if ((m = /^(?:add|insert|put in|put)\s+(.+)$/i.exec(clause))) {
      let body = m[1];
      let laneName: string | undefined;
      const lm = LANE_TAIL.exec(body);
      if (lm) { laneName = (lm[1] ?? lm[2]).trim(); body = body.slice(0, lm.index); }
      const pos = /^(.+?)\s+(after|before|between|following)\s+(.+)$/i.exec(body);
      if (!pos) {
        // "put X in the Gateway lane" names a step that is already there: a move
        const existing = laneName && /^(?:put)\b/i.test(clause) ? step(body) : undefined;
        if (existing && 'ok' in existing) {
          const l = lane(laneName!);
          out.edits.push({ op: 'move-lane', step: existing.ok.id, ...('ok' in l ? { lane: l.ok.lane, laneType: l.ok.laneType } : { lane: cap(clean(laneName!)) }) });
          continue;
        }
        miss('say where the new step goes, for example "after Receive file".');
        continue;
      }
      let label = pos[1];
      // a lane phrase written before the position: "add X in the Gateway lane after Y"
      const lm2 = LANE_TAIL.exec(label);
      if (lm2 && !laneName) { laneName = (lm2[1] ?? lm2[2]).trim(); label = label.slice(0, lm2.index); }
      label = label.trim().replace(/^(?:a|an|the)\s+/i, '').replace(/^new\s+/i, '').replace(/^(?:step|task)\s+(?:called|named|to)\s+/i, '').replace(/^["'‘“]+|["'’”]+$/g, '');
      let kind: 'step' | 'decision' | 'error' | 'end' = 'step';
      const km = /^(decision|error step|error|end step|end)\s*(?:called|named|:)?\s+(.+)$/i.exec(label);
      if (km) { kind = km[1].toLowerCase().startsWith('decision') ? 'decision' : km[1].toLowerCase().startsWith('error') ? 'error' : 'end'; label = km[2].replace(/^["'‘“]+|["'’”]+$/g, ''); }
      if (label.trim().endsWith('?')) kind = 'decision';
      label = cap(label.trim());
      if (!label) { miss('the new step needs a name.'); continue; }
      let after: FlowStep | undefined, before: FlowStep | undefined;
      const where = pos[2].toLowerCase();
      if (where === 'between') {
        const two = /^(.+?)\s+and\s+(.+)$/i.exec(pos[3]);
        if (!two) { miss('say which two steps, for example "between Receive file and Load file".'); continue; }
        const a = step(two[1]), b = step(two[2]);
        if ('err' in a) { miss(a.err); continue; }
        if ('err' in b) { miss(b.err); continue; }
        after = a.ok; before = b.ok;
      } else if (where === 'before') {
        const b = step(pos[3]);
        if ('err' in b) { miss(b.err); continue; }
        before = b.ok;
        after = steps.find((s) => s.next.some((n) => n.to === before!.id));
        if (!after) { miss(`nothing comes before '${before.label}' today, so say which step the new one follows.`); continue; }
      } else {
        const a = step(pos[3]);
        if ('err' in a) { miss(a.err); continue; }
        after = a.ok;
      }
      let laneOut = after.lane, laneType: FlowStep['laneType'] | undefined = after.laneType;
      if (laneName) {
        const l = lane(laneName);
        if ('ok' in l) { laneOut = l.ok.lane; laneType = l.ok.laneType; } else { laneOut = cap(clean(laneName)); laneType = undefined; }
      }
      out.edits.push({ op: 'add-step', label, lane: laneOut, ...(laneType ? { laneType } : {}), ...(kind !== 'step' ? { kind } : {}), after: after.id, ...(before ? { before: before.id } : {}) });
      continue;
    }

    // move X to [lane] Z
    if ((m = /^(?:move|shift)\s+(.+?)\s+(?:in)?to\s+(.+)$/i.exec(clause))) {
      const s = step(m[1]);
      if ('err' in s) { miss(s.err); continue; }
      const target = m[2].trim();
      const named = /^(?:the\s+)?lane\s+(.+)$/i.exec(target) ?? /^(?:the\s+)?(.+?)\s+lane$/i.exec(target);
      const l = lane(named ? named[1] : target);
      if ('ok' in l) { out.edits.push({ op: 'move-lane', step: s.ok.id, lane: l.ok.lane, laneType: l.ok.laneType }); continue; }
      if (named) { out.edits.push({ op: 'move-lane', step: s.ok.id, lane: cap(clean(named[1])) }); continue; }
      // "move X to Y" where Y is a step reads as sending X there
      const t = step(target);
      if ('ok' in t) { out.edits.push({ op: 'reroute', from: s.ok.id, to: t.ok.id }); continue; }
      miss(`no lane called '${clean(target)}' was found; write "move ${clean(m[1])} to the <name> lane" to make a new lane.`);
      continue;
    }

    // send/route X to Y [instead of Z] / X goes to Y instead of Z
    if ((m = /^(?:send|route|point|connect|link)\s+(.+?)\s+(?:on\s+)?(?:to|into)\s+(.+?)(?:\s+instead\s+of\s+(.+))?$/i.exec(clause))
      || (m = /^(?:after\s+)?(.+?)\s+(?:should\s+go|goes|go|should\s+lead|leads)\s+(?:on\s+)?to\s+(.+?)(?:\s+instead\s+of\s+(.+))?$/i.exec(clause))) {
      const from = step(m[1]), to = step(m[2]);
      if ('err' in from) { miss(from.err); continue; }
      if ('err' in to) { miss(to.err); continue; }
      let replaces: string | undefined;
      if (m[3]) {
        const r = step(m[3]);
        if ('err' in r) { miss(r.err); continue; }
        replaces = r.ok.id;
      }
      out.edits.push({ op: 'reroute', from: from.ok.id, to: to.ok.id, ...(replaces ? { replaces } : {}) });
      continue;
    }

    // remove X
    if ((m = /^(?:remove|drop|delete|skip|cut|take out|get rid of)\s+(.+)$/i.exec(clause))) {
      const s = step(m[1]);
      if ('err' in s) { miss(s.err); continue; }
      out.edits.push({ op: 'remove-step', step: s.ok.id });
      continue;
    }

    miss();
  }
  return out;
}
