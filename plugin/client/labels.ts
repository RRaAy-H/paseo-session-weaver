import type { Stage } from '../../src/shared/vocab.ts';

export const stageLabels: Record<Stage, string> = {
  idea: 'Idea', explore: 'Exploring', build: 'Building', verify: 'In review',
  done: 'Done', parked: 'On hold', abandoned: 'Abandoned', merged: 'Merged',
};

const operations = {
  create_project: 'Create project', update_project: 'Update project', transition_stage: 'Change stage', unlock_field: 'Unlock field',
  upsert_milestone: 'Save milestone', upsert_todo: 'Save task', mark_checked: 'Verify item', record_decision: 'Record decision',
  set_blocker: 'Save blocker', clear_blocker: 'Clear blocker', demote_blocker: 'Mark blocker likely handled',
  restore_blocker: 'Return blocker to open', delete_milestone: 'Delete milestone', delete_todo: 'Delete task',
  delete_decision: 'Delete decision', delete_blocker: 'Delete blocker', link_session: 'Link session', unlink_session: 'Unlink session',
  ignore_session: 'Change session tracking', revert_event: 'Undo change', apply_merge: 'Apply merge',
  add_module_item: 'Add item', edit_module_item: 'Edit item', rank_module_items: 'Reorder items', complete_module_item: 'Mark item done',
  supersede_module_item: 'Mark item superseded', delete_module_item: 'Delete item', clear_module_overflow: 'Clear items below the line',
  restore_module_item: 'Restore item', set_template: 'Set template', set_area: 'Set area', set_priority: 'Set priority',
};

export function opLabel(op: string, fallback: string) {
  return Object.hasOwn(operations, op) ? operations[op as keyof typeof operations] : fallback;
}
export function actorLabel(actor: string) {
  return actor === 'user' ? 'You' : actor === 'system' ? 'System' : actor.replace(/^ai:/, '');
}
export function entityLabel(ref: string | null, names: ReadonlyMap<string, string>) {
  return ref ? names.get(ref) ?? (ref.startsWith('contributions:') ? 'Removed session link' : 'Deleted item') : '';
}
