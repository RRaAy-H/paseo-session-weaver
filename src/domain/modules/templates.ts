import { COMMON_MODULES } from './common.ts';
import type { ItemsOf, ModuleDefinition, ModuleId, SlotDefinition } from './definition.ts';
import { PROGRESS_MODULES } from './progress.ts';

export const MODULES = Object.fromEntries([...COMMON_MODULES, ...PROGRESS_MODULES].map((module) => [module.id, module])) as Record<ModuleId, ModuleDefinition>;

export const TEMPLATE_IDS = ['build', 'research', 'decision', 'pipeline', 'operations', 'recurring'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export type TemplateDefinition = {
  id: TemplateId;
  /** English, the tag on a home line. */
  label: string;
  /** Whether a project of this kind is ever finished. */
  ends: boolean;
  /** The cards of the project page, top to bottom. */
  modules: ModuleId[];
};

/** A project that has no template yet shows these, which every template starts with. */
export const COMMON_MODULE_IDS: ModuleId[] = COMMON_MODULES.map((module) => module.id);

export const TEMPLATES: Record<TemplateId, TemplateDefinition> = {
  build: { id: 'build', label: 'Build', ends: true, modules: [...COMMON_MODULE_IDS, 'path', 'decisions'] },
  research: { id: 'research', label: 'Research', ends: true, modules: [...COMMON_MODULE_IDS, 'hypotheses', 'experiments'] },
  decision: { id: 'decision', label: 'Decision', ends: true, modules: [...COMMON_MODULE_IDS, 'options'] },
  pipeline: { id: 'pipeline', label: 'Pipeline', ends: true, modules: [...COMMON_MODULE_IDS, 'pipeline'] },
  operations: { id: 'operations', label: 'Operations', ends: false, modules: [...COMMON_MODULE_IDS, 'readiness'] },
  recurring: { id: 'recurring', label: 'Recurring', ends: false, modules: [...COMMON_MODULE_IDS, 'cadence'] },
};

export function modulesOf(template: TemplateId | null): ModuleId[] {
  return template === null ? COMMON_MODULE_IDS : TEMPLATES[template].modules;
}

export function slotOf(module: ModuleId, slot: string): SlotDefinition | undefined {
  return MODULES[module].slots.find((candidate) => candidate.id === slot);
}

/** Where a project stands: the position of the first module of its template that has one. */
export function positionOf(template: TemplateId | null, itemsOf: ItemsOf, now: Date): string | null {
  const module = modulesOf(template).map((id) => MODULES[id]).find((candidate) => candidate.position !== undefined);
  return module?.position ? module.position(itemsOf, now) : null;
}
