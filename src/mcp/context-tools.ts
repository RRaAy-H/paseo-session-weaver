import type { DatabaseSync } from 'node:sqlite';

import type { ToolUsage } from '../server/tool-storage.ts';
import { explicitItem, explicitTurn, type Upstream } from '../context/upstream.ts';
import { z } from 'zod';

import { ContextAddressError, parseAddress, parseChapterAddress } from '../context/address.ts';
import { markOverviewRead, readOverview, readSession, readTurn, ISOLATED_TEXT, REFUSAL_NOTE, resolveSession } from '../context/read.ts';
import type { SessionContext } from '../context/read.ts';
import { getSessionMap, readChapter } from '../context/session-map.ts';
import type { Chapter } from '../context/session-map.ts';
import type { DomainDeps } from '../domain/types.ts';
import type { SourceConfig } from '../server/coverage.ts';
import { searchContext } from '../server/search.ts';
import { oneLine } from '../understand/render.ts';
import type { ToolDef } from '../understand/tool-def.ts';
import { defineTool } from './define-tool.ts';

const OVERVIEW_SECTION_CHARS = 330;
const MOMENT_LABEL = { decision: '决定', result: '结果', failure: '失败', pivot: '转向' };

function formatBytes(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${Number(size.toFixed(1))} ${units[unit]}`;
}

export type OverviewSources = { config: SourceConfig; startedAt: Date; upstream?: Upstream; toolUsage?: () => ToolUsage | undefined };

export function searchTool(db: DatabaseSync): ToolDef {
  const defaultLimit = 20;
  const maxLimit = 100;
  const labels = { project: '项目', milestone: '里程碑', todo: 'todo', decision: '决策', blocker: '阻塞', module_item: '模块条目', digest: '摘要', message: '消息' };
  return defineTool(
    {
      name: 'pm_search',
      description: '检索账本、摘要和对话。可按项目、session 或来源范围收窄结果，按最新时间列出片段。消息地址可以直接交给 pm_get_turn。',
      input: {
        query: z.string().trim().min(1),
        limit: z.number().optional(),
        scope: z.enum(['all', 'ledger', 'digests', 'messages']).optional(),
        project_id: z.string().optional(),
        session: z.string().optional(),
      },
    },
    (args) => {
      const sessionKey = args.session ? resolveSession(db, args.session.replace(/^s:/, '')).key : undefined;
      const hits = searchContext(db, args.query, {
        limit: Math.min(maxLimit, Math.max(1, Math.floor(args.limit ?? defaultLimit))),
        scope: args.scope ?? 'all',
        projectId: args.project_id,
        sessionKey,
      });
      const title = db.prepare('SELECT title FROM projects WHERE id=?');
      return {
        text:
          hits
            .map(
              (h) =>
                `- ${labels[h.kind]} · ${h.project_id ? oneLine(String(title.get(h.project_id)?.title ?? '')) + '（' + h.project_id + '） · ' : ''}${oneLine(h.snippet)} · ${h.ref}${h.source_ref && h.source_ref !== h.ref ? ' · ' + h.source_ref : ''}`,
            )
            .join('\n') || '没有匹配的内容',
      };
    },
  );
}

export function sessionTools(db: DatabaseSync, deps: DomainDeps, background: boolean, inspected?: Set<string>, upstream?: Upstream): ToolDef[] {
  return [
    defineTool(
      {
        name: background ? 'get_session' : 'pm_get_session',
        description: '按 session 地址或短 ID 查看会话概要（目标、状态、下一步和各章节，每条陈述后面是它依据的回合地址），其后是回合大纲。先读概要，要细节再将回合地址交给 pm_get_turn；可用 before 向前翻页。给章节地址（s:…#c3）时只返回那一章和它的回合大纲。',
        input: {
          session: z.string().min(1),
          before: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(100).optional(),
        },
      },
      (args) => {
        const cited = (label: string, statement: { text: string; sources: string[] }) => `${label}：${oneLine(statement.text)} · ${statement.sources.join(' ')}`;
        const chapterLines = (c: Chapter): string[] => [
          `第 ${c.position} 章 · ${oneLine(c.title)} · ${c.started_at ?? '?'}–${c.ended_at ?? '?'}${c.closed ? '' : ' · 未结束'} · ${c.first_turn} 至 ${c.last_turn}`,
          '  ' + cited('要求', c.asked),
          '  ' + cited('结果', c.outcome),
          ...c.key_moments.map((m) => `  - ${MOMENT_LABEL[m.kind]}：${oneLine(m.text)} · ${m.turn}`),
        ];
        const turnLine = (t: SessionContext['turns'][number]): string =>
          `- ${t.ts_start ?? '?'}–${t.ts_end ?? '?'} · ${oneLine(t.user)} → ${oneLine(t.assistant) || '—'} · 工具 ${t.tool_calls}/失败 ${t.tool_failures}${t.in_progress ? ' · 进行中' : ''}${t.refused ? ' · ' + (background ? ISOLATED_TEXT : REFUSAL_NOTE) : ''} · ${t.address}`;

        // A chapter address opens the layer below that chapter: its own lines, then its turns.
        const cites = parseChapterAddress(args.session);
        if (cites) {
          const found = readChapter(db, deps.now(), cites.session, cites.chapter, background);
          if (!found) throw new ContextAddressError(`找不到章节：${args.session}`);
          return {
            text: [
              `${found.session_title} · ${found.session}`,
              ...chapterLines(found.chapter),
              ...found.turns.map(turnLine),
              ...(found.earlier ? [`这一章更早还有 ${found.earlier} 回合，用 pm_get_session 传 before=${found.turns[0].n} 翻看 · ${found.session}`] : []),
            ].join('\n'),
          };
        }

        const addr = parseAddress(args.session.startsWith('s:') ? args.session : 's:' + args.session);
        if (addr.kind !== 'session') throw new ContextAddressError('需要 session 地址');
        const s = readSession(db, deps.now(), addr.session, args, background);
        const lines = [`${s.title} · ${s.machine} · ${s.status} · ${s.projects.join('、') || '未归属'} · ${s.address}`];
        const map = getSessionMap(db, deps.now(), s.key);
        if (map.header) {
          lines.push(cited('目标', map.header.goal), cited('状态', map.header.state));
          if (map.header.next) lines.push(cited('下一步', map.header.next));
        }
        for (const c of map.chapters) lines.push(...chapterLines(c));
        if (map.chapters.length && map.turns_behind) lines.push(`概要截至回合 ${map.as_of_turn}，之后的 ${map.turns_behind} 回合只在下面的大纲里 · ${s.address}`);
        // The card is the older, unsourced form of the header; it stays for sessions that have no map yet.
        if (s.card && !map.header)
          lines.push(
            `目标：${s.card.goal} · 状态：${s.card.state} · 等待：${s.card.waiting_on ?? '—'} · 下一步：${s.card.next ?? '—'} · 备注：${s.card.note ?? '—'} · 截至回合 ${s.card_as_of_turn ?? '—'}，落后 ${s.card_lag ?? '—'} · ${s.address}`,
          );
        if (s.no_turn_index)
          lines.push(
            '没有回合索引',
            ...s.digests.map((d) => `${d.ts_end ?? ''} · ${oneLine(d.json ?? '').slice(0, 200)} · digest:${d.id}`),
          );
        lines.push(...s.turns.map(turnLine));
        if (s.earlier_digests) lines.push(`还有 ${s.earlier_digests} 份更早摘要，传 before=${s.digests.at(-1)!.id} · ${s.address}`);
        if (s.earlier) lines.push(`更早还有 ${s.earlier} 回合，传 before=${s.turns[0].n} · ${s.address}`);
        return { text: lines.join('\n') };
      },
    ),
    defineTool(
      {
        name: background ? 'get_turn' : 'pm_get_turn',
        description: '按回合地址读取消息全文和每次工具调用的概要。每行末尾的条目地址可以直接交给 pm_read_raw 分页读取原文。',
        input: { turn: z.string() },
      },
      async (args) => {
        const a = parseAddress(args.turn);
        if (a.kind !== 'turn') throw new ContextAddressError('需要回合地址');
        const turn = readTurn(db, a.session, a.turn, background);
        if (!background) await explicitTurn(db, a.session, a.turn, turn, upstream);
        if (turn.items.some((i) => !i.refused)) inspected?.add(turn.address);
        return {
          text: turn.items
            .map(
              (i) =>
                `- ${i.kind} · ${i.tool ? `${i.tool.name} ${oneLine(i.tool.input)} · ${i.tool.status} · exit=${i.tool.exit_code ?? '—'}` : i.text}${i.detail ? '\n' + i.detail : ''}${!background && i.refused ? ' · ' + REFUSAL_NOTE : ''} · ${i.address}`,
            )
            .join('\n'),
        };
      },
    ),
  ];
}

export function contextTools(db: DatabaseSync, deps: DomainDeps, reader: string, sources?: OverviewSources, language: 'en' | 'zh' = 'zh'): ToolDef[] {
  return [
    defineTool(
      {
        name: 'pm_overview',
        description: '查看盲区、待处理、正在运行的会话与自本把 key 上次读取以来的变化。用行末 session 地址继续调用 pm_get_session。',
        input: {},
      },
      () => {
        const now = deps.now();
        const overview = readOverview(db, now, reader, sources, language);
        const usage = sources?.toolUsage?.();
        const hosts = sources?.config.paseoHostSelection?.();
        const noneSelected = hosts?.selected.length === 0;
        const unselected = hosts ? hosts.total - hosts.selected.length : 0;
        const english = language === 'en';
        const parts = english ? [
          ['Coverage', [
            ...(noneSelected ? ['Select collection hosts in settings.'] : []),
            `${overview.undigested} sessions awaiting digests, ${overview.refusals} refused windows`,
            ...(usage ? [`Tool details: ${formatBytes(usage.used)} of ${formatBytes(usage.limit)}, oldest ${usage.oldest ?? 'none'}${usage.blocked ? ' (over limit after cleanup)' : ''}`] : []),
            ...overview.sources.map(s => `${s.id} · ${s.state} · ${s.last_sync ?? 'never synced'}`),
            `${overview.healthySources} healthy sources`,
          ], 'Open Task Manager settings → Sources'],
          ['Inbox', overview.pending.map(p => `${p.since ?? ''} · ${oneLine(p.text).slice(0, 90)} · ${p.ref}`), 'Open Inbox'],
          ['Running', overview.running.map(s => `${s.machine} · ${s.projects.join(', ') || 'No project'} · Turn ${s.turn ?? '—'} · ${s.age_ms === null ? 'Start unknown' : Math.floor(s.age_ms / 1000) + 's since turn start'} · ${oneLine(s.user)} · ${s.address}`), 'Use pm_list_sessions'],
          ['Since last visit', overview.changes.map(c => `${c.stages} stage changes, ${c.decisions} decisions, ${c.completed_todos} tasks completed, ${c.new_blockers} blockers opened, ${c.cleared_blockers} cleared · ${oneLine(c.project_title)} · ${c.project_id}`), 'Use pm_timeline'],
        ] as const : [
          [
            '盲区',
            [
              ...(noneSelected ? ["还没有打开任何机器的采集，在插件设置的'机器'一节打开"] : []),
              `待摘要会话 ${overview.undigested}，拒摘窗口 ${overview.refusals}`,
              ...(usage ? [`工具详情 ${formatBytes(usage.used)} / ${formatBytes(usage.limit)}，最早保留 ${usage.oldest ?? '无'}${usage.blocked ? '；已处理的详情清完仍超限，请调高上限' : ''}`] : []),
              ...overview.sources.map((s) => `${s.id} · ${s.state} · ${s.last_sync ?? '未同步'}`),
              ...(noneSelected ? [] : [`${overview.sources.length ? '其余 ' : ''}${overview.healthySources} 个来源正常`]),
            ],
            '查看来源覆盖页',
          ],
          ['待处理', overview.pending.map((p) => `${p.since ?? ''} · ${oneLine(p.text).slice(0, 90)} · ${p.ref}`), '查看 Inbox'],
          [
            '正在运行',
            overview.running.map(
              (s) =>
                `${s.machine} · ${s.projects.join('、') || '未归属'} · 回合 ${s.turn ?? '—'} · ${s.age_ms === null ? '回合开始时间未知' : '距回合开始 ' + Math.floor(s.age_ms / 1000) + ' 秒'} · ${oneLine(s.user)} · ${s.address}`,
            ),
            '调用 pm_list_sessions',
          ],
          [
            '自上次以来',
            overview.changes.map(
              (c) =>
                `阶段 ${c.stages}，新决策 ${c.decisions}，完成 todo ${c.completed_todos}，新阻塞 ${c.new_blockers}，解除 ${c.cleared_blockers} · ${oneLine(c.project_title)} · ${c.project_id}`,
            ),
            '调用 pm_timeline',
          ],
        ] as const;
        const text = parts
          .map(([title, lines, more]) => {
            const footer = (title === 'Coverage' || title === '盲区') && unselected > 0
              ? english ? `\n- ${unselected} hosts excluded` : `\n- 另有 ${unselected} 台机器未打开采集` : '';
            let section = title;
            let shown = 0;
            for (const line of lines) {
              if (section.length + line.length + footer.length > OVERVIEW_SECTION_CHARS) break;
              section += '\n- ' + line;
              shown++;
            }
            if (shown < lines.length) section += english ? `\n${lines.length - shown} more. ${more}.` : `\n省略 ${lines.length - shown} 条，${more}`;
            return lines.length ? section + footer : section + (english ? '\nNone' : '\n无');
          })
          .join('\n\n');
        markOverviewRead(db, reader, now, overview.last_event_id);
        return { text };
      },
    ),
    ...sessionTools(db, deps, false, undefined, sources?.upstream),
    defineTool(
      {
        name: 'pm_read_raw',
        description: '按条目地址和 offset 读取原文，每页最多 4000 字符。内容已截断时标注保留长度，原文不在库里时提供上游指针。',
        input: { item: z.string(), offset: z.number().int().nonnegative().optional() },
      },
      async (args) => {
        const a = parseAddress(args.item);
        if (a.kind !== 'item') throw new ContextAddressError('需要条目地址');
        const raw = await explicitItem(db, a.session, a.turn, a.item, args.offset ?? 0, sources?.upstream);
        const truncations: string[] = [];
        if (raw.truncated && 'input' in raw.truncated) {
          for (const [section, cut] of [['输入', raw.truncated.input], ['输出', raw.truncated.output]] as const) {
            if (cut) truncations.push(`${section}采集截断：原长 ${cut.original_chars}，保留 ${cut.kept_chars}`);
          }
        } else if (raw.truncated) {
          truncations.push(`采集截断：原长 ${raw.truncated.original_chars}，保留 ${raw.truncated.kept_chars}`);
        }
        return {
          text: [
            raw.text,
            raw.refused ? REFUSAL_NOTE : null,
            raw.missing ? JSON.stringify(raw.pointer) : null,
            ...truncations,
            `共 ${raw.total} 字符${raw.next_offset !== null ? `，还有 ${raw.total - raw.next_offset}，传 offset=${raw.next_offset}` : ''} · ${raw.address}`,
          ]
            .filter(Boolean)
            .join('\n'),
        };
      },
    ),
  ];
}
