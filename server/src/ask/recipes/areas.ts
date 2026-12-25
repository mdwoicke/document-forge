// Ready-made questions about the feature areas, answered from the datasets in datasets/areas alone (no model call).
import type { Recipe } from '../types.ts';
import { CHANGE_RECIPES } from './areas/changes.ts';
import { build } from './areas/common.ts';
import { PEOPLE_RECIPES } from './areas/people.ts';
import { PLAN_RECIPES } from './areas/plan.ts';

export const AREA_RECIPES: Recipe[] = build([...PLAN_RECIPES, ...CHANGE_RECIPES, ...PEOPLE_RECIPES]);
