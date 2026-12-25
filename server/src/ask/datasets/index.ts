// Every dataset the chat can read. core.ts covers the project graph, source documents, tests and activity;
// areas.ts covers the feature areas (plan, waiting, gates, objectives, decisions, changes, Jira, register ...).
import type { Dataset } from '../types.ts';
import { CORE_DATASETS } from './core.ts';
import { AREA_DATASETS } from './areas.ts';

export const DATASETS: Dataset[] = [...CORE_DATASETS, ...AREA_DATASETS];
export const datasetById = (id: string): Dataset | undefined => DATASETS.find((d) => d.id === id);
