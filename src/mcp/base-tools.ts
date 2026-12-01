import type { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

import { getEvidence } from '../domain/evidence.ts';
import { execute } from '../domain/execute.ts';
import { MODULE_IDS } from '../domain/modules/definition.ts';
import type { Language, ModuleId } from '../domain/modules/definition.ts';
import { briefing, homeLines, USER_READER } from '../domain/modules/home.ts';
import type { HomeLine } from '../domain/modules/home.ts';
import { readAreas } from '../domain/modules/ops.ts';
import { getModuleItems, getProjectBoard, listBoardSessions } from '../domain/modules/read.ts';
import type { BoardSession, Health, SessionCounts } from '../domain/modules/read.ts';
import { MODULES, slotOf, TEMPLATES } from '../domain/modules/templates.ts';
import type { OpName } from '../domain/ops.ts';
import type { DomainDeps } from '../domain/types.ts';
import type { SessionBucket } from '../server/session-bucket.ts';
import { minute, oneLine } from '../understand/render.ts';
import type { ToolDef, ToolOutput } from '../understand/tool-def.ts';
import { defineTool } from './define-tool.ts';

// The base over MCP, one layer per tool so a reader goes down a step at a time: the briefing, the home lines, one
// project's board, one module, then the session map (`pm_get_session`) and the turns under it. Every line ends in what
// the next tool takes. Labels are English, as on the board; sentences the code writes follow the reader's language.

/** The actor of what the user's own assistant writes: an AI under every rule of the operation layer, and not the curator. */
export const STEWARD_ACTOR = 'ai:steward';

const HEALTH: Record<Health, string> = { needs_you: 'needs you', moving: 'moving', quiet: 'quiet' };
const BUCKET: Record<SessionBucket, string> = { needs_input: 'needs input', failed: 'failed', review: 'to review', running: 'running', done: 'idle' };

/** The sessions that are not idle, as `2 needs input, 1 running`; empty when there are none. */
function sessionCounts(counts: SessionCounts): string {
  return (['needs_input', 'failed', 'review', 'running'] as const).flatMap((bucket) => (counts[bucket] > 0 ? [`${counts[bucket]} ${BUCKET[bucket]}`] : [])).join(', ');
}

function sessionLine(session: BoardSession): string {
  return `- ${BUCKET[session.bucket]}${session.reason ? ` (${oneLine(session.reason)})` : ''} · ${oneLine(session.title)} · since ${minute(session.since)} · ${session.address}`;
}

/** An item in one line: its headline, then its other fields that hold something. */
function itemText(module: ModuleId, slot: string, content: Record<string, unknown>): string {
  const { headline } = slotOf(module, slot)!;
  const others = Object.entries(content)
    .filter(([field, value]) => field !== headline && value !== null && !(Array.isArray(value) && value.length === 0))
    .map(([field, value]) => `${field}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
  return [String(content[headline]), ...others].map(oneLine).join(' · ');
}

/** `<project id>/<module id>`, the address a board line gives a module. */
function parseModuleAddress(text: string): { project: string; module: ModuleId } | null {
  const cut = text.lastIndexOf('/');
  const module = z.enum(MODULE_IDS).safeParse(text.slice(cut + 1));
  return cut > 0 && module.success ? { project: text.slice(0, cut), module: module.data } : null;
}

const NOT_A_MODULE: ToolOutput = { text: 'module must be <project id>/<module id>, as the lines of pm_board end', isError: true };

function projectNotFound(id: string): ToolOutput {
  return { text: `project ${id} not found; ids come from pm_home`, isError: true };
}

const AREA_INPUT = { area: z.string().optional().describe('only projects of this area; the areas are listed by pm_home') };

/** The layered reads. Nothing here writes: the briefing counts from the user's last visit without marking one. */
export function baseTools(db: DatabaseSync, deps: DomainDeps, language: Language = 'zh'): ToolDef[] {
  const say = (en: string, zh: string): string => (language === 'en' ? en : zh);
  const unknownArea = (area: string | undefined): ToolOutput | null => {
    const areas = readAreas(db);
    return area === undefined || areas.includes(area) ? null : { text: `no area ${JSON.stringify(area)}; areas: ${areas.join(', ') || 'none'}`, isError: true };
  };

  return [
    defineTool(
      {
        name: 'pm_briefing',
        description:
          '只读，第一步读它：此刻最值得知道的几件事，每件一句、已排序（先是等用户处理的会话，再是自用户上次查看以来位置变了的项目，最后是沉寂的重点项目）。每行末尾是项目 id，交给 pm_board 往下看；不属于任何项目的会话给的是会话地址，交给 pm_get_session。不够再用 pm_home 看全部项目。',
        input: AREA_INPUT,
      },
      (args) => {
        const refused = unknownArea(args.area);
        if (refused) return refused;
        const now = deps.now();
        const brief = briefing(db, now, { area: args.area, reader: USER_READER }, language);
        if (brief.items.length === 0) return { text: say('Nothing needs you and no position changed. pm_home lists every project.', '没有等你处理的事，也没有位置变化。pm_home 列出全部项目。') };
        // An item about sessions of no project has no project to open: it leads to the one waiting longest.
        const lines = brief.items.map((item) => `- ${item.sentence} · ${item.project_id ?? listBoardSessions(db, now, null)[0].address}`);
        if (brief.omitted > 0) lines.push(say(`${brief.omitted} more not listed; pm_home lists every project.`, `还有 ${brief.omitted} 条没有列出；pm_home 列出全部项目。`));
        return { text: lines.join('\n') };
      },
    ),
    defineTool(
      {
        name: 'pm_home',
        description:
          '只读：主页，每个未结束的项目一行：优先级 · 标题 · 模板 · 健康度 · 位置 · 一句话状态 · 下一步 · 各状态的会话数 · 领域 · 最近活动时间 · 项目 id。Focus（P0、P1）在前，Later 在后；末尾是不属于任何项目的会话和已结束项目的数量。把行末的项目 id 交给 pm_board。',
        input: AREA_INPUT,
      },
      (args) => {
        const refused = unknownArea(args.area);
        if (refused) return refused;
        const now = deps.now();
        const home = homeLines(db, now, { area: args.area }, language);
        const row = (line: HomeLine): string => {
          const parts = [
            line.priority ?? '-',
            line.title,
            line.template === null ? 'no template' : TEMPLATES[line.template].label,
            HEALTH[line.health],
            line.position,
            line.sentence,
            line.next_step === null ? null : `next: ${line.next_step}`,
            sessionCounts(line.sessions) || null,
            line.area === null ? null : `area ${line.area}`,
            `active ${minute(line.last_activity_at)}`,
          ];
          return `- ${parts.flatMap((part) => (part === null ? [] : [oneLine(part)])).join(' · ')} · ${line.project_id}`;
        };
        const areas = readAreas(db);
        const lines = [
          ...(areas.length > 0 ? [`Areas: ${areas.join(', ')}`] : []),
          ...(['focus', 'later'] as const).flatMap((tier) => {
            const rows = home.lines.filter((line) => line.tier === tier).map(row);
            return rows.length > 0 ? [tier === 'focus' ? 'Focus' : 'Later', ...rows] : [];
          }),
        ];
        if (home.no_project !== null) {
          const unlinked = listBoardSessions(db, now, null);
          if (unlinked.length > 0) lines.push(`No project · ${HEALTH[home.no_project.health]} · ${sessionCounts(home.no_project.sessions) || 'idle sessions'} · ${unlinked[0].address}`);
        }
        if (home.closed > 0) lines.push(`Closed: ${home.closed} · pm_list_projects include_closed=true`);
        return { text: lines.join('\n') || say('No open projects.', '没有未结束的项目。') };
      },
    ),
    defineTool(
      {
        name: 'pm_board',
        description:
          '只读：一个项目的页面。第一行是项目的状态（模板、优先级、健康度、位置）；其后按模板的固定顺序列出各模块，每个模块下是它的列表和界面上显示的那几条（折叠线以下、已完成、被取代的只给数量）。Sessions 模块列出等用户处理和正在运行的会话。条目行末是条目 id，模块和列表行末是模块地址（项目 id/模块 id），交给 pm_module 看这个模块的全部条目和出处；会话地址交给 pm_get_session。',
        input: { project_id: z.string().min(1).describe('a project id from pm_home or pm_briefing') },
      },
      (args) => {
        const now = deps.now();
        const board = getProjectBoard(db, now, args.project_id, language);
        if (board === null) return projectNotFound(args.project_id);
        const { project } = board;
        const lines = [
          `${[
            project.title,
            project.template === null ? 'no template' : TEMPLATES[project.template].label,
            `${project.priority ?? 'no priority'}${project.priority_locked ? ' (set by the user)' : ''}`,
            project.stage,
            ...(project.area === null ? [] : [`area ${project.area}`]),
            HEALTH[board.health],
            ...(board.position === null ? [] : [board.position]),
            `updated ${minute(board.updated_at)}`,
          ].map(oneLine).join(' · ')} · ${project.id}`,
        ];
        if (project.template_remark) {
          lines.push(`Now looks like ${TEMPLATES[project.template_remark.template].label}: ${oneLine(project.template_remark.reason)} · ${project.id}`);
        }
        for (const module of board.modules) {
          const address = `${project.id}/${module.id}`;
          lines.push(`${module.label}: ${module.question} · ${address}`);
          if (module.id === 'sessions') lines.push(...listBoardSessions(db, now, project.id).filter((session) => session.bucket !== 'done').map((session) => `  ${sessionLine(session)}`));
          for (const slot of module.slots) {
            const folded = [
              ...(slot.below_line > 0 ? [`${slot.below_line} below the line`] : []),
              ...(slot.done > 0 ? [`${slot.done} done`] : []),
              ...(slot.superseded > 0 ? [`${slot.superseded} superseded`] : []),
              ...(slot.archived > 0 ? [`${slot.archived} archived`] : []),
            ];
            lines.push(`  ${[`${slot.label} [${slot.id}]`, `shows ${slot.cap}`, ...folded].join(' · ')} · ${address}`);
            for (const item of slot.shown) {
              lines.push(`  - ${itemText(module.id, slot.id, item.content)}${item.locks.length > 0 ? ` · locked ${item.locks.join(', ')}` : ''} · sources ${item.source_count} · ${item.id}`);
            }
          }
        }
        return { text: lines.join('\n') };
      },
    ),
    defineTool(
      {
        name: 'pm_module',
        description:
          '只读：一个项目的一个模块里的全部条目，含折叠线以下的、已完成的、被取代的、搁置的和用户删除过的。module 填 pm_board 行末给出的模块地址（项目 id/模块 id）。每个列表先给它的字段（带 * 的是标题字段）；每条条目一行：状态 · 内容 · 用户锁定的字段 · 谁在哪天写的 · 条目 id · 出处地址。出处是章节（s:…#c3）或回合的交给 pm_get_session、pm_get_turn，是 chunk:、digest:、event: 的交给 pm_get_source。',
        input: { module: z.string().describe('<project id>/<module id>, as the lines of pm_board end') },
      },
      (args) => {
        const named = parseModuleAddress(args.module);
        if (named === null) return NOT_A_MODULE;
        const project = db.prepare('SELECT title FROM projects WHERE id = ? AND deleted_at IS NULL').get(named.project) as { title: string } | undefined;
        if (project === undefined) return projectNotFound(named.project);
        const definition = MODULES[named.module];
        const lines = [`${definition.label}: ${definition.question} · ${oneLine(project.title)} · ${args.module}`];
        if (named.module === 'sessions') lines.push(...listBoardSessions(db, deps.now(), named.project).map(sessionLine));
        for (const list of getModuleItems(db, named.project, named.module)) {
          const slot = slotOf(named.module, list.id)!;
          const fields = Object.keys(slot.fields.shape).map((field) => (field === slot.headline ? `${field}*` : field));
          lines.push(`${list.label} [${list.id}] · shows ${list.cap}${slot.isHardCap ? ' and holds no more' : ''} · fields ${fields.join(', ')} · ${args.module}`);
          const states = [
            ...list.active.map((item, index) => ({ item, state: index < list.cap ? 'shown' : 'below the line' })),
            ...list.done.map((item) => ({ item, state: `done ${minute(String(item.ended_at))}` })),
            ...list.superseded.map((item) => ({ item, state: `superseded, held until ${minute(String(item.ended_at))}` })),
            ...list.archived.map((item) => ({ item, state: 'archived' })),
            ...list.deleted.map((item) => ({ item, state: `deleted by the user ${minute(item.deleted_at)}` })),
          ];
          for (const { item, state } of states) {
            lines.push(
              `- ${[
                state,
                itemText(named.module, list.id, item.content),
                ...(item.locks.length > 0 ? [`locked ${item.locks.join(', ')}`] : []),
                `${item.created_by} ${item.created_at.slice(0, 10)}`,
                item.id,
                ...(item.sources.length > 0 ? [item.sources.join(' ')] : []),
              ].join(' · ')}`,
            );
          }
        }
        return { text: lines.join('\n') };
      },
    ),
    defineTool(
      {
        name: 'pm_get_source',
        description:
          '只读：打开一个不是会话地址的出处。chunk:<id> 是一段采集到的原文或一条 pm_report 上报；digest:<id> 是一份摘要；event:<id> 是看板上的一次改动（谁、何时、为什么、依据什么）。会话、章节和回合地址（s:…）用 pm_get_session、pm_get_turn。',
        input: { address: z.string().describe('chunk:<id>, digest:<id> or event:<id>') },
      },
      (args) => {
        const event = /^event:([1-9]\d*)$/.exec(args.address);
        if (event) {
          const row = db.prepare('SELECT id, occurred_at, actor, op, entity, reason, evidence, project_id FROM events WHERE id = ?').get(Number(event[1])) as
            | { id: number; occurred_at: string; actor: string; op: string; entity: string | null; reason: string | null; evidence: string; project_id: string | null }
            | undefined;
          if (row === undefined) return { text: `${args.address} not found`, isError: true };
          const parts = [`event:${row.id}`, row.actor, row.op, ...(row.entity ? [row.entity] : []), ...(row.reason ? [oneLine(row.reason)] : []), minute(row.occurred_at)];
          return { text: `${parts.join(' · ')}${row.project_id ? ` · ${row.project_id}` : ''}\nevidence · ${(JSON.parse(row.evidence) as string[]).join(' ') || 'none'}` };
        }
        // A line citation (`chunk:12#L40`) opens its chunk.
        const source = getEvidence(db, deps.now(), args.address.split('#', 1)[0]);
        if (source === null || source.kind === 'turn') return { text: `${args.address} is not a chunk, digest or event we hold; session addresses go to pm_get_session`, isError: true };
        const from = source.session ? `${oneLine(source.session.title)} · s:${source.session.short_id}` : 'no session';
        if (source.kind === 'digest') {
          return { text: [`digest · ${source.ts_start ?? '?'} to ${source.ts_end ?? '?'} · ${from}`, oneLine(JSON.stringify(source.digest)), `chunks · ${source.chunks.map((chunk) => `chunk:${chunk.id}`).join(' ') || 'none'}`].join('\n') };
        }
        const [chunk] = source.chunks;
        return { text: [`${chunk.kind === 'report' ? 'report' : 'excerpt'} · ${chunk.ts_end ?? '?'} · ${from}`, chunk.text, ...(chunk.truncated ? ['(cut: the text is longer)'] : [])].join('\n') };
      },
    ),
  ];
}

const WRITE_INPUT = {
  sources: z.array(z.string()).min(1).describe('what this rests on: addresses you read with these tools (a chapter s:…#c3, a turn s:…#12, chunk:<id>, event:<id>)'),
  reason: z.string().describe('one sentence: why'),
};
const MODULE_INPUT = { module: z.string().describe('<project id>/<module id>, as the lines of pm_board end'), list: z.string().describe('the list id, in brackets on its line') };

/**
 * The writes of the user's own assistant: add, edit, rank, complete, each run as `STEWARD_ACTOR` through the operation
 * layer, so the user's locks, deletions and caps hold. Deleting, clearing and restoring are the user's alone and have
 * no tool. A work agent gets none of these: its one write is `pm_report`.
 */
export function stewardTools(db: DatabaseSync, deps: DomainDeps): ToolDef[] {
  const apply = (op: OpName, module: { project: string; module: ModuleId }, args: Record<string, unknown>, given: { sources: string[]; reason: string }): ToolOutput => {
    const result = execute(db, deps, { op, args: { project: module.project, ...args }, actor: STEWARD_ACTOR, reason: given.reason, evidence: given.sources });
    if (result.status !== 'applied') return { text: result.status === 'rejected' ? `rejected · ${result.code}: ${result.message}` : `not applied: ${result.status}`, isError: true };
    const parts = result.event_id === null ? ['unchanged'] : ['applied', `event:${result.event_id}`];
    return { text: `${[...parts, ...(result.id ? [result.id] : [])].join(' · ')} · ${module.project}/${module.module}` };
  };
  const moduleOf = (item: string): { project: string; module: ModuleId } | undefined =>
    db.prepare('SELECT project_id AS project, module FROM module_items WHERE id = ?').get(item) as { project: string; module: ModuleId } | undefined;
  const noItem = (item: string): ToolOutput => ({ text: `item ${item} not found; item ids end the lines of pm_board and pm_module`, isError: true });

  return [
    defineTool(
      {
        name: 'pm_add_item',
        description:
          '在一个模块的列表里新增一条。先用 pm_module 看这个列表的字段和已有条目：同一件事已经有条目就用 pm_edit_item 改它。content 按列表的字段填；rank 是它排在第几（0 最前），不给就排最后。不能删除、清空或恢复条目：那只有用户能做。',
        input: { ...MODULE_INPUT, content: z.record(z.string(), z.unknown()), rank: z.int().min(0).optional(), ...WRITE_INPUT },
      },
      ({ module, list, content, rank, ...given }) => {
        const named = parseModuleAddress(module);
        return named === null ? NOT_A_MODULE : apply('add_module_item', named, { module: named.module, slot: list, content, ...(rank === undefined ? {} : { rank }) }, given);
      },
    ),
    defineTool(
      {
        name: 'pm_edit_item',
        description: '修改一条已有的条目。content 只填要改的字段；用户锁定的字段不能改。带状态字段的列表（如 Path 的成果）做完了改状态字段。',
        input: { item: z.string().describe('an item id, as the item lines of pm_board and pm_module give'), content: z.record(z.string(), z.unknown()), ...WRITE_INPUT },
      },
      ({ item, content, ...given }) => {
        const module = moduleOf(item);
        return module === undefined ? noItem(item) : apply('edit_module_item', module, { id: item, content }, given);
      },
    ),
    defineTool(
      {
        name: 'pm_rank_items',
        description: '调整一个列表的顺序：ids 里的条目按给出的顺序排到最前，没列出的保持原有顺序跟在后面。用户排过的条目之间的先后不能改。',
        input: { ...MODULE_INPUT, ids: z.array(z.string()).min(1), ...WRITE_INPUT },
      },
      ({ module, list, ids, ...given }) => {
        const named = parseModuleAddress(module);
        return named === null ? NOT_A_MODULE : apply('rank_module_items', named, { module: named.module, slot: list, ids }, given);
      },
    ),
    defineTool(
      {
        name: 'pm_complete_item',
        description: '把一条做完的条目标为完成，移进历史。带状态字段的列表不能用它，用 pm_edit_item 改状态字段。',
        input: { item: z.string().describe('an item id, as the item lines of pm_board and pm_module give'), ...WRITE_INPUT },
      },
      ({ item, ...given }) => {
        const module = moduleOf(item);
        return module === undefined ? noItem(item) : apply('complete_module_item', module, { id: item }, given);
      },
    ),
  ];
}
