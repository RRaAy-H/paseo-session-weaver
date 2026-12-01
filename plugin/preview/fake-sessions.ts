import type { Bucket } from './fixtures.ts';

// What the fake base says about one session: its map, and the records its addresses open. Every session gets the same
// three chapters, worded after its title, which is enough to draw a map, a chapter, a turn and a paged item.

export type Session = { short: string; title: string; bucket: Bucket; reason: string | null; since: string; project: string | null };

const MINUTE_MS = 60_000;
const ITEM_PAGE_CHARS = 800;
export const CJK = /\p{Script=Han}/u;

export function chaptersOf(session: Session) {
  const address = 's:' + session.short;
  const isOpen = session.bucket === 'running' || session.bucket === 'needs_input';
  const turn = (n: number): string => `${address}#${n}`;
  const told = (line: string, ...turns: number[]) => ({ text: line, sources: turns.map(turn) });
  const outline: Array<[string, string, string, Array<['decision' | 'result' | 'failure' | 'pivot', string, number]>, number, number]> = CJK.test(session.title) ? [
    ['商定做法', `问怎样着手“${session.title}”。`, '决定先量出现状，再做最小的改动。', [['decision', '先测量，再动手。', 3]], 1, 5],
    ['第一次尝试', '要一个能跑通的版本。', '跑通了，五个用例里有一个失败。', [['result', '第一次运行通过 3 个用例。', 9], ['failure', '突发重连的用例超时。', 11]], 6, 12],
    ['换一条路', '失败之后要求换一种做法。', isOpen ? '还在进行。' : '改完后全部通过。', [['pivot', '改为单独处理失败的用例。', 14]], 13, 16],
  ] : [
    ['Agree on the approach', `Asked how to go about “${session.title}”.`, 'Settled on measuring first, then the smallest change.', [['decision', 'Measure before changing anything.', 3]], 1, 5],
    ['First attempt', 'Asked for a first working version.', 'It ran, and one of five cases failed.', [['result', 'The first run passed 3 of 5 cases.', 9], ['failure', 'The burst case timed out.', 11]], 6, 12],
    ['Change of plan', 'Asked to try the other approach after the failure.', isOpen ? 'Still in progress.' : 'Every case passes after the change.', [['pivot', 'Handle the failing case on its own.', 14]], 13, 16],
  ];
  const started = Date.parse(session.since) - 3 * 60 * MINUTE_MS;
  return outline.map(([title, asked, outcome, moments, first, last], index) => ({
    position: index + 1, title, asked: told(asked, first), outcome: told(outcome, last - 1, last),
    key_moments: moments.map(([kind, line, at]) => ({ kind, text: line, turn: turn(at) })), first_turn: turn(first), last_turn: turn(last),
    started_at: new Date(started + index * 60 * MINUTE_MS).toISOString(), ended_at: index === 2 && isOpen ? null : new Date(started + (index + 1) * 60 * MINUTE_MS).toISOString(),
    closed: !(index === 2 && isOpen),
  }));
}

export function sessionMapOf(session: Session) {
  const chapters = chaptersOf(session);
  // A running session has turns its map has not caught up with.
  const isBehind = session.bucket === 'running';
  const last = chapters.at(-1)!;
  return {
    session: 's:' + session.short, title: session.title, bucket: session.bucket, bucket_reason: session.reason, bucket_since: session.since,
    header: { goal: chapters[0].asked, state: last.outcome, next: session.bucket === 'done' ? null : { text: last.key_moments[0].text, sources: [last.key_moments[0].turn] } },
    chapters, as_of_turn: 16, turns: isBehind ? 18 : 16, turns_behind: isBehind ? 2 : 0,
  };
}

/** The record at `address`, which is the session's own: `part` is what follows `#` (`c2`, `7`, `7.3`). */
export function sessionRecord(session: Session, address: string, part: string, offset: number) {
  if (part.startsWith('c')) {
    const chapter = chaptersOf(session)[Number(part.slice(1)) - 1];
    if (!chapter) return null;
    const [first, last] = [chapter.first_turn, chapter.last_turn].map((turn) => Number(turn.split('#')[1]));
    return {
      kind: 'chapter' as const, address, session: 's:' + session.short, session_title: session.title, chapter, earlier: chapter.position - 1,
      turns: Array.from({ length: last - first + 1 }, (_, nth) => ({
        address: `s:${session.short}#${first + nth}`, n: first + nth, ts_start: chapter.started_at, ts_end: chapter.started_at, user: nth === 0 ? chapter.asked.text : 'Go on.',
        assistant: nth === last - first ? chapter.outcome.text : 'Working through the next case.', refused: false, user_refused: false, assistant_refused: false,
        in_progress: !chapter.closed && nth === last - first, tool_calls: 2 + (nth % 3), tool_failures: nth === 2 ? 1 : 0,
      })),
    };
  }
  if (part.includes('.')) {
    const body = 'A long tool output, one line after another.\n'.repeat(60);
    const end = offset + ITEM_PAGE_CHARS;
    return { kind: 'item' as const, address, text: body.slice(offset, end), total: body.length, next_offset: end < body.length ? end : null, refused: false, missing: false };
  }
  const item = (n: number, kind: string, line: string, tool: { name: string; input: string; status: string; exit_code: number | null } | null = null) =>
    ({ address: `${address}.${n}`, kind, text: line, refused: false, tool });
  return {
    kind: 'turn' as const, address, session: { short_id: session.short, title: session.title }, ts_start: session.since, ts_end: session.since, refusal_note: null,
    items: [
      item(1, 'user', 'Run it against the five cases and tell me which fail.'),
      item(2, 'tool', 'ran the case suite', { name: 'Bash', input: 'npm test -- cases', status: 'completed', exit_code: 1 }),
      item(3, 'assistant', 'Three of five pass. The burst case times out and the ordering case is flaky; the log shows the queue stalls once it holds more than 500 entries.'),
      { ...item(4, 'tool', '', { name: 'Read', input: 'relay/queue.ts', status: 'completed', exit_code: null }), refused: true },
    ],
  };
}
