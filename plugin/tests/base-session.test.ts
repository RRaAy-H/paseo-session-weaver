import type { PluginButton, PluginClientContext } from '@getpaseo/plugin/client';
import { expect, test } from 'vitest';

import { addressLabel, citedRange, sessionOf } from '../client/base/record-model.ts';
import {
  chapterMomentCounts, chapterSummary, followAgents, groupMomentsByKind, resolveKindFilter, resolveMapView, stamp, timeSpan, totalMomentCount, turnOf, turnSpan,
  visibleGroupItems, type MapChapter,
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

test('key moments are grouped by canonical category, keep chronological order, and omit empty categories', () => {
  const chapters: MapChapter[] = [
    sampleChapter(1, 'Initial check', [
      { kind: 'failure', text: 'First attempt timed out', turn: 's:ab12#3' },
      { kind: 'decision', text: 'Switch to streaming parser', turn: 's:ab12#4' },
    ]),
    sampleChapter(2, 'Quiet middle', []),
    sampleChapter(3, 'Same-turn moments', [
      { kind: 'failure', text: 'Memory spike on 50k input', turn: 's:ab12#12' },
      { kind: 'decision', text: 'Page in chunks of 500', turn: 's:ab12#12' },
    ]),
  ];

  const groups = groupMomentsByKind(chapters);
  expect(groups.map((group) => [group.kind, group.items.map((item) => [item.key, item.chapterPosition, item.turn, item.moment.text])])).toEqual([
    ['decision', [['1/1', 1, 4, 'Switch to streaming parser'], ['3/1', 3, 12, 'Page in chunks of 500']]],
    ['failure', [['1/0', 1, 3, 'First attempt timed out'], ['3/0', 3, 12, 'Memory spike on 50k input']]],
  ]);
  expect(totalMomentCount(groups)).toBe(4);
});

test('the level-2 view defaults to by_type when moments exist and falls back to chapters when none exist', () => {
  expect(resolveMapView(undefined, 5)).toBe('by_type');
  expect(resolveMapView('chapters', 5)).toBe('chapters');
  expect(resolveMapView('by_type', 5)).toBe('by_type');
  expect(resolveMapView(undefined, 0)).toBe('chapters');
  expect(resolveMapView('by_type', 0)).toBe('chapters');
});

test('a selected category filter is kept while that category exists and cleared if it disappears', () => {
  const groups = groupMomentsByKind([
    sampleChapter(1, 'Decisions only', [{ kind: 'decision', text: 'Use per-document log', turn: 's:ab12#2' }]),
  ]);
  expect(resolveKindFilter(undefined, groups)).toBeUndefined();
  expect(resolveKindFilter('decision', groups)).toBe('decision');
  expect(resolveKindFilter('failure', groups)).toBeUndefined();
});

test('long categories fold earlier items only when at least two would be hidden, keeping the latest in order', () => {
  const makeItems = (count: number) => groupMomentsByKind([
    sampleChapter(1, 'Long run', Array.from({ length: count }, (_, index) => ({
      kind: 'result' as const, text: `Result ${index + 1}`, turn: `s:ab12#${index + 1}`,
    }))),
  ])[0].items;

  // At limit (5) and limit + 1 (6), nothing is folded so a single item is never hidden behind a fold row.
  expect(visibleGroupItems(makeItems(5), false, 5)).toEqual({ items: makeItems(5), hiddenEarlier: 0 });
  expect(visibleGroupItems(makeItems(6), false, 5)).toEqual({ items: makeItems(6), hiddenEarlier: 0 });

  // At 8 items, the latest 5 stay visible in chronological order and 3 earlier ones sit behind the fold.
  const eight = makeItems(8);
  const folded = visibleGroupItems(eight, false, 5);
  expect(folded.hiddenEarlier).toBe(3);
  expect(folded.items.map((item) => item.turn)).toEqual([4, 5, 6, 7, 8]);

  // Expanded reveals every item in order.
  expect(visibleGroupItems(eight, true, 5)).toEqual({ items: eight, hiddenEarlier: 0 });
});

test('chapter badges count non-zero moment kinds in canonical order and chapter summaries prefer outcome over asked', () => {
  expect(chapterMomentCounts([])).toEqual([]);
  expect(chapterMomentCounts([
    { kind: 'pivot', text: 'Change tack', turn: 's:ab12#8' },
    { kind: 'result', text: 'Pass 1', turn: 's:ab12#9' },
    { kind: 'decision', text: 'Keep 30 days', turn: 's:ab12#10' },
    { kind: 'result', text: 'Pass 2', turn: 's:ab12#11' },
  ])).toEqual([
    { kind: 'decision', count: 1 },
    { kind: 'result', count: 2 },
    { kind: 'pivot', count: 1 },
  ]);

  expect(chapterSummary({ asked: { text: 'Check skew' }, outcome: { text: 'Not the cause.' } })).toBe('Not the cause.');
  expect(chapterSummary({ asked: { text: '  Check skew  ' }, outcome: { text: '   ' } })).toBe('Check skew');
  expect(chapterSummary({ asked: { text: '' }, outcome: { text: '' } })).toBe('');
});

test('grouping the long preview session organizes all key moments cleanly across all four categories', async () => {
  const fake = createFakeBase(CLOCK);
  const res = baseSessionMap.output.parse(await fake.invoke(baseSessionMap.name, { agentId: 'agent-daa66d13', serverId: 'preview-host' }));
  expect('value' in res && res.value !== null).toBe(true);
  if (!('value' in res) || res.value === null) return;
  const groups = groupMomentsByKind(res.value.chapters);
  expect(groups.map((group) => [group.kind, group.items.length])).toEqual([
    ['decision', 4],
    ['result', 8],
    ['failure', 4],
    ['pivot', 2],
  ]);
  expect(totalMomentCount(groups)).toBe(18);
  // Results (8) folds to the latest 5 with 3 earlier; the other categories fit without folding.
  expect(groups.map((group) => [group.kind, visibleGroupItems(group.items, false).hiddenEarlier])).toEqual([
    ['decision', 0],
    ['result', 3],
    ['failure', 0],
    ['pivot', 0],
  ]);
});
