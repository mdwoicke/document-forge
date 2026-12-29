// Screen registry. To add a screen: create one file that default-exports a component, then add one
// line here. The shell handles routing, the locked state, the source panel, the gate slot and the
// lineage strip; the screen renders its content and (for stages) a <GateFooter>.
//
//   design: { load: () => import('./design/DesignScreen.tsx') },
//
// Project screens are routed at #/p/:key/<id>. Settings sections at #/settings/<id>.
import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { StageId } from '@shared/types.ts';

export type ProjectScreenId = StageId | 'change' | 'governance' | 'share' | 'home' | 'storyboard' | 'decisions' | 'traceability' | 'objectives' | 'questions' | 'register' | 'rewind' | 'playground' | 'tradedesk' | 'quickfire';
/** Project screens that are not stages (each has its own route under #/p/KEY). */
export const OTHER_SCREENS = ['change', 'governance', 'share', 'home', 'storyboard', 'decisions', 'traceability', 'objectives', 'questions', 'register', 'rewind', 'playground', 'tradedesk', 'quickfire'] as const;
export const OTHER_SCREEN_TITLE: Record<(typeof OTHER_SCREENS)[number], string> = { change: 'Change', governance: 'Governance', share: 'Share', home: 'Home', storyboard: 'Storyboard', decisions: 'Decisions', traceability: 'Traceability', objectives: 'Objectives', questions: 'Questions', register: 'Register', rewind: 'Rewind', playground: 'Rule playground', tradedesk: 'Scope trading desk', quickfire: 'Quick-fire cards' };

export interface ScreenDef {
  load: () => Promise<{ default: ComponentType }>;
  /** render even when the stage is locked (default false: the shell shows <Locked>) */
  allowWhenLocked?: boolean;
}

export const projectScreens: Partial<Record<ProjectScreenId, ScreenDef>> = {
  intake: { load: () => import('./intake/IntakeScreen.tsx'), allowWhenLocked: true },
  understand: { load: () => import('./understand/UnderstandScreen.tsx') },
  quality: { load: () => import('./quality/QualityScreen.tsx') },
  design: { load: () => import('./design/DesignScreen.tsx') },
  backlog: { load: () => import('./backlog/BacklogScreen.tsx') },
  tests: { load: () => import('./tests/TestsScreen.tsx') },
  documents: { load: () => import('./documents/DocumentsScreen.tsx') },
  plan: { load: () => import('./plan/PlanScreen.tsx') },
  jira:       { load: () => import('./jira/JiraScreen.tsx') },
  automation: { load: () => import('./automation/AutomationScreen.tsx') },
  progress:   { load: () => import('./progress/ProgressScreen.tsx') },
  change:     { load: () => import('./change/ChangeScreen.tsx'), allowWhenLocked: true },
  governance: { load: () => import('./governance/GovernanceScreen.tsx'), allowWhenLocked: true },
  // not a stage and no gate: prepares packs for the people who must answer, and brings their replies back
  share:      { load: () => import('./share/ShareScreen.tsx'), allowWhenLocked: true },
  // the role home: what waits on you, by role; and the storyboard: the project played as a film strip
  home:       { load: () => import('./home/RoleHome.tsx'), allowWhenLocked: true },
  storyboard: { load: () => import('./storyboard/Storyboard.tsx'), allowWhenLocked: true },
  // the decision trail: what meetings settled, proposed one by one for a person to accept or dismiss
  decisions:  { load: () => import('./decisions/DecisionTrail.tsx'), allowWhenLocked: true },
  // every requirement with its source, stories and tests, what is missing, and the review package for an auditor
  traceability: { load: () => import('./traceability/TraceabilityScreen.tsx'), allowWhenLocked: true },
  // the business objectives in the BRD's own words, and how much of each is built, tested and accepted
  objectives: { load: () => import('./objectives/ObjectivesScreen.tsx'), allowWhenLocked: true },
  // every question the project is waiting on: which role is asked, since when, and what work waits for the answer
  questions:  { load: () => import('./questions/QuestionsScreen.tsx'), allowWhenLocked: true },
  // the requirements register lane: register rows kept word for word, from the sheet to the Jira file and feature forms
  register:   { load: () => import('./register/RegisterScreen.tsx'), allowWhenLocked: true },
  // the project as it stood at an earlier moment, and played forward from Intake to now (read-only)
  rewind:     { load: () => import('./rewind/RewindScreen.tsx'), allowWhenLocked: true },
  // a made-up member against the confirmed rules: move a value and watch the outcome flip, with clashing rules lit
  playground: { load: () => import('./playground/PlaygroundScreen.tsx'), allowWhenLocked: true },
  // requirements either side of the go-live line, the odds of the committed date, and a record of what was traded
  tradedesk:  { load: () => import('./tradedesk/TradeDeskScreen.tsx'), allowWhenLocked: true },
  // vague requirements and open questions settled one card at a time, by picking between two worked examples
  quickfire:  { load: () => import('./quickfire/QuickFireScreen.tsx'), allowWhenLocked: true },
};

export interface SettingsSection { id: string; label: string; adminOnly: boolean; load: () => Promise<{ default: ComponentType }> }
export const settingsSections: SettingsSection[] = [
  { id: 'provider', label: 'Model provider', adminOnly: true, load: () => import('./settings/ProviderSettings.tsx') },
  { id: 'users', label: 'Users and roles', adminOnly: true, load: () => import('./settings/UsersSettings.tsx') },
  { id: 'jira', label: 'Jira connection', adminOnly: true, load: () => import('./settings/JiraSettings.tsx') },
  { id: 'about', label: 'About and network', adminOnly: false, load: () => import('./settings/AboutSettings.tsx') },
];

const cache = new Map<unknown, LazyExoticComponent<ComponentType>>();
/** React.lazy wrapper with a stable identity per loader. */
export function lazyScreen(load: ScreenDef['load']): LazyExoticComponent<ComponentType> {
  if (!cache.has(load)) cache.set(load, lazy(load));
  return cache.get(load)!;
}
