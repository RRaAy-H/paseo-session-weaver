import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const checkout = {
  name: 'checkout-dependencies',
  setup(build) {
    // The MCP SDK's classic v4 entry and the plugin schemas share the daemon's zod export.
    build.onResolve({ filter: /^zod\/v4$/ }, () => ({ path: 'zod', external: true }));
    // Resolve the Agent SDK dynamically from the installed checkout so Paseo's CJS re-bundle and staging move both work.
    build.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({ path: '@anthropic-ai/claude-agent-sdk', namespace: 'agent-sdk' }));
    build.onLoad({ filter: /.*/, namespace: 'agent-sdk' }, () => ({
      contents: `import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
function resolveAgentSdkPackage() {
  const starts = [];
  if (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')) starts.push(dirname(fileURLToPath(import.meta.url)));
  if (typeof __dirname === 'string' && __dirname !== '') starts.push(__dirname);
  starts.push(process.cwd());
  for (const start of starts) {
    let dir = resolve(start);
    for (let i = 0; i < 6; i++) {
      if (existsSync(join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'))) return join(dir, 'package.json');
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return resolve(process.cwd(), '..', 'package.json');
}
const sdk = createRequire(resolveAgentSdkPackage())('@anthropic-ai/claude-agent-sdk');
export const { query, tool, createSdkMcpServer } = sdk;`,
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
