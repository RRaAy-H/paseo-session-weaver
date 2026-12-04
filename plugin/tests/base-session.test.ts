import type { PluginButton, PluginClientContext } from '@getpaseo/plugin/client';
import { expect, test } from 'vitest';

import { addressLabel, citedRange, sessionOf } from '../client/base/record-model.ts';
import { collectHostCounts, hostColor, matchesHostFilter, toggleHostSelection } from '../client/base/host-model.ts';
import { buildDirectAnchors, buildTurnAnchors, effectiveAnchorWeight, normalizeForMatch } from '../client/base/session-chat-jump.ts';
import {
  CHAPTER_TAG_PALETTE, chapterSummary, chapterTopicOf, collectChapterTopics, createWorkspaceAgentTracker, filterChaptersByTopic, followAgents, groupByTurn, liveRoadmapChildren, railDotOpacity, railTitleOpacity, roadmapChildren, shortTurn, shortTurnSpan, stamp, timeSpan, turnOf, turnSpan, type MapChapter, type SessionNode,
} from '../client/base/session-map-model.ts';
import { createFakeBase } from '../preview/fake-base.ts';
import { baseMapQueue, baseSessionMap } from '../shared/base.ts';
import { boardSessionMaps } from '../shared/board-writes.ts';

const CLOCK = new Date('2026-12-01T09:30:00Z');
// Built from local parts, so the expected text holds in any time zone.
const local = (month: number, day: number, hours: number, minutes: number, year = 2026): string => new Date(year, month - 1, day, hours, minutes).toISOString();
const NOW = new Date(2026, 11, 1, 9, 30).getTime();

test('a moment is written as the mockups write it, with the year only when it is not this one', () => {
  expect(stamp(local(11, 28, 9, 15), NOW)).toBe('28 Nov 09:15');
  expect(stamp(local(12, 30, 23, 5, 2025), NOW)).toBe('30 Dec 2025 23:05');
});

test('a chapter runs from its first time to its last, the day written once, and to now while open', () => {
  expect(timeSpan(local(11, 28, 9, 15), local(11, 28, 17, 30), false, NOW)).toBe('28 Nov 09:15–17:30');
  expect(timeSpan(local(11, 22, 11, 5), local(11, 24, 16, 20), false, NOW)).toBe('22 Nov 11:05–24 Nov 16:20');
  expect(timeSpan(local(11, 30, 9, 40), null, true, NOW)).toBe('30 Nov 09:40–now');
  expect(timeSpan(local(11, 30, 9, 40), null, false, NOW)).toBe('30 Nov 09:40');
  expect(timeSpan(local(12, 1, 8, 52), local(12, 1, 8, 52), false, NOW)).toBe('1 Dec 08:52');
  expect(timeSpan(null, null, true, NOW)).toBeNull();
});

test('a chapter names its turns, and a turn address its number whatever host or item it carries', () => {
  expect(turnSpan('s:ab12#40', 's:ab12#52')).toBe('turns 40–52');
  expect(turnSpan('s:ab12#9', 's:ab12#9')).toBe('turn 9');
  expect(shortTurn('s:ab12@studio.lan#44.2')).toBe('t44');
  expect(shortTurnSpan('s:ab12#40', 's:ab12#52')).toBe('t40–52');
  expect(shortTurnSpan('s:ab12#9', 's:ab12#9')).toBe('t9');
  expect([turnOf('s:ab12#44'), turnOf('s:ab12@studio.lan#44.2')]).toEqual([44, 44]);
});

test('the lines an excerpt address cites are found when the excerpt holds them, and said to be missing when it does not', () => {
  expect(citedRange('chunk:12', 30)).toBeUndefined();
  expect(citedRange('chunk:12#L14-L16', 30)).toEqual({ first: 14, last: 16 });
  expect(citedRange('chunk:12#L7', 30)).toEqual({ first: 7, last: 7 });
  expect(citedRange('chunk:12#L29-L31', 30)).toBeNull();
  expect(citedRange('chunk:12#L5-L3', 30)).toBeNull();
});

test('a record names its session by its address when it can, else by what the record says', () => {
  expect(sessionOf('s:ab12@studio#c3', 's:ab12@studio')).toBe('s:ab12@studio');
  expect(sessionOf('s:ab12#7.3', null)).toBe('s:ab12');
  expect(sessionOf('chunk:12#L3', { short_id: 'ab12' })).toBe('s:ab12');
  expect(sessionOf('event:5001', null)).toBeNull();
});

test('a source list names a session\'s addresses by what they are, and leaves any other address as it is', () => {
  expect(['s:ab12#c2', 's:ab12@studio#14', 's:ab12#14.3', 'chunk:12#L3', 's:ab12'].map(addressLabel)).toEqual(['Chapter 2', 'Turn 14', 'Turn 14 · item 3', 'chunk:12#L3', 's:ab12']);
});

/** A client whose agent list is driven by the test, recording the pills on each agent's composer. */
function fakeClient() {
  const pills = new Map<string, { workspaceId: string; button: PluginButton }>();
  let added = 0;
  let observer: { snapshot(snapshot: unknown): void; update(message: unknown): void } | undefined;
  const client = {
    addComposerPill({ agentId, workspaceId, button }: { agentId: string; workspaceId: string; button: PluginButton }) {
      added += 1;
      const pill = { workspaceId, button };
      pills.set(agentId, pill);
      return { update() {}, remove() { if (pills.get(agentId) === pill) pills.delete(agentId); } };
    },
    paseo: { agents: { list: async () => ({ subscription: { subscribe(next: typeof observer) { observer = next; return () => {}; } } }) } },
  } as unknown as Pick<PluginClientContext, 'paseo' | 'addComposerPill'>;
  const agent = (id: string, workspaceId?: string) => ({ agent: { id, workspaceId } });
  return {
    client, pills, added: () => added, agent,
    snapshot: (...entries: Array<ReturnType<typeof agent>>) => observer!.snapshot({ entries }),
    upsert: (id: string, workspaceId?: string) => observer!.update({ type: 'agent_update', payload: { kind: 'upsert', ...agent(id, workspaceId) } }),
    remove: (agentId: string) => observer!.update({ type: 'agent_update', payload: { kind: 'remove', agentId } }),
  };
}

test('every listed agent with a workspace gets one pill, which follows it as it moves and goes', async () => {
  const fake = fakeClient();
  const stop = followAgents(fake.client, 'session-map', ({ agentId, workspaceId }) => ({ title: `Map of ${agentId} in ${workspaceId}`, icon: 'Map', behavior: { kind: 'action', onPress() {} } }));
  // The agent list answers asynchronously, as Paseo's does.
  await new Promise((resolve) => setTimeout(resolve, 0));
  fake.snapshot(fake.agent('a1', 'w1'), fake.agent('a2', 'w1'), fake.agent('draft'));
  expect([...fake.pills.keys()]).toEqual(['a1', 'a2']);
  expect(fake.pills.get('a1')!.button.title).toBe('Map of a1 in w1');

  // A status change leaves the pill where it is; a move to another workspace puts it there.
  fake.upsert('a1', 'w1');
  expect(fake.added()).toBe(2);
  fake.upsert('a1', 'w2');
  expect(fake.pills.get('a1')!.workspaceId).toBe('w2');
  fake.remove('a2');
  expect([...fake.pills.keys()]).toEqual(['a1']);

  // A new snapshot is the whole list: an agent missing from it loses its pill.
  fake.snapshot(fake.agent('a3', 'w1'));
  expect([...fake.pills.keys()]).toEqual(['a3']);

  stop();
  expect(fake.pills.size).toBe(0);
  fake.upsert('a4', 'w1');
  expect(fake.pills.size).toBe(0);
});

test('the preview answers a map by agent with its projects and agent, an agent it does not know with null', async () => {
  const fake = createFakeBase(CLOCK);
  const read = async (input: object) => baseSessionMap.output.parse(await fake.invoke(baseSessionMap.name, input));
  const known = await read({ agentId: 'agent-daa66d13', serverId: 'preview-host' });
  expect('value' in known && known.value && [known.value.title, known.value.projects.map((project) => project.title), known.value.agent, known.value.chapters.length, known.value.turns_behind])
    .toEqual(['Relay replay ordering', ['Tidewater offline sync'], { agentId: 'agent-daa66d13', serverId: 'preview-host' }, 10, 2]);
  expect(await read({ agentId: 'agent-unknown', serverId: 'preview-host' })).toEqual({ value: null });
});

test('the preview queues backfills and retries as the server counts them', async () => {
  const fake = createFakeBase(CLOCK);
  const run = async (input: object) => boardSessionMaps.output.parse(await fake.invoke(boardSessionMaps.name, input));
  expect(await run({ action: 'backfill', limit: 50 })).toEqual({ changed: 40, due: 43, stopped: 1, unmapped: 0 });
  expect(await run({ action: 'retry' })).toEqual({ changed: 1, due: 43, stopped: 0, unmapped: 0 });
  expect(baseMapQueue.output.parse(await fake.invoke(baseMapQueue.name, {}))).toEqual({ value: { due: 43, stopped: 0, unmapped: 0 } });
});

const sampleChapter = (
  position: number,
  title: string,
  moments: MapChapter['key_moments'],
  asked = `Asked in chapter ${position}`,
  outcome = `Ended chapter ${position}`,
): MapChapter => ({
  position,
  title,
  asked: { text: asked },
  outcome: { text: outcome },
  key_moments: moments,
  first_turn: `s:ab12#${position * 5 - 4}`,
  last_turn: `s:ab12#${position * 5}`,
  closed: true,
});

test('roadmap Level-2 nodes prefer server-extracted item nodes with direct match needles and fall back cleanly', () => {
  const chapter = sampleChapter(3, 'Same-turn moments', [
    { kind: 'failure', text: '  Memory spike on 50k input  ', turn: 's:ab12#12' },
    { kind: 'decision', text: 'Page in chunks of 500', turn: 's:ab12#12' },
    { kind: 'result', text: '   ', turn: 's:ab12#14' },
  ]);

  const extracted: SessionNode[] = [
    { key: 'n:12.1', chapter: 3, kind: 'user', text: 'Investigate memory spike', turn: 12, address: 's:ab12#12.1', match_texts: ['Investigate memory spike'] },
    { key: 'n:12.9', chapter: 3, kind: 'tool', status: 'failed', text: 'Failed: npm test', turn: 12, address: 's:ab12#12.9', match_texts: ['npm test'] },
    { key: 'n:12.24', chapter: 3, kind: 'output', text: 'Switched to streaming pages of 500', turn: 12, address: 's:ab12#12.24', match_texts: ['Switched to streaming pages of 500'] },
    { key: 'n:15.1', chapter: null, kind: 'user', text: 'Live follow-up', turn: 15, address: 's:ab12#15.1', match_texts: ['Live follow-up'] },
  ];

  expect(roadmapChildren(chapter, extracted)).toEqual([
    { key: 'n:12.1', kind: 'user', text: 'Investigate memory spike', turn: 12, address: 's:ab12#12.1', matchTexts: ['Investigate memory spike'] },
    { key: 'n:12.9', kind: 'tool', status: 'failed', text: 'Failed: npm test', turn: 12, address: 's:ab12#12.9', matchTexts: ['npm test'] },
    { key: 'n:12.24', kind: 'output', text: 'Switched to streaming pages of 500', turn: 12, address: 's:ab12#12.24', matchTexts: ['Switched to streaming pages of 500'] },
  ]);
  expect(liveRoadmapChildren(extracted)).toEqual([
    { key: 'n:15.1', kind: 'user', text: 'Live follow-up', turn: 15, address: 's:ab12#15.1', matchTexts: ['Live follow-up'] },
  ]);

  // Fallback when no extracted nodes exist for the chapter still works cleanly.
  expect(roadmapChildren(chapter)).toEqual([
    { key: '3/0', kind: 'tool', status: 'failed', text: 'Memory spike on 50k input', turn: 12, address: 's:ab12#12', matchTexts: [] },
    { key: '3/1', kind: 'output', text: 'Page in chunks of 500', turn: 12, address: 's:ab12#12', matchTexts: [] },
  ]);

  const direct = buildDirectAnchors(['全部 4 步已完成上线，新的 Task Manager 已在 Paseo 侧边栏运行。'], 'assistant');
  expect(direct[0]?.strong).toBe(true);
  expect(direct[0]?.source).toBe('assistant');
});

test('chapters with no key moments fall back to one Level-2 summary node preferring outcome over asked', () => {
  expect(roadmapChildren(sampleChapter(2, 'Quiet middle', [], 'Check skew', 'Not the cause.'))).toEqual([
    { key: '2/summary', kind: 'summary', text: 'Not the cause.', turn: 10, address: 's:ab12#10', matchTexts: [] },
  ]);
  expect(roadmapChildren(sampleChapter(4, 'Asked only', [], '  Check skew  ', '   '))).toEqual([
    { key: '4/summary', kind: 'summary', text: 'Check skew', turn: 16, address: 's:ab12#16', matchTexts: [] },
  ]);
  expect(roadmapChildren(sampleChapter(5, 'Empty', [], ' ', ''))).toEqual([]);

  expect(chapterSummary({ asked: { text: 'Check skew' }, outcome: { text: 'Not the cause.' } })).toBe('Not the cause.');
  expect(chapterSummary({ asked: { text: '  Check skew  ' }, outcome: { text: '   ' } })).toBe('Check skew');
  expect(chapterSummary({ asked: { text: '' }, outcome: { text: '' } })).toBe('');
});

test('the long preview session produces a clean 2-level roadmap with direct item/turn addresses on every chapter', async () => {
  const fake = createFakeBase(CLOCK);
  const res = baseSessionMap.output.parse(await fake.invoke(baseSessionMap.name, { agentId: 'agent-daa66d13', serverId: 'preview-host' }));
  expect('value' in res && res.value !== null).toBe(true);
  if (!('value' in res) || res.value === null) return;
  const childCounts = res.value.chapters.map((chapter) => roadmapChildren(chapter, res.value!.nodes).length);
  expect(childCounts.every((count) => count >= 1)).toBe(true);
  const allChildren = res.value.chapters.flatMap((chapter) => roadmapChildren(chapter, res.value!.nodes));
  expect(allChildren.length).toBeGreaterThanOrEqual(28);
  expect(allChildren.every((child) => child.address.startsWith('s:') && child.address.includes('#') && Number.isFinite(child.turn))).toBe(true);
});

test('chat jump anchors prioritise strong user prompts, strip Markdown/URLs, and handle short or callback turns', () => {
  expect(normalizeForMatch('  “Hello”\t\n  World  ')).toBe('"hello" world');
  expect(effectiveAnchorWeight('选永久保留不脱敏')).toBe(16);
  expect(effectiveAnchorWeight('ok')).toBe(2);

  // URL in user prompt is stripped so plugins that replace URLs with link titles still match.
  const withUrl = buildTurnAnchors([
    { kind: 'user', text: 'ok 没问题 按照这个计划开始写详细开发计划 https://github.com/example/repo' },
  ]);
  expect(withUrl[0]?.source).toBe('user');
  expect(withUrl[0]?.strong).toBe(true);
  expect(withUrl[0]?.normalized).toBe('ok 没问题 按照这个计划开始写详细开发计划');

  // Short generic user prompt ("ok") yields to strong assistant text stripped of Markdown markers.
  const shortUser = buildTurnAnchors([
    { kind: 'user', text: 'ok' },
    { kind: 'assistant', text: '## 问题 1：你说得对\n- **远端已经登记。** 我刚查了配置。' },
  ]);
  expect(shortUser[0]?.source).toBe('assistant');
  expect(shortUser[0]?.strong).toBe(true);
  expect(shortUser[0]?.normalized).toBe('问题 1：你说得对');

  // Subagent callback boilerplate is deprioritised below normal assistant prose.
  const callbackTurn = buildTurnAnchors([
    { kind: 'assistant', text: 'Agent d346f632-60b3-410b-9cc2-17ef56584b4d (hello) finished.\n<agent-response>\n---' },
    { kind: 'assistant', text: 'B15、B16 完成了（`25d26d0`）。这次部署换到新建工作树。' },
  ]);
  expect(callbackTurn[0]?.normalized).toContain('b15、b16 完成了（25d26d0）');

  // Tool-only turn still yields a searchable tool input anchor, and fallback summary stays last.
  const toolOnly = buildTurnAnchors(
    [{ kind: 'tool', text: '', tool: { name: 'Bash', input: 'npm test -- replay --grep far-behind' } }],
    'Replay in pages of 500 edits',
  );
  expect(toolOnly.some((a) => a.source === 'tool' && a.normalized.includes('npm test -- replay'))).toBe(true);
  expect(toolOnly[toolOnly.length - 1]?.source).toBe('summary');
});

test('groupByTurn prefers LLM turn headers with prompt fallback and railDotOpacity fades smoothly', () => {
  const children = [
    { key: 'n:8.1', kind: 'user' as const, text: 'Optimize map and settings', turn: 8, address: 's:ab12#8.1', matchTexts: [] },
    { key: 'n:8.11', kind: 'subagent' as const, text: 'Subagents (2) · Map, Settings', turn: 8, address: 's:ab12#8.11', matchTexts: [] },
    { key: 'n:8.118', kind: 'output' as const, text: 'Done and reloaded', turn: 8, address: 's:ab12#8.118', matchTexts: [] },
    { key: 'n:9.12', kind: 'output' as const, text: 'Autonomous milestone output', turn: 9, address: 's:ab12#9.12', matchTexts: [] },
  ];
  const groups = groupByTurn(children, [{ turn: 8, title: 'Redesign Session Map & Settings via parallel subagents' }]);
  expect(groups.map((g) => [g.key, g.turn, g.title, g.items.length])).toEqual([
    ['turn/8', 8, 'Redesign Session Map & Settings via parallel subagents', 3],
    ['turn/9', 9, 'Autonomous milestone output', 1],
  ]);

  const fallbackGroups = groupByTurn(children);
  expect(fallbackGroups[0]?.title).toBe('Optimize map and settings');

  expect([0, 1, 2, 3, 4].map((i) => railDotOpacity(i, 5))).toEqual([0.2, 0.41, 0.61, 0.82, 1]);
  expect(railDotOpacity(0, 1)).toBe(1);
  expect([railDotOpacity(0, 2), railDotOpacity(1, 2)]).toEqual([0.72, 1]);

  expect([0, 1, 2, 3, 4].map((i) => railTitleOpacity(i, 5))).toEqual([0.38, 0.55, 0.71, 0.88, 1]);
  expect(railTitleOpacity(0, 1)).toBe(1);
  expect([railTitleOpacity(0, 2), railTitleOpacity(1, 2)]).toEqual([0.78, 1]);
});

test('createWorkspaceAgentTracker follows active sessions per workspace and isolates workspaces cleanly', () => {
  const tracker = createWorkspaceAgentTracker();
  const events: number[] = [];
  const stop = tracker.subscribe(() => events.push(tracker.getVersion()));

  tracker.setAgents([
    { id: 'a1', workspaceId: 'w1', activityAt: '2026-12-01T10:00:00Z' },
    { id: 'a2', workspaceId: 'w1', activityAt: '2026-12-01T11:00:00Z' },
    { id: 'bg', workspaceId: 'w1', background: true, activityAt: '2026-12-01T12:00:00Z' },
    { id: 'b1', workspaceId: 'w2', activityAt: '2026-12-01T09:00:00Z' },
  ]);

  // Ignores background agents when foreground ones exist; falls back to most recently active foreground agent.
  expect(tracker.agentsIn('w1')).toEqual(['a2', 'a1']);
  expect(tracker.resolveActive('w1')).toBe('a2');
  expect(tracker.resolveActive('w2')).toBe('b1');

  // Detected focused/visible agent takes priority over fallback and explicit selection.
  tracker.select('w1', 'a1');
  expect(tracker.resolveActive('w1')).toBe('a1');
  expect(tracker.resolveActive('w1', 'a2')).toBe('a2');
  // Foreign agent ID from another workspace cannot hijack w1.
  expect(tracker.resolveActive('w1', 'b1')).toBe('a1');

  // Pill anchor tracking and ping() notify subscribers on visibility changes.
  const beforePing = tracker.getVersion();
  const anchor = { id: 'pill-a1' };
  tracker.setPillElement('w1', 'a1', anchor);
  expect(tracker.getPillElement('w1', 'a1')).toBe(anchor);
  expect(tracker.pillElementsIn('w1')).toEqual([{ agentId: 'a1', element: anchor }]);
  tracker.ping();
  expect(tracker.getVersion()).toBeGreaterThan(beforePing + 1);

  // Removing the selected agent clears stale selection and falls back to remaining agent.
  tracker.removeAgent('a1');
  expect(tracker.resolveActive('w1')).toBe('a2');
  expect(tracker.getPillElement('w1', 'a1')).toBeNull();

  // Moving last agent out of w1 yields undefined (clean empty state).
  tracker.upsertAgent({ id: 'a2', workspaceId: 'w2', activityAt: '2026-12-01T13:00:00Z' });
  expect(tracker.agentsIn('w1')).toEqual(['bg']);
  tracker.removeAgent('bg');
  expect(tracker.resolveActive('w1')).toBeUndefined();
  expect(tracker.resolveActive('w2')).toBe('a2');

  stop();
  expect(events.length).toBeGreaterThan(0);
});

test('host color assignment is stable and multi-select host filtering works cleanly', () => {
  expect(hostColor('mac-mini')).toBe(hostColor('MAC-MINI'));
  expect(new Set(['mac-mini', 'gx10-090e', 'gx10-c757', 'mbp', 'laptop'].map(hostColor)).size).toBe(5);

  const items = [
    { id: '1', hosts: ['mac-mini', 'gx10-090e'] },
    { id: '2', hosts: ['gx10-090e'] },
    { id: '3', hosts: ['mbp'] },
    { id: '4', hosts: [] },
  ];
  expect(collectHostCounts(items).map(({ host, count }) => [host, count])).toEqual([
    ['gx10-090e', 2],
    ['mac-mini', 1],
    ['mbp', 1],
  ]);

  let selected: string[] = [];
  selected = toggleHostSelection(selected, 'mac-mini');
  expect(selected).toEqual(['mac-mini']);
  selected = toggleHostSelection(selected, 'mbp');
  expect(selected).toEqual(['mac-mini', 'mbp']);
  expect(items.filter((i) => matchesHostFilter(i.hosts, selected)).map((i) => i.id)).toEqual(['1', '3']);

  selected = toggleHostSelection(selected, 'mac-mini');
  expect(selected).toEqual(['mbp']);
  expect(items.filter((i) => matchesHostFilter(i.hosts, [])).map((i) => i.id)).toEqual(['1', '2', '3', '4']);
});

test('session-scoped chapter topics preserve first-appearance colors, unify casing, and filter cleanly', async () => {
  const topics = collectChapterTopics([
    { tag: 'Session Map' },
    { tag: 'Settings' },
    { tag: 'session map' },
    { tag: null },
    { tag: 'Docs & Media' },
  ]);
  expect(topics).toEqual([
    { key: 'session map', label: 'Session Map', color: CHAPTER_TAG_PALETTE[0], count: 2 },
    { key: 'settings', label: 'Settings', color: CHAPTER_TAG_PALETTE[1], count: 1 },
    { key: 'docs & media', label: 'Docs & Media', color: CHAPTER_TAG_PALETTE[2], count: 1 },
  ]);
  expect(chapterTopicOf('SESSION MAP', topics)?.color).toBe(CHAPTER_TAG_PALETTE[0]);
  expect(chapterTopicOf(null, topics)).toBeUndefined();

  const groups = [
    { chapter: { position: 1, tag: 'Session Map' } },
    { chapter: { position: 2, tag: 'Settings' } },
    { chapter: { position: 3, tag: 'session map' } },
    { chapter: { position: 4, tag: null } },
  ];
  expect(filterChaptersByTopic(groups, null)).toHaveLength(4);
  expect(filterChaptersByTopic(groups, 'session map').map((g) => g.chapter.position)).toEqual([1, 3]);

  // Preview fake-base supports per-session reweave and map language RPCs cleanly.
  const fake = createFakeBase(CLOCK);
  const res = boardSessionMaps.output.parse(await fake.invoke(boardSessionMaps.name, { action: 'reweave', session: 's:daa66d13' }));
  expect(res.changed).toBe(1);
  const langRes = boardSessionMaps.output.parse(await fake.invoke(boardSessionMaps.name, { action: 'set_language', language: 'zh' }));
  expect(langRes.mapLanguage).toBe('zh');
});
