import { expect, test } from 'vitest';

import { chapterAddress, formatAddress, parseAddress, parseChapterAddress } from '../../src/context/address.ts';

test('a session address names the session', () => {
  expect(parseAddress('s:a3f9')).toEqual({ kind: 'session', session: 'a3f9' });
});

test('a turn address carries the turn number', () => {
  expect(parseAddress('s:a3f9#12')).toEqual({ kind: 'turn', session: 'a3f9', turn: 12 });
});

test('an item address carries the turn number and the item number', () => {
  expect(parseAddress('s:a3f9#12.3')).toEqual({ kind: 'item', session: 'a3f9', turn: 12, item: 3 });
});

test.each(['s:a3f9', 's:a3f9#12', 's:a3f9#12.3'])('formatting %s after parsing gives the same text', (text) => {
  expect(formatAddress(parseAddress(text))).toBe(text);
});

// Turn and item numbers start at 1, and a project id is not a session address.
test.each(['a3f9', 's:', 's:a3f9#', 's:a3f9#0', 's:a3f9#1.0', 's:a3f9#x', 's:a3f9#1.2.3', 'p_8f3a'])('%s is not an address', (text) => {
  expect(() => parseAddress(text)).toThrow();
});

test('a chapter address names a chapter of a session by its position, and is not a turn address', () => {
  expect(chapterAddress('a3f9', 3)).toBe('s:a3f9#c3');
  expect(parseChapterAddress('s:a3f9#c3')).toEqual({ session: 'a3f9', chapter: 3 });
  expect(() => parseAddress('s:a3f9#c3')).toThrow();
});

test.each(['s:a3f9', 's:a3f9#3', 's:a3f9#c0', 's:a3f9#c', 's:a3f9#c3.1', 'a3f9#c3'])('%s is not a chapter address', (text) => {
  expect(parseChapterAddress(text)).toBeNull();
});
