// Datasets that read the feature areas: plan, waiting, gates and quality, objectives, changes and decisions, Jira and
// sharing, people, the requirements register, and the documents the app writes. The rules they share are in areas/common.ts.
import type { Dataset } from '../types.ts';
import { CHANGE_DATASETS } from './areas/changes.ts';
import { DELIVERY_DATASETS } from './areas/delivery.ts';
import { DOCUMENT_DATASETS } from './areas/documents.ts';
import { GATE_DATASETS } from './areas/gates.ts';
import { OBJECTIVE_DATASETS } from './areas/objectives.ts';
import { PEOPLE_DATASETS } from './areas/people.ts';
import { PLAN_DATASETS } from './areas/plan.ts';
import { REGISTER_DATASETS } from './areas/register.ts';
import { WAITING_DATASETS } from './areas/waiting.ts';

export const AREA_DATASETS: Dataset[] = [
  ...PLAN_DATASETS, ...WAITING_DATASETS, ...GATE_DATASETS, ...OBJECTIVE_DATASETS, ...CHANGE_DATASETS,
  ...DELIVERY_DATASETS, ...PEOPLE_DATASETS, ...REGISTER_DATASETS, ...DOCUMENT_DATASETS,
];
