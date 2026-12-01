import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

import { MODULE_IDS } from '../../src/domain/modules/definition.ts';
import { TEMPLATE_IDS } from '../../src/domain/modules/templates.ts';
import { OP_SCHEMAS } from '../../src/domain/ops.ts';
import { PRIORITIES, STAGES } from '../../src/shared/vocab.ts';

// The base as the plugin's screens read and write it. Reads answer `{ value }`, or `{ reason }` while the center is
// not running; none of them writes. Every address a read returns opens with `base.record`.

const text = z.string();
const optionalText = text.nullable();
const texts = z.array(text);
const id = text.min(1);
const count = z.int().nonnegative();
const empty = z.strictObject({});
const language = z.enum(['en', 'zh']);
const scope = z.strictObject({ area: id.optional(), language });
const priority = z.enum(PRIORITIES).nullable();
const template = z.enum(TEMPLATE_IDS);
const moduleId = z.enum(MODULE_IDS);
const health = z.enum(['needs_you', 'moving', 'quiet']);
const bucket = z.enum(['needs_input', 'failed', 'review', 'running', 'done']);
const sessionCounts = z.object({ needs_input: count, failed: count, review: count, running: count, done: count });
const content = z.record(text, z.unknown());
const refusal = z.object({ status: z.literal('rejected'), code: text, message: text });

function read<I extends z.ZodType, V extends z.ZodType>(name: string, input: I, value: V) {
  return defineRpc({ name: 'base.' + name, input, output: z.union([z.object({ reason: text }), z.object({ value })]) });
}

/** The home page: one line per open project, Focus before Later; `area` limits it to one of the user's areas. */
export const baseHome = read('home', scope, z.object({
  lines: z.object({
    project_id: id, title: text, tier: z.enum(['focus', 'later']), priority, stage: z.enum(STAGES), template: template.nullable(), area: optionalText,
    health, position: optionalText, sentence: optionalText, next_step: optionalText, sessions: sessionCounts, updated_at: text, last_activity_at: text,
  }).array(),
  no_project: z.object({ health, sessions: sessionCounts, last_activity_at: optionalText }).nullable(),
  closed: count,
}));

const boardItem = z.object({ id, seq: z.int(), content, locks: texts, settled: z.boolean(), source_count: count, created_by: text, created_at: text });
/**
 * One project's page: its modules in template order, each list with the items it shows and counts of the rest. A list
 * whose items carry a status (Path, Hypotheses) shows every `settled` item besides the `cap` open ones. `null`: no such
 * project.
 */
export const baseProject = read('project', z.strictObject({ id, language }), z.object({
  project: z.object({
    id, title: text, stage: z.enum(STAGES), priority, priority_locked: z.boolean(), template: template.nullable(),
    template_remark: z.object({ template, reason: text, at: text }).nullable(), area: optionalText,
  }),
  health, position: optionalText, updated_at: text, last_activity_at: text, sessions: sessionCounts,
  modules: z.object({
    id: moduleId, label: text, question: text,
    slots: z.object({ id, label: text, cap: z.int(), shown: boardItem.array(), below_line: count, done: count, superseded: count, archived: count }).array(),
  }).array(),
}).nullable());

/**
 * The Sessions card: the sessions a project's counts add up, those that need the user first; without `project`, the
 * sessions of no project. `agent` is where Paseo opens the session.
 */
export const baseSessions = read('sessions', z.strictObject({ project: id.optional() }), z.object({
  address: text, title: text, bucket, reason: optionalText, since: text, agent: z.object({ agentId: text, serverId: text }).nullable(),
}).array());

const moduleItem = z.object({
  id, seq: z.int(), state: z.enum(['active', 'done', 'superseded', 'archived']), ended_at: optionalText, content, sources: texts, locks: texts,
  created_by: text, created_at: text,
});
/**
 * Everything stored in one module, list by list: active items in rank order (`below_line` holds the ids of those
 * below the line), then done, superseded, archived, and what the user deleted and may restore. `null`: no such project.
 */
export const baseModule = read('module', z.strictObject({ project: id, module: moduleId }), z.object({
  id, label: text, cap: z.int(), active: moduleItem.array(), below_line: texts, done: moduleItem.array(), superseded: moduleItem.array(), archived: moduleItem.array(),
  deleted: moduleItem.extend({ deleted_at: text }).array(),
}).array().nullable());

const sourced = z.object({ text, sources: texts });
const chapter = z.object({
  position: z.int(), title: text, asked: sourced, outcome: sourced,
  key_moments: z.object({ kind: z.enum(['decision', 'result', 'failure', 'pivot']), text, turn: text }).array(),
  first_turn: text, last_turn: text, started_at: optionalText, ended_at: optionalText, closed: z.boolean(),
});
/** A session's map by its address (`s:<short>`): the header and the chapters, each statement with the turns it rests on. */
export const baseSessionMap = read('session-map', z.strictObject({ session: id }), z.object({
  session: text, title: text, bucket, bucket_reason: optionalText, bucket_since: optionalText,
  header: z.object({ goal: sourced, state: sourced, next: sourced.nullable() }).nullable(),
  chapters: chapter.array(), as_of_turn: z.int(), turns: z.int(), turns_behind: z.int(),
}));

/** The few things most worth knowing now. `through_event_id` is what `base.seen` takes once the user has read them. */
export const baseBriefing = read('briefing', scope, z.object({
  items: z.object({ kind: z.enum(['needs_you', 'position_changed', 'quiet']), project_id: optionalText, sentence: text, at: text }).array(),
  omitted: count, through_event_id: z.int(),
}));

export const baseAreas = read('areas', empty, texts);

const session = z.object({ short_id: text, title: text }).nullable();
// Older digests store progress and tasks as strings. Newer records attach turn numbers.
const digestPoints = z.array(z.union([text, z.object({ text, turns: z.array(z.int().positive()).optional(), quote_ref: text.optional() })])).optional().catch(undefined);
/**
 * What an evidence address points at: a turn (`s:<short>#12`), one item of a turn (`#12.3`, paged by `offset`), a
 * chapter (`#c3`: the chapter and the outline of its turns), `chunk:`, `digest:`, `event:` or `question:`. `null` when
 * nothing is there; an address of no such kind is an error. Refused text is marked as the board's readers mark it,
 * never hidden or rewritten here.
 */
export const baseRecord = read('record', z.strictObject({ address: id, offset: z.int().nonnegative().optional() }), z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('turn'), address: text, session, ts_start: optionalText, ts_end: optionalText, refusal_note: optionalText,
    items: z.object({
      address: text, kind: text, text, refused: z.boolean(), detail: text.optional(), cleared: z.boolean().optional(),
      tool: z.object({ name: text, input: text, status: text, exit_code: z.number().nullable() }).nullable(),
    }).array(),
  }),
  z.object({ kind: z.literal('item'), address: text, text, total: z.int(), next_offset: z.int().nullable(), refused: z.boolean(), missing: z.boolean() }),
  z.object({
    kind: z.literal('chapter'), address: text, session: text, session_title: text, chapter, earlier: count,
    turns: z.object({
      address: text, n: z.int(), ts_start: optionalText, ts_end: optionalText, user: text, assistant: text, refused: z.boolean(),
      user_refused: z.boolean(), assistant_refused: z.boolean(), in_progress: z.boolean(), tool_calls: z.int(), tool_failures: z.int(),
    }).array(),
  }),
  z.object({
    kind: z.enum(['chunk', 'digest']), address: text, session, ts_start: optionalText, ts_end: optionalText, cited_lines: optionalText,
    digest: z.object({
      topics: z.object({ label: text, summary: text }).array().optional(),
      decisions: digestPoints, progress: digestPoints, todos_added: digestPoints, todos_done: digestPoints, blockers: digestPoints,
    }).nullable(),
    chunks: z.object({ id: z.int(), kind: text, text, truncated: z.boolean() }).array(),
  }),
  z.object({
    kind: z.enum(['event', 'question']), address: text, text, detail: optionalText, at: text, actor: text, status: optionalText,
    project_id: optionalText, project_title: optionalText, session, evidence: texts,
  }),
]).nullable());

const operation = z.discriminatedUnion('status', [
  z.object({ status: z.literal('applied'), id: id.optional(), event_id: z.int().nullable(), question_ids: texts, warnings: texts, project_review_queued: z.boolean().optional() }),
  z.object({ status: z.literal('proposed'), question_ids: texts }),
  refusal,
]);
const MODULE_OPS = [
  'add_module_item', 'edit_module_item', 'rank_module_items', 'complete_module_item', 'supersede_module_item', 'delete_module_item',
  'clear_module_overflow', 'restore_module_item', 'set_template', 'set_area', 'set_priority',
] as const;
/**
 * The user's own changes to modules and to a project's area, template and priority. `unlock_field` only for a module
 * item's field; `revert_event` only for an event that changed nothing but module items and those three settings
 * (anyone's event, and a revert can be reverted), refused with `not_allowed` otherwise.
 */
export const baseOperate = defineRpc({
  name: 'base.operate',
  input: z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('unlock_field'), args: z.strictObject({ table: z.literal('module_items'), id, field: id }) }),
    z.strictObject({ op: z.literal('revert_event'), args: OP_SCHEMAS.revert_event }),
    ...MODULE_OPS.map((op) => z.strictObject({ op: z.literal(op), args: OP_SCHEMAS[op] })),
  ]),
  output: operation,
});
/** Replaces the user's list of areas; refused while a project is still filed under one that would go. */
export const baseAreasWrite = defineRpc({ name: 'base.areas.write', input: z.strictObject({ areas: texts }), output: z.union([z.object({ areas: texts }), refusal]) });
/** Marks the briefing read through `through` (its `through_event_id`), so the next one starts after it. */
export const baseSeen = defineRpc({ name: 'base.seen', input: z.strictObject({ through: z.int().nonnegative() }), output: z.object({ ok: z.literal(true) }) });

/**
 * What to read again. `ready`: everything (the center just became available). Otherwise `home` covers `base.home`,
 * `base.briefing` and `base.areas`; `projects` are ids for `base.project`, `base.module` and `base.sessions`;
 * `sessions` are addresses for `base.session-map`.
 */
export const baseChanges = defineSubscription({
  name: 'base.changes',
  input: empty,
  event: z.union([z.literal('ready'), z.object({ home: z.boolean(), projects: texts, sessions: texts })]),
});
