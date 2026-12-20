// Storyboard playback and role home. Shared by the server and the web app.
//
// Storyboard: one button plays a project as a film strip. Each frame is a pipeline stage: the person who owns it,
// the agent beside them, what went in, what came out (with a few real examples from this project), the human gate and
// who passed it. It exports as slides (PowerPoint and PDF).
// Role home: sign in and land on a page for your job: your agent coworker, what it drafted for you, and what is waiting
// on you. It leads with the waiting list; a role with nothing waiting says so plainly.
//
// API (under /api/projects/:p):
//   GET /storyboard                       -> Storyboard      (any signed-in role)
//   GET /storyboard/export?format=pptx|pdf -> file           (any signed-in role; audit "storyboard.export")
//   GET /home?role=<role>                 -> RoleHome        (any signed-in role; no role -> the chooser only)
//   GET /home/roles                       -> HomeRole[]      (any signed-in role)
//
// Honesty rules:
// - Every number and example comes from the project as it stands. A stage not run yet is a frame that says so
//   ("Not run yet: this is what it will do"), drawing from the agent card only.
// - Owner and agent come from the agent cards (server/src/pipeline/cards.ts); "passed by" comes from the audit log's
//   approval entries (display names of signed-in users, never stakeholder names from documents).
// - Examples are short (one line each, at most 3 per frame) and cite their item ids.
// - Roles on the home page are the roles named in the project (questions' addressedTo / readdressedTo, agent cards'
//   supportsRole), never people's names.

import type { StageId, StageState } from './types.ts';

export interface StoryFrame {
  stage: StageId;
  number: number;            // 1..11, the pipeline order
  title: string;             // "Understand"
  owner: string;             // the human role that owns it (agent card supportsRole)
  agent: string;             // agent card agentName
  purpose: string;           // one sentence, from the card
  state: StageState;
  /** What went in, as short lines with counts ("BRD, 208 sentences", "202 requirements"). */
  inputs: string[];
  /** What came out, as short lines with counts. */
  outputs: string[];
  /** Up to 3 real examples: id plus one line. */
  examples: { id: string; text: string }[];
  gate: string;              // the human gate, from the card
  passedBy?: string;         // display name of the user who approved, from the audit log
  passedAt?: string;
  /** Something a person should know about this frame: "12 questions still open", "Not run yet". */
  note?: string;
  /** Hash route that opens the stage ("#/p/VEEF/understand"). */
  link: string;
}

export interface Storyboard {
  project: { key: string; name: string };
  frames: StoryFrame[];
  /** One line for the title frame: "11 stages, 7 approved; 58 answers needed from 9 roles." */
  summary: string;
}

export interface HomeRole {
  role: string;              // "Enrollment Operations Manager", "Product Owner", "Test Lead" ...
  /** How many items wait on this role right now (the chooser shows it). */
  waiting: number;
  /** Where the role comes from: named in questions, or an agent card's supported role. */
  source: 'questions' | 'agent' | 'both';
}

export interface WaitItem {
  kind: 'question' | 'assumption' | 'approval' | 'conflict' | 'section' | 'test' | 'story' | 'proposal';
  id: string;                // Q-08, a stage id for an approval, SEC-03, TC-0104, STO-012, a proposal id
  text: string;              // one line
  /** Why it waits on this role: "Addressed to you", "Your gate: Backlog approval", "Blocks go-live (no slack)". */
  why: string;
  /** Holds schedule: from the long poles (slack 0) or blocking questions. */
  urgent?: boolean;
  link: string;              // hash route to act on it
}

export interface RoleHome {
  role: string;
  /** The agent coworker for this role: the agent card(s) whose supportsRole matches, else the stages that wait on the role. */
  coworkers: { agent: string; stage: StageId; purpose: string; drafted: string }[];
  /** Grouped and ordered: urgent first, then by kind. */
  waiting: WaitItem[];
  /** "Nothing waits on you right now." when empty; otherwise "7 things wait on you; 2 hold go-live." */
  headline: string;
  /** Recently done by this role or for it (approvals, answers), last 5, for reassurance. */
  recent: { at: string; text: string }[];
}
