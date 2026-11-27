import { expect, test } from 'vitest';
import type { BoardDetail } from '../shared/board.ts';
import { projectTimeline, timelineBounds, timelinePosition } from '../client/project-timeline-model.ts';

const day = (n: number) => '2026-11-' + String(n).padStart(2, '0') + 'T12:00:00Z';
const base = { id: 'p_a', created_at: day(1), milestones: [], todos: [], contributions: [], events: [] };
const work = { id: 'm_a', title: 'Import', created_at: day(2), created_by: 'user', status: 'done', locks: [], checked_at: day(7), checked_ref: 's:notes#2' };
const change: BoardDetail['events'][number] = {
  id: 10, op: 'upsert_milestone', entity: 'milestones:m_a', occurred_at: day(4), actor: 'user', reason: null,
  reverts: null, reverted_by: null, evidence: [], before: { 'milestones:m_a': { status: 'doing' } }, after: { 'milestones:m_a': { status: 'done' } },
};

test('work markers distinguish creation, status events and verification without claiming execution time', () => {
  const rows = projectTimeline({ ...base, milestones: [work], events: [
    { ...change, id: 12, reverted_by: 13, occurred_at: day(6) }, change,
    { ...change, id: 11, before: { 'milestones:m_a': { title: 'Old title' } }, occurred_at: day(5) },
  ] }, 'Milestones');
  expect(rows).toMatchObject([{ key: 'm_a', span: false, markers: [
    { time: Date.parse(day(2)), label: 'Added' },
    { time: Date.parse(day(4)), label: 'Status changed', address: 'event:10' },
    { time: Date.parse(day(7)), label: 'Verified', address: 's:notes#2' },
  ] }]);
  expect(projectTimeline({ ...base, todos: [{ ...work, id: 't_a', checked_at: null }], events: [change] }, 'Tasks')[0].markers).toHaveLength(1);
});

test('project contribution windows require ordered endpoints, and missing bounds remain single observations', () => {
  const c = { id: 'c0', created_at: day(2), actor: 'user', summary: null, ts_start: day(3), ts_end: day(8),
    session_key: 'codex:notes', session: { title: 'Review', short_id: 'notes', machine: 'Mac', effective_status: 'idle' }, milestone_id: null };
  const rows = projectTimeline({ ...base, contributions: [
    c, { ...c, id: 'c1', ts_end: null }, { ...c, id: 'c2', ts_start: undefined }, { ...c, id: 'c3', ts_end: day(1) },
    { ...c, id: 'c4', ts_start: null, ts_end: null, created_at: 'unknown' }, { ...c, id: 'c5', ts_end: day(3) },
  ] }, 'Sessions');
  const byKey = Object.fromEntries(rows.map(r => [r.key, r]));
  expect(byKey.c0).toMatchObject({ span: true, address: 's:notes', markers: [{ time: Date.parse(day(3)) }, { time: Date.parse(day(8)) }] });
  expect(byKey.c1).toMatchObject({ span: false, markers: [{ label: 'Window start' }] });
  expect(byKey.c2).toMatchObject({ span: false, markers: [{ label: 'Window end' }] });
  expect(byKey.c3).toMatchObject({ span: false, markers: [{ label: 'Linked', time: Date.parse(day(2)) }] });
  expect(byKey.c5).toMatchObject({ span: false, markers: [{ label: 'Recorded' }] });
  expect(byKey.c4).toBeUndefined();
  expect(timelineBounds(rows)).toEqual({ first: Date.parse(day(2)), last: Date.parse(day(8)) });
});

test('stage history distinguishes reverted changes and keeps project creation when older events leave the history window', () => {
  const rows = projectTimeline({ ...base, events: [{ ...change, op: 'transition_stage', entity: 'projects:p_a',
    after: { 'projects:p_a': { stage: 'verify' } }, reverted_by: 11 }] }, 'Stages');
  expect(rows.map(r => [r.title, r.address])).toEqual([['Moved to In review · Reverted', 'event:10'], ['Project created', undefined]]);
  expect(timelinePosition(7, 7, 7)).toBe(50);
  expect(timelinePosition(3, 2, 6)).toBe(25);
});
