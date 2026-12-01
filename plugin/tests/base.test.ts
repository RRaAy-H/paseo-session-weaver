import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { readItem, readTurn, REFUSAL_NOTE } from '../../src/context/read.ts';
import { getSessionMap, readChapter } from '../../src/context/session-map.ts';
import { execute } from '../../src/domain/execute.ts';
import { briefing, homeLines } from '../../src/domain/modules/home.ts';
import { getModuleItems, getProjectBoard } from '../../src/domain/modules/read.ts';
import type { OpName } from '../../src/domain/ops.ts';
import { ChangeFeed } from '../../src/server/change-feed.ts';
import { disabledStatus } from '../../src/understand/status.ts';
import { agent, config, event, OTHER_SOURCE, OTHER_TOKEN, PaseoWriter, startCenter, type Center } from '../../tests/helpers/center.ts';
import { registerBase } from '../server/base.ts';
import { citationLabels } from '../server/citation-labels.ts';

let center: Center;
let feed: ChangeFeed;
let writer: PaseoWriter;
let isRunning: boolean;
let ids: number;
const handle = vi.fn();
const remote = config.paseoCollectors![OTHER_SOURCE].serverId;
const KEY = 'claude:abcd1234';
const address = 's:abcd1234';
const project = 'p_1';
const deps = { now: () => center.now, newId: (prefix: string) => `${prefix}_${++ids}` };
const says = (text: string, ...turns: number[]) => JSON.stringify({ text, turns });

async function call(name: string, input: object = {}) {
  const [contract, invoke] = handle.mock.calls.find(([rpc]) => rpc.name === 'base.' + name)!;
  return contract.output.parse(await invoke(contract.input.parse(input)));
}
function user(op: OpName, args: object) {
  const done = execute(center.db, deps, { op, args, actor: 'user' });
  if (done.status !== 'applied') throw new Error(op + ' was ' + done.status);
  return done;
}
function curator(op: OpName, args: object, evidence = [address + '#c1']) {
  const done = execute(center.db, deps, { op, args, actor: 'ai:curator', reason: 'from the chapter', evidence });
  if (done.status !== 'applied') throw new Error(op + ' was ' + done.status);
  return done;
}
/** Listens to `base.changes` and returns what was pushed so far. */
async function subscribe() {
  const subscription = handle.mock.calls.find(([rpc]) => rpc.name === 'base.changes')![1];
  const controller = new AbortController();
  const push = vi.fn().mockResolvedValue(undefined);
  subscription({}, { signal: controller.signal, push });
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('ready'));
  push.mockClear();
  return { push, controller };
}

beforeEach(async () => {
  center = startCenter();
  ids = 0;
  isRunning = true;
  feed = new ChangeFeed(center.db, { now: () => center.now, status: disabledStatus });
  writer = new PaseoWriter(center, 'remote-writer', OTHER_TOKEN, OTHER_SOURCE, remote);
  await writer.lease();
  await writer.snapshot([agent('agent-remote', { native_id: 'abcd1234', native_id_origin: 'runtime', title: 'Importer work' })]);
  await writer.batch(writer.batchBody('agent-remote', null, { epoch: 'epoch-1', seq: 2 }, [
    event('prompt', 1, { kind: 'user', text: 'Import the old sheet' }), event('reply', 2, { text: 'Imported it' }),
  ]));
  center.db.prepare('INSERT INTO session_maps (session_key, header, as_of_turn, updated_at) VALUES (?, ?, 1, ?)')
    .run(KEY, `{"goal":${says('Import the old sheet.', 1)},"state":${says('Imported.', 1)},"next":null}`, center.now.toISOString());
  center.db.prepare(`INSERT INTO session_chapters (session_key, position, title, asked, outcome, key_moments, turn_start, turn_end, closed, updated_at)
    VALUES (?, 1, 'First import', ?, ?, ?, 1, 1, 1, ?)`)
    .run(KEY, says('The user asked for an import.', 1), says('The sheet was imported.', 1), JSON.stringify([{ kind: 'result', text: 'Import ran', turn: 1 }]), center.now.toISOString());
  user('create_project', { title: 'Importer' });
  user('link_session', { project, session: KEY });
  user('set_template', { project, template: 'build' });
  handle.mockClear();
  registerBase({ handle }, {
    center: async () => isRunning ? { db: center.db, feed, sources: {} } : { reason: 'The center is not ready yet.' },
    writer: async () => ({ db: center.db, deps }),
    now: () => center.now, whenReady: () => () => {},
  });
});
afterEach(() => { feed.stop(); center.close(); });

test('The home page returns the domain lines in the asked language and area.', async () => {
  await call('areas.write', { areas: ['company', 'personal'] });
  user('set_area', { project, area: 'company' });
  curator('add_module_item', { project, module: 'path', slot: 'outcomes', content: { title: 'Sheet import works', done_when: 'A sheet imports.', status: 'done' } });
  const home = (await call('home', { language: 'zh' })).value;
  expect(home).toEqual(homeLines(center.db, center.now, {}, 'zh'));
  expect(home.lines).toMatchObject([{ project_id: project, area: 'company', template: 'build', position: expect.stringContaining('1') }]);
  expect((await call('home', { language: 'en', area: 'personal' })).value).toEqual({ lines: [], no_project: null, closed: 0 });
});

test('The project page returns the board: shown items with their locks and source counts, and counts of the rest.', async () => {
  user('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'Check the import' } });
  for (const text of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) curator('add_module_item', { project, module: 'now_next', slot: 'next', content: { text } });
  const board = (await call('project', { id: project, language: 'en' })).value;
  expect(board).toEqual(getProjectBoard(center.db, center.now, project, 'en'));
  const nowNext = board.modules.find((module: { id: string }) => module.id === 'now_next');
  expect(nowNext.slots[0].shown).toMatchObject([{ content: { text: 'Check the import' }, locks: ['text'], source_count: 0, created_by: 'user' }]);
  expect(nowNext.slots[1]).toMatchObject({ cap: 5, below_line: 1, done: 0 });
  expect(nowNext.slots[1].shown[0]).toMatchObject({ source_count: 1, created_by: 'ai:curator', locks: [] });
  expect((await call('project', { id: 'p_missing', language: 'en' })).value).toBeNull();
});

test('The Sessions card lists the sessions a project counts, with the agent Paseo opens.', async () => {
  expect((await call('sessions', { project })).value).toEqual([
    { address, title: 'Importer work', bucket: 'running', reason: null, since: center.now.toISOString(), agent: { agentId: 'agent-remote', serverId: remote } },
  ]);
  expect((await call('sessions')).value).toEqual([]);
  user('unlink_session', { project, session: KEY });
  expect((await call('sessions')).value).toMatchObject([{ address }]);
});

test('A module read returns every list with what is below the line, done and deleted.', async () => {
  const kept = curator('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'Keep' } }).id!;
  const finished = curator('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'Finish' } }).id!;
  const dropped = curator('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'Drop' } }).id!;
  curator('complete_module_item', { project, id: finished });
  user('delete_module_item', { project, id: dropped });
  const lists = (await call('module', { project, module: 'now_next' })).value;
  expect(lists).toEqual(getModuleItems(center.db, project, 'now_next'));
  expect(lists[0]).toMatchObject({ id: 'now', active: [{ id: kept, sources: [address + '#c1'] }], done: [{ id: finished }], deleted: [{ id: dropped }] });
  expect((await call('module', { project: 'p_missing', module: 'now_next' })).value).toBeNull();
});

test('The session map is read by the session address and refuses any other address.', async () => {
  const map = (await call('session-map', { session: address })).value;
  expect(map).toEqual(getSessionMap(center.db, center.now, KEY));
  expect(map.chapters).toMatchObject([{ title: 'First import', asked: { sources: [address + '#1'] } }]);
  await expect(call('session-map', { session: address + '#1' })).rejects.toThrow('Expected a session address');
});

test('The briefing counts from the user’s last visit, which only base.seen moves.', async () => {
  curator('add_module_item', { project, module: 'path', slot: 'outcomes', content: { title: 'Sheet import works', done_when: 'A sheet imports.', status: 'doing' } });
  const first = (await call('briefing', { language: 'en' })).value;
  expect(first).toEqual(briefing(center.db, center.now, { reader: 'user' }, 'en'));
  expect(first.items).toMatchObject([{ kind: 'position_changed', project_id: project }]);
  expect((await call('briefing', { language: 'en' })).value).toEqual(first);
  expect(center.db.prepare('SELECT count(*) AS n FROM reader_cursors').get()).toEqual({ n: 0 });

  expect(await call('seen', { through: first.through_event_id + 100 })).toEqual({ ok: true });
  expect(center.db.prepare('SELECT reader, last_event_id FROM reader_cursors').all()).toEqual([{ reader: 'user', last_event_id: first.through_event_id }]);
  expect((await call('briefing', { language: 'en' })).value.items).toEqual([]);
});

test('The areas are the user’s list; one a project is filed under cannot be dropped.', async () => {
  expect((await call('areas')).value).toEqual([]);
  expect(await call('areas.write', { areas: ['company', 'personal'] })).toEqual({ areas: ['company', 'personal'] });
  expect((await call('areas')).value).toEqual(['company', 'personal']);
  user('set_area', { project, area: 'company' });
  expect(await call('areas.write', { areas: ['personal'] })).toMatchObject({ status: 'rejected', code: 'conflict' });
  expect((await call('areas')).value).toEqual(['company', 'personal']);
});

test('A turn address opens the turn with its session; refused text is marked, not hidden.', async () => {
  const turn = readTurn(center.db, 'abcd1234', 1);
  const opened = (await call('record', { address: address + '#1' })).value;
  expect(opened).toEqual({ kind: 'turn', address: address + '#1', session: { short_id: 'abcd1234', title: 'Importer work' }, refusal_note: null,
    ts_start: expect.any(String), ts_end: expect.any(String), items: turn.items });
  expect(opened.items.map((item: { text: string }) => item.text)).toEqual(['Import the old sheet', 'Imported it']);

  // The digest of the chunk these messages are in was refused.
  center.db.exec('UPDATE chunks SET digest_block_id=1');
  const refused = (await call('record', { address: address + '#1' })).value;
  expect(refused).toMatchObject({ refusal_note: REFUSAL_NOTE, items: [{ text: 'Import the old sheet', refused: true }, { text: 'Imported it', refused: true }] });
});

test('An item address opens one item of a turn, a page at a time.', async () => {
  expect((await call('record', { address: address + '#1.2', offset: 4 })).value)
    .toEqual({ kind: 'item', address: address + '#1.2', text: 'rted it', total: 11, next_offset: null, refused: false, missing: false });
  expect((await call('record', { address: address + '#1.1' })).value.text).toBe(readItem(center.db, 'abcd1234', 1, 1, { offset: 0 }).text);
});

test('A chapter address opens the chapter with the outline of its turns.', async () => {
  const chapter = (await call('record', { address: address + '#c1' })).value;
  expect(chapter).toMatchObject({ kind: 'chapter', address: address + '#c1', session: address, session_title: 'Importer work', earlier: 0,
    chapter: getSessionMap(center.db, center.now, KEY).chapters[0],
    turns: [{ address: address + '#1', n: 1, user: 'Import the old sheet', assistant: 'Imported it', refused: false }] });
  expect(chapter.turns).toHaveLength(readChapter(center.db, center.now, 'abcd1234', 1)!.turns.length);
  expect((await call('record', { address: address + '#c9' })).value).toBeNull();
});

test('Chunk, digest, event and question addresses open the stored record.', async () => {
  const chunk = center.db.prepare('SELECT id, text FROM chunks LIMIT 1').get()!;
  expect((await call('record', { address: 'chunk:' + chunk.id })).value).toMatchObject({
    kind: 'chunk', address: 'chunk:' + chunk.id, session: { short_id: 'abcd1234', title: 'Importer work' }, cited_lines: null, digest: null,
    chunks: [{ id: chunk.id, kind: 'transcript', text: chunk.text, truncated: false }],
  });
  expect((await call('record', { address: 'chunk:' + chunk.id + '#L1' })).value.cited_lines).toBe(String(chunk.text).split('\n')[0]);

  const digest = { progress: ['Imported'], decisions: [{ text: 'Keep imports idempotent', turns: [1] }] };
  const stored = center.db.prepare("INSERT INTO digests(session_key, json, chunk_ids) VALUES(?, ?, ?)").run(KEY, JSON.stringify(digest), JSON.stringify([chunk.id]));
  expect((await call('record', { address: 'digest:' + stored.lastInsertRowid })).value).toMatchObject({ kind: 'digest', digest, chunks: [{ id: chunk.id }] });

  const added = curator('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'Check' } });
  expect((await call('record', { address: 'event:' + added.event_id })).value).toEqual({
    kind: 'event', address: 'event:' + added.event_id, text: 'add_module_item', detail: 'from the chapter', at: center.now.toISOString(), actor: 'ai:curator',
    status: null, project_id: project, project_title: 'Importer', session: null, evidence: [address + '#c1'],
  });

  center.db.prepare(`INSERT INTO questions (id, project_id, session_key, status, created_by, created_at, prompt, evidence)
    VALUES ('q_cited', ?, ?, 'answered', 'ai:curator', ?, 'Ship today?', '[]')`).run(project, KEY, center.now.toISOString());
  expect((await call('record', { address: 'question:q_cited' })).value).toMatchObject({ kind: 'question', text: 'Ship today?', status: 'answered', session: { short_id: 'abcd1234' } });
});

test('An address with nothing behind it is null; one that is no evidence address is refused.', async () => {
  for (const missing of ['chunk:987654', 'digest:987654', 'event:987654', address + '#99', address + '#1.9', 's:nosuchsession#1', 's:nosuchsession#1.1', 's:nosuchsession#c1']) {
    expect((await call('record', { address: missing })).value, missing).toBeNull();
  }
  await expect(call('record', { address })).rejects.toThrow('Expected a turn, turn item or chapter address');
  await expect(call('record', { address: 'p_1' })).rejects.toThrow('Expected an evidence address');
});

test('The user adds, deletes and restores module items through base.operate, and what they write is locked.', async () => {
  const added = await call('operate', { op: 'add_module_item', args: { project, module: 'now_next', slot: 'now', content: { text: 'Mine' } } });
  expect(added).toMatchObject({ status: 'applied', id: expect.any(String) });
  expect(center.db.prepare('SELECT created_by, locks FROM module_items WHERE id=?').get(added.id)).toEqual({ created_by: 'user', locks: '["text"]' });
  expect(await call('operate', { op: 'delete_module_item', args: { project, id: added.id } })).toMatchObject({ status: 'applied' });
  expect(await call('operate', { op: 'restore_module_item', args: { project, id: added.id } })).toMatchObject({ status: 'applied' });
  expect(await call('operate', { op: 'unlock_field', args: { table: 'module_items', id: added.id, field: 'text' } })).toMatchObject({ status: 'applied' });
  expect(center.db.prepare('SELECT locks, deleted_at FROM module_items WHERE id=?').get(added.id)).toEqual({ locks: '[]', deleted_at: null });
  expect(await call('operate', { op: 'set_priority', args: { project, priority: 'P0' } })).toMatchObject({ status: 'applied' });
  expect(await call('operate', { op: 'set_template', args: { project, template: 'operations' } })).toMatchObject({ status: 'applied' });
  expect(await call('operate', { op: 'edit_module_item', args: { project, id: 'mi_missing', content: { text: 'x' } } })).toMatchObject({ status: 'rejected', code: 'not_found' });
});

test('The user undoes a model’s change to a module and a change of a project setting, and can undo the undo.', async () => {
  const added = curator('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'Not wanted' } });
  const undone = await call('operate', { op: 'revert_event', args: { event_id: added.event_id } });
  expect(undone).toMatchObject({ status: 'applied' });
  expect(center.db.prepare('SELECT deleted_at, vetoed FROM module_items WHERE id=?').get(added.id!)).toEqual({ deleted_at: center.now.toISOString(), vetoed: 1 });
  expect(await call('operate', { op: 'revert_event', args: { event_id: undone.event_id } })).toMatchObject({ status: 'applied' });
  expect(center.db.prepare('SELECT deleted_at FROM module_items WHERE id=?').get(added.id!)).toEqual({ deleted_at: null });

  const ranked = await call('operate', { op: 'set_priority', args: { project, priority: 'P0' } });
  expect(await call('operate', { op: 'revert_event', args: { event_id: ranked.event_id } })).toMatchObject({ status: 'applied' });
  expect(center.db.prepare('SELECT priority FROM projects WHERE id=?').get(project)).toEqual({ priority: null });
  expect(await call('operate', { op: 'revert_event', args: { event_id: 987654 } })).toMatchObject({ status: 'rejected', code: 'not_found' });
});

test('base.operate undoes nothing of the old ledger: not a task, not a project’s brief, not its creation.', async () => {
  const task = user('upsert_todo', { project, title: 'Review' });
  const brief = user('update_project', { project, fields: { title: 'Renamed', priority: 'P1' } });
  const created = center.db.prepare("SELECT id FROM events WHERE op='create_project'").get()!;
  for (const event_id of [task.event_id, brief.event_id, created.id]) {
    expect(await call('operate', { op: 'revert_event', args: { event_id } }), String(event_id)).toMatchObject({ status: 'rejected', code: 'not_allowed' });
  }
  expect(center.db.prepare('SELECT title FROM projects WHERE id=?').get(project)).toEqual({ title: 'Renamed' });
  expect(center.db.prepare("SELECT count(*) AS n FROM events WHERE op='revert_event'").get()).toEqual({ n: 0 });
});

test.each([
  ['an old-board operation', { op: 'upsert_todo', args: { project, title: 'Review' } }],
  ['unlocking a project field', { op: 'unlock_field', args: { table: 'projects', id: project, field: 'title' } }],
  ['arguments the operation does not take', { op: 'set_priority', args: { project, priority: 'P0', stage: 'build' } }],
])('base.operate does not take %s.', async (_, input) => {
  await expect(call('operate', input)).rejects.toThrow();
});

test('An operation tells subscribers which project to read again.', async () => {
  const { push, controller } = await subscribe();
  curator('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'Check' } });
  feed.poll();
  expect(push.mock.calls).toEqual([[{ home: true, projects: [project], sessions: [] }]]);
  controller.abort();
  curator('add_module_item', { project, module: 'now_next', slot: 'now', content: { text: 'After release' } });
  feed.poll();
  expect(push).toHaveBeenCalledTimes(1);
});

test('A session that changes names itself and the projects it is linked to.', async () => {
  const { push } = await subscribe();
  await writer.snapshot([agent('agent-remote', { native_id: 'abcd1234', native_id_origin: 'runtime', title: 'Importer work', raw_status: 'idle', status: 'idle',
    state: { pending_permissions: 0, has_pending_question: false, requires_attention: true, attention_reason: 'finished', attention_at: center.now.toISOString(),
      last_error: null, last_user_message_at: null, has_active_turn: false, background_running: 0 } })]);
  feed.poll();
  expect(push.mock.calls).toEqual([[{ home: true, projects: [project], sessions: [address] }]]);
  expect((await call('sessions', { project })).value).toMatchObject([{ bucket: 'review', reason: 'finished' }]);
});

test('A rewritten session map reaches the subscribers of that session.', async () => {
  const { push } = await subscribe();
  center.db.prepare('UPDATE session_maps SET as_of_turn=2, updated_at=? WHERE session_key=?').run(new Date(center.now.getTime() + 1000).toISOString(), KEY);
  feed.poll();
  expect(push.mock.calls).toEqual([[{ home: true, projects: [project], sessions: [address] }]]);
});

test('Saving the areas or marking the briefing read tells subscribers to read the home page again; a question does not.', async () => {
  const { push } = await subscribe();
  center.db.prepare("INSERT INTO questions (id, status, created_by, created_at, prompt, evidence) VALUES ('q_new', 'pending', 'ai:curator', ?, 'Ship?', '[]')").run(center.now.toISOString());
  feed.poll();
  expect(push).not.toHaveBeenCalled();
  await call('areas.write', { areas: ['company'] });
  await call('seen', { through: 0 });
  expect(push.mock.calls).toEqual([[{ home: true, projects: [], sessions: [] }], [{ home: true, projects: [], sessions: [] }]]);
});

test('While the center is not running a read answers with the reason.', async () => {
  isRunning = false;
  expect(await call('home', { language: 'en' })).toEqual({ reason: 'The center is not ready yet.' });
});

test('Citation labels name a chapter by its session and its title.', async () => {
  expect(citationLabels(center.db, [address + '#c1', address + '#c9'])).toEqual({ [address + '#c1']: 'Importer work · First import' });
});
