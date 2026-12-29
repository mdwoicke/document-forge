// Shapes the web client needs that shared/types.ts does not define yet (contract gaps).
// Keep these narrow and tolerant: the server may send more fields. When the orchestrator adds a type
// to shared/types.ts, replace the local one here with a re-export.
import type { ProviderStatus, Run, GraphNode, SourceDoc, StageId, Role, Project, StageStatus } from '@shared/types.ts';

// Shapes below match what server/src/routes and server/src/providers/routes.ts send today.

/** GET /system (server/src/routes/core.ts) */
export interface SystemInfo {
  name?: string;
  version: string;
  notice: string;             // "Internal delivery use only."
  port?: number;
  local?: string;             // "http://localhost:4850"
  lan: string[];              // e.g. ["http://192.168.1.242:4850"]
  qrSvg?: string | null;      // inline SVG markup for lan[0]
  providers: ProviderStatus[]; // empty when signed out
  signedIn?: boolean;
  areas?: unknown;            // admin only
}

/** Non-secret provider settings, as stored. */
export interface ProviderConfig {
  active: ProviderStatus['id'];
  claude: { transport: 'auto' | 'api' | 'cli'; model: string; cliModel: string; timeoutMs: number };
  openai: { baseUrl: string; model: string; azure: boolean; apiVersion: string; deployment: string; timeoutMs: number };
}
/** GET|PUT /settings/provider response. Secrets are only reported as present or not. */
export interface ProviderSettings {
  active: ProviderStatus['id'];
  statuses: ProviderStatus[];
  settings: ProviderConfig;
  secrets: Record<string, boolean>; // anthropic_api_key, openai_api_key
}
/** PUT /settings/provider body: any subset; unknown keys are rejected by the server. */
export interface ProviderSettingsPatch {
  active?: ProviderStatus['id'];
  claude?: Partial<ProviderConfig['claude']>;
  openai?: Partial<ProviderConfig['openai']>;
}
/** Secret names the server knows (PUT /secrets/:name, write-only). */
export const SECRET = { anthropic: 'anthropic_api_key', openai: 'openai_api_key', jira: 'jira_token' } as const;

/** Normalised run update. The server sends `event: run` with a bare Run; the client derives the type. */
export interface RunEvent { type: 'progress' | 'done' | 'error' | 'log'; run: Run; message?: string }
/** What a screen that watches the run draft also listens for (see subscribeRun in client.ts). */
export interface RunWatcher { onPreview?: (e: import('@shared/runpreview.ts').RunPreviewEvent) => void; onLink?: (live: boolean) => void }

/** GET /projects/:p/proposals (server/src/pipeline/proposals.ts) */
export interface ProposedNode { title: string; data: unknown; citations: GraphNode['citations']; confidence: GraphNode['confidence']; assumption: boolean }
export interface Proposal { id: string; projectId?: string; nodeId: string; stage?: StageId; createdAt: string; state: 'open' | 'accepted' | 'dismissed'; current?: GraphNode; proposed: ProposedNode; runId?: string }

/** POST /projects/:p/questions/:id/answer */
export interface AnswerBody { answer: string }

/** POST /projects/:p/stages/:stage/approve */
export interface ApproveBody { acceptOpenQuestions?: boolean }
/** POST /projects/:p/stages/:stage/run */
export interface RunBody { onlyStale?: boolean; allowHeuristic?: boolean }

/** Intake: the reasons behind a detected document type. The server sends plain strings on the
 *  version's `detection`; the mock adds a weight. */
export type DetectionSignal = string | { label: string; weight: number };
export type SourceDocWithSignals = SourceDoc & { signals?: DetectionSignal[] };
export interface Detection { docType: SourceDoc['docType']; confidence: number; signals: DetectionSignal[] }
/** POST /projects/:p/docs (one file) */
export interface IngestResult { doc: SourceDoc; version: unknown; detection?: Detection; firstDoc?: boolean; rippleId?: string; rippleError?: string }


/** GET /projects: list items may carry their stage strip so the list does not need N requests. */
export type ProjectListItem = Project & { stages?: StageStatus[] };

/** POST /users, PATCH /users/:id */
export interface UserInput { username?: string; displayName?: string; role?: Role; password?: string; disabled?: boolean }

/** POST /projects */
export interface ProjectInput { name: string; key?: string; description?: string }


