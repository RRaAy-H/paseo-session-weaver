import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ContextIgnoreCache,
  ContextIgnoreMatcher,
  findContextIgnoreRoot,
  loadContextIgnore,
  parseIgnoreRules,
} from '../../src/context/ignore.ts';
import { extractSessionResources, extractTurnSignalSummary } from '../../src/context/session-resources.ts';
import type { ParsedItem } from '../../src/context/session-nodes.ts';

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sw-ignore-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('.contextignore L0 zero-leakage matcher', () => {
  it('enforces non-negatable built-in security rules while keeping .env.example readable', () => {
    const matcher = new ContextIgnoreMatcher({
      repoRules: parseIgnoreRules('!.env\n!.env.local\n!*.key\n!.git/\n'),
    });

    expect(matcher.isIgnored('.env')).toBe(true);
    expect(matcher.isIgnored('.env.local')).toBe(true);
    expect(matcher.isIgnored('packages/api/.env.production')).toBe(true);
    expect(matcher.isIgnored('certs/server.key')).toBe(true);
    expect(matcher.isIgnored('certs/ca.pem')).toBe(true);
    expect(matcher.isIgnored('.git/HEAD')).toBe(true);
    expect(matcher.isIgnored('.git', true)).toBe(true);

    expect(matcher.isIgnored('.env.example')).toBe(false);
    expect(matcher.isIgnored('sub/.env.template')).toBe(false);
    expect(matcher.isIgnored('src/app.ts')).toBe(false);
  });

  it('supports gitignore semantics for directories, globs, anchoring, and negation', () => {
    const matcher = new ContextIgnoreMatcher({
      repoRules: parseIgnoreRules([
        '# Evaluation & held-out isolation',
        'tests/',
        'verifier/',
        'held-out/',
        '/private-root/',
        'eval/*',
        '!eval/README.md',
        '**/*.secret',
      ].join('\n')),
    });

    expect(matcher.isIgnored('tests', true)).toBe(true);
    expect(matcher.isIgnored('tests/unit/score.py')).toBe(true);
    expect(matcher.isIgnored('packages/core/tests/foo.test.ts')).toBe(true);
    expect(matcher.isIgnored('verifier/check.py')).toBe(true);
    expect(matcher.isIgnored('benchmarks/held-out/gold.json')).toBe(true);

    // Anchored rule only blocks at repo root.
    expect(matcher.isIgnored('private-root/data.json')).toBe(true);
    expect(matcher.isIgnored('nested/private-root/data.json')).toBe(false);

    // Negation inside wildcarded directory works.
    expect(matcher.isIgnored('eval/answers.json')).toBe(true);
    expect(matcher.isIgnored('eval/README.md')).toBe(false);

    // Double-star glob.
    expect(matcher.isIgnored('deep/a/b/token.secret')).toBe(true);
    expect(matcher.isIgnored('src/main.ts')).toBe(false);

    const filtered = matcher.filterPaths(['src/main.ts', 'tests/eval.py', 'verifier/run.py', 'eval/README.md']);
    expect(filtered).toEqual({ kept: ['src/main.ts', 'eval/README.md'], redacted: 2 });
  });

  it('loads repo-root .contextignore from nested subdirectories and refreshes cache on mtime change', () => {
    const repo = makeTempDir();
    const nested = join(repo, 'packages', 'web');
    mkdirSync(nested, { recursive: true });
    const ignoreFile = join(repo, '.contextignore');
    writeFileSync(ignoreFile, 'verifier/\n');

    expect(findContextIgnoreRoot(nested)).toBe(repo);
    const cache = new ContextIgnoreCache();
    expect(cache.get(repo).isIgnored('verifier/eval.py')).toBe(true);
    expect(cache.get(repo).isIgnored('held-out/set.json')).toBe(false);

    writeFileSync(ignoreFile, 'verifier/\nheld-out/\n');
    const future = new Date(Date.now() + 5_000);
    utimesSync(ignoreFile, future, future);
    expect(cache.get(repo).isIgnored('held-out/set.json')).toBe(true);
  });

  it('physically filters .contextignore paths out of session resources and turn signals', () => {
    const repo = makeTempDir();
    writeFileSync(join(repo, '.contextignore'), 'tests/\nverifier/\nheld-out/\n');

    const items: ParsedItem[] = [
      {
        turn: 1,
        index: 1,
        kind: 'tool',
        text: '',
        refused: false,
        tool: {
          name: 'write_file',
          input: JSON.stringify({ Path: 'src/solver.ts' }),
          output: 'ok',
          error: '',
          status: 'completed',
          exit_code: 0,
        },
      },
      {
        turn: 1,
        index: 2,
        kind: 'tool',
        text: '',
        refused: false,
        tool: {
          name: 'edit_file',
          input: JSON.stringify({ Path: 'verifier/grader.py' }),
          output: 'ok',
          error: '',
          status: 'completed',
          exit_code: 0,
        },
      },
      {
        turn: 1,
        index: 3,
        kind: 'assistant',
        text: 'Updated `src/solver.ts` and checked `held-out/cases.json` plus `tests/regression.ts`.',
        refused: false,
        tool: null,
      },
    ];

    const ignore = loadContextIgnore(repo);
    const resources = extractSessionResources('s:abcd1234', [], new Map([[1, items]]), repo, { ignore });
    expect(resources.map((r) => [r.subtitle, r.role])).toEqual([['src/solver.ts', 'new']]);

    const signal = extractTurnSignalSummary(items, repo, { ignore });
    expect(signal).toContain('solver.ts');
    expect(signal).not.toContain('grader.py');
    expect(signal).not.toContain('cases.json');
  });
});
