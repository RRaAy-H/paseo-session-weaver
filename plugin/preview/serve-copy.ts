import { existsSync, realpathSync, statSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { json } from 'node:stream/consumers';

import type { PluginRpcContract, PluginSubscriptionContract } from '@getpaseo/plugin';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { createServer } from 'vite';

import { defaultDeps } from '../../src/domain/types.ts';
import { ChangeFeed } from '../../src/server/change-feed.ts';
import { openDb } from '../../src/server/db.ts';
import { createMergePreviews } from '../../src/server/merge-routes.ts';
import { disabledStatus } from '../../src/understand/status.ts';
import { registerBase } from '../server/base.ts';
import { registerBoardWrites } from '../server/board-writes.ts';
import { boardSessionMaps } from '../shared/board-writes.ts';

// The preview on real data: the plugin's own handlers (`registerBase`, and the Session maps write the settings use)
// over a COPY of a center's database, behind a local server the preview's Vite server proxies to.
//   node preview/serve-copy.ts <path to a database copy>
// The copy is opened read-write, so its pending migrations apply and what the user does in the preview takes effect,
// on the copy alone. Nothing else is written, and no Paseo host or model is reached.

const LIVE_DIRECTORY = join(homedir(), '.config', 'herdr-pm');
const LIVE_DATABASE = join(LIVE_DIRECTORY, 'herdr-pm.db');

// One entry serves every method, so it cannot name any method's own input and context: a call passes the input its
// contract parsed, and the context the handlers of `registerBase` use (a subscription's `push` and `signal`).
type Served = { contract: PluginRpcContract | PluginSubscriptionContract; serve(input: never, context: never): unknown };

/** The copy's real path. Refuses the live database however it is named, anything in its directory, and a database a center writes. */
function copyOf(given: string | undefined): string {
  if (given === undefined) throw new Error('Usage: npm run preview:db -- <path to a database copy>');
  if (!existsSync(given)) throw new Error(`There is no database at ${given}.`);
  const path = realpathSync(given);
  const directories = [LIVE_DIRECTORY, ...(existsSync(LIVE_DIRECTORY) ? [realpathSync(LIVE_DIRECTORY)] : [])];
  const isInLiveDirectory = [resolve(given), path].some((each) => directories.some((directory) => each.startsWith(directory + sep)));
  // A hard link is the live file under another name.
  const isLiveFile = existsSync(LIVE_DATABASE) && statSync(LIVE_DATABASE).ino === statSync(path).ino && statSync(LIVE_DATABASE).dev === statSync(path).dev;
  if (isInLiveDirectory || isLiveFile) {
    throw new Error(`Refusing ${given}: it is the live database ${LIVE_DATABASE} or lies in ${LIVE_DIRECTORY}. Open a copy: sqlite3 ${LIVE_DATABASE} ".backup '/tmp/copy.db'"`);
  }
  // A center keeps its writer lock beside the database it writes; a copy has none.
  if (existsSync(path + '.writer')) throw new Error(`Refusing ${given}: a center writes it (${path}.writer is there). Open a copy.`);
  return path;
}

const path = copyOf(process.argv[2]);
const db = openDb(path);
const deps = defaultDeps();
const feed = new ChangeFeed(db, { status: disabledStatus });
// The copy's own center is not running to say which hosts it collects from: every Paseo host the copy heard from counts.
const hosts = db.prepare("SELECT DISTINCT server_id FROM ingest_sources WHERE kind='paseo' AND server_id IS NOT NULL").all().map((row) => String(row.server_id));
const sources = { config: { collectors: {}, paseoHostSelection: () => ({ selected: hosts, total: hosts.length }) }, startedAt: new Date() };

const served = new Map<string, Served>();
const plugin: Pick<PluginServerContext, 'handle'> = {
  handle(contract: Served['contract'], serve: Served['serve']) {
    served.set(contract.name, { contract, serve });
  },
};
registerBase(plugin, { center: async () => ({ db, feed, sources }), writer: async () => ({ db, deps }), now: () => new Date(), whenReady: () => () => {} });
registerBoardWrites(plugin, async () => ({ db, deps, previews: createMergePreviews(db, deps, null), scheduler: null, sources }));
const isAnswered = (method: string): boolean => method.startsWith('base.') || method === boardSessionMaps.name;
// What Paseo's agent list would give: every agent of a Paseo host the copy has collected, the latest seen first.
const agents = db.prepare(`SELECT o.external_id AS agentId, s.server_id AS serverId, coalesce(o.cwd, 'workspace-none') AS workspaceId,
  coalesce(nullif(session.title, ''), o.external_id) AS title FROM session_sources o JOIN ingest_sources s USING(source_id)
  JOIN sessions session ON session.key = o.session_key WHERE s.kind = 'paseo' AND s.server_id IS NOT NULL ORDER BY o.last_seen DESC`);

const rpc = createHttpServer((request, response) => void (async () => {
  const url = new URL(request.url!, 'http://preview');
  const reply = (status: number, body: unknown): void => void response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (url.pathname === '/agents') return reply(200, agents.all());
  const method = url.searchParams.get('method') ?? '';
  const entry = isAnswered(method) ? served.get(method) : undefined;
  if (entry === undefined) return reply(404, { message: `${method} is not available in the preview` });
  try {
    if (url.pathname !== '/subscribe') return reply(200, await entry.serve(entry.contract.input.parse(await json(request)) as never, {} as never));
    const input = entry.contract.input.parse(JSON.parse(url.searchParams.get('input') ?? '{}'));
    const closed = new AbortController();
    request.on('close', () => closed.abort());
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const context = { signal: closed.signal, push: async (event: unknown) => void response.write(`data: ${JSON.stringify(event)}\n\n`) };
    await entry.serve(input as never, context as never);
  } catch (error) {
    // The handler's own words, as the host passes a failed call on to the screen.
    reply(500, { message: error instanceof Error ? error.message : String(error) });
  }
})());
await new Promise<void>((listening) => rpc.listen(0, '127.0.0.1', listening));
const target = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;

const vite = await createServer({
  configFile: join(import.meta.dirname, 'vite.config.ts'),
  define: { PREVIEW_DATABASE: 'true' },
  server: { proxy: { '/rpc': target, '/subscribe': target, '/agents': target } },
});
await vite.listen();
console.log(`Preview of the copy ${path}`);
vite.printUrls();

async function stop(): Promise<void> {
  await vite.close();
  rpc.closeAllConnections();
  rpc.close();
  feed.stop();
  db.close();
}
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
