import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

import { AgentObservation } from '../../../src/shared/ingest-v2.ts';
import { toObservation } from '../../server/collector/discovery.ts';
import type { AgentSnapshot, DirectoryEntry } from '../../server/collector/sdk.ts';

const directory = JSON.parse(readFileSync(new URL('../fixtures/paseo/directory.json', import.meta.url), 'utf8')) as { entries: DirectoryEntry[] };
const snapshot = (match: (agent: AgentSnapshot) => boolean): AgentSnapshot => directory.entries.map((entry) => entry.agent).find(match)!;
const observe = (agent: AgentSnapshot) => toObservation(agent, 'live', 'current');

test('a finished agent the user has not opened is reported unread, with when the daemon flagged it', () => {
  const unread = snapshot((agent) => agent.requiresAttention === true && agent.attentionReason === 'finished');
  const observation = observe(unread);

  expect(observation).toMatchObject({ status: 'idle', attention: null });
  expect(observation.state).toEqual({
    pending_permissions: 0,
    has_pending_question: false,
    requires_attention: true,
    attention_reason: 'finished',
    attention_at: unread.attentionTimestamp,
    last_error: null,
    last_user_message_at: unread.lastUserMessageAt,
    has_active_turn: false,
    background_running: 0,
  });
  expect(AgentObservation.safeParse(observation).success).toBe(true);
});

test('a running agent reports its turn in flight', () => {
  expect(observe(snapshot((agent) => agent.status === 'running')).state).toMatchObject({ requires_attention: false, attention_reason: null, has_active_turn: true });
});

test('a pending question is told apart from a pending permission, and the old summary stays', () => {
  const idle = snapshot((agent) => agent.status === 'idle');
  const asked = observe({ ...idle, pendingPermissions: [{ kind: 'tool' }, { kind: 'question' }] });
  expect(asked).toMatchObject({ status: 'blocked', attention: 'permission:2', state: { pending_permissions: 2, has_pending_question: true } });
  expect(observe({ ...idle, pendingPermissions: [{ kind: 'tool' }] }).state).toMatchObject({ pending_permissions: 1, has_pending_question: false });
});

test('the error a settled agent kept and its background work are carried, the error cut to what the center stores', () => {
  const idle = snapshot((agent) => agent.status === 'idle');
  const state = observe({ ...idle, lastError: 'x'.repeat(400), backgroundWork: { count: 3, runningCount: 1 } }).state!;
  expect(state.last_error).toBe('x'.repeat(300));
  expect(state.background_running).toBe(1);
  expect(observe({ ...idle, backgroundWork: { count: 2 } }).state!.background_running).toBe(2);
});
