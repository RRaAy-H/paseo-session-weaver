import { z } from 'zod';
import { PRIORITIES, STAGES } from '../shared/vocab.ts';
import { MODULE_IDS } from './modules/definition.ts';
import { TEMPLATE_IDS } from './modules/templates.ts';
import type { Actor } from './types.ts';

const Id = z.string().min(1);

/** Non-empty after trimming, at most `max` characters; the parsed value is the trimmed text. */
const text = (max = 4000) => z.string().trim().min(1).max(max);

/** ISO-8601 UTC instant, normalised to `Date#toISOString()` form so stored values sort as text. */
const Iso = z.iso.datetime().transform((s) => new Date(s).toISOString());

const Priority = z.enum(PRIORITIES);
const Stage = z.enum(STAGES);
const ItemStatus = z.enum(['todo', 'doing', 'done']);

const ProjectItem = z.object({ project: Id, id: Id }).strict();

const Module = z.enum(MODULE_IDS);
/** A module item's fields. Each list has its own schema, so the operation checks them once it knows the list. */
const ItemContent = z.record(z.string(), z.unknown());

export const OP_SCHEMAS = {
  mark_checked: z.object({
    item_type: z.enum(['decision', 'blocker', 'todo', 'milestone']),
    id: Id,
    ref: z.string()
      .regex(/^s:[^\s#]+#[1-9]\d*$/)
      .refine(ref => Number.isSafeInteger(Number(ref.split('#')[1])), '地址序号超出范围'),
  }).strict(),
  create_project: z
    .object({
      title: text(200),
      summary: text().optional(),
      why: text().optional(),
      done_criteria: text().optional(),
      priority: Priority.nullable().optional(),
      stage: Stage.optional(),
      /** A session to link to the new project in the same event. */
      from_session: Id.optional(),
    })
    .strict(),
  update_project: z
    .object({
      project: Id,
      fields: z
        .object({
          title: text(200).optional(),
          summary: text().optional(),
          why: text().optional(),
          done_criteria: text().optional(),
          priority: Priority.nullable().optional(),
        })
        .strict()
        .refine((f) => Object.values(f).some((v) => v !== undefined), { message: 'fields must contain at least one key' }),
    })
    .strict(),
  transition_stage: z.object({ project: Id, stage: Stage, merge_into: Id.optional() }).strict(),
  unlock_field: z
    .object({ table: z.enum(['projects', 'todos', 'milestones', 'module_items']), id: Id, field: Id })
    .strict(),
  upsert_milestone: z
    .object({
      project: Id,
      id: Id.optional(),
      title: text().optional(),
      status: ItemStatus.optional(),
      position: z.int().min(0).optional(),
    })
    .strict(),
  upsert_todo: z
    .object({
      project: Id,
      id: Id.optional(),
      title: text().optional(),
      status: ItemStatus.optional(),
      priority: Priority.nullable().optional(),
      milestone_id: Id.nullable().optional(),
    })
    .strict(),
  record_decision: z.object({ project: Id, text: text(), decided_at: Iso.optional() }).strict(),
  set_blocker: z
    .object({
      project: Id,
      id: Id.optional(),
      text: text().optional(),
      kind: z.enum(['user', 'external', 'technical']).optional(),
    })
    .strict(),
  delete_milestone: ProjectItem,
  delete_todo: ProjectItem,
  delete_decision: ProjectItem,
  delete_blocker: ProjectItem,
  clear_blocker: ProjectItem,
  /** Takes an open blocker out of the user's queue as "likely handled", without clearing it; `why` is one sentence. */
  demote_blocker: z.object({ project: Id, id: Id, why: text(400) }).strict(),
  /** Puts a "likely handled" blocker back in the queue; from the user it also means "it still blocks". */
  restore_blocker: ProjectItem,
  link_session: z
    .object({
      session: Id,
      project: Id,
      milestone_id: Id.nullable().optional(),
      summary: text().optional(),
      ts_start: Iso.optional(),
      ts_end: Iso.optional(),
      confidence: z.number().min(0).max(1).optional(),
    })
    .strict(),
  unlink_session: z.object({ session: Id, project: Id }).strict(),
  ignore_session: z.object({ session: Id, ignored: z.boolean().default(true) }).strict(),
  revert_event: z.object({ event_id: z.int().min(1) }).strict(),
  /**
   * Applies a merge preview exactly as it was shown (see domain/merge.ts). `source`, `target`, `mode` and `sessions`
   * repeat the preview's scope so the event says what was merged; they must equal the preview's.
   */
  apply_merge: z
    .object({
      preview: Id,
      source: Id,
      target: Id,
      mode: z.enum(['project', 'sessions']),
      sessions: z.array(Id),
      /** Fields of the target the user locked and now agrees to replace with the draft's text. */
      overwrite_locked: z.array(z.enum(['title', 'summary', 'why', 'done_criteria'])).default([]),
    })
    .strict(),
  /**
   * `rank` is the place the item takes among the active items of its list, 0 being the top; without it, the end.
   * `archived` files it straight into history as set aside unfinished, which is how the old board's leftovers come over.
   */
  add_module_item: z
    .object({ project: Id, module: Module, slot: Id, content: ItemContent, rank: z.int().min(0).optional(), archived: z.boolean().optional() })
    .strict(),
  /** `content` holds only the fields to change. `sources` replaces the item's sources; without it the operation's evidence is added to them. */
  edit_module_item: z
    .object({ project: Id, id: Id, content: ItemContent.optional(), sources: z.array(z.string()).optional() })
    .strict()
    .refine((args) => args.content !== undefined || args.sources !== undefined, { message: 'give content or sources' }),
  /** `ids` become the top of the list in this order; the active items left out keep their order below them. */
  rank_module_items: z.object({ project: Id, module: Module, slot: Id, ids: z.array(Id).min(1) }).strict(),
  complete_module_item: ProjectItem,
  /** `until` is the instant the item stopped holding ("was X until then"); it defaults to when the operation happened. */
  supersede_module_item: z.object({ project: Id, id: Id, until: Iso.optional() }).strict(),
  delete_module_item: ProjectItem,
  /** Deletes every active item below the shown line, in the list `slot` or, without it, in each list of the module. */
  clear_module_overflow: z.object({ project: Id, module: Module, slot: Id.optional() }).strict(),
  restore_module_item: ProjectItem,
  set_template: z.object({ project: Id, template: z.enum(TEMPLATE_IDS) }).strict(),
  set_area: z.object({ project: Id, area: text(40).nullable() }).strict(),
  set_priority: z.object({ project: Id, priority: Priority.nullable() }).strict(),
};

export type OpName = keyof typeof OP_SCHEMAS;
export type OpArgs<N extends OpName> = z.infer<(typeof OP_SCHEMAS)[N]>;

export type OpInput = {
  op: OpName;
  args: unknown;
  actor: Actor;
  reason?: string;
  evidence?: string[];
  /** When the thing happened in the conversation; defaults to now. */
  occurred_at?: string;
  question_id?: string;
};

/** `chunk:123#L40`, `digest:4812`, `event:7`, `question:q_ab12`, a turn `s:a3f9#12`, a chapter `s:a3f9#c3`. */
export const EVIDENCE_RE = /^(?:(?:digest|chunk|event|question):[A-Za-z0-9_]+(?:#\S+)?|s:[^\s#]+#c?[1-9]\d*)$/;
