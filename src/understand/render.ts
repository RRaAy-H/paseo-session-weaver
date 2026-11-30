import type {
  BlockerRow,
  DecisionRow,
  EventView,
  ItemStatus,
  ProjectCard,
  ProjectDetail,
  SessionTag,
  TodoRow,
} from '../domain/read.ts';
import type { projectWorkSources } from '../domain/work-evidence.ts';
import { STAGE_LABEL } from '../domain/types.ts';

/** Open todos the brief lists; the rest are counted. */
export const BRIEF_TODOS = 10;
/** Decisions the brief lists, newest first. */
export const BRIEF_DECISIONS = 5;
/** Events the full view lists, newest first. */
export const MARKDOWN_EVENTS = 20;
/** Characters of a summary the index line keeps. */
export const INDEX_SUMMARY_CHARS = 80;

const ITEM_STATUS_LABEL: Record<ItemStatus, string> = { todo: '待做', doing: '进行中', done: '已完成' };
const BLOCKER_KIND_LABEL: Record<BlockerRow['kind'], string> = {
  user: '等用户',
  external: '外部依赖',
  technical: '技术问题',
};

// ---- small helpers -----------------------------------------------------------------------------------------------

/** Whitespace runs, line breaks included, become one space, so a list item stays on its line. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Free text that may span lines (summary, why, done criteria): every line after the first is indented by four spaces,
 * so AI-written text cannot start a line of its own that reads as a section, an id or a list item, in the prompt or as
 * Markdown (CommonMark still takes a heading indented by up to three spaces).
 */
function indented(text: string): string {
  return text.replace(/\r\n?|\n/g, '\n    ');
}

function present(text: string | null): text is string {
  return text !== null && text.trim() !== '';
}

/** `2026-10-29T12:00:00.000Z` as `2026-10-29`. */
function day(iso: string): string {
  return iso.slice(0, 10);
}

/** `2026-10-29T12:00:00.000Z` as `2026-10-29 12:00` (UTC). */
export function minute(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

/** A `## title` block preceded by a blank line, or nothing when it has no lines. */
function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : ['', `## ${title}`, ...lines];
}

// ---- lines -------------------------------------------------------------------------------------------------------

type ProjectSources = ReturnType<typeof projectWorkSources>;

function recordDetails(item: { created_at: string; created_by: string; checked_at?: string | null }) {
  return [`记录 ${item.created_at} · ${oneLine(item.created_by)}`, ...(item.checked_at ? [`核对时间 ${item.checked_at}`] : [])];
}

function evidenceLines(refs: readonly string[], sources?: ProjectSources): string[] {
  if (!refs.length) return [];
  const addresses = [...new Set(refs)].map(ref => {
    const session = sources?.evidence_sessions[ref];
    return session ? `${ref} (s:${session.short_id})` : ref;
  });
  return ['  证据：' + addresses.join(', ')];
}

function todoLine(todo: TodoRow): string {
  const parts = [todo.id, oneLine(todo.title), ITEM_STATUS_LABEL[todo.status]];
  if (todo.checked_ref) parts.push('已核对 '+todo.checked_ref);
  if (todo.priority !== null) parts.push(todo.priority);
  if (todo.milestone_id) parts.push('里程碑 ' + todo.milestone_id);
  return `- ${parts.join(' · ')}`;
}

function blockerLine(blocker: BlockerRow): string {
  return `- ${[blocker.id, oneLine(blocker.text), BLOCKER_KIND_LABEL[blocker.kind],...(blocker.likely_handled_at ? ['可能已处理'] : []),...(blocker.checked_ref ? ['已核对 ' + blocker.checked_ref] : [])].join(' · ')}`;
}

function decisionLine(decision: DecisionRow): string {
  return `- ${[decision.id, day(decision.decided_at), oneLine(decision.text),...(decision.checked_ref ? ['已核对 ' + decision.checked_ref] : [])].join(' · ')}`;
}

function sessionText(session: SessionTag): string {
  return ['s:' + session.short_id, session.machine, session.agent_kind, session.effective_status, oneLine(session.title)].filter(Boolean).join(' · ');
}

export function contributionText(c: ProjectDetail['contributions'][number]): string {
  const parts = [c.id, c.session ? sessionText(c.session) : c.session_key, c.milestone_id ? '里程碑 ' + c.milestone_id : '整个项目'];
  if (c.ts_start) parts.push('观测开始 ' + c.ts_start);
  if (c.ts_end) parts.push('观测结束 ' + c.ts_end);
  parts.push('关联记录 ' + c.created_at, oneLine(c.actor));
  if (c.confidence !== null) parts.push('置信度 ' + c.confidence);
  if (present(c.summary)) parts.push(oneLine(c.summary));
  return parts.join(' · ');
}

/** The heading over a project's tombstones, also used where they sit next to a brief. */
export const TOMBSTONES_TITLE = '用户删除过（不要重建）';

function tombstoneLines(tombstones: ProjectDetail['tombstones']): string[] {
  return tombstones.map((x) => `- ${x.table}:${x.id} · ${oneLine(x.label)} · ${day(x.deleted_at)}`);
}

function eventLine(e: EventView): string {
  const parts = [`#${e.id}`, minute(e.occurred_at), e.actor, e.op];
  if (e.entity !== null) parts.push(e.entity);
  if (present(e.reason)) parts.push(oneLine(e.reason));
  const marks = (e.reverted_by !== null ? '（已被撤销）' : '') + (e.reverts !== null ? `（撤销 #${e.reverts}）` : '');
  return `- ${parts.join(' · ')}${marks} · event:${e.id} · 发生 ${e.occurred_at}${e.recorded_at !== e.occurred_at ? ' · 记录 ' + e.recorded_at : ''}`;
}

/**
 * The project's own fields, then its current milestone. Empty text fields are left out; the priority is always shown,
 * `未定` when it has none, so a reader (and the review, which fills it) can see that it is missing.
 */
function headLines(p: ProjectDetail, asOf?: Date): string[] {
  const stage = [`阶段：${STAGE_LABEL[p.stage]}`, `优先级：${p.priority ?? '未定'}`];
  if (p.merged_into !== null) stage.push(`已合并到：${p.merged_into}`);

  const lines = [`# ${oneLine(p.title)}`, `ID：${p.id}`, stage.join(' · ')];
  lines.push('建档 ' + p.created_at + ' · ' + oneLine(p.created_by) + (asOf ? ' · 读取 ' + asOf.toISOString() : ''));
  const taskCounts = { todo: 0, doing: 0, done: 0 };
  for (const t of p.todos) taskCounts[t.status]++;
  if (p.todos.length) lines.push(`任务状态：待做 ${taskCounts.todo} · 进行中 ${taskCounts.doing} · 已完成 ${taskCounts.done}`);
  if (p.milestones.length) {
    const m = p.milestones_progress;
    lines.push(`里程碑状态：待做 ${m.todo} · 进行中 ${m.doing} · 已完成 ${m.done}`);
  }
  if (present(p.summary)) lines.push(`一句话：${indented(p.summary)}`);
  if (present(p.why)) lines.push(`为什么：${indented(p.why)}`);
  if (present(p.done_criteria)) lines.push(`完成标准：${indented(p.done_criteria)}`);
  if (p.current_milestone !== null) {
    const m = p.current_milestone;
    lines.push(`当前里程碑：${m.id} · ${oneLine(m.title)}（${ITEM_STATUS_LABEL[m.status]}）${m.checked_ref ? ' · 已核对 ' + m.checked_ref : ''}`);
  }
  return lines;
}

// ---- renderers ---------------------------------------------------------------------------------------------------

function limited<T>(rows: readonly T[], limit: number, render: (row: T) => string) {
  const lines = rows.slice(0, limit).map(render);
  if (rows.length > limit) lines.push(`- …另有 ${rows.length - limit} 条未列出`);
  return lines;
}

function questionLine(q: ProjectDetail['pending_questions'][number]) {
  return `- question:${q.id} · ${oneLine(q.prompt)}${q.about_blocker ? ' · 阻塞 ' + q.about_blocker : ''}`;
}

/** A bounded briefing; callers that already list portfolio-wide questions can omit them here. */
export function renderBrief(p: ProjectDetail, { asOf, includeQuestions = true }: { asOf?: Date; includeQuestions?: boolean } = {}): string {
  return [
    ...headLines(p, asOf),
    ...section('未完成 todo', limited(p.open_todos, BRIEF_TODOS, todoLine)),
    ...section('未解决阻塞', limited(p.open_blockers, 10, blockerLine)),
    ...section('待回答问题', includeQuestions ? limited(p.pending_questions, 3, questionLine) : []),
    ...section('最近决策', limited(p.decisions, BRIEF_DECISIONS, decisionLine)),
    ...section('活跃 session', limited(p.active_sessions, 10, (s) => '- ' + sessionText(s))),
  ].join('\n');
}

/** The complete current work breakdown, with its archived sources read on demand by pm_get_project. */
export function renderProjectMarkdown(p: ProjectDetail, context: { sources?: ProjectSources; asOf?: Date } = {}): string {
  const { sources, asOf } = context;
  function workRecord(table: string, item: TodoRow | BlockerRow | DecisionRow | ProjectDetail['milestones'][number], line: string) {
    const refs = [...('evidence' in item ? item.evidence : []), ...(sources?.work_evidence[table + ':' + item.id] ?? [])];
    if (item.checked_ref && sources?.evidence_sessions[item.checked_ref]) refs.push(item.checked_ref);
    return [line + ' · ' + recordDetails(item).join(' · '), ...evidenceLines(refs, sources)];
  }
  return [
    ...headLines(p, asOf),
    ...section('里程碑', p.milestones.flatMap(m => workRecord('milestones', m,
      `- ${[m.id, oneLine(m.title), ITEM_STATUS_LABEL[m.status], ...(m.checked_ref ? ['已核对 ' + m.checked_ref] : [])].join(' · ')}`))),
    ...section('todo', p.todos.flatMap(t => workRecord('todos', t, todoLine(t)))),
    ...section('未解决阻塞', p.open_blockers.flatMap(b => workRecord('blockers', b, blockerLine(b)))),
    ...section('已解除阻塞', p.blockers.filter(b => b.status === 'cleared').flatMap(b =>
      workRecord('blockers', b, blockerLine(b) + (b.cleared_at ? ' · 解除 ' + b.cleared_at : '')))),
    ...section('待回答问题', p.pending_questions.flatMap(q => [
      questionLine(q) + ' · ' + recordDetails(q).join(' · '),
      ...(q.context ? ['  背景：' + oneLine(q.context)] : []), ...evidenceLines(q.evidence, sources),
    ])),
    ...section('决策', p.decisions.flatMap(d => workRecord('decisions', d, decisionLine(d) + ' · 决定 ' + d.decided_at))),
    ...section('活跃 session', p.active_sessions.map(s => '- ' + sessionText(s))),
    ...section('贡献记录', p.contributions.map(c => '- ' + contributionText(c))),
    ...section(TOMBSTONES_TITLE, tombstoneLines(p.tombstones)),
    ...section('最近事件', p.events.slice(0, MARKDOWN_EVENTS).map(eventLine)),
    ...(p.events.length > MARKDOWN_EVENTS ? [`仅列出最新入账的 ${MARKDOWN_EVENTS} 条事件；pm_timeline 可按发生时间查询。`] : []),
  ].join('\n');
}

/** What the user deleted or unlinked from a project, one line each; empty when there is nothing. */
export function renderTombstones(tombstones: ProjectDetail['tombstones']): string {
  return tombstoneLines(tombstones).join('\n');
}

/**
 * One line per card, for the digester to guess which project a conversation belongs to and the curator to avoid
 * duplicates. The caller decides which cards to pass; the first field is the id.
 */
export function renderProjectIndex(cards: ProjectCard[]): string {
  return cards
    .map((c) => {
      const summary = present(c.summary) ? oneLine(c.summary) : '-';
      const chars = Array.from(summary);
      const cut = chars.length > INDEX_SUMMARY_CHARS ? `${chars.slice(0, INDEX_SUMMARY_CHARS).join('')}…` : summary;
      return `- ${[c.id, oneLine(c.title), STAGE_LABEL[c.stage], c.priority ?? '-', cut].join(' · ')}`;
    })
    .join('\n');
}
