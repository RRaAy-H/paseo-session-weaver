import { expect, test } from 'vitest';

import { stewardCitations } from '../client/steward-citations.ts';

test('Each conclusion opens its own source in the base screens, including turns, chapters, and items', () => {
  const parts = stewardCitations('1. [Build result](s:abcd1234#3.2) passed.\n2. [Migration project](p_7a2e18acb247) needs review.\n3. [Chapter](s:abcd1234#c2).');
  expect(parts).toEqual([
    '1. ', { text: 'Build result', address: 's:abcd1234#3.2', route: { screenId: 'base-record', params: { address: 's:abcd1234#3.2' } } },
    ' passed.\n2. ', { text: 'Migration project', address: 'p_7a2e18acb247', route: { screenId: 'base-project', params: { id: 'p_7a2e18acb247' } } },
    ' needs review.\n3. ', { text: 'Chapter', address: 's:abcd1234#c2', route: { screenId: 'base-record', params: { address: 's:abcd1234#c2' } } },
    '.',
  ]);
});

test('Old answers can cite multiple bare and backticked addresses beside punctuation', () => {
  const parts = stewardCitations('依据s:abcd1234#1，和 `s:abcd1234#2.3` (s:abcd1234). Source: digest:24.');
  expect(parts.map(part => typeof part === 'string' ? part : part.address)).toEqual([
    '依据', 's:abcd1234#1', '，和 ', 's:abcd1234#2.3', ' (', 's:abcd1234', '). Source: ', 'digest:24', '.',
  ]);
});

test('Retired legacy work-item IDs stay plain text rather than opening dead screens', () => {
  expect(stewardCitations('[Verify import](t_9a010228d1e6)')).toEqual(['[Verify import](t_9a010228d1e6)']);
});

test('Malformed references, unrelated links, identifiers, and code blocks stay readable', () => {
  const message = [
    's:abcd1234#0, s:abcd1234#1.nope, digest:4x, unknown:8. tests:abc or /notes/p_7a2e18acb247.',
    '[Unresolved](s:abcd1234#0.2) [s:abcd1234](https://example.org/event:1)',
    'https://example.org/s:abcd1234 [external](javascript:alert) ![image](s:abcd1234#1)',
    '```\ns:abcd1234#1\n```',
  ].join('\n');
  expect(stewardCitations(message)).toEqual([message]);
});
