import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig } from 'vite';

const preview = import.meta.dirname;

const PREVIEW_HOST_HOOKS = `
export function useHosts() {
  return [
    { serverId: 'preview-host', label: 'mac-mini', status: 'online' },
    { serverId: 'srv_gpu', label: 'gpu-box', status: 'online' },
    { serverId: 'srv_laptop', label: 'laptop', status: 'online' },
  ];
}
export function useSettings(definition) {
  return {
    status: 'ready',
    values: definition.schema.parse({}),
    revision: 1,
    saving: false,
    saveError: null,
    save: async () => true,
    reload: async () => {},
    reset: async () => {},
  };
}
`;

// Serves the plugin's base screens to a plain browser: React Native through react-native-web, the host's UI kit
// through a stand-in, and the plugin's own client code as it is.
export default defineConfig({
  root: preview,
  optimizeDeps: {
    force: true,
    esbuildOptions: {
      plugins: [
        {
          name: 'preview-paseo-hooks',
          setup(build) {
            build.onLoad({ filter: /@getpaseo\/plugin\/dist\/client\/index\.js$/ }, (args) => ({
              contents: readFileSync(args.path, 'utf8') + PREVIEW_HOST_HOOKS,
              loader: 'js',
            }));
          },
        },
      ],
    },
  },
  resolve: {
    alias: [
      { find: /^react-native$/, replacement: 'react-native-web' },
      { find: '@getpaseo/plugin/client/ui', replacement: resolve(preview, 'host-ui.tsx') },
    ],
    // The contracts mix files of the plugin and of the checkout root, each with its own node_modules.
    dedupe: ['react', 'react-dom', 'zod', '@tanstack/react-query', '@getpaseo/plugin'],
  },
  // `serve-copy.ts` turns PREVIEW_DATABASE on, which answers the screens from a database copy instead of the fixtures.
  define: { TASK_MANAGER_REVISION: 'null', PREVIEW_DATABASE: 'false' },
  server: { fs: { allow: [resolve(preview, '../..')] } },
});
