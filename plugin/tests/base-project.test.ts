import { expect, test } from 'vitest';

import { MODULES } from '../../src/domain/modules/templates.ts';
import { changedContent, contentOf, draftOf, fieldsOf, movedOrder } from '../client/base/fields.ts';
import { layoutPath, placeOutcomes, routePath, type Box, type Drawing, type PathNode, type Sizes } from '../client/base/path-layout.ts';

const node = (id: string, ...requires: string[]): PathNode => ({ id, requires });
const ids = (layers: ReturnType<typeof placeOutcomes>['layers']) => layers.map((layer) => layer.map((slot) => slot.id));
const ACROSS: Sizes = { isVertical: false, nodeWidth: 144, nodeHeight: 60, layerGap: 30, rowGap: 12, padding: 10 };
const DOWN: Sizes = { ...ACROSS, isVertical: true, nodeWidth: 160, nodeHeight: 62, layerGap: 20 };
const slotOf = (module: keyof typeof MODULES, slot: string) => MODULES[module].slots.find((each) => each.id === slot)!;

/** Whether a segment runs through the inside of a box (touching its side is how a line enters it). */
function crosses(segment: Drawing['segments'][number], box: Box): boolean {
  const [right, bottom] = [box.left + box.width, box.top + box.height];
  if (segment.isVertical) return segment.left > box.left && segment.left < right && segment.top + segment.length > box.top && segment.top < bottom;
  return segment.top > box.top && segment.top < bottom && segment.left + segment.length > box.left && segment.left < right;
}

test('an outcome stands one layer after the last outcome it requires, by the longest chain', () => {
  const { layers } = placeOutcomes([node('a'), node('b', 'a'), node('c', 'a', 'b'), node('d')]);
  expect(layers.map((layer) => layer.filter((slot) => !slot.isPass).map((slot) => slot.id))).toEqual([['a', 'd'], ['b'], ['c']]);
});

test('a requirement that skips a layer passes through it, so every line joins neighbouring layers', () => {
  const { layers, links } = placeOutcomes([node('a'), node('b', 'a'), node('c', 'a', 'b')]);
  expect(ids(layers)).toEqual([['a'], ['b', 'a>c@1'], ['c']]);
  expect(links).toEqual([['a', 'b'], ['a', 'a>c@1'], ['a>c@1', 'c'], ['b', 'c']]);
});

test('requirements on outcomes not in the graph are drawn as nothing', () => {
  const { layers, links } = placeOutcomes([node('a', 'hidden'), node('b', 'a', 'deleted')]);
  expect(ids(layers)).toEqual([['a'], ['b']]);
  expect(links).toEqual([['a', 'b']]);
});

test('within a layer an outcome sits by the outcomes it requires, and otherwise keeps its rank', () => {
  const { layers } = placeOutcomes([node('a'), node('b'), node('late', 'b'), node('early', 'a'), node('next', 'a')]);
  expect(ids(layers)).toEqual([['a', 'b'], ['early', 'next', 'late']]);
});

test('lines turn only inside the gaps between layers and never run through a box, across or down', () => {
  // The shape of a real path: a catalogue, two merges on it, two tracks on the first merge, then a join and a trial.
  const placement = placeOutcomes([node('cat'), node('merge', 'cat'), node('drop', 'cat'), node('relay', 'merge'), node('queue', 'merge'), node('join', 'relay', 'queue'), node('trial', 'join', 'cat')]);
  for (const sizes of [ACROSS, DOWN]) {
    const drawing = routePath(placement, sizes);
    expect(drawing.segments.length).toBeGreaterThan(0);
    for (const segment of drawing.segments) for (const box of drawing.boxes.values()) expect(crosses(segment, box)).toBe(false);
    for (const box of drawing.boxes.values()) {
      expect(box.left + box.width).toBeLessThanOrEqual(drawing.width - sizes.padding);
      expect(box.top + box.height).toBeLessThanOrEqual(drawing.height - sizes.padding);
    }
  }
});

test('outcomes in a row are joined by one straight line, and layers run left to right or top to bottom', () => {
  const placement = placeOutcomes([node('a'), node('b', 'a')]);
  const across = routePath(placement, ACROSS);
  expect(across.segments).toEqual([{ left: 154, top: 40, length: 30, isVertical: false }]);
  expect([across.boxes.get('a')!.left, across.boxes.get('b')!.left]).toEqual([10, 184]);
  const down = routePath(placement, DOWN);
  expect(down.segments).toEqual([{ left: 90, top: 72, length: 20, isVertical: true }]);
  expect([down.boxes.get('a')!.top, down.boxes.get('b')!.top]).toEqual([10, 92]);
  expect([down.width, down.height]).toEqual([180, 164]);
});

test('lines from different outcomes turn on their own tracks in a shared gap', () => {
  const drawing = routePath(placeOutcomes([node('a'), node('b'), node('c', 'a'), node('d', 'a', 'b'), node('e', 'b')]), ACROSS);
  const turns = new Set(drawing.segments.filter((segment) => segment.isVertical).map((segment) => segment.left));
  expect(turns).toEqual(new Set([164, 174]));
});

test('an empty path draws nothing', () => {
  expect(routePath(placeOutcomes([]), ACROSS)).toEqual({ width: 0, height: 0, boxes: new Map(), segments: [] });
  expect(layoutPath([], { isVertical: false, availableWidth: 840, minNodeWidth: 112, maxNodeWidth: 160, nodeHeight: 60, layerGap: 30, rowGap: 12, padding: 10 }))
    .toEqual({ width: 0, height: 0, boxes: new Map(), segments: [] });
});

test('independent outcomes sit side by side in balanced horizontal rows rather than stacking in one column', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((id) => node(id));
  const wide = layoutPath(five, { isVertical: false, availableWidth: 840, minNodeWidth: 112, maxNodeWidth: 160, nodeHeight: 60, layerGap: 30, rowGap: 12, padding: 10 });
  expect(wide.segments).toEqual([]);
  // All 5 fit in a single horizontal row on desktop.
  expect(new Set([...wide.boxes.values()].map((box) => box.top))).toEqual(new Set([10]));
  expect([...wide.boxes.values()].map((box) => box.left)).toEqual([10, 176, 342, 508, 674]);
  expect(wide.height).toBe(80);

  // On a narrow phone width they wrap into balanced rows without overflowing.
  const narrow = layoutPath(five, { isVertical: true, availableWidth: 340, minNodeWidth: 104, maxNodeWidth: 170, nodeHeight: 62, layerGap: 20, rowGap: 12, padding: 10 });
  expect(narrow.width).toBeLessThanOrEqual(340);
  expect(new Set([...narrow.boxes.values()].map((box) => box.top)).size).toBe(3);
  for (const box of narrow.boxes.values()) expect(box.left + box.width).toBeLessThanOrEqual(narrow.width - 10);

  // Mixed: connected outcomes keep their DAG while independent ones sit side by side underneath, never crossed by lines.
  const mixed = layoutPath([node('a'), node('b', 'a'), node('c'), node('d')], {
    isVertical: false, availableWidth: 840, minNodeWidth: 112, maxNodeWidth: 160, nodeHeight: 60, layerGap: 30, rowGap: 12, padding: 10,
  });
  expect(mixed.segments.length).toBeGreaterThan(0);
  expect(mixed.boxes.get('c')!.top).toBe(mixed.boxes.get('d')!.top);
  expect(mixed.boxes.get('c')!.top).toBeGreaterThan(mixed.boxes.get('a')!.top + mixed.boxes.get('a')!.height);
  expect(mixed.boxes.get('c')!.left).toBeLessThan(mixed.boxes.get('d')!.left);
  for (const segment of mixed.segments) for (const box of mixed.boxes.values()) expect(crosses(segment, box)).toBe(false);
});

test('each field of a list is edited by the input its schema calls for', () => {
  const kinds = (module: keyof typeof MODULES, slot: string) => fieldsOf(slotOf(module, slot)).map(({ name, kind, options, isNullable }) => [name, kind, options.join('|'), isNullable]);
  expect(kinds('path', 'outcomes')).toEqual([
    ['title', 'text', '', false], ['done_when', 'text', '', false], ['status', 'choice', 'planned|doing|done|dropped', false], ['depends_on', 'items', '', false],
  ]);
  expect(kinds('experiments', 'recent')).toEqual([
    ['change', 'text', '', false], ['metric', 'text', '', false], ['value', 'number', '', false], ['unit', 'text', '', true], ['conclusion', 'text', '', false], ['ran_on', 'date', '', true],
  ]);
  expect(kinds('readiness', 'checks')).toEqual([['name', 'text', '', false], ['passing', 'boolean', '', false], ['verified_at', 'instant', '', false]]);
  expect(kinds('options', 'options').map(([name, kind]) => [name, kind])).toEqual([['title', 'text'], ['pros', 'lines'], ['cons', 'lines']]);
  expect(kinds('options', 'choice').map(([name, kind]) => [name, kind])).toEqual([['chosen', 'item'], ['reason', 'text']]);
  expect(kinds('cadence', 'schedule').map(([name, kind]) => [name, kind])).toEqual([['period', 'text'], ['next_due', 'date']]);
});

test('an item read into its inputs and back is the same item', () => {
  const content = { change: 'Ablate six heads.', metric: 'Accuracy', value: 72.5, unit: null, conclusion: 'Best so far.', ran_on: '2026-11-20' };
  const fields = fieldsOf(slotOf('experiments', 'best'));
  expect(contentOf(fields, draftOf(fields, content))).toEqual(content);
  const option = { title: 'Stay', pros: ['No change of doctors.', 'Low deductible.'], cons: [] };
  const optionFields = fieldsOf(slotOf('options', 'options'));
  expect(draftOf(optionFields, option).pros).toBe('No change of doctors.\nLow deductible.');
  expect(contentOf(optionFields, draftOf(optionFields, option))).toEqual(option);
});

test('a new item starts empty, on the first choice, switched off', () => {
  expect(draftOf(fieldsOf(slotOf('path', 'outcomes')), {})).toEqual({ title: '', done_when: '', status: 'planned', depends_on: [] });
  expect(draftOf(fieldsOf(slotOf('readiness', 'checks')), {})).toEqual({ name: '', passing: false, verified_at: '' });
});

test('an edit sends only the fields the user changed, typed, with a sentence kept to one line', () => {
  const fields = fieldsOf(slotOf('experiments', 'recent'));
  const content = { change: 'Ablate six heads.', metric: 'Accuracy', value: 72.5, unit: '%', conclusion: 'Best so far.', ran_on: null };
  const draft = { ...draftOf(fields, content), value: ' 73 ', unit: '', conclusion: 'Best so far,\non 200 samples.' };
  expect(changedContent(fields, content, draft)).toEqual({ value: 73, unit: null, conclusion: 'Best so far, on 200 samples.' });
  expect(changedContent(fields, content, draftOf(fields, content))).toEqual({});
});

test('a number left empty is sent as null for the server to refuse', () => {
  const fields = fieldsOf(slotOf('pipeline', 'stages'));
  expect(contentOf(fields, { name: 'Leads', count: '', terminal: false })).toEqual({ name: 'Leads', count: null, terminal: false });
});

test('moving an item by one place sends the list down to the lower of the two that swap', () => {
  expect(movedOrder(['a', 'b', 'c', 'd'], 'c', -1)).toEqual(['a', 'c', 'b']);
  expect(movedOrder(['a', 'b', 'c', 'd'], 'a', 1)).toEqual(['b', 'a']);
  expect(movedOrder(['a', 'b'], 'a', -1)).toBeUndefined();
  expect(movedOrder(['a', 'b'], 'b', 1)).toBeUndefined();
});
