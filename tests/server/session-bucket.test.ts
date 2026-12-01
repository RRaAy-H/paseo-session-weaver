import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { agentBucket, FAILED_RULE, sessionState } from '../../src/server/session-bucket.ts';
import type { FailedRule } from '../../src/server/session-bucket.ts';
import { listSessions, OFFLINE_AFTER_MS } from '../../src/server/sessions-repo.ts';
import type { AgentObservation, AgentState } from '../../src/shared/ingest-v2.ts';
import { agent, herdrSession, herdrSnapshot, call, HERDR_TOKEN, PaseoWriter, startCenter } from '../helpers/center.ts';
import type { Center } from '../helpers/center.ts';

const SETTLED: AgentState = {
  pending_permissions: 0,
  has_pending_question: false,
  requires_attention: false,
  attention_reason: null,
  attention_at: null,
  last_error: null,
  last_user_message_at: null,
  has_active_turn: false,
  background_running: 0,
};

let rule: FailedRule;

/** The bucket, under `rule`, of an agent in Paseo status `status` whose state differs from a settled one by `state`. */
function bucket(status: string, state: Partial<AgentState> = {}): string {
  return agentBucket({ raw_status: status, attention: null, agent_state: { ...SETTLED, ...state } }, rule).bucket;
}

test('the rule in force is Paseo 0.17: an error counts as failed until the user has looked at it', () => {
  expect(FAILED_RULE).toBe('unread_error');
});

describe('under unread_error, the rule of Paseo 0.17', () => {
  beforeEach(() => {
    rule = 'unread_error';
  });

  test('an error the user has not looked at is failed, also while the agent runs', () => {
    expect(bucket('error', { requires_attention: true, attention_reason: 'error' })).toBe('failed');
    expect(bucket('running', { requires_attention: true, attention_reason: 'error' })).toBe('failed');
    expect(bucket('idle', { requires_attention: true, attention_reason: 'error', last_error: 'Rate limit exceeded.' })).toBe('failed');
  });

  test('once the user has looked at it the agent is no longer failed, though it stays in error and keeps the message', () => {
    expect(bucket('error')).toBe('done');
    expect(bucket('error', { attention_reason: 'error', last_error: 'Rate limit exceeded.' })).toBe('done');
    expect(bucket('idle', { last_error: 'Rate limit exceeded.' })).toBe('done');
    expect(bucket('closed', { last_error: 'Individual quota reached.' })).toBe('done');
  });

  test('a finish read later than an error is to review, not failed', () => {
    expect(bucket('idle', { requires_attention: true, attention_reason: 'finished', last_error: 'x' })).toBe('review');
  });

  test('a pending permission still comes first, and the other buckets are as before', () => {
    expect(bucket('error', { pending_permissions: 1, requires_attention: true, attention_reason: 'error' })).toBe('needs_input');
    expect(bucket('running')).toBe('running');
    expect(bucket('idle', { background_running: 1 })).toBe('running');
    expect(bucket('initializing')).toBe('running');
    expect(bucket('idle')).toBe('done');
  });

  test('a row an older collector wrote cannot say whether its error was read, so it stays failed', () => {
    expect(agentBucket({ raw_status: 'error', attention: 'error:Usage limit reached.', agent_state: null }, rule)).toEqual({ bucket: 'failed', reason: 'Usage limit reached.' });
  });
});

// The cases of Better Paseo's test/unit/tasks-agent-state-bucket.test.ts, which repeats @getpaseo/protocol's own as
// they were before 0.17.
describe('under error_remains, the rule of Better Paseo', () => {
  beforeEach(() => {
    rule = 'error_remains';
  });

  test('a pending permission is needs_input before anything else', () => {
    expect(bucket('idle', { pending_permissions: 1 })).toBe('needs_input');
    expect(bucket('running', { pending_permissions: 2 })).toBe('needs_input');
    expect(bucket('initializing', { pending_permissions: 1 })).toBe('needs_input');
    expect(bucket('idle', { pending_permissions: 1, last_error: 'x' })).toBe('needs_input');
  });

  test('a legacy permission attention is needs_input', () => {
    expect(bucket('idle', { requires_attention: true, attention_reason: 'permission' })).toBe('needs_input');
  });

  test('an error outranks running', () => {
    expect(bucket('running', { requires_attention: true, attention_reason: 'error' })).toBe('failed');
    expect(bucket('error')).toBe('failed');
    expect(bucket('initializing', { attention_reason: 'error' })).toBe('failed');
  });

  test('a running agent is running, whatever error its last turn left', () => {
    expect(bucket('running')).toBe('running');
    expect(bucket('running', { last_error: 'x' })).toBe('running');
  });

  test('a finished agent the user has not opened is to review', () => {
    expect(bucket('idle', { requires_attention: true, attention_reason: 'finished' })).toBe('review');
  });

  test('a settled or closed agent is done', () => {
    expect(bucket('idle')).toBe('done');
    expect(bucket('closed')).toBe('done');
  });

  test('a new agent that is initializing counts as running', () => {
    expect(bucket('initializing')).toBe('running');
    expect(bucket('initializing', { last_user_message_at: null, has_active_turn: false })).toBe('running');
    expect(bucket('initializing', { last_user_message_at: '2026-11-07T13:16:01.827Z', has_active_turn: true })).toBe('running');
  });

  test('loading the history of a known agent leaves it settled, and keeps its attention, error and permission', () => {
    const restoring = { last_user_message_at: '2026-11-07T13:16:01.827Z', has_active_turn: false };
    expect(bucket('initializing', restoring)).toBe('done');
    expect(bucket('initializing', { ...restoring, requires_attention: true, attention_reason: 'finished' })).toBe('review');
    expect(bucket('initializing', { ...restoring, last_error: 'Rate limit exceeded.' })).toBe('failed');
    expect(bucket('initializing', { ...restoring, attention_reason: 'error' })).toBe('failed');
    expect(bucket('initializing', { ...restoring, pending_permissions: 1, last_error: 'Rate limit exceeded.' })).toBe('needs_input');
  });

  test('a settled agent that kept its last error is failed, read or not', () => {
    expect(bucket('idle', { last_error: 'Rate limit exceeded.' })).toBe('failed');
    expect(bucket('closed', { last_error: 'Individual quota reached.' })).toBe('failed');
    expect(bucket('idle', { requires_attention: true, attention_reason: 'finished', last_error: 'x' })).toBe('failed');
  });

  test('background work left running counts as running, as Paseo 0.17 sorts it', () => {
    expect(bucket('idle', { background_running: 1 })).toBe('running');
    expect(bucket('idle', { background_running: 1, requires_attention: true, attention_reason: 'finished' })).toBe('running');
  });
});

describe('the reason says what the user is waited for', () => {
  const reason = (status: string, state: Partial<AgentState>) => agentBucket({ raw_status: status, attention: null, agent_state: { ...SETTLED, ...state } }, 'error_remains').reason;

  test('a pending question is told apart from a permission', () => {
    expect(reason('idle', { pending_permissions: 1 })).toBe('permission');
    expect(reason('idle', { pending_permissions: 1, has_pending_question: true })).toBe('question');
  });

  test('a failure gives the first line of its error', () => {
    expect(reason('idle', { last_error: 'Usage limit reached.\nTry again at 5pm.' })).toBe('Usage limit reached.');
    expect(reason('error', {})).toBe('error');
  });

  test('an unread finish is finished', () => {
    expect(reason('idle', { requires_attention: true, attention_reason: 'finished' })).toBe('finished');
  });
});

describe('a row an older collector wrote', () => {
  test('reads its permission count and error from the summary string', () => {
    expect(agentBucket({ raw_status: 'idle', attention: 'permission:2', agent_state: null })).toEqual({ bucket: 'needs_input', reason: 'permission' });
    expect(agentBucket({ raw_status: 'error', attention: 'error:Usage limit reached.', agent_state: null }, 'error_remains')).toEqual({ bucket: 'failed', reason: 'Usage limit reached.' });
    expect(agentBucket({ raw_status: 'running', attention: null, agent_state: null }).bucket).toBe('running');
    expect(agentBucket({ raw_status: 'idle', attention: null, agent_state: null }).bucket).toBe('done');
  });
});

describe('sessions carry their bucket', () => {
  let center: Center;
  let writer: PaseoWriter;
  const unread: AgentState = { ...SETTLED, requires_attention: true, attention_reason: 'finished', attention_at: '2026-11-06T09:30:00.000Z' };
  const idle = (id: string, extra: Partial<AgentObservation> = {}) => agent(id, { native_id: id, native_id_origin: 'runtime', raw_status: 'idle', status: 'idle', ...extra });
  const view = (id: string) => listSessions(center.db, {}, center.now).find((v) => v.native_id === id)!;

  beforeEach(async () => {
    center = startCenter();
    writer = new PaseoWriter(center);
    await writer.lease();
  });
  afterEach(() => center.close());

  test('an unread finished session is to review since Paseo flagged it', async () => {
    await writer.snapshot([idle('unread-1', { state: unread })]);
    expect(view('unread-1')).toMatchObject({ bucket: 'review', bucket_reason: 'finished', bucket_since: '2026-11-06T09:30:00.000Z', effective_status: 'idle' });
  });

  test('once the user opened it in Paseo the next snapshot makes it done', async () => {
    await writer.snapshot([idle('unread-1', { state: unread })]);
    await writer.snapshot([idle('unread-1', { state: SETTLED })]);
    expect(view('unread-1').bucket).toBe('done');
  });

  test('a session waiting for a permission counts from when its status changed', async () => {
    await writer.snapshot([idle('ask-1', { state: SETTLED })]);
    center.advance(60_000);
    await writer.snapshot([idle('ask-1', { status: 'blocked', attention: 'permission:1', state: { ...SETTLED, pending_permissions: 1 } })]);
    expect(view('ask-1')).toMatchObject({ bucket: 'needs_input', bucket_reason: 'permission', bucket_since: center.now.toISOString() });
  });

  test('a snapshot without the state falls back to the status and summary it does carry', async () => {
    await writer.snapshot([idle('old-1', { raw_status: 'error', status: 'blocked', attention: 'error:Usage limit reached.' })]);
    expect(view('old-1')).toMatchObject({ bucket: 'failed', bucket_reason: 'Usage limit reached.' });
  });

  test('a closed agent stays on the board until it is archived', async () => {
    const failed: AgentState = { ...SETTLED, requires_attention: true, attention_reason: 'error', last_error: 'Individual quota reached.' };
    await writer.snapshot([idle('closed-1', { raw_status: 'closed', lifecycle: 'closed', state: failed })]);
    expect(view('closed-1').bucket).toBe('failed');
    await writer.snapshot([idle('closed-1', { raw_status: 'closed', lifecycle: 'archived', state: failed })]);
    expect(view('closed-1').bucket).toBe('done');
  });

  test('running cannot be confirmed through a silent source, waiting for the user can', async () => {
    await writer.snapshot([
      agent('run-1', { native_id: 'run-1', native_id_origin: 'runtime', state: { ...SETTLED, has_active_turn: true } }),
      idle('unread-1', { state: unread }),
    ]);
    expect(view('run-1').bucket).toBe('running');
    center.advance(OFFLINE_AFTER_MS + 1000);
    expect(view('run-1')).toMatchObject({ bucket: 'done', bucket_reason: 'offline', effective_status: 'offline' });
    expect(view('unread-1').bucket).toBe('review');
  });

  test('the other rule can be asked for: an error already looked at is failed again', async () => {
    await writer.snapshot([idle('seen-1', { state: { ...SETTLED, last_error: 'Individual quota reached.' } })]);
    const seen = view('seen-1');
    expect(seen.bucket).toBe('done');
    expect(sessionState(seen, seen.effective_status, seen.sources, 'error_remains')).toMatchObject({ bucket: 'failed', reason: 'Individual quota reached.' });
  });

  test('a session only herdr reports follows its herdr status', async () => {
    await call(center, 'POST', '/ingest/snapshot', HERDR_TOKEN, herdrSnapshot([herdrSession('claude:herdr-only', { live_status: 'blocked' })]));
    expect(view('herdr-only')).toMatchObject({ bucket: 'needs_input', bucket_reason: null });
  });
});
