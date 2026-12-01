import { COMMON_MODULES } from './common.ts';
import type { ItemsOf, Language, ModuleDefinition, ModuleId, SlotDefinition } from './definition.ts';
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

/** The page order: how it is going and who waits first, the work in the middle, the goal (which rarely changes) last. */
function page(...progress: ModuleId[]): ModuleId[] {
  return ['status', 'sessions', 'now_next', ...progress, 'goal'];
}

export const TEMPLATES: Record<TemplateId, TemplateDefinition> = {
  build: { id: 'build', label: 'Build', ends: true, modules: page('path', 'decisions') },
  research: { id: 'research', label: 'Research', ends: true, modules: page('hypotheses', 'experiments') },
  decision: { id: 'decision', label: 'Decision', ends: true, modules: page('options') },
  pipeline: { id: 'pipeline', label: 'Pipeline', ends: true, modules: page('pipeline') },
  operations: { id: 'operations', label: 'Operations', ends: false, modules: page('readiness') },
  recurring: { id: 'recurring', label: 'Recurring', ends: false, modules: page('cadence') },
};

/** A project that has no template yet shows the four modules every template has. */
export function modulesOf(template: TemplateId | null): ModuleId[] {
  return template === null ? page() : TEMPLATES[template].modules;
}

export function slotOf(module: ModuleId, slot: string): SlotDefinition | undefined {
  return MODULES[module].slots.find((candidate) => candidate.id === slot);
}

/** What a list is called in a project of this template. */
export function slotLabel(slot: SlotDefinition, template: TemplateId | null): string {
  const isOngoing = template !== null && !TEMPLATES[template].ends;
  return isOngoing && slot.labelWhenOngoing !== undefined ? slot.labelWhenOngoing : slot.label;
}

/**
 * A list as a change or a search hit names it: the card, and the list when the card has more than one and calls it
 * something else ("Now / Next · Next", "Decisions").
 */
export function listLabel(module: ModuleId, slot: SlotDefinition, template: TemplateId | null): string {
  const { label, slots } = MODULES[module];
  const list = slotLabel(slot, template);
  return slots.length === 1 || list === label ? label : `${label} · ${list}`;
}

/** Where a project stands: the position of the first module of its template that has one. */
export function positionOf(template: TemplateId | null, itemsOf: ItemsOf, now: Date, language: Language): string | null {
  const module = modulesOf(template).map((id) => MODULES[id]).find((candidate) => candidate.position !== undefined);
  return module?.position ? module.position(itemsOf, now, language) : null;
}
