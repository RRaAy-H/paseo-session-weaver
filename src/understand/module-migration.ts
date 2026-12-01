import type { DatabaseSync } from 'node:sqlite';

import { readLocks } from '../domain/changes.ts';
import { execute } from '../domain/execute.ts';
import { MIGRATION_ACTOR } from '../domain/modules/definition.ts';
import type { ModuleId } from '../domain/modules/definition.ts';
import { readAreas } from '../domain/modules/ops.ts';
import type { TemplateId } from '../domain/modules/templates.ts';
import type { DomainDeps } from '../domain/types.ts';
import { readWorkEvidence } from '../domain/work-evidence.ts';
import { isPausing } from './llm.ts';
import type { LlmErrorKind, LlmRunner } from './llm.ts';
import { runModuleFill } from './module-fill.ts';
import type { LedgerRecord } from './module-fill.ts';
import { fillableModules, OPEN_PROJECT, BY_PRIORITY, projectSource, runAreaPick, runChapterRouting, runTemplatePick } from './module-route.ts';

export { MIGRATION_ACTOR };

// Moves a project from the old board (milestones, todos, decisions, blockers) to modules, once. A module that chapters
// were routed to is filled from those, as it will be from then on; a module no chapter bears on (always the case when
// the project's sessions predate the turn index) has only the old board to go by. Goal always starts from the brief
// the old board held, and the open todos are always offered to Now / Next. Nothing of the old board is deleted or
// changed.

/** Of a project's open todos, at most this many become Now / Next items; the rest are archived, where the user can restore them. */
export const KEPT_TODOS = 8;
/** Conversation evidence carried over from one old record into an item's sources. */
const RECORD_SOURCES = 5;
/** Calls one module may take to work off its chapters before the migration moves on. */
const MODULE_ROUNDS = 10;

export type MigrationResult = {
  project: string;
  template: TemplateId | null;
  /** Why the template was chosen; `null` when the project already had one. */
  reason: string | null;
  /** `chapters` when the project's sessions have any; modules they did not bear on were still filled from the old board. */
  source: 'chapters' | 'ledger';
  calls: number;
  todos: { kept: number; archived: number };
  blockers_archived: number;
  /** Steps that did not go through, in the model runner's words. */
  failures: string[];
  /** The model runner asked for a pause (rate limit, overload, credentials): the caller should stop. */
  isPaused: boolean;
};

type Row = { id: string; text: string };

/** Open projects in the order they are migrated: the most important first. */
export function projectsToMigrate(db: DatabaseSync): string[] {
  return db.prepare(`SELECT p.id FROM projects p WHERE ${OPEN_PROJECT} ORDER BY ${BY_PRIORITY}`).all().map((row) => String(row.id));
}

/**
 * The old board's rows of one table as material. A record is cited by its row id; what an item then carries as
 * sources is the event that made the row and the conversation evidence its changes were recorded with.
 */
function records(db: DatabaseSync, projectId: string, kind: LedgerRecord['kind'], table: string, rows: Row[], evidence: Record<string, string[]>): LedgerRecord[] {
  const made = db.prepare('SELECT min(id) AS id FROM events WHERE entity = ?');
  return rows.map((row) => {
    const entity = `${table}:${row.id}`;
    const { id } = made.get(entity) as { id: number | null };
    return { address: row.id, kind, text: row.text, sources: [id === null ? projectSource(db, projectId) : `event:${id}`, ...(evidence[entity] ?? []).slice(0, RECORD_SOURCES)] };
  });
}

/** An old record as an archived Now / Next item: one line, cut to what the list takes. */
function archive(db: DatabaseSync, deps: DomainDeps, projectId: string, record: LedgerRecord, reason: string): boolean {
  const text = record.text.replace(/\s+/g, ' ').trim().slice(0, 200);
  const result = execute(db, deps, {
    op: 'add_module_item',
    args: { project: projectId, module: 'now_next', slot: 'next', content: { text }, archived: true },
    actor: MIGRATION_ACTOR,
    reason,
    evidence: record.sources,
  });
  return result.status === 'applied';
}

/**
 * Migrates one project with a handful of model calls, one at a time: a template if it has none, the routing of its
 * chapters, one fill per module, the archive of what was not kept, and Status last.
 */
export async function migrateProject(db: DatabaseSync, deps: DomainDeps, runner: LlmRunner, projectId: string, opts: { model: string }): Promise<MigrationResult> {
  const result: MigrationResult = { project: projectId, template: null, reason: null, source: 'ledger', calls: 0, todos: { kept: 0, archived: 0 }, blockers_archived: 0, failures: [], isPaused: false };
  const failed = (step: string, failure: { kind: LlmErrorKind; message: string }): void => {
    result.failures.push(`${step}: ${failure.kind}: ${failure.message}`);
    if (isPausing(failure.kind)) result.isPaused = true;
  };

  const project = db.prepare('SELECT template, area, locks, summary, why, done_criteria FROM projects WHERE id = ?').get(projectId) as {
    template: TemplateId | null; area: string | null; locks: string; summary: string | null; why: string | null; done_criteria: string | null;
  };
  const migrationOpts = { ...opts, actor: MIGRATION_ACTOR };
  result.template = project.template;
  if (project.template === null) {
    result.calls += 1;
    const picked = await runTemplatePick(db, deps, runner, projectId, migrationOpts);
    if (picked.status === 'failed') {
      failed('template', picked);
      return result;
    }
    result.template = picked.template;
    result.reason = picked.reason;
  } else if (project.area === null && readAreas(db).length > 0 && !readLocks(project).includes('area')) {
    result.calls += 1;
    const pickedArea = await runAreaPick(db, deps, runner, projectId, migrationOpts);
    if (pickedArea.status === 'failed') {
      failed('area', pickedArea);
      if (result.isPaused) return result;
    }
  }
  const template = result.template!;

  const hasChapters = db
    .prepare(
      `SELECT 1 FROM session_chapters c JOIN contributions l ON l.session_key = c.session_key AND l.deleted_at IS NULL
       JOIN sessions s ON s.key = c.session_key AND coalesce(s.ignored, 0) = 0 WHERE l.project_id = ? LIMIT 1`,
    )
    .get(projectId) !== undefined;
  result.source = hasChapters ? 'chapters' : 'ledger';
  for (let remaining = hasChapters; remaining && !result.isPaused; ) {
    result.calls += 1;
    const routed = await runChapterRouting(db, deps, runner, projectId, opts);
    if (routed.status === 'failed') {
      failed('route', routed);
      break;
    }
    remaining = routed.remaining;
  }

  const evidence = readWorkEvidence(db, projectId);
  const live = (table: string, text: string, where = ''): Row[] =>
    db.prepare(`SELECT id, ${text} AS text FROM ${table} WHERE project_id = ? AND deleted_at IS NULL ${where} ORDER BY rowid`).all(projectId) as Row[];
  const briefText = [['简介', project.summary], ['为什么', project.why], ['完成标准', project.done_criteria]].flatMap(([label, text]) => (text?.trim() ? [`${label}：${text}`] : [])).join('；');
  const brief: LedgerRecord[] = briefText === '' ? [] : [{ address: 'brief', kind: 'brief', text: briefText, sources: [projectSource(db, projectId)] }];
  const milestones = records(db, projectId, 'milestone', 'milestones', live('milestones', "title || '（' || status || '）'"), evidence);
  const decisions = records(db, projectId, 'decision', 'decisions', live('decisions', "substr(decided_at, 1, 10) || '：' || text"), evidence);
  const todos = records(db, projectId, 'todo', 'todos', live('todos', "title || CASE status WHEN 'doing' THEN '（进行中）' ELSE '' END", "AND status <> 'done'"), evidence);
  const blockers = records(db, projectId, 'blocker', 'blockers', live('blockers', 'text', "AND status = 'open'"), evidence);
  const hasPending = db.prepare("SELECT 1 FROM module_fills WHERE project_id = ? AND module = ? AND pending <> '[]'");
  /** What each module reads from the old board: the brief for Goal, the open todos for Now / Next, the rest only where no chapter was routed. */
  const ledgerFor = (module: ModuleId): LedgerRecord[] => {
    if (module === 'goal') return brief;
    if (module === 'now_next') return todos;
    if (hasPending.get(projectId, module) !== undefined) return [];
    if (module === 'path') return milestones;
    if (module === 'decisions') return decisions;
    return [...brief, ...milestones, ...decisions];
  };

  const kept = new Set<string>();
  for (const module of fillableModules(template)) {
    let ledger: LedgerRecord[] | null = ledgerFor(module);
    for (let round = 0; round < MODULE_ROUNDS && !result.isPaused; round++) {
      const filled = await runModuleFill(db, deps, runner, projectId, module, { ...migrationOpts, ...(ledger ? { ledger: { records: ledger, keepTodos: KEPT_TODOS } } : {}) });
      if (filled.status === 'failed') {
        result.calls += 1;
        failed(`fill ${module}`, filled);
        break;
      }
      if (filled.called) result.calls += 1;
      for (const address of filled.cited) kept.add(address);
      // The old records are read once; what is left after that is chapters still pending.
      ledger = null;
      const { pending } = db.prepare('SELECT pending FROM module_fills WHERE project_id = ? AND module = ?').get(projectId, module) as { pending: string };
      if (pending === '[]') break;
    }
  }

  for (const todo of todos) {
    if (kept.has(todo.address)) result.todos.kept += 1;
    else if (archive(db, deps, projectId, todo, '旧看板的 todo，迁移时没有留在 Now / Next 里')) result.todos.archived += 1;
  }
  for (const blocker of blockers) {
    if (archive(db, deps, projectId, blocker, '旧看板的阻塞；等你处理的事现在只来自会话状态')) result.blockers_archived += 1;
  }

  if (!result.isPaused) {
    const status = await runModuleFill(db, deps, runner, projectId, 'status', migrationOpts);
    if (status.status === 'failed') {
      result.calls += 1;
      failed('fill status', status);
    } else if (status.called) {
      result.calls += 1;
    }
  }
  return result;
}
