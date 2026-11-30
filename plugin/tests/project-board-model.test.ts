import { expect, test } from 'vitest';
import { boardProjects } from '../shared/board.ts';
import { cardSignal, needsInput, projectLane } from '../client/project-board-model.ts';

function card(fields: Record<string, unknown> = {}) {
  const result = boardProjects.output.parse({ value: [{
    id: 'p', title: 'Release', stage: 'build', priority: null, summary: null, why: null, done_criteria: null,
    created_by: 'user', created_at: 'today', last_activity_at: 'today', locks: [], current_milestone: null,
    milestones_progress: { done: 0, doing: 0, todo: 0 }, pending_questions: [], open_todos: [], open_blockers: [],
    active_sessions: [], ...fields,
  }] });
  if (!('value' in result)) throw Error('Invalid fixture');
  return result.value[0];
}

test('a waiting session takes priority over the project stage and supplies the reason', () => {
  const p = card({ active_sessions: [{ short_id: 's1', title: 'Review migration', machine: 'Mac', effective_status: 'blocked' }] });
  expect(needsInput(p)).toBe(true);
  expect(projectLane(p)).toBe('attention');
  expect(cardSignal(p, projectLane(p))?.text).toBe('Review migration');
});

test('an idle agent does not turn a planned project into work in progress', () => {
  const session = { short_id: 's1', title: '', machine: 'Mac', effective_status: 'idle' };
  expect(projectLane(card({ stage: 'idea', active_sessions: [session] }))).toBe('planned');
  expect(projectLane(card({ stage: 'idea', active_sessions: [{ ...session, effective_status: 'working' }] }))).toBe('underway');
});

test('a blocker judged likely handled no longer asks for attention', () => {
  const blocker = { id: 'b', text: 'Approve rollout', kind: 'user', status: 'open', created_by: 'ai:curator', created_at: 'today' };
  expect(projectLane(card({ open_blockers: [blocker] }))).toBe('attention');
  const handled = card({ open_blockers: [{ ...blocker, likely_handled_at: 'today', likely_handled_reason: 'The user moved on', likely_handled_evidence: ['digest:7'] }] });
  expect(needsInput(handled)).toBe(false);
  expect(projectLane(handled)).toBe('underway');
  expect(cardSignal(handled, 'attention')).toBeNull();
});

test('terminal stages stay together even when historical blockers remain', () => {
  const blocker = { id: 'b', text: 'Review rollout', kind: 'external', status: 'open', created_by: 'user', created_at: 'today' };
  expect(projectLane(card({ open_blockers: [blocker] }))).toBe('attention');
  for (const stage of ['done', 'merged', 'abandoned']) {
    const p = card({ stage, open_blockers: [blocker] });
    expect(projectLane(p)).toBe('closed');
    expect(cardSignal(p, 'closed')).toBeNull();
  }
});
