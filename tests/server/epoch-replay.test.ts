import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { MIGRATIONS } from '../../src/server/db.ts';
import { REPLAY_WINDOW_MS } from '../../src/server/ingest-repo.ts';
import { listTurns, rebuildTurns } from '../../src/server/turns.ts';
import type { TimelineEvent } from '../../src/shared/ingest-v2.ts';
import { agent, count, event, PaseoWriter, startCenter } from '../helpers/center.ts';
import type { Center } from '../helpers/center.ts';

const AGENT_ID = 'agent-1';
const FIRST_EPOCH = 'epoch-1';
const NEXT_EPOCH = 'epoch-2';
// A reloaded agent re-reads its history; the daemon stamps the replayed rows with new times.
const REPLAY_DELAY_MS = 3_600_000;

let center: Center;
let writer: PaseoWriter;

beforeEach(async () => {
  center = startCenter();
  writer = new PaseoWriter(center);
  await writer.lease();
  await writer.snapshot([agent(AGENT_ID)]);
});

afterEach(() => center.close());

const storedEvents = () => count(center.db, 'SELECT count(*) AS n FROM source_events');
const storedChunks = () => count(center.db, 'SELECT count(*) AS n FROM chunks');

function originalHistory(): TimelineEvent[] {
  return [
    event('msg:ask', 1, { kind: 'user', item_type: 'user_message', text: 'run the tests' }),
    event('tool:run', 2, {
      kind: 'tool',
      item_type: 'tool_call',
      text: '',
      tool: { name: 'shell', status: 'completed', exit_code: 0, input: 'npm test', input_truncated: null, output: 'ok', output_truncated: null, error: null },
    }),
    event('msg:answer', 3, { text: 'all tests pass' }),
  ];
}

function replayed(history: TimelineEvent[]): TimelineEvent[] {
  return history.map((e) => ({ ...e, epoch: NEXT_EPOCH, ts: new Date(Date.parse(e.ts!) + REPLAY_DELAY_MS).toISOString() }));
}

async function deliverOriginal(): Promise<void> {
  const history = originalHistory();
  const sent = await writer.batch(writer.batchBody(AGENT_ID, null, { epoch: FIRST_EPOCH, seq: history.length }, history));
  expect(sent.status).toBe(200);
}

async function deliverReplay(events: TimelineEvent[]): Promise<void> {
  const sent = await writer.batch(
    writer.batchBody(AGENT_ID, { epoch: FIRST_EPOCH, seq: 3 }, { epoch: NEXT_EPOCH, seq: events.length }, events, {
      reset: { previous_epoch: FIRST_EPOCH, reason: 'replacement' },
    }),
  );
  expect(sent.status).toBe(200);
}

test('history replayed in a new epoch with only new timestamps stores no new events', async () => {
  await deliverOriginal();
  const before = storedEvents();
  await deliverReplay(replayed(originalHistory()));
  expect(storedEvents()).toBe(before);
});

test('history replayed in a new epoch with only new timestamps produces no new chunks', async () => {
  await deliverOriginal();
  const before = storedChunks();
  await deliverReplay(replayed(originalHistory()));
  expect(storedChunks()).toBe(before);
});

test('a replayed event keeps the timestamp it was first stored with', async () => {
  await deliverOriginal();
  await deliverReplay(replayed(originalHistory()));
  const stamps = center.db.prepare("SELECT DISTINCT ts FROM source_events WHERE event_key = 'msg:answer'").all();
  expect(stamps).toEqual([{ ts: originalHistory()[2]!.ts }]);
});

test('an event replayed with other text is still stored as a new version', async () => {
  await deliverOriginal();
  const before = storedEvents();
  const history = replayed(originalHistory());
  history[2] = { ...history[2]!, text: 'all tests pass except one' };
  await deliverReplay(history);
  expect(storedEvents()).toBe(before + 1);
});

// A reloaded agent's history names messages by the provider's ids, not the ones Paseo gave them when they were sent or
// streamed, and stamps them with the provider's own time, a moment later.
describe('messages replayed under other ids', () => {
  const PROVIDER_DELAY_MS = 1_000;
  const sent = (n: number, epoch = FIRST_EPOCH) => event(`msg:sent-${n}`, 2 * n - 1, { kind: 'user', item_type: 'user_message', text: `request ${n}`, epoch });
  const streamed = (n: number, epoch = FIRST_EPOCH) => event(`msg:stream-${n}`, 2 * n, { text: `answer ${n}`, epoch });
  const fromProvider = (e: TimelineEvent, seq: number, delayMs = PROVIDER_DELAY_MS): TimelineEvent => ({
    ...e,
    key: e.key.replace(/^msg:/, 'msg:provider-'),
    epoch: NEXT_EPOCH,
    seq_start: seq,
    seq_end: seq,
    ts: new Date(Date.parse(e.ts!) + delayMs).toISOString(),
  });
  const lateTool = event('tool:late', 3, {
    kind: 'tool', item_type: 'tool_call', text: '', epoch: NEXT_EPOCH,
    tool: { name: 'shell', status: 'completed', exit_code: 0, input: 'ls', input_truncated: null, output: '', output_truncated: null, error: null },
  });
  let session: string;

  async function live(turns: number): Promise<void> {
    const events = Array.from({ length: turns }, (_, i) => [sent(i + 1), streamed(i + 1)]).flat();
    const batch = await writer.batch(writer.batchBody(AGENT_ID, null, { epoch: FIRST_EPOCH, seq: events.length }, events));
    expect(batch.status).toBe(200);
    session = String(batch.json.session_key);
  }

  async function reload(events: TimelineEvent[], base = 4): Promise<{ review: number; materialized: number }> {
    const batch = await writer.batch(
      writer.batchBody(AGENT_ID, { epoch: FIRST_EPOCH, seq: base }, { epoch: NEXT_EPOCH, seq: events.length }, events, {
        reset: { previous_epoch: FIRST_EPOCH, reason: 'replacement' },
      }),
    );
    expect(batch.status).toBe(200);
    return batch.json;
  }

  const dispositions = () =>
    center.db.prepare("SELECT event_key, disposition FROM source_events WHERE event_key LIKE 'msg:provider-%' ORDER BY id").all();

  test('a replayed user message and answer are kept as evidence: no new turn, nothing analysed again', async () => {
    await live(2);
    const turns = listTurns(center.db, session);
    const chunks = storedChunks();

    const ack = await reload([fromProvider(sent(1), 1), fromProvider(streamed(1), 2), fromProvider(sent(2), 3), fromProvider(streamed(2), 4)]);

    expect(ack).toMatchObject({ review: 4, materialized: 0 });
    expect(dispositions()).toEqual(['sent-1', 'stream-1', 'sent-2', 'stream-2'].map((id) => ({ event_key: `msg:provider-${id}`, disposition: 'replay' })));
    expect(listTurns(center.db, session)).toEqual(turns);
    expect(storedChunks()).toBe(chunks);
  });

  test('rebuilding the turns leaves the replays out as ingestion did', async () => {
    await live(2);
    await reload([fromProvider(sent(1), 1), fromProvider(streamed(1), 2), lateTool, fromProvider(sent(2), 4)]);
    const fromIngestion = listTurns(center.db, session);
    expect(fromIngestion.map((turn) => [turn.n, turn.tool_calls])).toEqual([[1, 0], [2, 1]]);
    rebuildTurns(center.db, session);
    expect(listTurns(center.db, session)).toEqual(fromIngestion);
  });

  test('the same words stamped further apart than the window are another message', async () => {
    await live(1);
    await reload([fromProvider(sent(1), 1, REPLAY_WINDOW_MS + 1_000)], 2);
    expect(dispositions()).toEqual([{ event_key: 'msg:provider-sent-1', disposition: 'materialized' }]);
    expect(listTurns(center.db, session)).toHaveLength(2);
  });

  test('the same words sent twice within one epoch stay two messages', async () => {
    const twice = [sent(1), { ...sent(1), key: 'msg:sent-again', seq_start: 2, seq_end: 2, ts: new Date(Date.parse(sent(1).ts!) + PROVIDER_DELAY_MS).toISOString() }];
    const batch = await writer.batch(writer.batchBody(AGENT_ID, null, { epoch: FIRST_EPOCH, seq: 2 }, twice));
    expect(listTurns(center.db, String(batch.json.session_key))).toHaveLength(2);
  });

  test('a database from before the fix drops its replay turns on upgrade and keeps the numbers of the others', async () => {
    await live(2);
    await reload([fromProvider(sent(1), 1), fromProvider(streamed(1), 2), lateTool, fromProvider(sent(2), 4)]);
    const third = { ...sent(3, NEXT_EPOCH), seq_start: 5, seq_end: 5 };
    expect((await writer.batch(writer.batchBody(AGENT_ID, { epoch: NEXT_EPOCH, seq: 4 }, { epoch: NEXT_EPOCH, seq: 5 }, [third]))).status).toBe(200);
    // What the center stored before it recognised replays: each one an event of its own, indexed like any other.
    center.db.exec("UPDATE source_events SET disposition='materialized' WHERE disposition='replay'; DROP INDEX source_event_messages");
    rebuildTurns(center.db, session);
    expect(listTurns(center.db, session).map((turn) => turn.first_key)).toEqual(['msg:sent-1', 'msg:sent-2', 'msg:provider-sent-1', 'msg:provider-sent-2', 'msg:sent-3']);

    center.db.exec(MIGRATIONS.find((migration) => migration.includes('CREATE INDEX source_event_messages'))!);

    expect(listTurns(center.db, session).map((turn) => [turn.n, turn.first_key, turn.tool_calls])).toEqual([
      [1, 'msg:sent-1', 0],
      [2, 'msg:sent-2', 0],
      [3, 'tool:late', 1],
      [5, 'msg:sent-3', 0],
    ]);
    expect(center.db.prepare('SELECT has_user FROM turns WHERE session_key=? AND n=3').get(session)).toEqual({ has_user: 0 });
    expect(center.db.prepare("SELECT count(*) AS n FROM source_events WHERE disposition='replay'").get()).toEqual({ n: 3 });
    expect(center.db.prepare('SELECT count(*) AS n FROM turn_items WHERE session_key=?').get(session)).toEqual({ n: 6 });
  });
});
