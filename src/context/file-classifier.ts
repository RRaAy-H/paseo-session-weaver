import { basename, extname } from 'node:path';

// Deterministic smart abstraction boundary for project files:
//   - Unstructured / small semi-structured text (source code, docs, small configs) -> `index_mode: 'abstracted'`
//   - Structured databases / columnar / tensors / lockfiles / binaries, OR semi-structured data files (`.json`,
//     `.jsonl`, `.csv`, `.tsv`, `.xml`, `.yaml`) > 64 KB, OR huge text files > 256 KB -> `index_mode: 'metadata_only'`
//
// `metadata_only` files are NEVER fed to an LLM and NEVER body-indexed into FTS5; they are indexed purely by
// path/hash/size/mtime and broadcast via `context.file.changed` so project-layer deterministic scripts read them directly.

export type ContextFileKind = 'text' | 'structured' | 'binary';
export type ContextFileIndexMode = 'abstracted' | 'metadata_only';

export type FileClassification = {
  kind: ContextFileKind;
  index_mode: ContextFileIndexMode;
  mime_hint: string;
  reason: string;
};

/** Default size threshold (64 KB) above which `.json`/`.jsonl`/`.csv`/`.tsv`/`.xml`/`.yaml` become `metadata_only`. */
export const STRUCTURED_LARGE_THRESHOLD_BYTES = 64 * 1024;
/** Maximum size (256 KB) for regular text/code files to enter full-text/L1 abstraction (larger text stays `metadata_only`). */
export const TEXT_ABSTRACT_MAX_BYTES = 256 * 1024;
/** Byte prefix inspected for binary NUL/control-byte sniffing. */
export const BINARY_PROBE_BYTES = 8 * 1024;

/** Always `kind: 'structured'`, `index_mode: 'metadata_only'` regardless of size. */
const ALWAYS_METADATA_STRUCTURED_EXTS = new Set([
  '.db', '.sqlite', '.sqlite3', '.sqlite-wal', '.sqlite-shm', '.wal', '.shm',
  '.duckdb', '.parquet', '.arrow', '.feather', '.avro', '.orc',
  '.h5', '.hdf5', '.npy', '.npz', '.pkl', '.pickle',
  '.pt', '.pth', '.ckpt', '.safetensors', '.onnx', '.gguf', '.pb',
  '.xlsx', '.xls', '.ods',
]);

/** Semi-structured text formats that switch to `metadata_only` once `sizeBytes > STRUCTURED_LARGE_THRESHOLD_BYTES`. */
const SIZE_GATED_STRUCTURED_EXTS = new Set([
  '.json', '.jsonl', '.ndjson', '.csv', '.tsv', '.xml', '.yaml', '.yml',
]);

/** Lockfiles are large machine-generated structured artifacts that should never be summarized by an LLM. */
const LOCKFILE_BASENAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock',
  'poetry.lock',
  'uv.lock',
  'composer.lock',
  'gemfile.lock',
  'pipfile.lock',
  'flake.lock',
  'bun.lock',
  'bun.lockb',
]);

/** Always `kind: 'binary'`, `index_mode: 'metadata_only'` regardless of size. */
const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff', '.tif', '.avif', '.heic',
  '.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac',
  '.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.zst',
  '.wasm', '.so', '.dylib', '.dll', '.exe', '.o', '.a', '.class', '.jar', '.pyc', '.pyo',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.pdf', '.docx', '.pptx', '.doc', '.ppt', '.bin', '.dat', '.iso', '.dmg',
]);

const MIME_BY_EXT: Record<string, string> = {
  '.db': 'application/vnd.sqlite3',
  '.sqlite': 'application/vnd.sqlite3',
  '.sqlite3': 'application/vnd.sqlite3',
  '.duckdb': 'application/octet-stream',
  '.parquet': 'application/vnd.apache.parquet',
  '.arrow': 'application/vnd.apache.arrow.file',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.ndjson': 'application/x-ndjson',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.toml': 'application/toml',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.mdx': 'text/mdx',
  '.txt': 'text/plain',
  '.ts': 'text/typescript',
  '.tsx': 'text/tsx',
  '.mts': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/jsx',
  '.mjs': 'text/javascript',
  '.py': 'text/x-python',
  '.go': 'text/x-go',
  '.rs': 'text/x-rust',
  '.sql': 'application/sql',
  '.html': 'text/html',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
};

/** Heuristic check on the initial byte slice: detects NUL bytes or excessive non-text control bytes. */
export function looksBinarySample(sample: Uint8Array | undefined): boolean {
  if (!sample || sample.length === 0) return false;
  const len = Math.min(sample.length, BINARY_PROBE_BYTES);
  let control = 0;
  for (let i = 0; i < len; i += 1) {
    const b = sample[i]!;
    if (b === 0) return true;
    // Allow TAB (9), LF (10), FF (12), CR (13), ESC (27); flag other C0 controls.
    if (b < 32 && b !== 9 && b !== 10 && b !== 12 && b !== 13 && b !== 27) {
      control += 1;
    }
  }
  return control / len > 0.3;
}

export function mimeHintForPath(relPath: string, kind: ContextFileKind): string {
  const ext = extname(relPath).toLowerCase();
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext]!;
  if (kind === 'binary') return 'application/octet-stream';
  if (kind === 'structured') return 'application/octet-stream';
  return 'text/plain';
}

/**
 * Classifies a project file into `(kind, index_mode, mime_hint)` using extension, filename, size, and an optional
 * leading byte sample. Guarantees large structured files and binaries are ALWAYS `metadata_only`.
 */
export function classifyFile(
  relPath: string,
  sizeBytes: number,
  sample?: Uint8Array,
  options?: {
    structuredThresholdBytes?: number;
    textMaxBytes?: number;
  },
): FileClassification {
  const structuredThreshold = options?.structuredThresholdBytes ?? STRUCTURED_LARGE_THRESHOLD_BYTES;
  const textMax = options?.textMaxBytes ?? TEXT_ABSTRACT_MAX_BYTES;
  const base = basename(relPath).toLowerCase();
  const ext = extname(base);

  if (ALWAYS_METADATA_STRUCTURED_EXTS.has(ext) || base.endsWith('.sqlite-wal') || base.endsWith('.sqlite-shm')) {
    return {
      kind: 'structured',
      index_mode: 'metadata_only',
      mime_hint: mimeHintForPath(relPath, 'structured'),
      reason: 'structured_database_or_columnar',
    };
  }

  if (LOCKFILE_BASENAMES.has(base)) {
    return {
      kind: 'structured',
      index_mode: 'metadata_only',
      mime_hint: mimeHintForPath(relPath, 'structured'),
      reason: 'lockfile',
    };
  }

  if (BINARY_EXTS.has(ext)) {
    return {
      kind: 'binary',
      index_mode: 'metadata_only',
      mime_hint: mimeHintForPath(relPath, 'binary'),
      reason: 'binary_extension',
    };
  }

  if (looksBinarySample(sample)) {
    return {
      kind: 'binary',
      index_mode: 'metadata_only',
      mime_hint: mimeHintForPath(relPath, 'binary'),
      reason: 'binary_bytes',
    };
  }

  if (SIZE_GATED_STRUCTURED_EXTS.has(ext)) {
    const overLimit = sizeBytes > structuredThreshold;
    return {
      kind: 'structured',
      index_mode: overLimit ? 'metadata_only' : 'abstracted',
      mime_hint: mimeHintForPath(relPath, 'structured'),
      reason: overLimit ? 'structured_over_threshold' : 'small_structured_text',
    };
  }

  const textOverLimit = sizeBytes > textMax;
  return {
    kind: 'text',
    index_mode: textOverLimit ? 'metadata_only' : 'abstracted',
    mime_hint: mimeHintForPath(relPath, 'text'),
    reason: textOverLimit ? 'text_over_max_bytes' : 'abstracted_text',
  };
}
