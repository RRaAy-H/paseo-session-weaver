import { afterEach, beforeEach, expect, test } from 'vitest';

import { execute } from '../../src/domain/execute.ts';
import type { OpName } from '../../src/domain/ops.ts';
import { getProject } from '../../src/domain/read.ts';
import type { DomainDeps } from '../../src/domain/types.ts';
import type { TimelineEvent } from '../../src/shared/ingest-v2.ts';
import { NEWEST_MESSAGES, runBlockerReview } from '../../src/understand/blocker-review.ts';
import type { LlmCall, LlmResult } from '../../src/understand/llm.ts';
import { agent, event, PaseoWriter, startCenter, type Center } from '../helpers/center.ts';

// The review reads what the user wrote after a blocker was raised. The conversation here runs on 2026-11-06 from
// 09:00; the center's clock (when the curator writes) is 10:00.

let center: Center;
let writer: PaseoWriter;
let deps: DomainDeps;
let calls: LlmCall[];
const P = 'p_1';
const RAISED = '2026-11-06T09:30:00.000Z';

beforeEach(async () => {
  center = startCenter();
  let ids = 0;
  deps = { now: () => center.now, newId: (prefix) => `${prefix}_${++ids}` };
  calls = [];
  writer = new PaseoWriter(center);
  await writer.lease();
  await writer.snapshot([
    agent('linked', { native_id: 'abcd1234', native_id_origin: 'runtime' }),
    agent('other', { native_id: 'ffff0000', native_id_origin: 'runtime' }),
  ]);
  user('create_project', { title: 'site' });
  user('link_session', { project: P, session: 'claude:abcd1234' });
});
afterEach(() => center.close());

const user = (op: OpName, args: Record<string, unknown>) => execute(center.db, deps, { op, args, actor: 'user' });
/** A blocker the curator writes now for something the conversation raised at `RAISED`. */
function blocker(text: string): string {
  const written = execute(center.db, deps, { op: 'set_blocker', args: { project: P, text, kind: 'user' }, actor: 'ai:curator', reason: 'r', evidence: ['chunk:1'], occurred_at: RAISED });
  return (written as { id: string }).id;
}
/** One user message per turn, at the given times of day. */
async function say(agentId: string, messages: Array<[time: string, text: string]>): Promise<void> {
  const events: TimelineEvent[] = messages.map(([time, text], index) => event(`msg:${time}`, index + 1, { kind: 'user', text, ts: `2026-11-06T${time}.000Z` }));
  await writer.batch(writer.batchBody(agentId, null, { epoch: 'epoch-1', seq: events.length }, events));
}
const review = (verdicts: unknown[]) =>
  runBlockerReview(center.db, deps, async (call): Promise<LlmResult> => {
    calls.push(call);
    return { ok: true, text: '', structured: { verdicts }, usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0 }, costUsd: 0, durationMs: 1 };
  }, 'm', P);
const project = () => getProject(center.db, center.now, P)!;

test('the reviewer reads the user’s own words since the blocker was raised, each with its turn address, newest first', async () => {
  blocker('前端框架待用户选择 Alpha 或 Beta');
  await say('linked', [['09:10:00', '先看看有哪些方案'], ['09:40:00', '用 Alpha，只读就够了'], ['09:50:00', '顺便把导航也做了']]);
  await review([]);
  const prompt = calls[0]!.prompt;
  expect(prompt).toContain('<message at="2026-11-06T09:40:00.000Z" address="s:abcd1234#2">用 Alpha，只读就够了</message>');
  expect(prompt.indexOf('顺便把导航也做了')).toBeLessThan(prompt.indexOf('用 Alpha，只读就够了'));
  expect(prompt).not.toContain('先看看有哪些方案');
});

test('an answer in the user’s words resolves the blocker and is kept as their decision, with the turn as evidence', async () => {
  const b = blocker('前端框架待用户选择 Alpha 或 Beta');
  await say('linked', [['09:40:00', '用 Alpha，只读就够了']]);
  const out = await review([{ blocker_id: b, verdict: 'resolved', reason: '用户选了 Alpha', evidence: ['s:abcd1234#1'], decision: '前端用 Alpha 只读方案' }]);
  expect(out).toMatchObject({ ok: true, applied: { resolved: 1 } });
  expect(project().open_blockers).toEqual([]);
  expect(project().decisions).toMatchObject([{ text: '前端用 Alpha 只读方案', evidence: ['s:abcd1234#1'], decided_at: '2026-11-06T09:40:00.000Z', created_by: 'ai:curator' }]);
});

test('words that only show the user moved on demote the blocker and record no decision', async () => {
  const b = blocker('前端框架待用户选择 Alpha 或 Beta');
  await say('linked', [['09:40:00', '继续，把页面模板先写出来']]);
  await review([{ blocker_id: b, verdict: 'likely_handled', reason: '用户让依赖它的工作继续', evidence: ['s:abcd1234#1'], decision: '不适用' }]);
  expect(project().open_blockers).toMatchObject([{ id: b, likely_handled_reason: '用户让依赖它的工作继续', likely_handled_evidence: ['s:abcd1234#1'] }]);
  expect(project().decisions).toEqual([]);
});

test('a message the user wrote before the blocker was raised cannot retire it', async () => {
  const b = blocker('前端框架待用户选择 Alpha 或 Beta');
  await say('linked', [['09:10:00', '继续']]);
  await review([{ blocker_id: b, verdict: 'likely_handled', reason: '用户说继续', evidence: ['s:abcd1234#1'] }]);
  expect(project().open_blockers).toMatchObject([{ id: b, likely_handled_at: null }]);
});

test('a user message in another session that names the same thing is shown as well', async () => {
  blocker('需用户放行 report.py');
  await say('other', [['09:45:00', 'report.py 我已经放行了'], ['09:46:00', '无关的话']]);
  await review([]);
  const related = calls[0]!.prompt.split('## 其他 session 里提到同一件事的用户消息')[1]!;
  expect(related).toContain('<message at="2026-11-06T09:45:00.000Z" address="s:ffff0000#1">report.py 我已经放行了</message>');
  expect(calls[0]!.prompt).not.toContain('无关的话');
});

test('the first replies to a blocker and the newest messages are shown; one session’s flood does not crowd out another, and a long message is cut', async () => {
  user('link_session', { project: P, session: 'claude:ffff0000' });
  blocker('前端框架待用户选择 Alpha 或 Beta');
  const flood = NEWEST_MESSAGES * 2;
  await say('linked', Array.from({ length: flood }, (_, index): [string, string] => [
    `09:40:${String(index).padStart(2, '0')}`,
    index === flood - 1 ? '长'.repeat(700) : `事件 ${index} 号`,
  ]));
  await say('other', [['09:40:30', '用 Alpha 吧']]);
  await review([]);
  const prompt = calls[0]!.prompt;
  expect(prompt).toContain('>事件 0 号<');
  expect(prompt).not.toContain('>事件 5 号<');
  expect(prompt).toContain(`>事件 ${flood - 2} 号<`);
  expect(prompt).toContain(`>${'长'.repeat(600)}…<`);
  expect(prompt).toContain('address="s:ffff0000#1">用 Alpha 吧<');
});
