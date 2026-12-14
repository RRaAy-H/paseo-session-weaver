import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

// Physical zero-leakage `.contextignore` rule engine enforced at Layer 0 across:
//   1. Project file scanner & watcher (never reads, hashes, or emits events for ignored paths)
//   2. Git commit-file & diff indexer (physically strips ignored paths, keeps only `redacted_files_count`)
//   3. Session resource extractor (never surfaces ignored file paths)
//   4. `ctx_slice` / `ctx_resolve` runtime guard (defense-in-depth refusal on ignored URIs)
//
// Zero external dependencies: implements gitignore-compatible pattern matching directly in TypeScript.

export const CONTEXT_IGNORE_FILENAME = '.contextignore';

/**
 * Non-negatable safety rules: repository internals and credential/key files can never be leaked into L0/L1/L2
 * even if a repository `.contextignore` writes a broad `!` rule. Safe template files (`.env.example`, `.env.sample`,
 * `.env.template`) remain readable.
 */
export const BUILTIN_SECURITY_IGNORES: readonly string[] = [
  '.git/',
  '.env',
  '.env.*',
  '!.env.example',
  '!.env.sample',
  '!.env.template',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.keystore',
  '*.jks',
  'id_rsa',
  'id_rsa.*',
  'id_ed25519',
  'id_ed25519.*',
  'id_ecdsa',
  'id_ecdsa.*',
  'id_dsa',
  'id_dsa.*',
  '.npmrc',
  '.netrc',
  '.pypirc',
  'daemon-keypair.json',
  'remote-center.json',
];

/** Default noise ignores (overridable via `!` negation inside a repository's `.contextignore`). */
export const BUILTIN_DEFAULT_IGNORES: readonly string[] = [
  'node_modules/',
  '.next/',
  '__pycache__/',
  '.venv/',
  '.cache/',
  '.DS_Store',
  '*.tsbuildinfo',
];

export type IgnoreRule = {
  raw: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  regex: RegExp;
};

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

/** Converts a gitignore glob pattern into a regular expression matching POSIX relative paths. */
function compileGlob(pattern: string, anchored: boolean): RegExp {
  let body = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === '\\' && i + 1 < pattern.length) {
      body += escapeRegexChar(pattern[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // `/**/` matches zero or more directories; leading `**/` matches any prefix; trailing `/**` matches everything under.
        if (pattern[i + 2] === '/') {
          body += '(?:.*/)?';
          i += 3;
          continue;
        }
        body += '.*';
        i += 2;
        continue;
      }
      body += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      body += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close > i + 1) {
        let cls = pattern.slice(i + 1, close);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        body += `[${cls}]`;
        i = close + 1;
        continue;
      }
    }
    body += escapeRegexChar(ch);
    i += 1;
  }

  if (anchored) {
    return new RegExp(`^${body}$`);
  }
  return new RegExp(`(?:^|/)${body}$`);
}

function stripUnescapedTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === ' ') {
    // Count preceding backslashes to see if this space is escaped.
    let slashes = 0;
    for (let j = end - 2; j >= 0 && line[j] === '\\'; j -= 1) slashes += 1;
    if (slashes % 2 === 1) break;
    end -= 1;
  }
  return line.slice(0, end);
}

/** Parses `.contextignore` / `.gitignore` lines into ordered matching rules. */
export function parseIgnoreRules(content: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = stripUnescapedTrailingSpaces(rawLine);
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    let pattern = trimmed;
    let negated = false;
    if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1);
    } else if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) {
      pattern = pattern.slice(1);
    }
    if (pattern === '') continue;

    let dirOnly = false;
    if (pattern.endsWith('/')) {
      dirOnly = true;
      pattern = pattern.replace(/\/+$/, '');
      if (pattern === '') continue;
    }

    let anchored = false;
    if (pattern.startsWith('/')) {
      anchored = true;
      pattern = pattern.replace(/^\/+/, '');
      if (pattern === '') continue;
    } else if (pattern.includes('/')) {
      anchored = true;
    }

    rules.push({
      raw: rawLine,
      negated,
      dirOnly,
      anchored,
      regex: compileGlob(pattern, anchored),
    });
  }
  return rules;
}

function normalizeRelPath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

function evaluateLayer(rules: readonly IgnoreRule[], relPath: string, isDir: boolean): boolean | null {
  let ignored: boolean | null = null;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    if (rule.regex.test(relPath)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

const SECURITY_RULES = parseIgnoreRules(BUILTIN_SECURITY_IGNORES.join('\n'));
const DEFAULT_RULES = parseIgnoreRules(BUILTIN_DEFAULT_IGNORES.join('\n'));

export class ContextIgnoreMatcher {
  private readonly securityRules: readonly IgnoreRule[];
  private readonly customRules: readonly IgnoreRule[];

  constructor(options?: {
    repoRules?: readonly IgnoreRule[];
    extraPatterns?: readonly string[];
    includeDefaultNoise?: boolean;
  }) {
    const includeDefaultNoise = options?.includeDefaultNoise ?? true;
    const extraRules = options?.extraPatterns?.length
      ? parseIgnoreRules(options.extraPatterns.join('\n'))
      : [];
    this.securityRules = SECURITY_RULES;
    this.customRules = [
      ...(includeDefaultNoise ? DEFAULT_RULES : []),
      ...extraRules,
      ...(options?.repoRules ?? []),
    ];
  }

  get rulesCount(): number {
    return this.securityRules.length + this.customRules.length;
  }

  /**
   * Returns `true` if `relPath` (or any of its parent directories) is blocked by security defaults or `.contextignore`.
   */
  isIgnored(rawRelPath: string, isDir = false): boolean {
    const relPath = normalizeRelPath(rawRelPath);
    if (relPath === '') return false;

    const segments = relPath.split('/');
    // First check every ancestor directory (a blocked directory physically blocks all descendants).
    for (let i = 0; i < segments.length - 1; i += 1) {
      const dirPath = segments.slice(0, i + 1).join('/');
      if (this.matchSingle(dirPath, true)) return true;
    }
    return this.matchSingle(relPath, isDir);
  }

  private matchSingle(relPath: string, isDir: boolean): boolean {
    // Non-negatable security layer takes absolute precedence.
    if (evaluateLayer(this.securityRules, relPath, isDir) === true) {
      return true;
    }
    return evaluateLayer(this.customRules, relPath, isDir) === true;
  }

  /** Evaluates an absolute or repo-relative path against `repoRoot`. Paths outside `repoRoot` still undergo security checks. */
  isIgnoredPath(rawPath: string, repoRoot?: string | null, isDir = false): boolean {
    const normalized = rawPath.replace(/\\/g, '/').trim();
    if (normalized === '') return false;
    if (repoRoot) {
      const rootClean = repoRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      if (isAbsolute(normalized)) {
        const rel = relative(rootClean, normalized).replace(/\\/g, '/');
        if (rel === '' || rel === '.') return false;
        if (!rel.startsWith('../') && rel !== '..') {
          return this.isIgnored(rel, isDir);
        }
        // Outside repo root: enforce non-negatable security layer on basename/segments.
        return evaluateLayer(this.securityRules, normalizeRelPath(normalized), isDir) === true;
      }
    }
    return this.isIgnored(normalized, isDir);
  }

  /** Filters a list of repo-relative paths, returning the allowed subset plus the redacted count. */
  filterPaths(relPaths: readonly string[]): { kept: string[]; redacted: number } {
    const kept: string[] = [];
    let redacted = 0;
    for (const p of relPaths) {
      if (this.isIgnored(p, false)) redacted += 1;
      else kept.push(p);
    }
    return { kept, redacted };
  }
}

/**
 * Walks up from `startDir` looking for the nearest `.contextignore` or `.git` boundary so sessions started in a
 * subdirectory of a repository still inherit the repository root's `.contextignore`.
 */
export function findContextIgnoreRoot(startDir: string): string {
  let current = resolve(startDir);
  for (;;) {
    if (existsSync(join(current, CONTEXT_IGNORE_FILENAME)) || existsSync(join(current, '.git'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return resolve(startDir);
    current = parent;
  }
}

/** Loads `.contextignore` from `repoRoot` (if present) merged with built-in safety rules and optional global patterns. */
export function loadContextIgnore(
  repoRoot?: string | null,
  options?: { extraPatterns?: readonly string[]; includeDefaultNoise?: boolean },
): ContextIgnoreMatcher {
  let repoRules: IgnoreRule[] = [];
  if (repoRoot) {
    const filePath = join(repoRoot, CONTEXT_IGNORE_FILENAME);
    if (existsSync(filePath)) {
      try {
        repoRules = parseIgnoreRules(readFileSync(filePath, 'utf8'));
      } catch {
        repoRules = [];
      }
    }
  }
  return new ContextIgnoreMatcher({
    repoRules,
    extraPatterns: options?.extraPatterns,
    includeDefaultNoise: options?.includeDefaultNoise,
  });
}

type CacheEntry = {
  mtimeMs: number | null;
  size: number | null;
  extraKey: string;
  matcher: ContextIgnoreMatcher;
};

/** Mtime-invalidated cache of per-repository `.contextignore` matchers so edits take effect immediately without redundant disk reads. */
export class ContextIgnoreCache {
  private readonly entries = new Map<string, CacheEntry>();

  get(repoRoot: string, extraPatterns?: readonly string[]): ContextIgnoreMatcher {
    const filePath = join(repoRoot, CONTEXT_IGNORE_FILENAME);
    const extraKey = extraPatterns?.join('\n') ?? '';
    let mtimeMs: number | null = null;
    let size: number | null = null;
    try {
      const st = statSync(filePath);
      if (st.isFile()) {
        mtimeMs = st.mtimeMs;
        size = st.size;
      }
    } catch {
      // No .contextignore file yet.
    }

    const hit = this.entries.get(repoRoot);
    if (hit && hit.mtimeMs === mtimeMs && hit.size === size && hit.extraKey === extraKey) {
      return hit.matcher;
    }

    const matcher = loadContextIgnore(repoRoot, { extraPatterns });
    this.entries.set(repoRoot, { mtimeMs, size, extraKey, matcher });
    return matcher;
  }

  invalidate(repoRoot?: string): void {
    if (repoRoot) this.entries.delete(repoRoot);
    else this.entries.clear();
  }
}
