// The open project: its record, stage statuses, documents and the primary document's sentences
// (the source panel reads these).
import { create } from 'zustand';
import type { Project, Sentence, StageId, StageStatus, SourceDocVersion } from '@shared/types.ts';
import { api, messageOf } from '../api/client.ts';
import type { ApproveBody, ProjectListItem, SourceDocWithSignals } from '../api/contract.ts';
import { toast } from './ui.ts';

interface ProjectState {
  list?: ProjectListItem[];
  listError?: string;
  key?: string;
  project?: Project;
  error?: string;
  stages: StageStatus[];
  docs: SourceDocWithSignals[];
  primary?: SourceDocWithSignals;
  primaryVersion?: SourceDocVersion;
  sentences: Sentence[];
  sentencesLoading: boolean;
  loadList(): Promise<void>;
  open(key: string): Promise<void>;
  close(): void;
  refreshStages(): Promise<StageStatus[] | undefined>;
  refreshDocs(): Promise<void>;
  approve(stage: StageId, body?: ApproveBody): Promise<boolean>;
  sendBack(stage: StageId, reason?: string): Promise<boolean>;
  setStageState(stage: StageId, patch: Partial<StageStatus>): void;
}

export const useProject = create<ProjectState>((set, get) => ({
  stages: [], docs: [], sentences: [], sentencesLoading: false,
  async loadList() {
    try {
      // GET /projects does not include the stage strip today; fetch it per project when missing.
      const list = await api.projects.list();
      const full = await Promise.all(list.map(async (p) => (p.stages ? p : { ...p, stages: await api.projects.stages(p.key).catch(() => undefined) })));
      set({ list: full, listError: undefined });
    }
    catch (e) { set({ listError: messageOf(e) }); }
  },
  async open(key) {
    if (get().key === key && get().project) return;
    set({ key, project: undefined, error: undefined, stages: [], docs: [], primary: undefined, sentences: [], primaryVersion: undefined });
    try {
      const [project, stages] = await Promise.all([api.projects.get(key), api.projects.stages(key)]);
      if (get().key !== key) return;
      set({ project, stages });
      await get().refreshDocs();
    } catch (e) { if (get().key === key) set({ error: messageOf(e) }); }
  },
  close() { set({ key: undefined, project: undefined, stages: [], docs: [], primary: undefined, sentences: [], primaryVersion: undefined }); },
  async refreshStages() {
    const key = get().key; if (!key) return;
    try { const stages = await api.projects.stages(key); if (get().key === key) set({ stages }); return stages; }
    catch (e) { toast(`Could not refresh the stage list. ${messageOf(e)}`, 'red'); }
  },
  async refreshDocs() {
    const key = get().key; if (!key) return;
    const docs = await api.intake.docs(key);
    const primary = docs.find((d) => d.primary) ?? docs.find((d) => d.docType === 'brd' || d.docType === 'frd');
    const changed = primary?.id !== get().primary?.id || primary?.currentVersion !== get().primary?.currentVersion;
    set({ docs, primary });
    if (primary && changed) {
      set({ sentencesLoading: true });
      try {
        const [primaryVersion, sentences] = await Promise.all([api.intake.version(key, primary.id, primary.currentVersion), api.intake.sentences(key, primary.id, primary.currentVersion)]);
        if (get().key === key) set({ primaryVersion, sentences });
      } finally { set({ sentencesLoading: false }); }
    }
  },
  async approve(stage, body = {}) {
    const key = get().key; if (!key) return false;
    try { const stages = await api.pipeline.approve(key, stage, body); set({ stages }); return true; }
    catch (e) { toast(messageOf(e), 'red'); return false; }
  },
  async sendBack(stage, reason) {
    const key = get().key; if (!key) return false;
    try { const stages = await api.pipeline.reopen(key, stage, reason); set({ stages }); return true; }
    catch (e) { toast(messageOf(e), 'red'); return false; }
  },
  setStageState(stage, patch) { set({ stages: get().stages.map((s) => (s.stage === stage ? { ...s, ...patch } : s)) }); },
}));

export const useStage = (id: StageId) => useProject((s) => s.stages.find((x) => x.stage === id));
