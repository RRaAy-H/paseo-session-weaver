import { chmodSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { PluginRpcContract, PluginSubscriptionContract } from '@getpaseo/plugin';
import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';
import { z } from 'zod';

import { writeFileAtomic } from './collector/state-store.ts';

export type RemoteCenterSettings = {
  url: string;
  token: string;
};

export type RemotePingResult =
  | { ok: true; serverId: string; version: string }
  | { ok: false; error: string };

const RemoteFileSchema = z.object({
  url: z.string().min(1),
  token: z.string().min(1),
});

const InvokeRequestSchema = z.object({
  method: z.string().min(1).max(120),
  input: z.unknown(),
});

const MAX_INVOKE_BYTES = 256 * 1024;
const PING_TIMEOUT_MS = 5_000;
const INVOKE_TIMEOUT_MS = 20_000;
const SSE_HEARTBEAT_MS = 20_000;

/** Base and board read RPCs that return `{ value } | { reason }` instead of throwing when the center is unreachable. */
const REASON_RESULT_RPCS = new Set([
  'base.home', 'base.workspace', 'base.project', 'base.sessions', 'base.module', 'base.session-map',
  'base.project-changes', 'base.search', 'base.map-queue', 'base.briefing', 'base.areas', 'base.record',
  'board.overview', 'board.projects', 'board.project', 'board.directory', 'board.questions', 'board.evidence',
  'board.item', 'board.search', 'board.session', 'board.turn', 'board.workspace', 'board.citation-labels',
]);

export function remoteConfigPath(configPath: string): string {
  return join(dirname(configPath), 'remote-center.json');
}

/** Validates and normalizes an http(s) remote center URL (strips trailing slashes). */
export function normalizeRemoteUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Enter a remote center URL (for example http://mac-mini:7718).');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Remote center URL must be a valid http:// or https:// address.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Remote center URL must start with http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Pass the bearer token in the token field instead of inside the URL.');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

export function readRemoteCenter(configPath: string): RemoteCenterSettings | null {
  const path = remoteConfigPath(configPath);
  if (!existsSync(path)) return null;
  try {
    const parsed = RemoteFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    return { url: normalizeRemoteUrl(parsed.url), token: parsed.token.trim() };
  } catch {
    return null;
  }
}

export function writeRemoteCenter(configPath: string, value: RemoteCenterSettings): RemoteCenterSettings {
  const normalized: RemoteCenterSettings = {
    url: normalizeRemoteUrl(value.url),
    token: value.token.trim(),
  };
  if (!normalized.token) throw new Error('Enter the user token from the primary center.');
  const path = remoteConfigPath(configPath);
  writeFileAtomic(path, JSON.stringify(normalized, null, 2) + '\n');
  try { chmodSync(path, 0o600); } catch { /* ignore on platforms without POSIX mode bits */ }
  return normalized;
}

export function clearRemoteCenter(configPath: string): void {
  const path = remoteConfigPath(configPath);
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch { /* already gone */ }
}

export function tokenLast4(token: string | null | undefined): string | null {
  if (!token) return null;
  const trimmed = token.trim();
  return trimmed.length >= 4 ? trimmed.slice(-4) : null;
}

export async function pingRemoteCenter(
  remote: RemoteCenterSettings,
  fetcher: typeof fetch = fetch,
): Promise<RemotePingResult> {
  try {
    const response = await fetcher(`${remote.url}/plugin-rpc/ping`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${remote.token}` },
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, error: 'Authentication failed (HTTP ' + response.status + '). Check the user token from the primary center.' };
    }
    if (!response.ok) {
      return { ok: false, error: `Remote center returned HTTP ${response.status}.` };
    }
    const body = await response.json() as { ok?: boolean; serverId?: string; version?: string };
    if (!body?.ok || typeof body.serverId !== 'string') {
      return { ok: false, error: 'The URL responded, but it is not a compatible Session Weaver center (v0.2.0+).' };
    }
    return { ok: true, serverId: body.serverId, version: String(body.version ?? '') };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Could not reach ${remote.url}: ${msg}` };
  }
}

export async function invokeRemoteRpc(
  remote: RemoteCenterSettings,
  method: string,
  input: unknown,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  const response = await fetcher(`${remote.url}/plugin-rpc/invoke`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${remote.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ method, input }),
    signal: AbortSignal.timeout(INVOKE_TIMEOUT_MS),
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error('Remote center rejected the bearer token (HTTP ' + response.status + ').');
  }
  const payload = await response.json().catch(() => null) as { ok?: boolean; result?: unknown; error?: string } | null;
  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error || `Remote center RPC ${method} failed (HTTP ${response.status}).`);
  }
  return payload.result;
}

/** Subscribes to a remote center's authenticated SSE stream and forwards events into a Paseo plugin subscription. */
export async function subscribeRemoteEvents(
  remote: RemoteCenterSettings,
  method: string,
  context: Pick<PluginSubscriptionContext, 'push' | 'signal'>,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  let attempt = 0;
  let hadConnection = false;
  while (!context.signal.aborted) {
    try {
      const response = await fetcher(`${remote.url}/plugin-rpc/events?method=${encodeURIComponent(method)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${remote.token}`,
          Accept: 'text/event-stream',
        },
        signal: context.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }
      if (hadConnection && method === 'base.changes') {
        await context.push('ready');
      }
      hadConnection = true;
      attempt = 0;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (!context.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const dataLines = frame
              .split('\n')
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            const raw = dataLines.join('\n');
            try {
              await context.push(JSON.parse(raw));
            } catch { /* ignore malformed frame */ }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      if (context.signal.aborted) return;
    }
    const delayMs = Math.min(10_000, 1000 * Math.pow(2, attempt++));
    await waitAbortable(delayMs, context.signal);
  }
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return; }
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

type LocalRpcHandler = (input: unknown, context: unknown) => unknown;
type LocalSubHandler = (input: unknown, context: PluginSubscriptionContext) => void | Promise<void>;

export type PluginRpcBridge = {
  /** Proxy `server.handle` passed to registerBase / registerBoard / registerBoardWrites so calls work locally or remotely. */
  server: Pick<PluginServerContext, 'handle'>;
  /** Mounts `/plugin-rpc/ping`, `/plugin-rpc/invoke`, and `/plugin-rpc/events` onto the local center HTTP app. */
  mountHttp(app: Hono, requireUser: MiddlewareHandler, info: { serverId: string; version: string }): void;
  /** Rebinds active `base.changes` / `board.changes` subscriptions when switching between local and remote center mode. */
  notifyModeChanged(): void;
};

/**
 * Intercepts plugin RPC and subscription registrations so:
 *  - In Local Center mode, they run locally AND are exposed over Bearer-authenticated `/plugin-rpc/*` HTTP/SSE routes.
 *  - In Remote Center mode, they transparently forward to the configured primary center without starting a local DB.
 */
export function createPluginRpcBridge(
  hostServer: Pick<PluginServerContext, 'handle'>,
  getRemote: () => RemoteCenterSettings | null,
  fetcher: typeof fetch = fetch,
): PluginRpcBridge {
  const rpcHandlers = new Map<string, LocalRpcHandler>();
  const subHandlers = new Map<string, LocalSubHandler>();
  const modeListeners = new Set<() => void>();

  const isSubscription = (contract: PluginRpcContract | PluginSubscriptionContract): contract is PluginSubscriptionContract =>
    'event' in contract;

  const proxyServer: Pick<PluginServerContext, 'handle'> = {
    handle(contract: PluginRpcContract | PluginSubscriptionContract, handler: LocalRpcHandler | LocalSubHandler) {
      if (isSubscription(contract)) {
        const subHandler = handler as LocalSubHandler;
        subHandlers.set(contract.name, subHandler);
        hostServer.handle(contract, (input, context) => {
          let activeLeg = new AbortController();
          const startLeg = () => {
            activeLeg.abort();
            if (context.signal.aborted) return;
            const leg = new AbortController();
            activeLeg = leg;
            const legContext: PluginSubscriptionContext = { ...context, signal: leg.signal };
            const remote = getRemote();
            if (remote) {
              void subscribeRemoteEvents(remote, contract.name, legContext, fetcher);
            } else {
              void Promise.resolve(subHandler(input, legContext)).catch(() => {});
            }
          };
          const onModeChange = () => {
            startLeg();
            if (!context.signal.aborted) void context.push('ready').catch(() => {});
          };
          modeListeners.add(onModeChange);
          context.signal.addEventListener('abort', () => {
            modeListeners.delete(onModeChange);
            activeLeg.abort();
          }, { once: true });
          startLeg();
        });
        return;
      }
      const rpcHandler = handler as LocalRpcHandler;
      rpcHandlers.set(contract.name, rpcHandler);
      hostServer.handle(contract, async (input, context) => {
        const remote = getRemote();
        if (!remote) return rpcHandler(input, context);
        try {
          return await invokeRemoteRpc(remote, contract.name, input, fetcher);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (REASON_RESULT_RPCS.has(contract.name)) {
            return { reason: `Remote center (${remote.url}): ${message}` };
          }
          throw err;
        }
      });
    },
  };

  return {
    server: proxyServer,
    notifyModeChanged() {
      for (const listener of [...modeListeners]) listener();
    },
    mountHttp(app, requireUser, info) {
      app.get('/plugin-rpc/ping', requireUser, (c) => c.json({ ok: true, serverId: info.serverId, version: info.version }));

      app.post(
        '/plugin-rpc/invoke',
        requireUser,
        bodyLimit({ maxSize: MAX_INVOKE_BYTES, onError: (c) => c.json({ ok: false, error: 'request body too large' }, 413) }),
        async (c) => {
          const parsed = InvokeRequestSchema.safeParse(await c.req.json().catch(() => null));
          if (!parsed.success) return c.json({ ok: false, error: 'invalid plugin RPC request' }, 400);
          const handler = rpcHandlers.get(parsed.data.method);
          if (!handler) return c.json({ ok: false, error: `unknown RPC method: ${parsed.data.method}` }, 404);
          try {
            const result = await handler(parsed.data.input, { paseo: undefined });
            return c.json({ ok: true, result });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return c.json({ ok: false, error: message }, 500);
          }
        },
      );

      app.get('/plugin-rpc/events', requireUser, (c) => {
        const method = c.req.query('method') ?? 'base.changes';
        const handler = subHandlers.get(method);
        if (!handler) return c.json({ ok: false, error: `unknown subscription: ${method}` }, 404);

        const controller = new AbortController();
        const encoder = new TextEncoder();
        const reqSignal = c.req.raw.signal;

        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let closeStream: (() => void) | undefined;
        const cleanup = () => {
          if (heartbeat) { clearInterval(heartbeat); heartbeat = undefined; }
          reqSignal.removeEventListener('abort', onReqAbort);
          if (!controller.signal.aborted) controller.abort();
          closeStream?.();
          closeStream = undefined;
        };
        const onReqAbort = () => cleanup();
        if (reqSignal.aborted) controller.abort();
        else reqSignal.addEventListener('abort', onReqAbort, { once: true });

        const stream = new ReadableStream<Uint8Array>({
          start(streamController) {
            closeStream = () => { try { streamController.close(); } catch { /* already closed */ } };
            const safeEnqueue = (chunk: string) => {
              if (controller.signal.aborted) return;
              try { streamController.enqueue(encoder.encode(chunk)); }
              catch { cleanup(); }
            };
            safeEnqueue(': connected\n\n');
            heartbeat = setInterval(() => safeEnqueue(': ping\n\n'), SSE_HEARTBEAT_MS);
            heartbeat.unref?.();

            const subContext: PluginSubscriptionContext = {
              paseo: undefined as unknown as PluginSubscriptionContext['paseo'],
              signal: controller.signal,
              async push(event) {
                safeEnqueue(`data: ${JSON.stringify(event)}\n\n`);
              },
            };
            // Handlers like baseChanges / boardChanges return void and stay active until signal aborts.
            Promise.resolve(handler({}, subContext)).catch(() => cleanup());
            if (controller.signal.aborted) cleanup();
          },
          cancel() {
            cleanup();
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          },
        });
      });
    },
  };
}
