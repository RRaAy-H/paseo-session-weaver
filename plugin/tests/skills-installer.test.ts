import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUNDLED_SKILL_NAMES,
  getBundledSkillsStatus,
  installBundledSkills,
  readBundledSkills,
} from '../server/skills-installer.ts';

const tmpDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sw-skills-home-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('bundled Layer 1 Agent Skills discovery & installer', () => {
  it('ships valid session-weaver-context and session-weaver-project-dashboard skills', () => {
    const skills = readBundledSkills();
    expect(skills.map((s) => s.name)).toEqual([...BUNDLED_SKILL_NAMES]);

    const ctxSkill = skills.find((s) => s.name === 'session-weaver-context')!;
    expect(ctxSkill.description).toContain('ctx_*');
    expect(ctxSkill.content).toContain('ctx_overview');
    expect(ctxSkill.content).toContain('ctx_map');
    expect(ctxSkill.content).toContain('ctx_slice');
    expect(ctxSkill.content).toContain('metadata_only');
    expect(ctxSkill.content).toContain('.contextignore');
    expect(ctxSkill.content).toContain('ctx://');

    const dashSkill = skills.find((s) => s.name === 'session-weaver-project-dashboard')!;
    expect(dashSkill.description).toContain('Project Artifacts');
    expect(dashSkill.content).toContain('Step 1');
    expect(dashSkill.content).toContain('Step 2');
    expect(dashSkill.content).toContain('Step 3');
    expect(dashSkill.content).toContain('human_locked');
    expect(dashSkill.content).toContain('last_cursor');
    expect(dashSkill.content).toContain('/api/v2/context/events');
    expect(dashSkill.content).toContain('/api/v2/context/jump');
    expect(dashSkill.content).toContain('.contextignore');
  });

  it('installs atomically to ~/.agents/skills, ~/.claude/skills, and ~/.gemini/config/skills and detects drift', () => {
    const homeDir = makeTempHome();

    const initial = getBundledSkillsStatus({ homeDir });
    expect(initial.available).toBe(true);
    expect(initial.allInstalled).toBe(false);
    expect(initial.allUpToDate).toBe(false);
    expect(initial.targets.map((t) => t.label)).toEqual([
      '~/.agents/skills',
      '~/.claude/skills',
      '~/.gemini/config/skills',
    ]);

    // Install both skills to all 3 directories
    const installed = installBundledSkills({ homeDir });
    expect(installed.allInstalled).toBe(true);
    expect(installed.allUpToDate).toBe(true);
    for (const target of installed.targets) {
      for (const name of BUNDLED_SKILL_NAMES) {
        expect(existsSync(join(target.dir, name, 'SKILL.md'))).toBe(true);
      }
    }

    // Mutate one installed copy -> status flags outdated (`allInstalled: true, allUpToDate: false`)
    const claudeCopy = join(homeDir, '.claude', 'skills', 'session-weaver-context', 'SKILL.md');
    writeFileSync(claudeCopy, 'outdated copy\n', 'utf8');
    const drifted = getBundledSkillsStatus({ homeDir });
    expect(drifted.allInstalled).toBe(true);
    expect(drifted.allUpToDate).toBe(false);
    expect(drifted.targets.find((t) => t.id === 'claude')!.upToDate).toBe(false);

    // Reinstall restores exact match
    const updated = installBundledSkills({ homeDir });
    expect(updated.allUpToDate).toBe(true);
    expect(readFileSync(claudeCopy, 'utf8')).toContain('name: session-weaver-context');
  });
});
