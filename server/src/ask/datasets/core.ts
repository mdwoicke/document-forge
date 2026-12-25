// The core datasets of the project chat: what the project is, its items, sources, trace, questions, risks, design,
// backlog, tests and activity. Each file under core/ holds one area; areas.ts holds the rest of the project.
import type { Dataset } from '../types.ts';
import { ACTIVITY } from './core/activity.ts';
import { BACKLOG } from './core/backlog.ts';
import { DESIGN } from './core/design.ts';
import { ITEMS } from './core/items.ts';
import { OVERVIEW } from './core/overview.ts';
import { REGISTERS } from './core/registers.ts';
import { SOURCES } from './core/sources.ts';
import { TESTS } from './core/tests.ts';
import { TRACE } from './core/trace.ts';

export const CORE_DATASETS: Dataset[] = [...OVERVIEW, ...ITEMS, ...SOURCES, ...TRACE, ...REGISTERS, ...DESIGN, ...BACKLOG, ...TESTS, ...ACTIVITY];
