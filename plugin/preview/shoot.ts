import { mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';
import { createServer } from 'vite';

// Screenshots one screen of the preview at the three layouts, in both themes:
//   node preview/shoot.ts <screen id> [--param name=value]... [--click "Button label"]... [--name suffix] [--out directory] [--url address]
// `--click` presses what carries that exact text, in order, before the picture is taken: how a state behind a button
// (a step of the weekly review, an open fold) is reached. `--url` shoots a preview already running there, such as one
// on a database copy (`npm run preview:db`); its pictures may hold real data, so they go under /tmp and nowhere else.

const { values: options, positionals: [screen] } = parseArgs({
  allowPositionals: true,
  options: {
    param: { type: 'string', multiple: true, default: [] }, click: { type: 'string', multiple: true, default: [] }, name: { type: 'string' }, out: { type: 'string' },
    url: { type: 'string' },
  },
});
if (!screen) throw new Error('Usage: node preview/shoot.ts <screen id> [--param name=value] [--click "label"] [--name suffix] [--out directory] [--url address]');

const WIDTHS = { desktop: 1280, panel: 420, phone: 390 };
// The fixtures are dated from the page's clock, so a fixed one makes two runs produce the same pictures.
const CLOCK = new Date('2026-12-01T09:30:00');
const SETTLE_MS = 200;
// Outside the repository: pictures are never something to commit.
const directory = options.out ?? (options.url ? '/tmp/task-manager-preview-copy' : join(tmpdir(), 'task-manager-preview'));
mkdirSync(directory, { recursive: true });
if (options.url && !/^\/(?:private\/)?tmp\//.test(realpathSync(directory) + '/')) throw new Error(`Pictures of a running preview may hold real data: give an --out under /tmp, not ${directory}`);

// A preview of the fixtures is started here and stopped after; a running one is only visited.
const server = options.url ? null : await createServer({ configFile: join(import.meta.dirname, 'vite.config.ts'), logLevel: 'warn' });
await server?.listen();
const address = options.url ?? server!.resolvedUrls!.local[0];
// The installed Chrome, so that nothing is downloaded.
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const theme of ['dark', 'light']) {
    for (const [layout, width] of Object.entries(WIDTHS)) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
      // Real data is dated from the real clock.
      if (!options.url) await page.clock.setFixedTime(CLOCK);
      const search = new URLSearchParams({ screen, theme, layout, bare: '1', ...Object.fromEntries(options.param.map((pair) => ['p.' + pair.split('=')[0], pair.slice(pair.indexOf('=') + 1)])) });
      await page.goto(`${address}?${search.toString()}`);
      // Settled: something is drawn, no read is loading, and neither the text nor the page's height moved for a moment.
      const settle = async (): Promise<void> => {
        for (let last = '', seen = ''; ; last = seen) {
          seen = await page.evaluate(() => `${document.body.innerText.includes('Loading…')} ${document.body.innerText.length} ${document.documentElement.scrollHeight}`);
          if (seen === last && !seen.startsWith('true') && !seen.startsWith('false 0 ')) return;
          await page.waitForTimeout(SETTLE_MS);
        }
      };
      await settle();
      for (const label of options.click) {
        await page.getByText(label, { exact: true }).first().click();
        await settle();
      }
      const file = join(directory, `${[screen, options.name, layout, theme].filter(Boolean).join('-')}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(file);
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server?.close();
}
