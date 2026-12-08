import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'vitest';

import { healthOf } from '../../src/domain/modules/read.ts';
import { TEMPLATE_IDS } from '../../src/domain/modules/templates.ts';
import { boardAddressRoute, projectRoute, recordRoute, sessionMapRoute } from '../client/base/address.ts';
import { applyBaseChange, baseReadName, isStale } from '../client/base/data.ts';
import { ago, layoutFor } from '../client/base/layout.ts';
import { checkFixtures, createFakeBase } from '../preview/fake-base.ts';
import { baseHome, baseModule, baseOperate, baseProject } from '../shared/base.ts';

const CLOCK = new Date('2026-12-01T09:30:00Z');
const key = (read: string, input: object) => ['task-base', 'host-1', read, input];
const change = (parts: Partial<{ home: boolean; projects: string[]; sessions: string[] }>) => ({ home: false, projects: [], sessions: [], ...parts });

test('the center becoming ready makes every cached read stale', () => {
  for (const read of ['home', 'project', 'module', 'sessions', 'session-map', 'briefing', 'areas', 'record', 'project-changes', 'search', 'map-queue', 'overview', 'citation.labels']) {
    expect(isStale('ready', key(read, {}))).toBe(true);
  }
});

test('a home change makes the home page, the briefing and the areas stale, and nothing of a project', () => {
  const home = change({ home: true });
  expect(['home', 'briefing', 'areas'].map((read) => isStale(home, key(read, { language: 'en' })))).toEqual([true, true, true]);
  expect(isStale(home, key('project', { id: 'p_1' }))).toBe(false);
  expect(isStale(home, key('module', { project: 'p_1', module: 'goal' }))).toBe(false);
  expect(isStale(change({ projects: ['p_1'] }), key('home', { language: 'en' }))).toBe(false);
});

test('a project change makes that project\'s page, modules, sessions and week of changes stale, and no other project\'s', () => {
  const changed = change({ projects: ['p_1'] });
  expect(isStale(changed, key('project', { id: 'p_1', language: 'en' }))).toBe(true);
  expect(isStale(changed, key('module', { project: 'p_1', module: 'path' }))).toBe(true);
  expect(isStale(changed, key('sessions', { project: 'p_1' }))).toBe(true);
  expect(isStale(changed, key('project-changes', { project: 'p_1' }))).toBe(true);
  expect(isStale(changed, key('project', { id: 'p_2', language: 'en' }))).toBe(false);
  expect(isStale(changed, key('sessions', { project: 'p_2' }))).toBe(false);
});

test('the sessions of no project follow the home page, having no project id to be named by', () => {
  expect(isStale(change({ home: true }), key('sessions', {}))).toBe(true);
  expect(isStale(change({ projects: ['p_1'] }), key('sessions', {}))).toBe(false);
});

test('a session change makes that session\'s map and the records quoting it stale', () => {
  const changed = change({ sessions: ['s:ab12'] });
  expect(isStale(changed, key('session-map', { session: 's:ab12' }))).toBe(true);
  expect(isStale(changed, key('session-map', { session: 's:ab123' }))).toBe(false);
  expect(isStale(changed, key('record', { address: 's:ab12#c2' }))).toBe(true);
  expect(isStale(changed, key('record', { address: 's:ab123#4' }))).toBe(false);
  expect(isStale(changed, key('record', { address: 'event:12' }))).toBe(false);
});

test('a search follows the home page, since it reads across every project', () => {
  expect(isStale(change({ home: true }), key('search', { query: 'relay' }))).toBe(true);
  expect(isStale(change({ projects: ['p_1'] }), key('search', { query: 'relay' }))).toBe(false);
});

test('a map read by its agent narrows to its resolved session once loaded, and in-flight session-map loads are never cancelled by base.changes', async () => {
  const byAgent = key('session-map', { agentId: 'agent-1', serverId: 'host-1' });
  expect(isStale(change({ sessions: ['s:ab12'] }), byAgent)).toBe(true);
  expect(isStale(change({ home: true }), byAgent)).toBe(false);
  expect(isStale(change({ sessions: ['s:other'] }), byAgent, { value: { session: 's:ab12' } })).toBe(false);
  expect(isStale(change({ sessions: ['s:ab12'] }), byAgent, { value: { session: 's:ab12' } })).toBe(true);
  expect(isStale(change({ sessions: ['s:ab12'] }), byAgent, { value: null })).toBe(true);
  expect(isStale(change({ sessions: ['s:ab12'] }), key('map-queue', {}))).toBe(true);
  expect(isStale(change({ home: true }), key('map-queue', {}))).toBe(false);

  const client = new QueryClient();
  const trailing = new Set<string>();
  let resolveFirst!: (val: { value: { session: string } }) => void;
  let calls = 0;
  const mapKey = ['task-base', 'host-1', 'session-map', { agentId: 'agent-1', serverId: 'host-1' }] as const;
  const fetchPromise = client.fetchQuery({
    queryKey: mapKey,
    queryFn: () => {
      calls += 1;
      return new Promise<{ value: { session: string } }>((resolve) => {
        resolveFirst = resolve;
      });
    },
  });

  // Rapid session broadcasts while the first load is in-flight must NOT cancel it.
  applyBaseChange(client, 'host-1', change({ sessions: ['s:other1'] }), trailing);
  applyBaseChange(client, 'host-1', change({ sessions: ['s:other2'] }), trailing);
  expect(trailing.size).toBe(1);
  expect(calls).toBe(1);

  resolveFirst({ value: { session: 's:ab12' } });
  await expect(fetchPromise).resolves.toEqual({ value: { session: 's:ab12' } });
  expect(client.getQueryData(mapKey)).toEqual({ value: { session: 's:ab12' } });
  client.clear();
});

test('every kind of evidence address opens the record viewer with the address as given', () => {
  for (const address of ['s:ab12#7', 's:ab12#7.3', 's:ab12#c3', 's:ab12@studio#c3', 's:ab12@studio#14', 'chunk:12', 'chunk:12#L3-L5', 'digest:7', 'event:5001', 'question:q_1']) {
    expect(recordRoute(address)).toEqual({ screenId: 'base-record', params: { address } });
  }
});

test('what is not evidence opens no record: a bare session, a project id, a malformed or unknown address', () => {
  for (const address of ['s:ab12', 's:ab12@studio', 'p_1', 's:ab12#c0', 's:ab12#0', 's:ab12#x', 'event:', 'turn:3', '']) expect(recordRoute(address)).toBeUndefined();
});

test('a project opens by id, and the sessions of no project open the same screen without one', () => {
  expect(projectRoute('p_1')).toEqual({ screenId: 'base-project', params: { id: 'p_1' } });
  expect(projectRoute(null)).toEqual({ screenId: 'base-project', params: {} });
});

test('the layout is the table from 1000 points, one column below, and a phone wherever the host is compact', () => {
  expect([1280, 1000].map((width) => layoutFor(width, false))).toEqual(['desktop', 'desktop']);
  expect([999, 420, 390].map((width) => layoutFor(width, false))).toEqual(['panel', 'panel', 'panel']);
  expect([390, 1280].map((width) => layoutFor(width, true))).toEqual(['phone', 'phone']);
});

test('an age is given in the largest of minutes, hours and days that fits', () => {
  const at = (minutes: number) => new Date(CLOCK.getTime() - minutes * 60_000).toISOString();
  expect([0, 1, 59, 60, 23 * 60 + 59, 24 * 60, 16 * 24 * 60].map((minutes) => ago(at(minutes), CLOCK.getTime()))).toEqual(['now', '1m', '59m', '1h', '23h', '1d', '16d']);
});

test('every answer of the preview\'s fake base fits its contract', async () => {
  await checkFixtures(createFakeBase(CLOCK));
});

test('the fixtures cover the states the screens must show', async () => {
  const fake = createFakeBase(CLOCK);
  const read = async <Contract extends typeof baseHome | typeof baseProject | typeof baseModule>(contract: Contract, input: object) => {
    const answer = contract.output.parse(await fake.invoke(contract.name, input));
    if (!('value' in answer)) throw new Error(answer.reason);
    return answer.value as Extract<ReturnType<Contract['output']['parse']>, { value: unknown }>['value'];
  };
  const home = await read(baseHome, { language: 'en' });
  expect(home.lines).toHaveLength(28);
  expect(home.lines.filter((line) => line.tier === 'focus')).toHaveLength(10);
  expect(new Set(home.lines.map((line) => line.template))).toEqual(new Set(TEMPLATE_IDS));
  expect(new Set(home.lines.map((line) => line.area))).toEqual(new Set(['Company', 'Personal', 'Side business', null]));
  expect(new Set(home.lines.map((line) => line.health))).toEqual(new Set(['needs_you', 'moving', 'quiet']));
  expect(home.lines.filter((line) => /\p{Script=Han}/u.test(line.title))).toHaveLength(14);
  expect(home.lines.every((line) => line.position !== null && line.sentence !== null && line.next_step !== null)).toBe(true);
  // The fake's health is the server's rule: a line the two disagree on would show a state the server never sends.
  for (const line of home.lines) expect(line.health).toBe(healthOf(line.sessions, line.last_activity_at, CLOCK));
  for (const state of ['needs_input', 'failed', 'review', 'running'] as const) expect(home.lines.some((line) => line.sessions[state] > 0)).toBe(true);
  expect(home.no_project!.sessions).toMatchObject({ needs_input: 1, review: 2, running: 1 });
  expect(home.closed).toHaveLength(14);

  const board = (await read(baseProject, { id: 'p_1', language: 'en' }))!;
  const slots = board.modules.flatMap((module) => module.slots);
  expect(slots.some((slot) => slot.below_line > 0)).toBe(true);
  expect(slots.some((slot) => slot.shown.some((item) => item.locks.length > 0))).toBe(true);
  expect(slots.find((slot) => slot.id === 'outcomes')!.shown.filter((item) => item.settled)).toHaveLength(3);
  const next = (await read(baseModule, { project: 'p_1', module: 'now_next' }))!.find((slot) => slot.id === 'next')!;
  expect([next.done.length, next.archived.length, next.deleted.length, next.below_line.length]).toEqual([2, 1, 1, 1]);
});

test('the fake base undoes a cleared module and brings it back, as the screens\' Undo expects', async () => {
  const fake = createFakeBase(CLOCK);
  const operate = async (input: object) => baseOperate.output.parse(await fake.invoke('base.operate', input));
  const below = async () => {
    const answer = baseProject.output.parse(await fake.invoke('base.project', { id: 'p_1', language: 'en' }));
    return 'value' in answer ? answer.value!.modules.find((module) => module.id === 'now_next')!.slots.map((slot) => slot.below_line) : [];
  };
  expect(await below()).toEqual([2, 1]);
  const cleared = await operate({ op: 'clear_module_overflow', args: { project: 'p_1', module: 'now_next' } });
  expect(await below()).toEqual([0, 0]);
  const undone = await operate({ op: 'revert_event', args: { event_id: cleared.status === 'applied' ? cleared.event_id : 0 } });
  expect(await below()).toEqual([2, 1]);
  await operate({ op: 'revert_event', args: { event_id: undone.status === 'applied' ? undone.event_id : 0 } });
  expect(await below()).toEqual([0, 0]);
});

test('sessionMapRoute opens bare session addresses while recordRoute leaves them to SessionMap', () => {
  expect(recordRoute('s:abcd1234')).toBeUndefined();
  expect(sessionMapRoute('s:abcd1234')).toEqual({ screenId: 'base-record', params: { address: 's:abcd1234' } });
  expect(sessionMapRoute('s:abcd1234@mac-mini')).toEqual({ screenId: 'base-record', params: { address: 's:abcd1234@mac-mini' } });
  expect(sessionMapRoute('s:plugin:{"version":1,"data":{"sessionId":"e7')).toEqual({
    screenId: 'base-record',
    params: { address: 's:plugin:{"version":1,"data":{"sessionId":"e7' },
  });
  expect(sessionMapRoute('s:abcd1234#12')).toBeUndefined();
  expect(sessionMapRoute('chunk:1')).toBeUndefined();
});

test('overview and citation.labels refresh on relevant base.changes events, and boardAddressRoute resolves citations', () => {
  expect(isStale(change({ home: true }), key('overview', {}))).toBe(true);
  expect(isStale(change({ sessions: ['s:ab12'] }), key('overview', {}))).toBe(true);
  expect(isStale(change({ projects: ['p_1'] }), key('overview', {}))).toBe(false);
  expect(isStale(change({ projects: ['p_1'] }), key('citation.labels', { refs: ['p_1'] }))).toBe(true);
  expect(isStale(change({}), key('citation.labels', { refs: ['p_1'] }))).toBe(false);

  expect(boardAddressRoute('p_1')).toEqual({ screenId: 'base-project', params: { id: 'p_1' } });
  expect(boardAddressRoute('q_abc')).toEqual({ screenId: 'base-record', params: { address: 'question:q_abc' } });
  expect(boardAddressRoute('s:ab12#c3')).toEqual({ screenId: 'base-record', params: { address: 's:ab12#c3' } });
  expect(boardAddressRoute('invalid')).toBeUndefined();
});

test('baseReadName normalizes both base.* and board.* contract names for canonical query keys', () => {
  expect(baseReadName('board.overview')).toBe('overview');
  expect(baseReadName('board.citation.labels')).toBe('citation.labels');
  expect(baseReadName('base.home')).toBe('home');
  expect(baseReadName('base.session-map')).toBe('session-map');

  expect(isStale(change({ sessions: ['s:ab12'] }), key(baseReadName('board.overview'), {}))).toBe(true);
  expect(isStale(change({ projects: ['p_1'] }), key(baseReadName('board.citation.labels'), { refs: ['p_1'] }))).toBe(true);
});
