import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Upstream } from '../../src/context/upstream.ts';
import { readItem, readOverview, readSession, readTurn } from '../../src/context/read.ts';
import { execute } from '../../src/domain/execute.ts';
import { getProject, listProjects } from '../../src/domain/read.ts';
import { ChangeFeed } from '../../src/server/change-feed.ts';
import { searchContext } from '../../src/server/search.ts';
import { disabledStatus } from '../../src/understand/status.ts';
import { agent, config, event, OTHER_SOURCE, OTHER_TOKEN, PaseoWriter, startCenter, type Center } from '../../tests/helpers/center.ts';
import { registerBoard } from '../server/board.ts';

let center: Center;
let feed: ChangeFeed;
const handle = vi.fn();
const remote = config.paseoCollectors![OTHER_SOURCE].serverId;
const address = 's:abcd1234';
const upstream = vi.fn<Upstream>();
const sources = { config, startedAt: new Date('2026-11-06T09:00:00Z'), upstream };
let isRunning: boolean;
async function call(name: string, input: object = {}) {
  const [contract, invoke] = handle.mock.calls.find(([rpc]) => rpc.name === 'board.' + name)!;
  return contract.output.parse(await invoke(contract.input.parse(input)));
}

beforeEach(async () => {
  center = startCenter();
  upstream.mockReset();
  isRunning = true;
  feed = new ChangeFeed(center.db, { now: () => center.now, status: disabledStatus });
  const writer = new PaseoWriter(center, 'remote-writer', OTHER_TOKEN, OTHER_SOURCE, remote);
  await writer.lease();
  await writer.snapshot([agent('agent-remote', { native_id: 'abcd1234', native_id_origin: 'runtime', status: 'blocked' })]);
  await writer.batch(writer.batchBody('agent-remote', null, { epoch: 'epoch-1', seq: 1 }, [event('prompt', 1, { kind: 'user' })]));
  const deps = { now: () => center.now, newId: (prefix: string) => prefix + '_fixture' };
  execute(center.db, deps, { op: 'create_project', args: { title: 'Demo project' }, actor: 'user' });
  execute(center.db, deps, { op: 'link_session', args: { project: 'p_fixture', session: 'claude:abcd1234' }, actor: 'user' });
  handle.mockClear();
  registerBoard({ handle }, {
    center: async () => isRunning ? { db: center.db, feed, sources } : { reason: '数据库缺失' },
    now: () => center.now, whenReady: () => () => {},
  });
});
afterEach(() => { feed.stop(); center.close(); });

test('The board preserves overview order and the panel reader’s change window.', async () => {
  expect((await call('overview')).value.overview).toEqual(readOverview(center.db, center.now, 'panel', sources, 'en'));
});

test('Reading the sidebar leaves the main screen’s unread changes available.', async () => {
  await call('overview');
  expect((await call('overview', { markRead: true })).value.overview.changes).toHaveLength(1);
  expect((await call('overview')).value.overview.changes).toEqual([]);
});

test('The board lists the domain project cards.', async () => {
  expect((await call('projects')).value).toEqual(listProjects(center.db, center.now, {}));
});
test('The project page reads the full domain detail.', async () => {
  expect((await call('project', { id: 'p_fixture' })).value).toEqual({ ...getProject(center.db, center.now, 'p_fixture'), work_evidence: {}, evidence_sessions: {} });
});
test('Tasks retain exact source sessions beyond the recent history window and exclude reverted evidence', async () => {
  const { db } = center;
  const deps = { now: () => center.now, newId: (prefix: string) => prefix + '_old' };
  const chunk = db.prepare('SELECT id FROM chunks LIMIT 1').get()!;
  const ref = 'chunk:' + chunk.id + '#L1';
  execute(db, deps, { op: 'upsert_todo', args: { project: 'p_fixture', title: 'Verify import' },
    actor: 'ai:curator', reason: 'requested', evidence: [ref] });
  const update = execute(db, deps, { op: 'upsert_todo', args: { project: 'p_fixture', id: 't_old', status: 'doing' },
    actor: 'ai:curator', reason: 'started', evidence: [address + '#1'] });
  if (update.status !== 'applied' || !update.event_id) throw new Error('Expected a source event');
  const undo = execute(db, deps, { op: 'revert_event', actor: 'user', args: { event_id: update.event_id } });
  if (undo.status !== 'applied' || !undo.event_id) throw new Error('Expected the source to be reverted');
  for (let i = 0; i < 205; i++) execute(db, deps, {
    op: 'update_project', actor: 'user', args: { project: 'p_fixture', fields: { summary: 'Update ' + i } },
  });
  const project = (await call('project', { id: 'p_fixture' })).value;
  expect(project.events.every((e: { entity: string }) => e.entity !== 'todos:t_old')).toBe(true);
  expect(project.work_evidence).toEqual({ 'todos:t_old': [ref] });
  expect(project.evidence_sessions[ref]).toMatchObject({ short_id: 'abcd1234' });
  execute(db, deps, { op: 'revert_event', actor: 'user', args: { event_id: undo.event_id } });
  const restored = (await call('project', { id: 'p_fixture' })).value;
  expect(restored.work_evidence['todos:t_old']).toEqual([address + '#1', ref]);
});

test('A blocker judged likely handled leaves the queue and reaches the project page with its reason and evidence.', async () => {
  const deps = { now: () => center.now, newId: (prefix: string) => prefix + '_fixture' };
  const curator = { actor: 'ai:curator' as const, reason: 'review', evidence: ['digest:7'] };
  execute(center.db, deps, { op: 'set_blocker', args: { project: 'p_fixture', text: 'Approve scope', kind: 'user' }, ...curator });
  const pending = async () => (await call('overview')).value.overview.pending.map((entry: { reminder_key: string | null }) => entry.reminder_key);
  expect(await pending()).toContain('blocker:b_fixture');
  execute(center.db, deps, { op: 'demote_blocker', args: { project: 'p_fixture', id: 'b_fixture', why: 'The user moved on' }, ...curator });
  expect(await pending()).not.toContain('blocker:b_fixture');
  expect((await call('project', { id: 'p_fixture' })).value.open_blockers).toMatchObject([
    { id: 'b_fixture', status: 'open', likely_handled_at: center.now.toISOString(), likely_handled_reason: 'The user moved on', likely_handled_evidence: ['digest:7'] },
  ]);
});
test('Searching returns the domain search addresses.', async () => {
  expect((await call('search', { query: 'Demo' })).value).toEqual(searchContext(center.db, 'Demo', { scope: 'all', limit: 20 }));
});
test('The session page preserves the domain card and turn outline.', async () => {
  expect((await call('session', { address })).value.session).toEqual(readSession(center.db, center.now, 'abcd1234', {}));
});
test('The session opens the observing remote daemon’s agent.', async () => {
  expect((await call('session', { address })).value.agent).toEqual({ agentId: 'agent-remote', serverId: remote });
});
test('A pending session opens the same remote agent.', async () => {
  expect((await call('overview')).value.targets[address].agent).toEqual({ agentId: 'agent-remote', serverId: remote });
});
test('Turn entries retain their address and source text.', async () => {
  expect((await call('turn', { address: address + '#1' })).value).toEqual(readTurn(center.db, 'abcd1234', 1));
});
test('Reading an item respects the requested page offset.', async () => {
  expect((await call('item', { address: address + '#1.1', offset: 4 })).value).toEqual(readItem(center.db, 'abcd1234', 1, 1, { offset: 4 }));
});
test('Only a workspace on the observing host links to its project.', async () => {
  expect((await call('workspace', { directory: '/work/proj', serverId: remote })).value.map((p: {id: string}) => p.id)).toEqual(['p_fixture']);
  expect((await call('workspace', { directory: '/work/proj', serverId: 'other' })).value).toEqual([]);
});
test('A workspace with no matching session has no project.', async () => {
  expect((await call('workspace', { directory: '/work/other', serverId: remote })).value).toEqual([]);
});
test('An unavailable center returns its reason through the RPC.', async () => {
  isRunning = false;
  expect(await call('projects')).toEqual({ reason: '数据库缺失' });
});
test('A feed change reaches a subscriber once and stops on release.', async () => {
  const subscription = handle.mock.calls.find(([rpc]) => rpc.name === 'board.changes')![1];
  const controller = new AbortController();
  const push = vi.fn().mockResolvedValue(undefined);
  subscription({}, { signal: controller.signal, push });
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('ready'));
  push.mockClear();
  center.db.prepare("UPDATE sessions SET title='updated'").run();
  feed.poll();
  feed.poll();
  controller.abort();
  center.db.prepare("UPDATE sessions SET title='after release'").run();
  feed.poll();
  expect(push.mock.calls).toEqual([['sessions']]);
});

test('A new timeline item notifies the session page when the agent status stays the same.', async () => {
  const push = vi.fn();
  const unsubscribe = feed.subscribe(push);
  const writer = new PaseoWriter(center, 'remote-writer', OTHER_TOKEN, OTHER_SOURCE, remote);
  await writer.lease();
  const position = { epoch: 'epoch-1', seq: 1 };
  await writer.batch(writer.batchBody('agent-remote', position, { ...position, seq: 2 }, [event('reply', 2)]));
  feed.poll();
  unsubscribe();
  expect(push.mock.calls).toEqual([[{ type: 'sessions' }]]);
});

test('An event used as evidence opens the original ledger entry.', async () => {
  const entry = getProject(center.db, center.now, 'p_fixture')!.events[0];
  expect((await call('evidence', { ref: 'event:' + entry.id })).value).toMatchObject({
    kind: 'event', text: entry.op, project_id: 'p_fixture', at: entry.occurred_at,
  });
});

test('Expanding a cleared tool reads the requested page from its source.', async () => {
  const writer = new PaseoWriter(center, 'remote-writer', OTHER_TOKEN, OTHER_SOURCE, remote);
  await writer.lease();
  const position = { epoch: 'epoch-1', seq: 1 };
  await writer.batch(writer.batchBody('agent-remote', position, { ...position, seq: 2 }, [
    event('tool', 2, { kind: 'tool', text: '', tool: { name: 'read', status: 'completed', exit_code: 0,
      input: '', output: 'original', error: null, input_truncated: null, output_truncated: null } }),
  ]));
  center.db.exec("UPDATE source_events SET meta=json_set(meta, '$.detail_cleared_at', 'fixture', '$.tool.output', '') WHERE kind='tool'");
  upstream.mockResolvedValue({ text: 'a'.repeat(4000) + 'second page' });
  await call('turn', { address: address + '#1' });
  expect(upstream).not.toHaveBeenCalled();
  expect((await call('item', { address: address + '#1.2', offset: 4000 })).value.text).toBe('second page');
});

test('A legacy chunk citation opens its original text with a line hint.', async () => {
  const chunk = center.db.prepare('SELECT id, text FROM chunks LIMIT 1').get()!;
  expect((await call('evidence', { ref: 'chunk:' + chunk.id + '#L1' })).value.chunks[0].text).toBe(chunk.text);
});

test('Work citations resolve by their global ID to their own live record and recorded evidence.', async () => {
  const deps = { now: () => center.now, newId: (prefix: string) => prefix + '_cited' };
  const args = { project: 'p_fixture' };
  const provenance = { actor: 'ai:curator', reason: 'source', evidence: [address + '#1'] } as const;
  const operations = [
    { op: 'upsert_todo', args: { ...args, title: 'Deploy changes' }, ref: 't_cited', kind: 'task' },
    { op: 'upsert_milestone', args: { ...args, title: 'First release' }, ref: 'm_cited', kind: 'milestone' },
    { op: 'record_decision', args: { ...args, text: 'Ship today' }, ref: 'd_cited', kind: 'decision' },
    { op: 'set_blocker', args: { ...args, text: 'Waiting for approval', kind: 'user' }, ref: 'b_cited', kind: 'blocker' },
  ] as const;
  for (const { op, args: item, ref, kind } of operations) {
    execute(center.db, deps, { ...provenance, evidence: [...provenance.evidence], op, args: item });
    expect((await call('evidence', { ref })).value).toMatchObject({
      kind, text: 'title' in item ? item.title : item.text, project_id: 'p_fixture',
      project_title: 'Demo project', actor: 'ai:curator', evidence: provenance.evidence,
    });
  }
  center.db.prepare("UPDATE todos SET deleted_at=? WHERE id='t_cited'").run(center.now.toISOString());
  expect((await call('evidence', { ref: 't_cited' })).value).toBeNull();
  center.db.prepare("UPDATE projects SET deleted_at=? WHERE id='p_fixture'").run(center.now.toISOString());
  expect((await call('evidence', { ref: 'm_cited' })).value).toBeNull();
});

test('A question citation links to its own session, project and evidence after resolution.', async () => {
  center.db.prepare(`INSERT INTO questions (id, project_id, session_key, status, created_by, created_at, prompt, evidence)
    VALUES ('q_cited', 'p_fixture', 'claude:abcd1234', 'answered', 'ai:curator', ?, 'Ship today?', ?)`)
    .run(center.now.toISOString(), JSON.stringify([address + '#1']));
  expect((await call('evidence', { ref: 'question:q_cited' })).value).toMatchObject({
    kind: 'question', text: 'Ship today?', status: 'answered', project_id: 'p_fixture',
    session: { short_id: 'abcd1234' }, evidence: [address + '#1'],
  });
});

test('A chunk line citation shows the requested text even past the preview limit.', async () => {
  const chunk = center.db.prepare('SELECT id FROM chunks LIMIT 1').get()!;
  center.db.prepare('UPDATE chunks SET text=? WHERE id=?').run('a'.repeat(5000) + '\nCited line\nAnother line', chunk.id);
  const ref = 'chunk:' + chunk.id;
  expect((await call('evidence', { ref: ref + '#L2-L3' })).value).toMatchObject({
    cited_lines: 'Cited line\nAnother line', session: { short_id: 'abcd1234' },
  });
  expect((await call('evidence', { ref: ref + '#L7' })).value.cited_lines).toBeNull();
});

test('A digest citation retains older text points and the exact turns behind newer points.', async () => {
  const digest = { progress: ['Initial import'], decisions: [{ text: 'Keep imports idempotent', turns: [1], quote_ref: address + '#1' }] };
  const { lastInsertRowid } = center.db.prepare("INSERT INTO digests(session_key, json, chunk_ids) VALUES('claude:abcd1234', ?, '[]')")
    .run(JSON.stringify(digest));
  expect((await call('evidence', { ref: 'digest:' + lastInsertRowid })).value).toMatchObject({
    kind: 'digest', digest, session: { short_id: 'abcd1234' },
  });
});

test('Citation labels resolve the exact records across mixed kinds and leave missing targets unnamed.', async () => {
  const { db } = center;
  db.prepare('UPDATE sessions SET title=? WHERE key=?').run('Review imports', 'claude:abcd1234');
  const deps = { now: () => center.now, newId: (prefix: string) => prefix + '_named' };
  execute(db, deps, { op: 'upsert_todo', args: { project: 'p_fixture', title: 'Ship the collector' }, actor: 'user' });
  execute(db, deps, { op: 'upsert_milestone', args: { project: 'p_fixture', title: 'First release' }, actor: 'user' });
  execute(db, deps, { op: 'set_blocker', args: { project: 'p_fixture', text: 'Waiting for approval', kind: 'user' }, actor: 'user' });
  execute(db, deps, { op: 'record_decision', args: { project: 'p_fixture', text: 'Use SQLite' }, actor: 'user' });
  db.prepare("INSERT INTO questions (id,prompt) VALUES ('q_named','Ready to publish?')").run();
  const event = db.prepare("SELECT id FROM events WHERE op='upsert_todo'").get()!;
  const chunk = db.prepare('SELECT id FROM chunks LIMIT 1').get()!;
  const digest = db.prepare("INSERT INTO digests (session_key, json) VALUES ('claude:abcd1234','{}')").run().lastInsertRowid;
  const expected = {
    p_fixture: 'Demo project', t_named: 'Ship the collector', m_named: 'First release', b_named: 'Waiting for approval',
    d_named: 'Use SQLite', q_named: 'Ready to publish?', 'question:q_named': 'Ready to publish?',
    ['event:' + event.id]: 'Save task · Demo project', ['chunk:' + chunk.id + '#L1']: 'Review imports · Excerpt ' + chunk.id + ' · L1',
    ['digest:' + digest]: 'Review imports · Digest ' + digest, [address]: 'Review imports',
    [address + '#1']: 'Review imports · Turn 1', [address + '#1.1']: 'Review imports · Turn 1 · Item 1',
  };
  expect((await call('citation.labels', { refs: [...Object.keys(expected), address + '#2', address + '#1.2', address + '#bad',
    't_missing', 'chunk:987654321', '__proto__', 'p_fixture'] })).value).toEqual(expected);
  db.prepare("UPDATE projects SET deleted_at=? WHERE id='p_fixture'").run(center.now.toISOString());
  expect((await call('citation.labels', { refs: ['p_fixture', 't_named', 'm_named', 'd_named', 'b_named'] })).value).toEqual({});
  await expect(call('citation.labels', { refs: Array(81).fill(address) })).rejects.toThrow();
});

test('Citation names follow merged session keys and omit ambiguous prefixes.', async () => {
  const { db } = center;
  db.prepare('UPDATE sessions SET title=? WHERE key=?').run('After migration', 'claude:abcd1234');
  db.prepare("INSERT INTO sessions(key,title,merged_into) VALUES ('pending:mac:old-alias','Old title','claude:abcd1234')").run();
  db.prepare("INSERT INTO sessions(key,title) VALUES ('codex:abcd1234-other','Other session')").run();
  const digest = db.prepare("INSERT INTO digests (session_key,json) VALUES ('pending:mac:old-alias','{}')").run().lastInsertRowid;
  expect((await call('citation.labels', { refs: [address, address + '#1', 's:old-alias#1.1', 'digest:' + digest] })).value).toEqual({
    's:old-alias#1.1': 'After migration · Turn 1 · Item 1', ['digest:' + digest]: 'After migration · Digest ' + digest,
  });
});
