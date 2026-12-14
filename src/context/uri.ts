import { formatAddress, parseAddress, parseChapterAddress, chapterAddress } from './address.ts';

// Unified immutable provenance URI for Session Weaver's three raw context sources:
//   1. Session : ctx://session/<short>[#chapter/<pos> | #turn/<n>[.<item>]]
//   2. Git     : ctx://git/<repo>[@<sha>[:<rel_path>[#L<a>[-L<b>]]]]
//   3. File    : ctx://file/<repo>[/<rel_path>][@<sha256_hex>][#L<a>[-L<b>]]
//
// Legacy session addresses (`s:<short>`, `s:<short>#c<pos>`, `s:<short>#<n>`, `s:<short>#<n>.<item>`) are parsed as
// backwards-compatible aliases and normalize to `ctx://session/...`.

export class ContextUriError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextUriError';
  }
}

export type LineRange = {
  /** 1-based inclusive start line. */
  start: number;
  /** 1-based inclusive end line (`>= start`). */
  end: number;
};

export type SessionContextUri = {
  kind: 'session';
  session: string;
  chapter?: number;
  turn?: number;
  item?: number;
};

export type GitContextUri = {
  kind: 'git';
  repo: string;
  sha?: string;
  path?: string;
  lines?: LineRange;
};

export type FileContextUri = {
  kind: 'file';
  repo: string;
  /** Repo-relative POSIX path (omitted when addressing the repository root directory). */
  path?: string;
  /** Lowercase hex SHA-256 prefix/digest pinning a specific file revision (8..64 hex chars). */
  hash?: string;
  lines?: LineRange;
};

export type ContextUri = SessionContextUri | GitContextUri | FileContextUri;

const CTX_PREFIX = 'ctx://';
const SESSION_ID_RE = /^[^\s/#@:?]+$/;
const REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const GIT_SHA_RE = /^[0-9a-fA-F]{4,40}$/;
const FILE_HASH_RE = /^(?:sha256:)?([0-9a-fA-F]{8,64})$/;
const LINE_FRAGMENT_RE = /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/;
const FILE_TAIL_HASH_RE = /@(?:sha256:)?([0-9a-fA-F]{8,64})$/;

function parsePositiveInt(raw: string, label: string, uri: string): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new ContextUriError(`${label} out of range in URI: ${uri}`);
  }
  return n;
}

function parseLineFragment(fragment: string, uri: string): LineRange {
  const m = LINE_FRAGMENT_RE.exec(fragment);
  if (!m) throw new ContextUriError(`Invalid line range fragment "#${fragment}" in URI: ${uri}`);
  const start = parsePositiveInt(m[1]!, 'line start', uri);
  const end = m[2] ? parsePositiveInt(m[2], 'line end', uri) : start;
  if (end < start) {
    throw new ContextUriError(`Line range end (${end}) precedes start (${start}) in URI: ${uri}`);
  }
  return { start, end };
}

function formatLineFragment(lines: LineRange): string {
  if (!Number.isSafeInteger(lines.start) || lines.start <= 0 || !Number.isSafeInteger(lines.end) || lines.end < lines.start) {
    throw new ContextUriError(`Invalid line range: L${lines.start}-L${lines.end}`);
  }
  return lines.start === lines.end ? `#L${lines.start}` : `#L${lines.start}-L${lines.end}`;
}

/** Validates and normalizes a repo-relative POSIX path, rejecting traversal (`..`), NUL bytes, and absolute paths. */
export function normalizeRelativeContextPath(raw: string, uriForError?: string): string {
  const ctx = uriForError ? ` in URI: ${uriForError}` : '';
  if (raw.includes('\0') || /[\r\n]/.test(raw)) {
    throw new ContextUriError(`Invalid control character in path${ctx}`);
  }
  if (raw.includes('\\')) {
    throw new ContextUriError(`Backslashes are not allowed in ctx:// paths${ctx}`);
  }
  const trimmed = raw.replace(/\/+$/, '');
  if (trimmed === '' || trimmed.startsWith('/')) {
    throw new ContextUriError(`Path must be non-empty and repo-relative${ctx}`);
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new ContextUriError(`Invalid path segment "${seg}"${ctx}`);
    }
  }
  return segments.join('/');
}

function validateRepoId(repo: string, uriForError?: string): string {
  if (!REPO_ID_RE.test(repo) || repo.includes('..')) {
    throw new ContextUriError(`Invalid repo id "${repo}"${uriForError ? ` in URI: ${uriForError}` : ''}`);
  }
  return repo;
}

function validateSessionId(session: string, uriForError?: string): string {
  if (!SESSION_ID_RE.test(session)) {
    throw new ContextUriError(`Invalid session id "${session}"${uriForError ? ` in URI: ${uriForError}` : ''}`);
  }
  return session;
}

function parseSessionUri(rest: string, fragment: string | null, original: string): SessionContextUri {
  const session = validateSessionId(rest, original);
  if (fragment === null || fragment === '') {
    return { kind: 'session', session };
  }
  const chapterMatch = /^chapter\/([1-9]\d*)$/.exec(fragment);
  if (chapterMatch) {
    return { kind: 'session', session, chapter: parsePositiveInt(chapterMatch[1]!, 'chapter', original) };
  }
  const turnMatch = /^turn\/([1-9]\d*)(?:\.([1-9]\d*))?$/.exec(fragment);
  if (turnMatch) {
    const turn = parsePositiveInt(turnMatch[1]!, 'turn', original);
    if (turnMatch[2]) {
      return { kind: 'session', session, turn, item: parsePositiveInt(turnMatch[2], 'item', original) };
    }
    return { kind: 'session', session, turn };
  }
  throw new ContextUriError(`Unsupported session fragment "#${fragment}" in URI: ${original}`);
}

function parseGitUri(rest: string, fragment: string | null, original: string): GitContextUri {
  const atIdx = rest.indexOf('@');
  if (atIdx === -1) {
    if (fragment !== null) {
      throw new ContextUriError(`Line fragments require a commit and file path in URI: ${original}`);
    }
    return { kind: 'git', repo: validateRepoId(rest, original) };
  }
  const repo = validateRepoId(rest.slice(0, atIdx), original);
  const afterAt = rest.slice(atIdx + 1);
  const colonIdx = afterAt.indexOf(':');
  if (colonIdx === -1) {
    if (!GIT_SHA_RE.test(afterAt)) {
      throw new ContextUriError(`Invalid git commit sha "${afterAt}" in URI: ${original}`);
    }
    if (fragment !== null) {
      throw new ContextUriError(`Line fragments require a file path after commit sha in URI: ${original}`);
    }
    return { kind: 'git', repo, sha: afterAt.toLowerCase() };
  }
  const sha = afterAt.slice(0, colonIdx);
  if (!GIT_SHA_RE.test(sha)) {
    throw new ContextUriError(`Invalid git commit sha "${sha}" in URI: ${original}`);
  }
  const path = normalizeRelativeContextPath(afterAt.slice(colonIdx + 1), original);
  const lines = fragment !== null ? parseLineFragment(fragment, original) : undefined;
  return {
    kind: 'git',
    repo,
    sha: sha.toLowerCase(),
    path,
    ...(lines ? { lines } : {}),
  };
}

function parseFileUri(rest: string, fragment: string | null, original: string): FileContextUri {
  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) {
    if (fragment !== null) {
      throw new ContextUriError(`Line fragments require a file path in URI: ${original}`);
    }
    return { kind: 'file', repo: validateRepoId(rest, original) };
  }
  const repo = validateRepoId(rest.slice(0, slashIdx), original);
  const tail = rest.slice(slashIdx + 1);
  if (tail === '' || tail === '/') {
    if (fragment !== null) {
      throw new ContextUriError(`Line fragments require a file path in URI: ${original}`);
    }
    return { kind: 'file', repo };
  }

  // Only match `@<hex>` on the final path segment so directory names like `src/@types/foo.ts` or `icon@2x.png` stay intact.
  const lastSlash = tail.lastIndexOf('/');
  const dirPart = lastSlash === -1 ? '' : tail.slice(0, lastSlash + 1);
  const basePart = lastSlash === -1 ? tail : tail.slice(lastSlash + 1);
  let rawPath = tail;
  let hash: string | undefined;

  const hashMatch = FILE_TAIL_HASH_RE.exec(basePart);
  if (hashMatch && hashMatch.index > 0) {
    rawPath = dirPart + basePart.slice(0, hashMatch.index);
    hash = hashMatch[1]!.toLowerCase();
  }

  const path = normalizeRelativeContextPath(rawPath, original);
  const lines = fragment !== null ? parseLineFragment(fragment, original) : undefined;
  return {
    kind: 'file',
    repo,
    path,
    ...(hash ? { hash } : {}),
    ...(lines ? { lines } : {}),
  };
}

/**
 * Parses a canonical `ctx://` URI or a backwards-compatible legacy session address (`s:<short>[#c<pos>|#<n>[.<item>]]`).
 * Throws `ContextUriError` on malformed input or unsafe path traversal.
 */
export function parseContextUri(input: string): ContextUri {
  const trimmed = input.trim();
  if (trimmed === '') throw new ContextUriError('Context URI cannot be empty');

  // Legacy session addresses remain first-class aliases.
  if (trimmed.startsWith('s:')) {
    const chapter = parseChapterAddress(trimmed);
    if (chapter) {
      return { kind: 'session', session: validateSessionId(chapter.session, trimmed), chapter: chapter.chapter };
    }
    try {
      const legacy = parseAddress(trimmed);
      if (legacy.kind === 'session') return { kind: 'session', session: validateSessionId(legacy.session, trimmed) };
      if (legacy.kind === 'turn') return { kind: 'session', session: validateSessionId(legacy.session, trimmed), turn: legacy.turn };
      return { kind: 'session', session: validateSessionId(legacy.session, trimmed), turn: legacy.turn, item: legacy.item };
    } catch (err) {
      throw new ContextUriError((err as Error).message);
    }
  }

  if (!trimmed.startsWith(CTX_PREFIX)) {
    throw new ContextUriError(`Unsupported context URI scheme (expected ctx:// or s:): ${trimmed}`);
  }

  const body = trimmed.slice(CTX_PREFIX.length);
  const hashIdx = body.indexOf('#');
  const main = hashIdx === -1 ? body : body.slice(0, hashIdx);
  const fragment = hashIdx === -1 ? null : body.slice(hashIdx + 1);

  const slashIdx = main.indexOf('/');
  if (slashIdx <= 0 || slashIdx === main.length - 1) {
    throw new ContextUriError(`Context URI missing source kind or target: ${trimmed}`);
  }
  const sourceKind = main.slice(0, slashIdx);
  const rest = main.slice(slashIdx + 1);

  switch (sourceKind) {
    case 'session':
      return parseSessionUri(rest, fragment, trimmed);
    case 'git':
      return parseGitUri(rest, fragment, trimmed);
    case 'file':
      return parseFileUri(rest, fragment, trimmed);
    default:
      throw new ContextUriError(`Unknown ctx:// source kind "${sourceKind}" in URI: ${trimmed}`);
  }
}

/** Non-throwing variant of `parseContextUri`. */
export function tryParseContextUri(input: string): ContextUri | null {
  try {
    return parseContextUri(input);
  } catch {
    return null;
  }
}

/** Formats a parsed `ContextUri` into its canonical `ctx://` string form. */
export function formatContextUri(uri: ContextUri): string {
  switch (uri.kind) {
    case 'session': {
      const session = validateSessionId(uri.session);
      if (uri.chapter !== undefined) {
        if (!Number.isSafeInteger(uri.chapter) || uri.chapter <= 0) {
          throw new ContextUriError(`Invalid chapter number: ${uri.chapter}`);
        }
        return `${CTX_PREFIX}session/${session}#chapter/${uri.chapter}`;
      }
      if (uri.turn !== undefined) {
        if (!Number.isSafeInteger(uri.turn) || uri.turn <= 0) {
          throw new ContextUriError(`Invalid turn number: ${uri.turn}`);
        }
        if (uri.item !== undefined) {
          if (!Number.isSafeInteger(uri.item) || uri.item <= 0) {
            throw new ContextUriError(`Invalid item number: ${uri.item}`);
          }
          return `${CTX_PREFIX}session/${session}#turn/${uri.turn}.${uri.item}`;
        }
        return `${CTX_PREFIX}session/${session}#turn/${uri.turn}`;
      }
      return `${CTX_PREFIX}session/${session}`;
    }
    case 'git': {
      const repo = validateRepoId(uri.repo);
      if (!uri.sha) {
        if (uri.path || uri.lines) throw new ContextUriError('Git path/lines require a commit sha');
        return `${CTX_PREFIX}git/${repo}`;
      }
      if (!GIT_SHA_RE.test(uri.sha)) throw new ContextUriError(`Invalid git commit sha: ${uri.sha}`);
      const sha = uri.sha.toLowerCase();
      if (!uri.path) {
        if (uri.lines) throw new ContextUriError('Git line range requires a file path');
        return `${CTX_PREFIX}git/${repo}@${sha}`;
      }
      const rel = normalizeRelativeContextPath(uri.path);
      return `${CTX_PREFIX}git/${repo}@${sha}:${rel}${uri.lines ? formatLineFragment(uri.lines) : ''}`;
    }
    case 'file': {
      const repo = validateRepoId(uri.repo);
      if (!uri.path) {
        if (uri.hash || uri.lines) throw new ContextUriError('File hash/lines require a file path');
        return `${CTX_PREFIX}file/${repo}`;
      }
      const rel = normalizeRelativeContextPath(uri.path);
      let hashSuffix = '';
      if (uri.hash !== undefined) {
        const m = FILE_HASH_RE.exec(uri.hash);
        if (!m) throw new ContextUriError(`Invalid file content hash: ${uri.hash}`);
        hashSuffix = `@${m[1]!.toLowerCase()}`;
      }
      return `${CTX_PREFIX}file/${repo}/${rel}${hashSuffix}${uri.lines ? formatLineFragment(uri.lines) : ''}`;
    }
  }
}

/** Parses and re-formats any `ctx://` URI or legacy `s:` address into its canonical `ctx://` representation. */
export function normalizeContextUri(input: string): string {
  return formatContextUri(parseContextUri(input));
}

export function sessionUri(
  session: string,
  target?: { chapter: number } | { turn: number; item?: number },
): string {
  if (!target) return formatContextUri({ kind: 'session', session });
  if ('chapter' in target) return formatContextUri({ kind: 'session', session, chapter: target.chapter });
  return formatContextUri({ kind: 'session', session, turn: target.turn, ...(target.item !== undefined ? { item: target.item } : {}) });
}

export function gitUri(
  repo: string,
  target?: { sha: string; path?: string; lines?: LineRange },
): string {
  if (!target) return formatContextUri({ kind: 'git', repo });
  return formatContextUri({
    kind: 'git',
    repo,
    sha: target.sha,
    ...(target.path !== undefined ? { path: target.path } : {}),
    ...(target.lines !== undefined ? { lines: target.lines } : {}),
  });
}

export function fileUri(
  repo: string,
  path?: string,
  target?: { hash?: string; lines?: LineRange },
): string {
  if (!path) return formatContextUri({ kind: 'file', repo });
  return formatContextUri({
    kind: 'file',
    repo,
    path,
    ...(target?.hash !== undefined ? { hash: target.hash } : {}),
    ...(target?.lines !== undefined ? { lines: target.lines } : {}),
  });
}

/** Converts a session `ContextUri` back to legacy `s:<short>...` syntax for existing board/session-map helpers. */
export function contextUriToLegacySessionAddress(uri: ContextUri): string | null {
  if (uri.kind !== 'session') return null;
  if (uri.chapter !== undefined) return chapterAddress(uri.session, uri.chapter);
  if (uri.turn !== undefined && uri.item !== undefined) return formatAddress({ kind: 'item', session: uri.session, turn: uri.turn, item: uri.item });
  if (uri.turn !== undefined) return formatAddress({ kind: 'turn', session: uri.session, turn: uri.turn });
  return formatAddress({ kind: 'session', session: uri.session });
}
