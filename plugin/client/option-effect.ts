import type { BoardQuestion } from '../shared/board.ts';
import { localTime } from '../../src/shared/board-time.ts';
import { stageLabels } from './labels.ts';

export function describeOption(option: BoardQuestion['options'][number], names: ReadonlyMap<string, string>): string {
  if (!option.has_op || !option.op) return 'Leave the board unchanged.';
  const args = option.args ?? {};
  const name = (table: string, id: unknown, fallback: string) => {
    const title = names.get(table + ':' + id);
    return title ? '“' + title + '”' : fallback;
  };
  const project = name('projects', args.project, 'this project');
  const session = name('sessions', args.session, 'this session');
  const fields: Record<string, string> = { title: 'title', summary: 'summary', why: 'purpose', done_criteria: 'success criteria',
    text: 'description', priority: 'priority', stage: 'stage', status: 'status', kind: 'blocker type', position: 'position',
    milestone_id: 'milestone', ref: 'evidence', ts_start: 'start', ts_end: 'end', confidence: 'confidence' };
  function changes(pairs: Record<string, unknown>) {
    return Object.entries(pairs).filter(([key]) => Object.hasOwn(fields, key)).map(([key, value]) => {
      let display = value === null ? 'unset' : String(value);
      if (key === 'milestone_id' && value) display = name('milestones', value, 'the selected milestone');
      if (key === 'stage' && Object.hasOwn(stageLabels, display)) display = stageLabels[display as keyof typeof stageLabels];
      if ((key === 'ts_start' || key === 'ts_end') && typeof value === 'string') display = localTime(value);
      return fields[key] + ' to ' + display;
    }).join(', ');
  }
  let effect: string;
  switch (option.op) {
    case 'transition_stage':
      effect = args.merge_into ? 'Merge ' + project + ' into ' + name('projects', args.merge_into, 'the destination project')
        : 'Change the ' + changes({ stage: args.stage }) + ' for ' + project;
      break;
    case 'update_project': effect = 'Update ' + project + ' with ' + changes((args.fields ?? {}) as Record<string, unknown>); break;
    case 'create_project': effect = 'Create a project with ' + changes(args) + (args.from_session ? ' and link ' + name('sessions', args.from_session, 'the source session') : ''); break;
    case 'upsert_todo': case 'upsert_milestone': case 'set_blocker': {
      const kind = { upsert_todo: 'task', upsert_milestone: 'milestone', set_blocker: 'blocker' }[option.op];
      effect = (args.id ? 'Update ' + name(kind === 'task' ? 'todos' : kind + 's', args.id, 'the ' + kind) : 'Add a ' + kind) + ' in ' + project;
      const detail = changes(args);
      if (detail) effect += ' and set ' + detail;
      break;
    }
    case 'record_decision': effect = 'Record “' + args.text + '” in ' + project + (typeof args.decided_at === 'string' ? ' on ' + localTime(args.decided_at) : ''); break;
    case 'delete_milestone': case 'delete_todo': case 'delete_decision': case 'delete_blocker': {
      const kind = option.op.slice('delete_'.length);
      effect = 'Delete ' + name(kind + 's', args.id, 'the ' + (kind === 'todo' ? 'task' : kind)) + ' from ' + project;
      break;
    }
    case 'clear_blocker': effect = 'Clear ' + name('blockers', args.id, 'the blocker') + ' in ' + project; break;
    case 'demote_blocker': effect = 'Mark ' + name('blockers', args.id, 'the blocker') + ' as likely handled in ' + project; break;
    case 'restore_blocker': effect = 'Return ' + name('blockers', args.id, 'the blocker') + ' to the open blockers of ' + project; break;
    case 'unlock_field': effect = 'Unlock ' + (fields[String(args.field)] ?? 'the field') + ' on ' + name(String(args.table), args.id, 'this item'); break;
    case 'link_session': effect = 'Link ' + session + ' to ' + project + (changes(args) ? ' and set ' + changes(args) : ''); break;
    case 'unlink_session': effect = 'Unlink ' + session + ' from ' + project; break;
    case 'ignore_session': effect = (args.ignored === false ? 'Resume tracking ' : 'Stop tracking ') + session; break;
    case 'mark_checked': effect = 'Verify ' + name(args.item_type + 's', args.id, 'this item') + (args.ref ? ' using ' + args.ref : ''); break;
    case 'apply_merge': {
      const source = name('projects', args.source, 'the source project');
      const target = name('projects', args.target, 'the destination project');
      effect = args.mode === 'sessions' ? 'Move selected sessions from ' + source + ' to ' + target : 'Merge ' + source + ' into ' + target;
      if (Array.isArray(args.sessions)) effect += ' (' + args.sessions.map(id => name('sessions', id, String(id))).join(', ') + ')';
      if (Array.isArray(args.overwrite_locked) && args.overwrite_locked.length) effect += ' and overwrite locked fields ' + args.overwrite_locked.map(k => fields[k] ?? k).join(', ');
      break;
    }
    case 'revert_event': effect = 'Undo the selected change'; break;
    case 'add_module_item': effect = 'Add an item to ' + args.module + ' in ' + project; break;
    case 'edit_module_item': effect = 'Edit an item in ' + project; break;
    case 'rank_module_items': effect = 'Reorder ' + args.module + ' in ' + project; break;
    case 'complete_module_item': effect = 'Mark an item done in ' + project; break;
    case 'supersede_module_item': effect = 'Mark an item superseded in ' + project; break;
    case 'delete_module_item': effect = 'Delete an item from ' + project; break;
    case 'clear_module_overflow': effect = 'Delete the items below the line of ' + args.module + (args.slot ? ' · ' + args.slot : '') + ' in ' + project; break;
    case 'restore_module_item': effect = 'Restore a deleted item in ' + project; break;
    case 'set_template': effect = 'Set the template of ' + project + ' to ' + args.template; break;
    case 'set_area': effect = 'Set the area of ' + project + ' to ' + (args.area ?? 'none'); break;
    case 'set_priority': effect = 'Set the priority of ' + project + ' to ' + (args.priority ?? 'unset'); break;
  }
  return effect + (option.text_arg ? ' using your answer for ' + (fields[option.text_arg.split('.').at(-1)!] ?? 'the value') : '') + '.';
}
