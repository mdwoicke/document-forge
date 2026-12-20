// Model-drafted suggestions for what to assume on a question. One list per project, polled while a drafting run is
// going. A draft is only a suggestion: screens show it, and nothing is recorded until a person approves it.
import { create } from 'zustand';
import { api, messageOf, type DraftJob, type QuestionDraft } from '../api/client.ts';
import { toast } from './ui.ts';

interface DraftState {
  key?: string;
  byId: Record<string, QuestionDraft>;
  job?: DraftJob;
  pending: number;
  unavailable?: string;
  loaded: boolean;
  load: (key: string) => Promise<void>;
  /** Draft for these questions, or for every question still needing an assumption when ids is left out. */
  run: (key: string, ids?: string[]) => Promise<void>;
  cancel: (key: string) => Promise<void>;
  discard: (key: string, id: string) => Promise<void>;
}

let timer: ReturnType<typeof setTimeout> | undefined;
const POLL_MS = 2500;

export const useDrafts = create<DraftState>((set, get) => ({
  byId: {}, pending: 0, loaded: false,
  load: async (key) => {
    if (get().key !== key) set({ key, byId: {}, job: undefined, pending: 0, unavailable: undefined, loaded: false });
    try {
      const r = await api.drafts.list(key);
      if (get().key !== key) return;
      const was = get().job;
      set({ byId: Object.fromEntries(r.drafts.map((d) => [d.nodeId, d])), job: r.job, pending: r.pending, unavailable: r.unavailable, loaded: true });
      if (was?.running && r.job && !r.job.running && !r.job.cancelled) {
        const made = r.job.done - r.job.failed;
        if (r.job.failed && r.job.error) toast(`${made} of ${r.job.total} suggestions drafted. ${r.job.error}`, made ? 'neutral' : 'red');
        else toast(r.job.total === 1 ? 'The suggestion is ready to review.' : `${made} suggestions are ready to review. None is used until you approve it.`, 'green');
      }
      if (timer) clearTimeout(timer);
      if (r.job?.running) timer = setTimeout(() => { void get().load(key); }, POLL_MS);
    } catch {
      // an older server, or the offline preview: drafting is simply not offered
      if (get().key === key) set({ loaded: true, unavailable: get().unavailable ?? 'Drafting a suggestion is not available here.' });
    }
  },
  run: async (key, ids) => {
    try { const job = await api.drafts.run(key, ids); set({ job }); }
    catch (e) { toast(messageOf(e), 'red'); }
    await get().load(key);
  },
  cancel: async (key) => {
    try { await api.drafts.cancel(key); set({ job: undefined }); toast('Drafting stopped. The suggestions already made are kept.', 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); }
    await get().load(key);
  },
  discard: async (key, id) => {
    try { await api.drafts.discard(key, id); }
    catch (e) { toast(messageOf(e), 'red'); }
    await get().load(key);
  },
}));
