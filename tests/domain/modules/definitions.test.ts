import { expect, test } from 'vitest';
import { z } from 'zod';

import { MODULE_IDS } from '../../../src/domain/modules/definition.ts';
import type { ItemState, ItemsOf, Language } from '../../../src/domain/modules/definition.ts';
import { MODULES, modulesOf, positionOf, slotLabel, slotOf, TEMPLATE_IDS, TEMPLATES } from '../../../src/domain/modules/templates.ts';
import type { TemplateId } from '../../../src/domain/modules/templates.ts';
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

test('every template is Status, Sessions, Now / Next, its progress modules, then Goal, and has at most six', () => {
  expect(Object.fromEntries(TEMPLATE_IDS.map((id) => [id, TEMPLATES[id].modules]))).toEqual({
    build: ['status', 'sessions', 'now_next', 'path', 'decisions', 'goal'],
    research: ['status', 'sessions', 'now_next', 'hypotheses', 'experiments', 'goal'],
    decision: ['status', 'sessions', 'now_next', 'options', 'goal'],
    pipeline: ['status', 'sessions', 'now_next', 'pipeline', 'goal'],
    operations: ['status', 'sessions', 'now_next', 'readiness', 'goal'],
    recurring: ['status', 'sessions', 'now_next', 'cadence', 'goal'],
  });
  expect(modulesOf(null)).toEqual(['status', 'sessions', 'now_next', 'goal']);
});

test("Goal's criteria are called Healthy when in a template that never ends, and Done when in the others", () => {
  const criteria = slotOf('goal', 'done_criteria')!;
  const label = (template: TemplateId | null): string => slotLabel(criteria, template);
  expect(TEMPLATE_IDS.map((id) => [id, label(id)])).toEqual([
    ['build', 'Done when'], ['research', 'Done when'], ['decision', 'Done when'], ['pipeline', 'Done when'],
    ['operations', 'Healthy when'], ['recurring', 'Healthy when'],
  ]);
  expect(label(null)).toBe('Done when');
  expect(slotLabel(slotOf('goal', 'objective')!, 'operations')).toBe('Goal');
});

test('the lists whose items carry their own status are Path, Hypotheses and Readiness checks; in the first two a status settles an item', () => {
  const withStatus = slots.filter(({ slot }) => slot.statusField !== undefined).map(({ module, slot }) => `${module}.${slot.id}:${slot.statusField}`);
  expect(withStatus).toEqual(['path.outcomes:status', 'hypotheses.hypotheses:status', 'readiness.checks:passing']);
  expect(Object.fromEntries(slots.filter(({ slot }) => slot.settled).map(({ module, slot }) => [`${module}.${slot.id}`, slot.settled]))).toEqual({
    'path.outcomes': ['done', 'dropped'],
    'hypotheses.hypotheses': ['supported', 'refuted', 'dropped'],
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

test('an outcome title is at most eight words, which is sixteen Chinese characters', () => {
  const { fields } = slotOf('path', 'outcomes')!;
  const outcome = { done_when: 'It imports.', status: 'planned' };
  expect(fields.safeParse({ ...outcome, title: 'one two three four five six seven eight' }).success).toBe(true);
  expect(fields.safeParse({ ...outcome, title: 'one two three four five six seven eight nine' }).success).toBe(false);
  expect(fields.safeParse({ ...outcome, title: '字'.repeat(16) }).success).toBe(true);
  expect(fields.safeParse({ ...outcome, title: '字'.repeat(17) }).success).toBe(false);
  expect(fields.safeParse({ ...outcome, title: '导入 handles 十万行 rows' }).success).toBe(true);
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

/** A project's position in both languages: `[English, Chinese]`. */
function positions(template: TemplateId | null, itemsOf: ItemsOf): Array<string | null> {
  return (['en', 'zh'] as Language[]).map((language) => positionOf(template, itemsOf, now, language));
}

const outcome = (title: string, status: string): Record<string, unknown> => ({ title, done_when: 'x', status, depends_on: [] });

test('Path counts the outcomes whose status is done and names the one in progress', () => {
  const itemsOf = project({
    'path/outcomes': [
      { content: outcome('Importer handles big files', 'doing') },
      { content: outcome('Errors are downloadable', 'planned') },
      { content: outcome('Schema is agreed', 'done') },
      { content: outcome('Parser is written', 'done') },
      { content: outcome('Sample data exists', 'done') },
      { content: outcome('Legacy format is read', 'dropped') },
      { content: outcome('Old plan', 'planned'), state: 'superseded' },
    ],
  });
  expect(positions('build', itemsOf)).toEqual(['3 of 5 outcomes done, working on Importer handles big files', '5 个成果完成 3 个，正在做 Importer handles big files']);
});

test('Path without an outcome in progress says only the count', () => {
  const itemsOf = project({ 'path/outcomes': [{ content: outcome('A', 'planned') }, { content: outcome('B', 'done') }] });
  expect(positions('build', itemsOf)).toEqual(['1 of 2 outcomes done', '2 个成果完成 1 个']);
});

const hypothesis = (status: string): Record<string, unknown> => ({ statement: 's', metric: 'accuracy', status, strongest_evidence: null });
const run = (value: number, unit: string | null = '%'): Record<string, unknown> => ({ change: 'c', metric: 'accuracy', value, unit, conclusion: 'k' });

test('Research names the first open hypothesis by its number and the best run against the baseline', () => {
  const itemsOf = project({
    'hypotheses/hypotheses': [{ content: hypothesis('supported'), seq: 1 }, { content: hypothesis('open'), seq: 2 }, { content: hypothesis('open'), seq: 3 }],
    'experiments/baseline': [{ content: run(71.2) }],
    'experiments/best': [{ content: run(73) }],
  });
  expect(positions('research', itemsOf)).toEqual(['H2 open, best run +1.8% over baseline', 'H2 未决，最好结果比基线 +1.8%']);
});

test('Research shows a best run below the baseline as a loss, and a best run alone as its value', () => {
  const worse = project({ 'experiments/baseline': [{ content: run(10, null) }], 'experiments/best': [{ content: run(9.7, null) }] });
  expect(positions('research', worse)).toEqual(['best run -0.3 over baseline', '最好结果比基线 -0.3']);
  const alone = project({ 'hypotheses/hypotheses': [{ content: hypothesis('refuted'), seq: 4 }], 'experiments/best': [{ content: run(73) }] });
  expect(positions('research', alone)).toEqual(['H4 refuted, best run 73%', 'H4 否定，最好结果 73%']);
  // A baseline in another metric or unit is no yardstick for the best run.
  const apart = project({ 'experiments/baseline': [{ content: { ...run(6.1, '点'), metric: 'points over the index' } }], 'experiments/best': [{ content: run(22.1) }] });
  expect(positions('research', apart)).toEqual(['best run 22.1%', '最好结果 22.1%']);
});

const option = (title: string): Record<string, unknown> => ({ title, pros: [], cons: [] });

test('Decision counts the open options and says when they are due', () => {
  const lists = {
    'options/options': [{ content: option('Self-hosted queue'), id: 'mi_a' }, { content: option('Managed queue'), id: 'mi_b' }, { content: option('No queue'), id: 'mi_c' }],
    'options/deadline': [{ content: { due: '2026-12-05' } }],
  };
  expect(positions('decision', project(lists))).toEqual(['3 options, undecided, due Dec 5', '3 个选项，未定，12 月 5 日到期']);
  expect(positions('decision', project({ 'options/options': lists['options/options'] }))).toEqual(['3 options, undecided', '3 个选项，未定']);
  const decided = project({ ...lists, 'options/choice': [{ content: { chosen: 'mi_b', reason: 'r' } }] });
  expect(positions('decision', decided)).toEqual(['Decided: Managed queue', '已定：Managed queue']);
});

test('Pipeline sums the items in flight and reports the longest stall', () => {
  const stages = [
    { content: { name: 'Screening', count: 5, terminal: false } },
    { content: { name: 'Interview', count: 7, terminal: false } },
    { content: { name: 'Hired', count: 20, terminal: true } },
  ];
  const stuck = [{ content: { item: 'a', stage: 'Interview', since: '2026-10-25' } }, { content: { item: 'b', stage: 'Screening', since: '2026-10-20' } }];
  expect(positions('pipeline', project({ 'pipeline/stages': stages, 'pipeline/stuck': stuck }))).toEqual(['12 in flight, longest stuck 9 days', '12 条在途，最久的 9 天']);
  expect(positions('pipeline', project({ 'pipeline/stages': stages }))).toEqual(['12 in flight', '12 条在途']);
});

test('Operations counts passing checks and dates them by the one verified longest ago', () => {
  const check = (passing: boolean, hoursAgo: number) => ({ content: { name: 'n', passing, verified_at: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString() } });
  const checks = [check(false, 1), ...Array.from({ length: 8 }, () => check(true, 1)), check(true, 2)];
  expect(positions('operations', project({ 'readiness/checks': checks }))).toEqual(['9 of 10 checks passing, verified 2 hours ago', '10 项通过 9 项，2 小时前验证']);
  expect(positionOf('operations', project({ 'readiness/checks': [check(true, 1)] }), now, 'en')).toBe('1 of 1 checks passing, verified 1 hour ago');
});

test('Recurring says when the next one is due and whether the last was on time', () => {
  const schedule = (nextDue: string) => [{ content: { period: '每周', next_due: nextDue } }];
  const delivered = (onTime: boolean) => [{ content: { delivered_on: '2026-10-23', on_time: onTime, note: null } }];
  expect(positions('recurring', project({ 'cadence/schedule': schedule('2026-10-30'), 'cadence/last_delivery': delivered(true) }))).toEqual(['Due Friday, last one on time', '周五到期，上期按时']);
  expect(positions('recurring', project({ 'cadence/schedule': schedule('2026-10-29'), 'cadence/last_delivery': delivered(false) }))).toEqual(['Due today, last one late', '今天到期，上期逾期']);
  expect(positions('recurring', project({ 'cadence/schedule': schedule('2026-10-26') }))).toEqual(['3 days overdue', '已逾期 3 天']);
  expect(positions('recurring', project({ 'cadence/schedule': schedule('2026-12-05') }))).toEqual(['Due Dec 5', '12 月 5 日到期']);
});

test('a project with nothing in its progress module, or with no template, has no position', () => {
  for (const id of TEMPLATE_IDS) expect(positions(id, project({})), id).toEqual([null, null]);
  expect(positions(null, project({ 'path/outcomes': [{ content: outcome('A', 'doing') }] }))).toEqual([null, null]);
});

test('items that left the active list do not count in a position', () => {
  const itemsOf = project({
    'pipeline/stages': [{ content: { name: 'Screening', count: 5, terminal: false } }, { content: { name: 'Old stage', count: 9, terminal: false }, state: 'superseded' }],
    'pipeline/stuck': [{ content: { item: 'a', stage: 'Screening', since: '2026-10-01' }, state: 'done' }, { content: { item: 'b', stage: 'Screening', since: '2026-09-01' }, state: 'archived' }],
  });
  expect(positions('pipeline', itemsOf)).toEqual(['5 in flight', '5 条在途']);
});
