// Every ready-made question. core.ts pairs with datasets/core.ts, areas.ts with datasets/areas.ts.
import type { Recipe } from '../types.ts';
import { CORE_RECIPES } from './core.ts';
import { AREA_RECIPES } from './areas.ts';

export const RECIPES: Recipe[] = [...CORE_RECIPES, ...AREA_RECIPES];
export const recipeById = (id: string): Recipe | undefined => RECIPES.find((r) => r.id === id);
