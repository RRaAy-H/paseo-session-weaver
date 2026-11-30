import type { BoardProjectCard } from '../shared/board.ts';

export const lanes = [
  { id: 'attention', title: 'Needs attention', icon: 'CircleAlert', tone: 'statusWarning', empty: 'No projects need attention.' },
  { id: 'underway', title: 'In progress', icon: 'CirclePlay', tone: 'statusSuccess', empty: 'No projects underway.' },
  { id: 'planned', title: 'Planned', icon: 'CircleDashed', tone: 'accent', empty: 'No projects in planning.' },
  { id: 'closed', title: 'On hold & closed', icon: 'Archive', tone: 'foregroundMuted', empty: 'No projects on hold or closed.' },
] as const;
export type Lane = typeof lanes[number];
export type Focus = 'All projects' | 'Blocked' | 'Needs input';

/** A blocker judged likely handled is still open in the ledger, but no longer something the project waits on. */
export function blockingNow(p: BoardProjectCard) {
  return p.open_blockers.filter(b => !b.likely_handled_at);
}

export function needsInput(p: BoardProjectCard) {
  return p.pending_questions.length > 0 || blockingNow(p).some(b => b.kind === 'user') ||
    p.active_sessions.some(s => s.effective_status === 'blocked');
}

export function projectLane(p: BoardProjectCard): Lane['id'] {
  if (p.stage === 'done' || p.stage === 'abandoned' || p.stage === 'merged') return 'closed';
  if (needsInput(p)) return 'attention';
  if (p.stage === 'parked') return 'closed';
  if (blockingNow(p).length) return 'attention';
  if (p.stage !== 'idea' || p.open_todos.some(t => t.status === 'doing') || p.active_sessions.some(s => s.effective_status === 'working')) return 'underway';
  return 'planned';
}

export function cardSignal(p: BoardProjectCard, lane: Lane['id']) {
  if (lane === 'closed') return null;
  if (lane === 'attention') {
    const q = p.pending_questions[0];
    if (q) return { label: 'Decision needed', text: q.prompt };
    const blocker = blockingNow(p).find(b => b.kind === 'user') ?? blockingNow(p)[0];
    if (blocker) return { label: blocker.kind === 'user' ? 'Needs your input' : 'Blocked', text: blocker.text };
    const session = p.active_sessions.find(s => s.effective_status === 'blocked');
    if (session) return { label: 'Session waiting', text: session.title || session.short_id };
  }
  if (p.current_milestone) return { label: 'Milestone', text: p.current_milestone.title };
  const task = p.open_todos.find(t => t.status === 'doing') ?? p.open_todos[0];
  return task ? { label: task.status === 'doing' ? 'Working on' : 'Next task', text: task.title } : null;
}
