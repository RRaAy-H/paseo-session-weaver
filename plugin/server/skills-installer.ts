import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { writeFileAtomic } from './collector/state-store.ts';
import { findPluginInstallDir } from './runtime-paths.ts';

// Discovers and installs Session Weaver's bundled Layer 1 Agent Skills (`session-weaver-context` and
// `session-weaver-project-dashboard`) into standard local skill directories (`~/.agents/skills`, `~/.claude/skills`,
// `~/.gemini/config/skills`). Uses atomic temp-file + rename writes and SHA-256 comparison for idempotency.

export const BUNDLED_SKILL_NAMES = [
  'session-weaver-context',
  'session-weaver-project-dashboard',
] as const;

export type BundledSkillName = (typeof BUNDLED_SKILL_NAMES)[number];

export type BundledSkillInfo = {
  name: BundledSkillName;
  description: string;
  sha256: string;
  content: string;
};

export type SkillTargetStatus = {
  id: string;
  label: string;
  dir: string;
  installed: boolean;
  upToDate: boolean;
};

export type BundledSkillsStatus = {
  available: boolean;
  skills: Array<{
    name: BundledSkillName;
    description: string;
    sha256: string;
  }>;
  targets: SkillTargetStatus[];
  allInstalled: boolean;
  allUpToDate: boolean;
};

const TARGET_SPECS: ReadonlyArray<{ id: string; label: string; rel: readonly string[] }> = [
  { id: 'agents', label: '~/.agents/skills', rel: ['.agents', 'skills'] },
  { id: 'claude', label: '~/.claude/skills', rel: ['.claude', 'skills'] },
  { id: 'gemini', label: '~/.gemini/config/skills', rel: ['.gemini', 'config', 'skills'] },
];

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function parseFrontmatterDescription(markdown: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!m) return '';
  const descLine = m[1]!.split(/\r?\n/).find((l) => /^description:\s*/i.test(l));
  return descLine ? descLine.replace(/^description:\s*/i, '').trim().replace(/^["']|["']$/g, '') : '';
}

/** Locates the directory containing bundled `SKILL.md` folders (`plugin/skills` or repo-root `skills`). */
export function resolveBundledSkillsDir(installDir?: string | null): string | null {
  const base = installDir ?? findPluginInstallDir();
  const metaDir = typeof import.meta?.dirname === 'string' ? import.meta.dirname : null;
  const candidates = [
    ...(base ? [join(base, 'skills'), resolve(base, '..', 'skills')] : []),
    ...(metaDir ? [resolve(metaDir, '..', 'skills'), resolve(metaDir, '..', '..', 'skills')] : []),
  ];
  for (const dir of candidates) {
    if (BUNDLED_SKILL_NAMES.every((name) => existsSync(join(dir, name, 'SKILL.md')))) {
      return dir;
    }
  }
  return null;
}

/** Loads all bundled skills from disk with parsed descriptions and SHA-256 content hashes. */
export function readBundledSkills(installDir?: string | null): BundledSkillInfo[] {
  const dir = resolveBundledSkillsDir(installDir);
  if (!dir) return [];
  const skills: BundledSkillInfo[] = [];
  for (const name of BUNDLED_SKILL_NAMES) {
    const file = join(dir, name, 'SKILL.md');
    const content = readFileSync(file, 'utf8');
    skills.push({
      name,
      description: parseFrontmatterDescription(content),
      sha256: sha256Text(content),
      content,
    });
  }
  return skills;
}

/** Inspects whether bundled skills are installed and up-to-date across standard agent skill directories. */
export function getBundledSkillsStatus(options?: {
  installDir?: string | null;
  homeDir?: string;
}): BundledSkillsStatus {
  const home = options?.homeDir ?? homedir();
  const bundled = readBundledSkills(options?.installDir);
  const available = bundled.length === BUNDLED_SKILL_NAMES.length;

  const targets: SkillTargetStatus[] = TARGET_SPECS.map((spec) => {
    const dir = join(home, ...spec.rel);
    if (!available) {
      return { id: spec.id, label: spec.label, dir, installed: false, upToDate: false };
    }
    let installed = true;
    let upToDate = true;
    for (const skill of bundled) {
      const dest = join(dir, skill.name, 'SKILL.md');
      if (!existsSync(dest)) {
        installed = false;
        upToDate = false;
        continue;
      }
      try {
        const current = readFileSync(dest, 'utf8');
        if (sha256Text(current) !== skill.sha256) upToDate = false;
      } catch {
        installed = false;
        upToDate = false;
      }
    }
    return { id: spec.id, label: spec.label, dir, installed, upToDate };
  });

  return {
    available,
    skills: bundled.map(({ name, description, sha256 }) => ({ name, description, sha256 })),
    targets,
    allInstalled: available && targets.every((t) => t.installed),
    allUpToDate: available && targets.every((t) => t.upToDate),
  };
}

/** Atomically installs or updates all bundled skills into `~/.agents/skills`, `~/.claude/skills`, and `~/.gemini/config/skills`. */
export function installBundledSkills(options?: {
  installDir?: string | null;
  homeDir?: string;
}): BundledSkillsStatus {
  const home = options?.homeDir ?? homedir();
  const bundled = readBundledSkills(options?.installDir);
  if (bundled.length === 0) {
    throw new Error('Bundled skills directory not found in plugin installation.');
  }
  for (const spec of TARGET_SPECS) {
    const baseDir = join(home, ...spec.rel);
    for (const skill of bundled) {
      const dest = join(baseDir, skill.name, 'SKILL.md');
      mkdirSync(dirname(dest), { recursive: true });
      writeFileAtomic(dest, skill.content);
    }
  }
  return getBundledSkillsStatus({ installDir: options?.installDir, homeDir: home });
}
