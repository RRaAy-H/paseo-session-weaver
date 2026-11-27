import { expect, test } from 'vitest';

import { groupWorkSources, referenceLabel } from '../client/work-sources.ts';

test('groups only the task’s checked turn and recorded evidence by their source sessions', () => {
  const build = { short_id: 'build', title: 'Build importer' };
  const research = { short_id: 'research', title: 'Research formats' };
  const unrelated = { short_id: 'unrelated', title: 'Another project session' };
  const sessions = new Map([[build.short_id, build], [unrelated.short_id, unrelated]]);
  expect(groupWorkSources(['s:build#5', 's:build#5.3', 'chunk:8#L3', 'digest:1', 'event:2'], 's:build#5', sessions,
    { 'chunk:8#L3': research, 'digest:1': build })).toEqual({
    sessions: [
      { session: build, references: ['s:build#5', 's:build#5.3', 'digest:1'] },
      { session: research, references: ['chunk:8#L3'] },
    ],
    other: ['event:2'],
  });
  expect(groupWorkSources([], null, sessions)).toEqual({ sessions: [], other: [] });
});

test('keeps direct turn links and legacy evidence navigable without a current project-session link', () => {
  expect(groupWorkSources(['s:archive#1', 'chunk:4#L3'], null, new Map())).toEqual({
    sessions: [{ session: { short_id: 'archive', title: '' }, references: ['s:archive#1'] }],
    other: ['chunk:4#L3'],
  });
  expect(referenceLabel('s:archive#1.2', true)).toBe('Turn 1 · Item 2');
  expect(referenceLabel('chunk:4#L3')).toBe('Excerpt 4#L3');
});
