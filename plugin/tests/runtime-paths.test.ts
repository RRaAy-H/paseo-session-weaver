import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findPluginInstallDir, resolveAgentSdkPackage, setPluginInstallDir } from '../server/runtime-paths.ts';

describe('runtime-paths under Paseo eval()', () => {
  const dirs: string[] = [];
  const originalCwd = process.cwd();

  afterEach(() => {
    setPluginInstallDir(null);
    process.chdir(originalCwd);
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeCheckout(base: string) {
    const pluginDir = join(base, 'plugin');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, 'paseo-plugin.json'), JSON.stringify({ id: 'task-manager', name: 'Session Weaver' }));
    writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'agent-pm' }));
    const sdkDir = join(base, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
    mkdirSync(sdkDir, { recursive: true });
    writeFileSync(join(sdkDir, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-agent-sdk' }));
    return { checkoutRoot: base, pluginDir };
  }

  it('locates plugin dir and claude-agent-sdk via PASEO_HOME/config.json when cwd is unrelated', () => {
    const temp = mkdtempSync(join(tmpdir(), 'sw-paths-cfg-'));
    dirs.push(temp);
    const unrelatedCwd = join(temp, 'unrelated');
    mkdirSync(unrelatedCwd, { recursive: true });
    const daemonHome = join(temp, 'paseo-home');
    mkdirSync(daemonHome, { recursive: true });
    const { checkoutRoot, pluginDir } = makeCheckout(join(temp, 'worktree'));

    writeFileSync(
      join(daemonHome, 'config.json'),
      JSON.stringify({
        plugins: {
          'paseo-task-manager': { source: 'directory', path: pluginDir, enabled: true },
        },
      }),
    );

    expect(findPluginInstallDir(daemonHome, { startDirs: [unrelatedCwd] })).toBe(pluginDir);
    expect(resolveAgentSdkPackage(daemonHome, { startDirs: [unrelatedCwd] })).toBe(join(checkoutRoot, 'package.json'));
  });

  it('locates managed Git/Registry installation under PASEO_HOME/plugins when not in config.json', () => {
    const temp = mkdtempSync(join(tmpdir(), 'sw-paths-managed-'));
    dirs.push(temp);
    const unrelatedCwd = join(temp, 'unrelated');
    mkdirSync(unrelatedCwd, { recursive: true });
    const daemonHome = join(temp, 'paseo-home');
    const checkout = join(daemonHome, 'plugins', 'session-weaver', 'uuid-1234', 'checkout');
    const { checkoutRoot, pluginDir } = makeCheckout(checkout);
    // Staging copies must be ignored in favor of installed copies.
    makeCheckout(join(daemonHome, 'plugins', '.staging', 'old-uuid', 'checkout'));

    expect(findPluginInstallDir(daemonHome, { startDirs: [unrelatedCwd] })).toBe(pluginDir);
    expect(resolveAgentSdkPackage(daemonHome, { startDirs: [unrelatedCwd] })).toBe(join(checkoutRoot, 'package.json'));
  });
});
