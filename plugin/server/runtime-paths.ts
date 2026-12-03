import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const PLUGIN_BUILD_DIRECTORY: string | undefined;

const MANIFEST_ID = 'task-manager';

let explicitPluginDir: string | null = null;

export function setPluginInstallDir(dir: string | null): void {
  explicitPluginDir = dir ? resolve(dir) : null;
}

function isSessionWeaverPluginDir(dir: string): boolean {
  const manifestPath = join(dir, 'paseo-plugin.json');
  if (!existsSync(manifestPath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { id?: unknown };
    return parsed?.id === MANIFEST_ID;
  } catch {
    return false;
  }
}

function walkUp(start: string, predicate: (dir: string) => boolean, maxLevels = 6): string | null {
  let dir = resolve(start);
  for (let i = 0; i < maxLevels; i++) {
    if (predicate(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function readConfiguredPluginDirs(daemonHome: string): string[] {
  const configPath = join(daemonHome, 'config.json');
  if (!existsSync(configPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as {
      plugins?: Record<string, { path?: unknown; enabled?: unknown }>;
    };
    const entries = Object.values(raw?.plugins ?? {}).filter(
      (entry): entry is { path: string; enabled?: unknown } => typeof entry?.path === 'string' && entry.path.trim() !== '',
    );
    // Prefer enabled installations over disabled ones.
    const sorted = [...entries].sort((a, b) => Number(b.enabled !== false) - Number(a.enabled !== false));
    return sorted.map((entry) => resolve(entry.path)).filter(isSessionWeaverPluginDir);
  } catch {
    return [];
  }
}

function scanManagedPluginDirs(daemonHome: string): string[] {
  const root = join(daemonHome, 'plugins');
  if (!existsSync(root)) return [];
  const found: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth > 0 && isSessionWeaverPluginDir(current.dir)) {
      found.push(current.dir);
      continue;
    }
    if (current.depth >= 4) continue;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'node_modules' || entry.name === '.staging' || entry.name.startsWith('.')) continue;
      queue.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 });
    }
  }
  return found;
}

function localStartDirs(): string[] {
  const starts: string[] = [];
  if (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')) {
    starts.push(dirname(fileURLToPath(import.meta.url)));
  }
  if (typeof __dirname === 'string' && __dirname !== '') starts.push(__dirname);
  starts.push(process.cwd());
  return starts;
}

/**
 * Locates Session Weaver's installed plugin directory even when Paseo evaluates the compiled CJS
 * server bundle in memory (`globalThis.eval`), where `import.meta.url` and `__dirname` are undefined
 * and `process.cwd()` is `/` under a background daemon.
 */
export function findPluginInstallDir(
  daemonHome = process.env.PASEO_HOME ?? join(homedir(), '.paseo'),
  opts?: { startDirs?: string[] },
): string {
  if (explicitPluginDir && isSessionWeaverPluginDir(explicitPluginDir)) return explicitPluginDir;
  if (typeof PLUGIN_BUILD_DIRECTORY === 'string' && PLUGIN_BUILD_DIRECTORY !== '') return PLUGIN_BUILD_DIRECTORY;
  for (const start of opts?.startDirs ?? localStartDirs()) {
    const match = walkUp(start, isSessionWeaverPluginDir);
    if (match) return match;
  }
  const configured = readConfiguredPluginDirs(daemonHome);
  if (configured.length > 0) return configured[0]!;
  const managed = scanManagedPluginDirs(daemonHome);
  if (managed.length > 0) return managed[0]!;
  return resolve(process.cwd());
}

function hasAgentSdk(dir: string): boolean {
  return existsSync(join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'));
}

/**
 * Resolves the `package.json` anchor used by `createRequire(...)('@anthropic-ai/claude-agent-sdk')`.
 * Works across Vitest, local checkouts, Git/Registry installs, and Paseo's in-memory `eval()` runtime.
 */
export function resolveAgentSdkPackage(
  daemonHome = process.env.PASEO_HOME ?? join(homedir(), '.paseo'),
  opts?: { startDirs?: string[] },
): string {
  const candidates: string[] = [];
  if (explicitPluginDir) candidates.push(explicitPluginDir);
  if (typeof PLUGIN_BUILD_DIRECTORY === 'string' && PLUGIN_BUILD_DIRECTORY !== '') candidates.push(PLUGIN_BUILD_DIRECTORY);
  candidates.push(...(opts?.startDirs ?? localStartDirs()));
  candidates.push(...readConfiguredPluginDirs(daemonHome));
  candidates.push(...scanManagedPluginDirs(daemonHome));

  const seen = new Set<string>();
  for (const start of candidates) {
    const normalized = resolve(start);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const root = walkUp(normalized, hasAgentSdk);
    if (root) return join(root, 'package.json');
  }
  throw new Error(
    `Could not locate @anthropic-ai/claude-agent-sdk from plugin installation (checked: ${[...seen].join(', ')}). Reinstall or rebuild Session Weaver.`,
  );
}
