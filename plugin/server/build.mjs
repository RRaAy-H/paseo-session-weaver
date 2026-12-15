import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const checkout = {
  name: 'checkout-dependencies',
  setup(build) {
    // The MCP SDK's classic v4 entry and the plugin schemas share the daemon's zod export.
    build.onResolve({ filter: /^zod\/v4$/ }, () => ({ path: 'zod', external: true }));
    // Resolve the Agent SDK lazily at call time from the live plugin installation directory so Paseo's
    // in-memory `eval()` CJS runtime and staging-directory moves both work without baking build-time paths.
    build.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: '@anthropic-ai/claude-agent-sdk', namespace: 'agent-sdk' }));
    build.onLoad({ filter: /.*/, namespace: 'agent-sdk' }, () => ({
      resolveDir: resolve('server'),
      contents: `import { createRequire } from 'node:module';
import { resolveAgentSdkPackage } from './runtime-paths.ts';
let cachedSdk;
function loadSdk() {
  if (!cachedSdk) cachedSdk = createRequire(resolveAgentSdkPackage())('@anthropic-ai/claude-agent-sdk');
  return cachedSdk;
}
export const query = (...args) => loadSdk().query(...args);
export const tool = (...args) => loadSdk().tool(...args);
export const createSdkMcpServer = (...args) => loadSdk().createSdkMcpServer(...args);`,
    }));
  },
};
const external = ['@getpaseo/plugin', '@getpaseo/plugin/*', 'zod'];
// A future SDK may remove an internal package export while retaining its public host API. Ship the public collector
// even then: only these two optional imports may resolve to a module that fails lazily inside optionalFileCounter.
const optionalCheckout = {
  name: 'optional-checkout',
  setup(build) {
    build.onResolve({ filter: /^@getpaseo\/client\/internal\/(hosts|daemon-client)$/ }, args => {
      try { createRequire(args.importer).resolve(args.path); }
      catch { return { path: args.path, namespace: 'unavailable-checkout' }; }
    });
    build.onLoad({ filter: /.*/, namespace: 'unavailable-checkout' }, () => ({
      contents: "throw new Error('Optional Paseo checkout module unavailable');",
    }));
  },
};
await build({ entryPoints: ['server/plugin.ts'], bundle: true, format: 'esm', platform: 'node', target: 'node26', external, plugins: [checkout, optionalCheckout],
  outfile: 'server/bundle.mjs' });
// Source archives can be built without a Git checkout.
const revision = spawnSync('git', ['describe', '--always', '--dirty', '--abbrev=10', '--exclude', '*'], { encoding: 'utf8' });
await build({ loader: { '.jpg': 'dataurl', '.png': 'dataurl', '.md': 'text' }, define: { TASK_MANAGER_REVISION: JSON.stringify(revision.status === 0 ? revision.stdout.trim() : null) },
  entryPoints: ['client/plugin.tsx'], bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic',
  external: [...external, 'react', 'react/jsx-runtime', 'react-native', '@tanstack/react-query'], outfile: 'client/bundle.mjs' });

// Mirror bundled Layer 1 Agent Skills from repo root into `plugin/skills` so installed plugins always ship them locally.
const repoSkillsDir = resolve('..', 'skills');
if (existsSync(repoSkillsDir)) {
  const destSkillsDir = resolve('skills');
  mkdirSync(destSkillsDir, { recursive: true });
  cpSync(repoSkillsDir, destSkillsDir, { recursive: true, force: true });
}
