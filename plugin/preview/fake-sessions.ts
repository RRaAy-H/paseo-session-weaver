import type { Bucket } from './fixtures.ts';

// What the fake base says about one session: its map, and the records its addresses open. Most sessions get the same
// three chapters, worded after their title, which is enough to draw a map, a chapter, a turn and a paged item. A few
// are drawn in full for the Session map: one long session in progress, and one with no map yet.

export type Session = { short: string; title: string; bucket: Bucket; reason: string | null; since: string; project: string | null };
type MomentKind = 'decision' | 'result' | 'failure' | 'pivot';
type ChapterRelation = 'branch' | 'follow_up' | 'fix';
type ChapterParent = { parent: number; relation: ChapterRelation };
/** Tag, title, what was asked, how it ended, key moments (kind, text, turn), first and last turn, when it started/ran, and optional causal parent. */
type Outline = Array<[string, string, string, string, Array<[MomentKind, string, number]>, number, number, { startedBefore: number; lasted: number } | null, ChapterParent?]>;

const MINUTE_MS = 60_000;
const DAY = 24 * 60;
const ITEM_PAGE_CHARS = 800;
// The preview lists at most this many turns of a chapter, fewer than the server, so that a long chapter shows what
// was left out.
const OUTLINE_TURNS = 10;
export const CJK = /\p{Script=Han}/u;

/** A session worked on for ten days, still running, its map two turns behind. Times are minutes before the session's last activity. */
const LONG: { outline: Outline; header: Record<'goal' | 'state' | 'next', [string, number[]]>; asOfTurn: number; turns: number } = {
  asOfTurn: 59, turns: 61,
  header: {
    goal: ['A device that was offline for a day receives every missed edit, in order.', [1, 31]],
    state: ['Replay order and memory are fixed; the backpressure draft passes 3 of 5 cases.', [51, 55, 59]],
    next: ['Fix the reconnect-storm case, then keep replay correct after compaction.', [59]],
  },
  outline: [
    ['Replay order', 'Reproduce the out-of-order replay', 'Find why two devices replay edits in different orders.', 'Reproduced with two devices reconnecting together.',
      [['result', 'Failing case isolated in the two-devices test', 5]], 1, 6, { startedBefore: 11 * DAY, lasted: 68 }],
    ['Replay order', 'Rule out clock skew', 'Check whether device clocks cause it.', 'Not the cause; the order is already right when edits are written.',
      [['failure', 'Clock-skew fix changed nothing', 8], ['pivot', 'Stop looking at clocks; look at replay', 9]], 7, 9, { startedBefore: 11 * DAY - 70, lasted: 36 }, { parent: 1, relation: 'branch' }],
    ['Replay order', 'Find the per-device log flaw', 'Show the smallest case that fails and say why.', 'The log is keyed by device, so a device replays its own edits first.',
      [['result', 'Smallest failing case: 2 devices, 2 edits each', 11], ['decision', 'Store edits per document, not per device', 12]], 10, 12, { startedBefore: 9 * DAY, lasted: 38 }, { parent: 1, relation: 'branch' }],
    ['Replay order', 'Move the log to per-document keys', 'Do it per document.', 'Done; all 13 replay tests pass.', [['result', '13 replay tests pass', 13]], 13, 16, { startedBefore: 9 * DAY - 42, lasted: 18 }, { parent: 3, relation: 'fix' }],
    ['Replay order', 'Add an ordering fuzz test', 'Add a fuzz test for ordering before moving on.', '2,000 interleavings run in CI with no failure.',
      [['result', '200 interleavings, 0 failures', 18], ['failure', 'CI timed out at 2,000 runs', 22], ['result', '0 failures in 2,000 runs, sharded four ways', 27]], 17, 27,
      { startedBefore: 9 * DAY - 63, lasted: 2 * DAY + 315 }, { parent: 4, relation: 'follow_up' }],
    ['Retention', 'Decide the retention window', 'How long should the relay keep edits?', '30 days, because field crews can be offline for three weeks.',
      [['decision', 'Keep 30 days of edits (was 7)', 31]], 28, 31, { startedBefore: 5 * DAY, lasted: 35 }],
    ['Streaming', 'Measure a far-behind device', 'What happens when a device is 10k edits behind?', 'Slow but correct at 10k; the relay runs out of memory at 50k.',
      [['result', 'A 10k-edit backlog takes 41 s to replay', 35], ['failure', 'Relay memory hits the limit at 50k edits', 38]], 32, 39, { startedBefore: 4 * DAY, lasted: 150 }, { parent: 6, relation: 'branch' }],
    ['Streaming', 'Try streaming replay', 'Make a 50k-edit backlog replay without the memory spike.', 'Replay streams in pages of 500 and memory stays flat.',
      [['pivot', 'Batch replay dropped; stream in pages of 500', 43], ['decision', 'Replay in pages of 500 edits', 44], ['result', '50k backlog replays in constant memory', 51]], 40, 52,
      { startedBefore: 3 * DAY, lasted: 495 }, { parent: 7, relation: 'fix' }],
    ['Streaming', 'Check replay after a relay restart', 'Does a restart in the middle of a replay lose anything?', 'No; the cursor resumes from the last acknowledged edit.',
      [['result', 'Restart mid-replay: 0 edits lost in 50 runs', 55]], 53, 55, { startedBefore: 2 * DAY, lasted: 50 }, { parent: 8, relation: 'follow_up' }],
    ['Backpressure', 'Add backpressure for far-behind devices', 'Slow the senders when a device is 10k edits behind.', 'The draft passes 3 of 5 cases.',
      [['decision', 'Signal backpressure per document', 57], ['failure', 'Reconnect-storm case still fails', 59]], 56, 59, { startedBefore: DAY, lasted: 0 }, { parent: 7, relation: 'follow_up' }],
  ],
};
const DRAWN: Record<string, typeof LONG> = { 'Relay replay ordering': LONG };
/** A session the map writer has not reached. It belongs to no project: module items cite the chapters of every project session. */
const UNMAPPED: Record<string, number> = { 'Draft a reply to the landlord': 3 };

function outlineOf(session: Session): Outline {
  const drawn = DRAWN[session.title];
  if (drawn) return drawn.outline;
  if (session.title in UNMAPPED) return [];
  const isOpen = session.bucket === 'running' || session.bucket === 'needs_input';
  return CJK.test(session.title) ? [
    ['方案定位', '商定做法', `问怎样着手“${session.title}”。`, '决定先量出现状，再做最小的改动。', [['decision', '先测量，再动手。', 3]], 1, 5, null],
    ['核心实现', '第一次尝试', '要一个能跑通的版本。', '跑通了，五个用例里有一个失败。', [['result', '第一次运行通过 3 个用例。', 9], ['failure', '突发重连的用例超时。', 11]], 6, 12, null],
    ['核心实现', '换一条路', '失败之后要求换一种做法。', isOpen ? '还在进行。' : '改完后全部通过。', [['pivot', '改为单独处理失败的用例。', 14]], 13, 16, null],
  ] : [
    ['Approach', 'Agree on the approach', `Asked how to go about “${session.title}”.`, 'Settled on measuring first, then the smallest change.', [['decision', 'Measure before changing anything.', 3]], 1, 5, null],
    ['Core flow', 'First attempt', 'Asked for a first working version.', 'It ran, and one of five cases failed.', [['result', 'The first run passed 3 of 5 cases.', 9], ['failure', 'The burst case timed out.', 11]], 6, 12, null],
    ['Core flow', 'Change of plan', 'Asked to try the other approach after the failure.', isOpen ? 'Still in progress.' : 'Every case passes after the change.', [['pivot', 'Handle the failing case on its own.', 14]], 13, 16, null],
  ];
}

export function chaptersOf(session: Session) {
  const address = 's:' + session.short;
  const isOpen = session.bucket === 'running' || session.bucket === 'needs_input';
  const turn = (n: number): string => `${address}#${n}`;
  const told = (line: string, ...turns: number[]) => ({ text: line, sources: turns.map(turn) });
  const outline = outlineOf(session);
  const last = Date.parse(session.since);
  const started = last - 3 * 60 * MINUTE_MS;
  return outline.map(([tag, title, asked, outcome, moments, first, end, times, link], index) => {
    const isCurrent = isOpen && index === outline.length - 1;
    const from = times ? last - times.startedBefore * MINUTE_MS : started + index * 60 * MINUTE_MS;
    return {
      position: index + 1, tag, parent_chapter: link?.parent ?? null, relation: link?.relation ?? null,
      title, asked: told(asked, first), outcome: told(outcome, ...(end > first ? [end - 1, end] : [end])),
      key_moments: moments.map(([kind, line, at]) => ({ kind, text: line, turn: turn(at) })), first_turn: turn(first), last_turn: turn(end),
      started_at: new Date(from).toISOString(), ended_at: isCurrent ? null : new Date(times ? from + times.lasted * MINUTE_MS : from + 60 * MINUTE_MS).toISOString(),
      closed: !isCurrent,
    };
  });
}

/** The map as `base.session-map` gives it, before the fake base adds the session's projects and agent. */
export function sessionMapOf(session: Session) {
  const chapters = chaptersOf(session);
  const drawn = DRAWN[session.title];
  const last = chapters.at(-1);
  // A running session has turns its map has not caught up with.
  const isBehind = session.bucket === 'running';
  const asOfTurn = drawn?.asOfTurn ?? (last ? 16 : 0);
  const turns = drawn?.turns ?? UNMAPPED[session.title] ?? (isBehind ? 18 : 16);
  const told = (text: string, numbers: number[]) => ({ text, sources: numbers.map((n) => `s:${session.short}#${n}`) });
  const nodes = chapters.flatMap((chapter) => {
    const firstNum = Number(chapter.first_turn.split('#')[1]);
    const list: Array<{
      key: string;
      chapter: number | null;
      kind: 'user' | 'output' | 'tool' | 'subagent' | 'question';
      status?: 'ok' | 'failed';
      text: string;
      turn: number;
      address: string;
      match_texts: string[];
    }> = [
      {
        key: `n:${firstNum}.1`,
        chapter: chapter.position,
        kind: 'user',
        text: chapter.asked.text,
        turn: firstNum,
        address: `${chapter.first_turn}.1`,
        match_texts: [chapter.asked.text],
      },
    ];
    chapter.key_moments.forEach((moment, index) => {
      const n = Number(moment.turn.split('#')[1]);
      const isFailure = moment.kind === 'failure';
      list.push({
        key: `n:${n}.${index + 2}`,
        chapter: chapter.position,
        kind: isFailure ? 'tool' : 'output',
        ...(isFailure ? { status: 'failed' as const } : {}),
        text: moment.text,
        turn: n,
        address: `${moment.turn}.${index + 2}`,
        match_texts: [moment.text],
      });
    });
    return list;
  });
  return {
    session: 's:' + session.short, title: session.title, bucket: session.bucket, bucket_reason: session.reason, bucket_since: session.since,
    header: drawn ? {
      goal: told(...drawn.header.goal), state: told(...drawn.header.state), next: told(...drawn.header.next),
    } : last ? {
      goal: chapters[0].asked, state: last.outcome,
      next: session.bucket === 'done' ? null : { text: last.key_moments.at(-1)!.text, sources: [last.key_moments.at(-1)!.turn] },
    } : null,
    chapters, as_of_turn: asOfTurn, turns, turns_behind: turns - asOfTurn,
    nodes,
    active_goal: null,
    turn_headers: drawn ? [
      { turn: 17, title: 'Scope ordering fuzz test harness' },
      { turn: 18, title: 'Run 200 fuzz interleavings with zero failures' },
      { turn: 22, title: 'Diagnose CI timeout at 2,000 fuzz runs' },
      { turn: 27, title: 'Shard 2,000 fuzz runs four ways to pass CI' },
      { turn: 56, title: 'Plan sender throttling for 10k-edit backlog' },
      { turn: 57, title: 'Choose per-document backpressure signaling' },
      { turn: 59, title: 'Draft passes 3/5 cases; reconnect storm fails' },
    ] : [],
  };
}

/** A turn as the turn record lists it: the user's message, two tool calls, the agent's answer. */
function turnItems(session: Session, address: string, n: number) {
  const chapter = chaptersOf(session).find((each) => Number(each.first_turn.split('#')[1]) <= n && n <= Number(each.last_turn.split('#')[1]));
  const moment = chapter?.key_moments.find((each) => each.turn === address);
  const isChinese = CJK.test(session.title);
  const user = chapter && chapter.first_turn === address ? chapter.asked.text : isChinese ? '继续，把结果告诉我。' : 'Go on, and tell me what you find.';
  const answer = moment?.text ?? (chapter && chapter.last_turn === address ? chapter.outcome.text
    : isChinese ? '五个用例里三个通过；突发重连的用例超时，日志显示队列超过 500 条后停住。'
      : 'Three of five pass. The burst case times out and the ordering case is flaky; the log shows the queue stalls once it holds more than 500 entries.');
  const item = (nth: number, kind: string, text: string, tool: { name: string; input: string; status: string; exit_code: number | null } | null = null) =>
    ({ address: `${address}.${nth}`, kind, text, refused: false, tool });
  return [
    item(1, 'user', user),
    item(2, 'tool', '', { name: 'Read', input: 'relay/replay.ts', status: 'completed', exit_code: null }),
    item(3, 'tool', '', { name: 'Bash', input: 'npm test -- replay --grep "far-behind device" --reporter verbose', status: 'failed', exit_code: 1 }),
    // Every fifth turn holds a passage the summary model refused: flagged, and shown as it was recorded.
    { ...item(4, 'assistant', answer), refused: n % 5 === 0 },
  ];
}

/** The record at `address`, which is the session's own: `part` is what follows `#` (`c2`, `7`, `7.3`). */
export function sessionRecord(session: Session, address: string, part: string, offset: number) {
  if (part.startsWith('c')) {
    const chapter = chaptersOf(session)[Number(part.slice(1)) - 1];
    if (!chapter) return null;
    const [first, last] = [chapter.first_turn, chapter.last_turn].map((turn) => Number(turn.split('#')[1]));
    const listed = Math.min(last - first + 1, OUTLINE_TURNS);
    return {
      kind: 'chapter' as const, address, session: 's:' + session.short, session_title: session.title, chapter, earlier: last - first + 1 - listed,
      turns: Array.from({ length: listed }, (_, nth) => {
        const n = last - listed + 1 + nth;
        const items = turnItems(session, `s:${session.short}#${n}`, n);
        return {
          address: `s:${session.short}#${n}`, n, ts_start: chapter.started_at, ts_end: chapter.started_at, user: items[0].text, assistant: items[3].text,
          refused: items[3].refused, user_refused: false, assistant_refused: items[3].refused, in_progress: !chapter.closed && n === last, tool_calls: 2, tool_failures: 1,
        };
      }),
    };
  }
  if (part.includes('.')) {
    const [n, nth] = part.split('.').map(Number);
    const body = 'FAIL replay/far-behind.test.ts\n  expected edit order [a1,b1,a2,b2]\n  received            [a1,a2,b1,b2]\n'.repeat(12);
    const end = offset + ITEM_PAGE_CHARS;
    return {
      kind: 'item' as const, address, item_kind: turnItems(session, address.slice(0, address.lastIndexOf('.')), n)[nth - 1]?.kind ?? 'tool', text: body.slice(offset, end),
      total: body.length, next_offset: end < body.length ? end : null, refused: false, missing: false,
    };
  }
  const n = Number(part);
  const items = turnItems(session, address, n);
  const turns = sessionMapOf(session).turns;
  return {
    kind: 'turn' as const, address, session: { short_id: session.short, title: session.title }, ts_start: session.since, ts_end: session.since,
    // The server's own note, in its own words, whenever an item of the turn was refused.
    refusal_note: items.some((item) => item.refused) ? 'The summary model refused this passage, so the center has no summary of it.' : null,
    items, previous: n > 1 ? `s:${session.short}#${n - 1}` : null, next: n < turns ? `s:${session.short}#${n + 1}` : null,
  };
}

/** An excerpt or a digest of `quoted`; `key` is what follows `chunk:` or `digest:`, lines cited after `#`. */
export function excerptRecord(quoted: Session, kind: 'chunk' | 'digest', address: string, key: string) {
  const text = Array.from({ length: 30 }, (_, nth) => `${String(nth + 1).padStart(2, ' ')}  ${nth % 3 === 0 ? 'assistant' : 'tool'}: replay page ${nth + 1} of 30 acknowledged`).join('\n');
  const [, first, last] = /#L(\d+)(?:-L(\d+))?$/.exec(key) ?? [];
  return {
    kind, address, session: { short_id: quoted.short, title: quoted.title }, ts_start: quoted.since, ts_end: quoted.since,
    cited_lines: first === undefined ? null : text.split('\n').slice(Number(first) - 1, Number(last ?? first)).join('\n'),
    digest: kind === 'digest' ? {
      topics: [{ label: 'Catch-up', summary: 'Three of five cases pass.' }], decisions: ['Replay in pages of 500 edits.'], progress: [{ text: 'Burst case isolated.', turns: [11] }],
    } : null,
    chunks: [{ id: Number.parseInt(key, 10), kind: 'transcript', text, truncated: kind === 'chunk' }],
  };
}
