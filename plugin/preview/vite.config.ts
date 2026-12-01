import { resolve } from 'node:path';

import { defineConfig } from 'vite';

const preview = import.meta.dirname;

// Serves the plugin's base screens to a plain browser: React Native through react-native-web, the host's UI kit
// through a stand-in, and the plugin's own client code as it is.
export default defineConfig({
  root: preview,
  resolve: {
    alias: [
      { find: /^react-native$/, replacement: 'react-native-web' },
      { find: '@getpaseo/plugin/client/ui', replacement: resolve(preview, 'host-ui.tsx') },
    ],
    // The contracts mix files of the plugin and of the checkout root, each with its own node_modules.
    dedupe: ['react', 'react-dom', 'zod', '@tanstack/react-query'],
  },
  // `serve-copy.ts` turns PREVIEW_DATABASE on, which answers the screens from a database copy instead of the fixtures.
  define: { TASK_MANAGER_REVISION: 'null', PREVIEW_DATABASE: 'false' },
  server: { fs: { allow: [resolve(preview, '../..')] } },
});
