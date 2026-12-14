import { describe, expect, it } from 'vitest';
import {
  ContextUriError,
  contextUriToLegacySessionAddress,
  fileUri,
  formatContextUri,
  gitUri,
  normalizeContextUri,
  parseContextUri,
  sessionUri,
  tryParseContextUri,
} from '../../src/context/uri.ts';

describe('unified ctx:// provenance URIs', () => {
  it('parses and round-trips session URIs and legacy s: aliases', () => {
    expect(parseContextUri('ctx://session/ab12cd34')).toEqual({ kind: 'session', session: 'ab12cd34' });
    expect(parseContextUri('ctx://session/ab12cd34#chapter/3')).toEqual({ kind: 'session', session: 'ab12cd34', chapter: 3 });
    expect(parseContextUri('ctx://session/ab12cd34#turn/12')).toEqual({ kind: 'session', session: 'ab12cd34', turn: 12 });
    expect(parseContextUri('ctx://session/ab12cd34#turn/12.4')).toEqual({ kind: 'session', session: 'ab12cd34', turn: 12, item: 4 });

    expect(normalizeContextUri('s:ab12cd34')).toBe('ctx://session/ab12cd34');
    expect(normalizeContextUri('s:ab12cd34#c2')).toBe('ctx://session/ab12cd34#chapter/2');
    expect(normalizeContextUri('s:ab12cd34#9')).toBe('ctx://session/ab12cd34#turn/9');
    expect(normalizeContextUri('s:ab12cd34#9.3')).toBe('ctx://session/ab12cd34#turn/9.3');

    expect(contextUriToLegacySessionAddress(parseContextUri('ctx://session/ab12cd34'))).toBe('s:ab12cd34');
    expect(contextUriToLegacySessionAddress(parseContextUri('ctx://session/ab12cd34#chapter/2'))).toBe('s:ab12cd34#c2');
    expect(contextUriToLegacySessionAddress(parseContextUri('ctx://session/ab12cd34#turn/9'))).toBe('s:ab12cd34#9');
    expect(contextUriToLegacySessionAddress(parseContextUri('ctx://session/ab12cd34#turn/9.3'))).toBe('s:ab12cd34#9.3');

    expect(sessionUri('ab12cd34', { chapter: 5 })).toBe('ctx://session/ab12cd34#chapter/5');
    expect(sessionUri('ab12cd34', { turn: 7, item: 2 })).toBe('ctx://session/ab12cd34#turn/7.2');
  });

  it('parses and round-trips git repo, commit, file, and line range URIs', () => {
    expect(parseContextUri('ctx://git/paseo-task-manager')).toEqual({ kind: 'git', repo: 'paseo-task-manager' });
    expect(parseContextUri('ctx://git/paseo-task-manager@A1B2C3D')).toEqual({
      kind: 'git',
      repo: 'paseo-task-manager',
      sha: 'a1b2c3d',
    });
    expect(parseContextUri('ctx://git/paseo-task-manager@deadbeef:src/server/db.ts#L10-L25')).toEqual({
      kind: 'git',
      repo: 'paseo-task-manager',
      sha: 'deadbeef',
      path: 'src/server/db.ts',
      lines: { start: 10, end: 25 },
    });
    expect(normalizeContextUri('ctx://git/my.repo@DEADBEEF:src/app.ts#L7-7')).toBe('ctx://git/my.repo@deadbeef:src/app.ts#L7');
    expect(gitUri('my.repo', { sha: 'ABCDEF12', path: 'src/app.ts', lines: { start: 1, end: 20 } }))
      .toBe('ctx://git/my.repo@abcdef12:src/app.ts#L1-L20');
    expect(contextUriToLegacySessionAddress(parseContextUri('ctx://git/my.repo'))).toBeNull();
  });

  it('parses file URIs with optional content hashes and preserves @ inside real paths', () => {
    expect(parseContextUri('ctx://file/demo')).toEqual({ kind: 'file', repo: 'demo' });
    expect(parseContextUri('ctx://file/demo/src/@types/env.d.ts')).toEqual({
      kind: 'file',
      repo: 'demo',
      path: 'src/@types/env.d.ts',
    });
    expect(parseContextUri('ctx://file/demo/assets/icon@2x.png')).toEqual({
      kind: 'file',
      repo: 'demo',
      path: 'assets/icon@2x.png',
    });
    expect(parseContextUri('ctx://file/demo/assets/icon@2x.png@a1b2c3d4e5f6')).toEqual({
      kind: 'file',
      repo: 'demo',
      path: 'assets/icon@2x.png',
      hash: 'a1b2c3d4e5f6',
    });
    expect(normalizeContextUri('ctx://file/demo/src/a.ts@sha256:ABCDEF012345#L3-10'))
      .toBe('ctx://file/demo/src/a.ts@abcdef012345#L3-L10');
    expect(fileUri('demo', 'data/open-evo.sqlite', { hash: '0123456789ab' }))
      .toBe('ctx://file/demo/data/open-evo.sqlite@0123456789ab');
  });

  it('rejects malformed URIs, path traversal, invalid shas, and inverted line ranges', () => {
    const bad = [
      '',
      'http://example.com/foo',
      'ctx://unknown/abc',
      'ctx://session/abc#turn/0',
      'ctx://session/abc#bad/1',
      'ctx://git/repo@not-hex',
      'ctx://git/repo@abcd123:../secret.txt',
      'ctx://git/repo@abcd123:/abs/path.ts',
      'ctx://git/repo@abcd123:src/a.ts#L20-L10',
      'ctx://file/repo/../../etc/passwd',
      'ctx://file/repo/src\\win.ts',
      'ctx://file/repo#L1-L2',
      'ctx://file/bad..repo/a.ts',
    ];
    for (const uri of bad) {
      expect(() => parseContextUri(uri), `expected error for ${uri}`).toThrow(ContextUriError);
      expect(tryParseContextUri(uri)).toBeNull();
    }
    expect(() => formatContextUri({ kind: 'git', repo: 'r', path: 'a.ts' })).toThrow(ContextUriError);
    expect(() => formatContextUri({ kind: 'file', repo: 'r', hash: 'abc' })).toThrow(ContextUriError);
  });
});
