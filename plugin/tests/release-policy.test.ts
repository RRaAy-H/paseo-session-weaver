import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const PLUGIN_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(PLUGIN_DIR, '..');

const readRepoFile = (relativePath: string) => readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
const readPluginFile = (relativePath: string) => readFileSync(resolve(PLUGIN_DIR, relativePath), 'utf8');

function collectTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(full));
    } else if (/\.tsx?$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files.sort();
}

/** Strips single-line and block comments so static security scans inspect executable code only. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

type Lockfile = {
  version?: string;
  packages?: Record<string, { version?: string; dev?: boolean; devOptional?: boolean; link?: boolean; resolved?: string; integrity?: string }>;
};

describe('Paseo registry release policy and packaging guardrails', () => {
  it('keeps versions synchronized across root/plugin manifests, lockfiles, README install refs, and CHANGELOG', () => {
    const rootPkg = JSON.parse(readRepoFile('package.json')) as { version: string };
    const pluginPkg = JSON.parse(readPluginFile('package.json')) as { version: string };
    const rootLock = JSON.parse(readRepoFile('package-lock.json')) as Lockfile;
    const pluginLock = JSON.parse(readPluginFile('package-lock.json')) as Lockfile;

    const version = rootPkg.version;
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pluginPkg.version).toBe(version);
    expect(rootLock.version).toBe(version);
    expect(rootLock.packages?.['']?.version).toBe(version);
    expect(pluginLock.version).toBe(version);
    expect(pluginLock.packages?.['']?.version).toBe(version);

    expect(readRepoFile('README.md')).toContain(`--ref v${version}`);
    expect(readRepoFile('README-zh.md')).toContain(`--ref v${version}`);
    expect(readPluginFile('CHANGELOG.md').split('\n')[0]).toContain(`v${version}`);
  });

  it('pins every production dependency in both lockfiles to the npm registry with integrity hashes', () => {
    for (const path of ['package-lock.json', 'plugin/package-lock.json']) {
      const lock = JSON.parse(readRepoFile(path)) as Lockfile;
      const entries = Object.entries(lock.packages ?? {}).filter(([key, meta]) => key !== '' && !meta.dev && !meta.devOptional && !meta.link);
      expect(entries.length, `${path} should contain production lockfile entries`).toBeGreaterThan(0);
      for (const [key, meta] of entries) {
        expect(meta.resolved ?? '', `${path} -> ${key} must resolve from registry.npmjs.org`).toMatch(/^https:\/\/registry\.npmjs\.org\//);
        expect(meta.integrity ?? '', `${path} -> ${key} must include an integrity hash`).toMatch(/^sha(?:256|384|512)-/);
      }
    }
  });

  it('keeps paseo-plugin.json metadata, build commands (--ignore-scripts), zh-CN translations, icon, and gallery media valid', () => {
    const manifest = JSON.parse(readPluginFile('paseo-plugin.json')) as {
      id: string;
      name: string;
      icon: string;
      media: string[];
      requirements: { paseo: string };
      description: string;
      build: string[][];
      translations?: Record<string, { name?: string; description?: string }>;
    };
    expect(manifest.id).toBe('task-manager');
    expect(manifest.name).toBe('Session Weaver');
    expect(manifest.translations?.['zh-CN']?.name).toBe('Session Weaver');
    expect(manifest.translations?.['zh-CN']?.description).toContain('Session Map');
    expect(manifest.icon).toBe('assets/icon.png');
    expect(existsSync(resolve(PLUGIN_DIR, manifest.icon))).toBe(true);
    expect(manifest.media).toEqual([
      'assets/session-map.png',
      'assets/home-areas.png',
      'assets/project-page.png',
      'assets/weekly-review.png',
      'assets/multi-host.png',
    ]);
    for (const asset of manifest.media) {
      expect(existsSync(resolve(PLUGIN_DIR, asset))).toBe(true);
    }
    expect(manifest.requirements.paseo).toBe('>=0.17.0');
    expect(manifest.description).not.toMatch(/blockers|inbox/i);
    expect(manifest.description).toMatch(/project pages/i);
    expect(manifest.description).toMatch(/session maps/i);

    // Every npm install/ci step in manifest.build must use locked `ci --omit=dev --ignore-scripts`.
    const ciSteps = manifest.build.filter((cmd) => cmd[0] === 'npm' && (cmd.includes('ci') || cmd.includes('install')));
    expect(ciSteps.length).toBeGreaterThanOrEqual(2);
    for (const cmd of ciSteps) {
      expect(cmd).toContain('ci');
      expect(cmd).not.toContain('install');
      expect(cmd).toContain('--omit=dev');
      expect(cmd).toContain('--ignore-scripts');
    }
    expect(manifest.build.at(-1)).toEqual(['npm', 'run', 'build']);
  });

  it('keeps English and Chinese listing overviews aligned with steward.ts provider branches and Remote Center session push behavior', () => {
    const stewardSource = readPluginFile('server/steward.ts');
    const configuredProviders = [...new Set([...stewardSource.matchAll(/model\.provider\s*===\s*'([a-z0-9_-]+)'/g)].map((m) => m[1]!))];
    expect(configuredProviders).toEqual(expect.arrayContaining(['claude', 'codex', 'opencode', 'antigravity']));

    const overview = readPluginFile('OVERVIEW.md');
    const overviewZh = readPluginFile('OVERVIEW.zh-CN.md');

    // Every explicit Steward provider branch in steward.ts must be accurately disclosed in both overviews.
    for (const provider of configuredProviders) {
      const pattern = new RegExp(`\\b${provider}\\b`, 'i');
      expect(overview, `OVERVIEW.md must disclose Steward provider '${provider}'`).toMatch(pattern);
      expect(overviewZh, `OVERVIEW.zh-CN.md must disclose Steward provider '${provider}'`).toMatch(pattern);
    }

    for (const phrase of [
      'Home & Areas', 'Focus', 'Later', 'Modular Project Pages',
      'Build', 'Research', 'Decision', 'Pipeline', 'Operations', 'Recurring',
      'Session Map', 'Weekly Review', 'Ask Steward', 'Remote center',
      'explicit confirmation', 'on **Claude**', 'other Steward providers',
      'administrator authentication', 'Tailscale',
      '**General**', '**Sources**', '**Projects**', '**Models**', '**System**',
    ]) {
      expect(overview).toContain(phrase);
    }
    for (const retired of [
      'Inbox', 'snooze', 'Needs attention, In progress', 'assets/project-board.png',
      'all four tabs', 'read-only advisor', 'runs read-only Q&A',
      'paseo plugin add', 'npm install', 'npm i ', 'OneSent', 'OneHome',
    ]) {
      expect(overview).not.toContain(retired);
    }
    expect(overview).not.toMatch(/<(?:div|span|button|input|section|header|footer|ul|li|p|a)[\s>]/);

    // PR #4324 disclosure guardrail: Remote center / System bullet must mention pushing local sessions in Client Mode.
    const enRemoteBullet = overview.split('\n').find((line) => line.startsWith('- ') && line.includes('Remote center')) ?? '';
    expect(enRemoteBullet).toMatch(/push.*local sessions/i);
    const zhRemoteBullet = overviewZh.split('\n').find((line) => line.startsWith('- ') && line.includes('Remote center')) ?? '';
    expect(zhRemoteBullet).toContain('自动推送本机会话');

    // Data-access doc linked from both overviews must exist and disclose every Steward provider branch.
    expect(overview).toContain('docs/data-access.md');
    expect(overviewZh).toContain('docs/data-access.md');
    expect(existsSync(resolve(REPO_ROOT, 'docs/data-access.md'))).toBe(true);
    const dataAccessDoc = readRepoFile('docs/data-access.md');
    for (const provider of configuredProviders) {
      expect(dataAccessDoc, `docs/data-access.md must disclose Steward provider '${provider}'`).toMatch(new RegExp(`\\b${provider}\\b`, 'i'));
    }

    for (const phrase of [
      '# Session Weaver', 'Session Map', 'Weekly Review', 'Ask Steward', 'Remote center',
      '**General**', '**Sources**', '**Projects**', '**Models**', '**System**',
      'Tailscale', '确认', '**Claude**', '其他 Steward Provider',
    ]) {
      expect(overviewZh).toContain(phrase);
    }
    for (const stale of ['task-manager', 'Task Manager', 'paseo plugin add', 'npm install', 'npm i ', 'OneSent', 'OneHome']) {
      expect(overviewZh).not.toContain(stale);
    }
  });

  it('keeps server and core TypeScript sources free of eval, Function constructors, and shell-interpolated child execution', () => {
    const files = [
      ...collectTsFiles(resolve(PLUGIN_DIR, 'server')),
      ...collectTsFiles(resolve(REPO_ROOT, 'src')),
    ];
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const code = stripComments(readFileSync(file, 'utf8'));
      expect(code, `${file} must not call eval()`).not.toMatch(/\beval\s*\(/);
      expect(code, `${file} must not construct dynamic functions via new Function()`).not.toMatch(/\bnew\s+Function\s*\(/);
      expect(code, `${file} must not pass shell: true to child processes`).not.toMatch(/\bshell\s*:\s*true\b/);
      expect(code, `${file} must not import shell-interpolated exec/execSync from node:child_process`).not.toMatch(
        /import\s*\{[^}]*\bexec(?:Sync)?\b[^}]*\}\s*from\s*['"](?:node:)?child_process['"]/,
      );
    }
  });
});
