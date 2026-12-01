import { expect, test } from 'vitest';
import { z } from 'zod';

import { MODULE_IDS } from '../../../src/domain/modules/definition.ts';
import type { ItemState, ItemsOf } from '../../../src/domain/modules/definition.ts';
import { COMMON_MODULE_IDS, MODULES, positionOf, slotOf, TEMPLATE_IDS, TEMPLATES } from '../../../src/domain/modules/templates.ts';
import { NOW } from '../helpers.ts';

const now = new Date(NOW); // a Thursday

type Stored = { content: Record<string, unknown>; state?: ItemState; seq?: number; id?: string };

/** A project's items, keyed `module/slot`, in the order given. */
function project(lists: Record<string, Stored[]>): ItemsOf {
  return (module, slot) =>
    (lists[`${module}/${slot}`] ?? []).map((item, index) => ({
      id: item.id ?? `mi_${index + 1}`,
      seq: item.seq ?? index + 1,
      state: item.state ?? 'active',
      ended_at: null,
      content: item.content,
      sources: [],
      locks: [],
      created_by: 'user',
      created_at: NOW,
    }));
}

const slots = MODULE_IDS.flatMap((module) => MODULES[module].slots.map((slot) => ({ module, slot })));

test('there are twelve modules, each defined once under its own id', () => {
  expect(MODULE_IDS).toHaveLength(12);
  for (const id of MODULE_IDS) expect(MODULES[id].id, id).toBe(id);
});

test('each of the six templates starts with the four common modules and has at most six', () => {
  expect(TEMPLATE_IDS).toHaveLength(6);
  expect(COMMON_MODULE_IDS).toEqual(['status', 'goal', 'now_next', 'sessions']);
  for (const id of TEMPLATE_IDS) {
    const { modules } = TEMPLATES[id];
    expect(modules.slice(0, 4), id).toEqual(COMMON_MODULE_IDS);
    expect(modules.length, id).toBeGreaterThan(4);
    expect(modules.length, id).toBeLessThanOrEqual(6);
    expect(new Set(modules).size, id).toBe(modules.length);
  }
});

test('the templates use the progress modules the design assigns them', () => {
  const progress = Object.fromEntries(TEMPLATE_IDS.map((id) => [id, TEMPLATES[id].modules.slice(4)]));
  expect(progress).toEqual({
    build: ['path', 'decisions'],
    research: ['hypotheses', 'experiments'],
    decision: ['options'],
    pipeline: ['pipeline'],
    operations: ['readiness'],
    recurring: ['cadence'],
  });
});

test('Sessions stores nothing, and Status stores only its sentence', () => {
  expect(MODULES.sessions.slots).toEqual([]);
  expect(MODULES.status.slots.map((slot) => slot.id)).toEqual(['sentence']);
});

test('the caps are the shown counts of the design', () => {
  const caps = Object.fromEntries(slots.map(({ module, slot }) => [`${module}.${slot.id}`, slot.cap]));
  expect(caps).toEqual({
    'status.sentence': 1,
    'goal.objective': 1, 'goal.done_criteria': 3, 'goal.why': 1, 'goal.non_goals': 3,
    'now_next.now': 3, 'now_next.next': 5,
    'path.outcomes': 7,
    'hypotheses.hypotheses': 5,
    'experiments.baseline': 1, 'experiments.best': 1, 'experiments.recent': 5,
    'options.options': 4, 'options.criteria': 3, 'options.deadline': 1, 'options.choice': 1,
    'pipeline.stages': 7, 'pipeline.stuck': 3,
    'readiness.checks': 10, 'readiness.incidents': 3,
    'cadence.schedule': 1, 'cadence.last_delivery': 1, 'cadence.checklist': 5,
    'decisions.decisions': 5,
  });
});

test('every module tells the filler what belongs and what does not, with an example for each of its lists', () => {
  for (const id of MODULE_IDS) {
    const { guidance, slots: lists } = MODULES[id];
    expect(guidance.belongs.length, id).toBeGreaterThan(0);
    expect(guidance.excludes.length, id).toBeGreaterThan(0);
    expect(Object.keys(guidance.example), id).toEqual(lists.map((slot) => slot.id));
  }
});

test('the example of every list passes its own schema and names its headline field', () => {
  for (const { module, slot } of slots) {
    for (const example of MODULES[module].guidance.example[slot.id]) {
      const parsed = slot.fields.safeParse(example);
      expect(parsed.success, `${module}.${slot.id}`).toBe(true);
      expect(Object.keys(parsed.data ?? {}), `${module}.${slot.id}`).toContain(slot.headline);
    }
  }
});

test('every list rejects an item with an unknown field, a missing field, or an over-long text', () => {
  for (const { module, slot } of slots) {
    const where = `${module}.${slot.id}`;
    const example = MODULES[module].guidance.example[slot.id][0];
    expect(slot.fields.safeParse({ ...example, extra: 1 }).success, where).toBe(false);
    expect(slot.fields.safeParse({}).success, where).toBe(false);
    for (const [field, value] of Object.entries(example)) {
      if (typeof value !== 'string') continue;
      expect(slot.fields.safeParse({ ...example, [field]: '字'.repeat(401) }).success, `${where}.${field}`).toBe(false);
    }
  }
});

test('a sentence is one line of at most 200 characters, trimmed', () => {
  const { fields } = slotOf('now_next', 'now')!;
  expect(fields.parse({ text: '  排查超时  ' })).toEqual({ text: '排查超时' });
  expect(fields.safeParse({ text: '字'.repeat(200) }).success).toBe(true);
  expect(fields.safeParse({ text: '字'.repeat(201) }).success).toBe(false);
  expect(fields.safeParse({ text: '第一行\n第二行' }).success).toBe(false);
  expect(fields.safeParse({ text: '   ' }).success).toBe(false);
});

test('an outcome title is at most eight words and sixty characters', () => {
  const { fields } = slotOf('path', 'outcomes')!;
  const outcome = { done_when: 'It imports.', status: 'planned' };
  expect(fields.safeParse({ ...outcome, title: 'one two three four five six seven eight' }).success).toBe(true);
  expect(fields.safeParse({ ...outcome, title: 'one two three four five six seven eight nine' }).success).toBe(false);
  expect(fields.safeParse({ ...outcome, title: '字'.repeat(61) }).success).toBe(false);
  expect(fields.safeParse({ ...outcome, title: 'Importer ships', status: 'blocked' }).success).toBe(false);
});

test('lists with their own limits reject what exceeds them', () => {
  const option = slotOf('options', 'options')!.fields;
  expect(option.safeParse({ title: 'Self-hosted queue', pros: ['a', 'b'], cons: [] }).success).toBe(true);
  expect(option.safeParse({ title: 'Self-hosted queue', pros: ['a', 'b', 'c'] }).success).toBe(false);
  expect(slotOf('options', 'deadline')!.fields.safeParse({ due: '12/05' }).success).toBe(false);
  expect(slotOf('pipeline', 'stages')!.fields.safeParse({ name: 'Screening', count: -1 }).success).toBe(false);
  expect(slotOf('pipeline', 'stages')!.fields.safeParse({ name: 'Screening', count: 1.5 }).success).toBe(false);
  expect(slotOf('readiness', 'checks')!.fields.safeParse({ name: 'Backups restore', passing: 'yes', verified_at: NOW }).success).toBe(false);
  expect(slotOf('readiness', 'checks')!.fields.safeParse({ name: 'Backups restore', passing: true, verified_at: 'yesterday' }).success).toBe(false);
  expect(slotOf('experiments', 'recent')!.fields.safeParse({ change: 'Batch 256.', metric: 'accuracy', value: '70.4', conclusion: 'Worse.' }).success).toBe(false);
});

test('optional fields are stored as null, so every item of a list has the same keys', () => {
  expect(slotOf('hypotheses', 'hypotheses')!.fields.parse({ statement: 'Bigger batches do not hurt.', metric: 'accuracy', status: 'open' })).toEqual({
    statement: 'Bigger batches do not hurt.', metric: 'accuracy', status: 'open', strongest_evidence: null,
  });
  expect(slotOf('pipeline', 'stages')!.fields.parse({ name: 'Screening', count: 3 })).toEqual({ name: 'Screening', count: 3, terminal: false });
  expect(slotOf('path', 'outcomes')!.fields.parse({ title: 'Importer ships', done_when: 'It imports.', status: 'planned' }).depends_on).toEqual([]);
});

test('every list schema can be handed to a model as JSON Schema', () => {
  for (const { module, slot } of slots) {
    expect(z.toJSONSchema(slot.fields).type, `${module}.${slot.id}`).toBe('object');
  }
});

// ---- positions ---------------------------------------------------------------------------------------------------

const outcome = (title: string, status: string): Record<string, unknown> => ({ title, done_when: 'x', status, depends_on: [] });

test('Path counts the outcomes that are finished and names the one in progress', () => {
  const itemsOf = project({
    'path/outcomes': [
      { content: outcome('Importer handles big files', 'doing') },
      { content: outcome('Errors are downloadable', 'planned') },
      { content: outcome('Schema is agreed', 'done') },
      { content: outcome('Parser is written', 'planned'), state: 'done' },
      { content: outcome('Sample data exists', 'done'), state: 'done' },
      { content: outcome('Legacy format is read', 'dropped') },
      { content: outcome('Old plan', 'planned'), state: 'superseded' },
    ],
  });
  expect(positionOf('build', itemsOf, now)).toBe('5 个成果完成 3 个，正在做 Importer handles big files');
});

test('Path without an outcome in progress says only the count', () => {
  expect(positionOf('build', project({ 'path/outcomes': [{ content: outcome('A', 'planned') }, { content: outcome('B', 'done') }] }), now)).toBe('2 个成果完成 1 个');
});

const hypothesis = (status: string): Record<string, unknown> => ({ statement: 's', metric: 'accuracy', status, strongest_evidence: null });
const run = (value: number, unit: string | null = '%'): Record<string, unknown> => ({ change: 'c', metric: 'accuracy', value, unit, conclusion: 'k' });

test('Research names the first open hypothesis by its number and the best run against the baseline', () => {
  const itemsOf = project({
    'hypotheses/hypotheses': [{ content: hypothesis('supported'), seq: 1 }, { content: hypothesis('open'), seq: 2 }, { content: hypothesis('open'), seq: 3 }],
    'experiments/baseline': [{ content: run(71.2) }],
    'experiments/best': [{ content: run(73) }],
  });
  expect(positionOf('research', itemsOf, now)).toBe('H2 未决，最好结果比基线 +1.8%');
});

test('Research shows a best run below the baseline as a loss, and a best run alone as its value', () => {
  expect(positionOf('research', project({ 'experiments/baseline': [{ content: run(10, null) }], 'experiments/best': [{ content: run(9.7, null) }] }), now)).toBe('最好结果比基线 -0.3');
  expect(positionOf('research', project({ 'hypotheses/hypotheses': [{ content: hypothesis('refuted'), seq: 4 }], 'experiments/best': [{ content: run(73) }] }), now)).toBe('H4 否定，最好结果 73%');
});

const option = (title: string): Record<string, unknown> => ({ title, pros: [], cons: [] });

test('Decision counts the open options and says when they are due', () => {
  const lists = {
    'options/options': [{ content: option('Self-hosted queue'), id: 'mi_a' }, { content: option('Managed queue'), id: 'mi_b' }, { content: option('No queue'), id: 'mi_c' }],
    'options/deadline': [{ content: { due: '2026-12-05' } }],
  };
  expect(positionOf('decision', project(lists), now)).toBe('3 个选项，未定，12 月 5 日到期');
  expect(positionOf('decision', project({ 'options/options': lists['options/options'] }), now)).toBe('3 个选项，未定');
  expect(positionOf('decision', project({ ...lists, 'options/choice': [{ content: { chosen: 'mi_b', reason: 'r' } }] }), now)).toBe('已定：Managed queue');
});

test('Pipeline sums the items in flight and reports the longest stall', () => {
  const stages = [
    { content: { name: 'Screening', count: 5, terminal: false } },
    { content: { name: 'Interview', count: 7, terminal: false } },
    { content: { name: 'Hired', count: 20, terminal: true } },
  ];
  const stuck = [{ content: { item: 'a', stage: 'Interview', since: '2026-10-25' } }, { content: { item: 'b', stage: 'Screening', since: '2026-10-20' } }];
  expect(positionOf('pipeline', project({ 'pipeline/stages': stages, 'pipeline/stuck': stuck }), now)).toBe('12 条在途，最久的 9 天');
  expect(positionOf('pipeline', project({ 'pipeline/stages': stages }), now)).toBe('12 条在途');
});

test('Operations counts passing checks and dates them by the one verified longest ago', () => {
  const check = (passing: boolean, hoursAgo: number) => ({ content: { name: 'n', passing, verified_at: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString() } });
  const checks = [check(false, 1), ...Array.from({ length: 8 }, () => check(true, 1)), check(true, 2)];
  expect(positionOf('operations', project({ 'readiness/checks': checks }), now)).toBe('10 项通过 9 项，2 小时前验证');
});

test('Recurring says when the next one is due and whether the last was on time', () => {
  const schedule = (nextDue: string) => [{ content: { period: '每周', next_due: nextDue } }];
  const delivered = (onTime: boolean) => [{ content: { delivered_on: '2026-10-23', on_time: onTime, note: null } }];
  expect(positionOf('recurring', project({ 'cadence/schedule': schedule('2026-10-30'), 'cadence/last_delivery': delivered(true) }), now)).toBe('周五到期，上期按时');
  expect(positionOf('recurring', project({ 'cadence/schedule': schedule('2026-10-29'), 'cadence/last_delivery': delivered(false) }), now)).toBe('今天到期，上期逾期');
  expect(positionOf('recurring', project({ 'cadence/schedule': schedule('2026-10-26') }), now)).toBe('已逾期 3 天');
  expect(positionOf('recurring', project({ 'cadence/schedule': schedule('2026-12-05') }), now)).toBe('12 月 5 日到期');
});

test('a project with nothing in its progress module, or with no template, has no position', () => {
  for (const id of TEMPLATE_IDS) expect(positionOf(id, project({}), now), id).toBeNull();
  expect(positionOf(null, project({ 'path/outcomes': [{ content: outcome('A', 'doing') }] }), now)).toBeNull();
});

test('items that left the active list do not count in a position that reads the current state', () => {
  const itemsOf = project({
    'pipeline/stages': [{ content: { name: 'Screening', count: 5, terminal: false } }, { content: { name: 'Old stage', count: 9, terminal: false }, state: 'superseded' }],
    'pipeline/stuck': [{ content: { item: 'a', stage: 'Screening', since: '2026-10-01' }, state: 'done' }],
  });
  expect(positionOf('pipeline', itemsOf, now)).toBe('5 条在途');
});
