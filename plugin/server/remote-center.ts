import { chmodSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { PluginRpcContract, PluginSubscriptionContract } from '@getpaseo/plugin';
import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';
import { z } from 'zod';

import { IngestError } from '../../src/server/ingest-repo.ts';
import {
  BatchAck, CheckpointResponse, LeaseReleaseResponse, LeaseResponse, SnapshotV2Response, V2Error,
} from '../../src/shared/ingest-v2.ts';
import { FatalError, RefusedError, RetryableError, type CenterClient } from './collector/client.ts';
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
const MAX_COLLECTOR_BYTES = 8 * 1024 * 1024;
const PING_TIMEOUT_MS = 5_000;
const INVOKE_TIMEOUT_MS = 20_000;
const COLLECTOR_TIMEOUT_MS = 30_000;
const SSE_HEARTBEAT_MS = 20_000;
const SSE_RECONNECT_BASE_MS = 1_000;
const SSE_RECONNECT_MAX_MS = 10_000;
const PAIRING_PREFIX = 'sw-pair://';

export type RemoteCollectorOp = 'lease' | 'release' | 'snapshot' | 'batch' | 'checkpoint';

const COLLECTOR_OPS = new Set<RemoteCollectorOp>(['lease', 'release', 'snapshot', 'batch', 'checkpoint']);

export type RemoteCollectorEnrollResponse =
  | { mode: 'collected_by_primary' }
  | { mode: 'push'; sourceId: string; serverId: string; machine: string };

export type RemoteCollectorHandlers = {
  enroll(input: { serverId: string; label: string }): RemoteCollectorEnrollResponse;
  ingest(op: RemoteCollectorOp, input: { serverId: string; label: string; payload: unknown }): Promise<unknown> | unknown;
};

const EnrollRequestSchema = z.object({
  serverId: z.string().min(1).max(120),
  label: z.string().max(120).default(''),
});

const CollectorIngestSchema = z.object({
  serverId: z.string().min(1).max(120),
  label: z.string().max(120).default(''),
  payload: z.unknown(),
});

const PairingPayloadSchema = z.object({
  u: z.string().min(1),
  t: z.string().min(1),
});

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

function isTailscaleIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127;
}

function isPrivateLanIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) return true;
  return false;
}

/** Picks the best reachable URL for pairing (Tailscale IPv4 > LAN IPv4 > any non-loopback IPv4 > hostname). */
export function detectPrimaryUrl(port: number, listen: string | null | undefined): string {
  const loopback = listen === '127.0.0.1' || listen === '::1' || listen === 'localhost';
  const ipv4s: string[] = [];
  if (!loopback) {
    for (const entries of Object.values(networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === 'IPv4' && !entry.internal && entry.address) {
          ipv4s.push(entry.address);
        }
      }
    }
  }
  const chosen =
    ipv4s.find(isTailscaleIpv4) ??
    ipv4s.find(isPrivateLanIpv4) ??
    ipv4s[0] ??
    (loopback ? '127.0.0.1' : hostname() || '127.0.0.1');
  return `http://${chosen}:${port}`;
}

export function encodePairingCode(url: string, token: string): string {
  const normalizedUrl = normalizeRemoteUrl(url);
  const trimmedToken = token.trim();
  if (!trimmedToken) throw new Error('Primary center token is not ready yet.');
  const payload = Buffer.from(JSON.stringify({ u: normalizedUrl, t: trimmedToken }), 'utf8').toString('base64url');
  return PAIRING_PREFIX + payload;
}

export function parsePairingCode(raw: string): RemoteCenterSettings {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(PAIRING_PREFIX)) {
    throw new Error('Pairing code must start with sw-pair://.');
  }
  const encoded = trimmed.slice(PAIRING_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid pairing code. Copy the full sw-pair:// code from the primary host.');
  }
  const checked = PairingPayloadSchema.safeParse(parsed);
  if (!checked.success) {
    throw new Error('Invalid pairing code. Copy the full sw-pair:// code from the primary host.');
  }
  const token = checked.data.t.trim();
  if (!token) throw new Error('Pairing code is missing the bearer token.');
  return { url: normalizeRemoteUrl(checked.data.u), token };
}

export function resolveRemoteInput(input: {
  pairingCode?: string;
  url?: string;
  token?: string;
  fallbackUrl?: string;
  fallbackToken?: string;
}): RemoteCenterSettings {
  const code = input.pairingCode?.trim();
  if (code) return parsePairingCode(code);
  const savedUrl = input.fallbackUrl?.trim() ? normalizeRemoteUrl(input.fallbackUrl) : undefined;
  const url = normalizeRemoteUrl(input.url ?? savedUrl ?? '');
  const explicitToken = input.token?.trim() ?? '';
  // Never leak a saved bearer token to a different remote center URL.
  const sameSavedCenter = savedUrl !== undefined && url === savedUrl;
  const token = explicitToken || (sameSavedCenter ? (input.fallbackToken?.trim() ?? '') : '');
  if (!token) {
    if (savedUrl && !sameSavedCenter) {
      throw new Error('Remote center URL changed. Enter a fresh bearer token or paste a sw-pair:// pairing code for the new center.');
    }
    throw new Error('Enter the user token or paste a sw-pair:// pairing code from the primary center.');
  }
  return { url, token };
}

export async function enrollRemoteCollector(
  remote: RemoteCenterSettings,
  identity: { serverId: string; label: string },
  fetcher: typeof fetch = fetch,
): Promise<RemoteCollectorEnrollResponse> {
  const response = await fetcher(`${remote.url}/plugin-rpc/collector/enroll`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${remote.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(identity),
    signal: AbortSignal.timeout(INVOKE_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null) as (
    | { ok: true; mode: 'collected_by_primary' }
    | { ok: true; mode: 'push'; sourceId: string; serverId: string; machine: string }
    | { ok: false; error?: string }
  ) | null;
  if (!response.ok || !body || !body.ok) {
    throw new Error((body && 'error' in body && body.error) || `Collector enroll failed (HTTP ${response.status}).`);
  }
  if (body.mode === 'collected_by_primary') return { mode: 'collected_by_primary' };
  return { mode: 'push', sourceId: body.sourceId, serverId: body.serverId, machine: body.machine };
}

/** CenterClient that pushes a secondary host's own Paseo sessions to the primary center over Bearer-authenticated HTTP. */
export function createRemoteCollectorClient(
  remote: RemoteCenterSettings,
  identity: { serverId: string; label: string },
  fetcher: typeof fetch = fetch,
): CenterClient {
  async function call<T>(op: RemoteCollectorOp, schema: z.ZodType<T>, payload: unknown): Promise<T> {
    const what = `POST /plugin-rpc/collector/${op}`;
    let res: Response;
    let text: string;
    try {
      res = await fetcher(`${remote.url}/plugin-rpc/collector/${op}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${remote.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ serverId: identity.serverId, label: identity.label, payload }),
        signal: AbortSignal.timeout(COLLECTOR_TIMEOUT_MS),
      });
      text = await res.text();
    } catch (err) {
      throw new RetryableError(`${what} failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429) throw new RetryableError(`${what} -> HTTP ${res.status}`);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new RetryableError(`${what} -> HTTP ${res.status} with a non-JSON body`);
    }
    if (!res.ok) {
      const refusal = V2Error.safeParse(json);
      if (res.status === 409 && refusal.success && refusal.data.error !== 'identity_mismatch') {
        throw new RefusedError(res.status, refusal.data);
      }
      const code = refusal.success ? refusal.data.error : (json as { error?: unknown })?.error;
      throw new FatalError(`${what} -> HTTP ${res.status} ${typeof code === 'string' ? code : ''}`.trim());
    }
    const envelope = json as { ok?: boolean; result?: unknown };
    const parsed = schema.safeParse(envelope?.ok ? envelope.result : json);
    if (!parsed.success) throw new FatalError(`${what} returned an unexpected body`);
    return parsed.data;
  }

  return {
    lease: req => call('lease', LeaseResponse, req),
    releaseLease: writer => call('release', LeaseReleaseResponse, writer),
    snapshot: body => call('snapshot', SnapshotV2Response, body),
    checkpoint: agentId => call('checkpoint', CheckpointResponse, { agentId }),
    batch: body => call('batch', BatchAck, body),
  };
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
    const delayMs = Math.min(SSE_RECONNECT_MAX_MS, SSE_RECONNECT_BASE_MS * Math.pow(2, attempt++));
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

/**
 * Detects whether an RPC output schema explicitly accepts a `{ reason: string }` fallback object
 * without falsely matching catch-all schemas like `z.record(...)`, `z.looseObject({})`, or `z.unknown()`.
 */
export function supportsReasonFallback(output: PluginRpcContract['output']): boolean {
  return output.safeParse({ reason: 'probe' }).success
    && !output.safeParse({}).success
    && !output.safeParse({ __probe__: '' }).success;
}

export type PluginRpcBridgeOptions = {
  fetcher?: typeof fetch;
  /**
   * Optional explicit set of RPC method names that return `{ reason: string }` when the remote center is unreachable.
   * When omitted, each RPC contract's output schema is checked once at registration time via `supportsReasonFallback`.
   */
  reasonFallbackRpcs?: ReadonlySet<string>;
};

export type PluginRpcBridge = {
  /** Proxy `server.handle` passed to registerBase so calls work locally or remotely. */
  server: Pick<PluginServerContext, 'handle'>;
  /** RPC method names configured or detected to fall back to `{ reason }` when the remote center is unreachable. */
  readonly reasonFallbackRpcs: ReadonlySet<string>;
  /** Mounts `/plugin-rpc/ping`, `/plugin-rpc/invoke`, `/plugin-rpc/events`, and `/plugin-rpc/collector/*` onto the local center HTTP app. */
  mountHttp(
    app: Hono,
    requireUser: MiddlewareHandler,
    info: { serverId: string; version: string },
    collector?: RemoteCollectorHandlers,
  ): void;
  /** Rebinds active `base.changes` subscriptions when switching between local and remote center mode. */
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
  options: PluginRpcBridgeOptions = {},
): PluginRpcBridge {
  const fetcher = options.fetcher ?? fetch;
  const inferReasonFallback = options.reasonFallbackRpcs === undefined;
  const fallbackRpcs = new Set<string>(options.reasonFallbackRpcs);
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
          if (context.signal.aborted) return;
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
      // Checking once at registration avoids a hardcoded method allowlist and keeps per-call overhead at one boolean.
      const hasReasonFallback = inferReasonFallback
        ? supportsReasonFallback(contract.output)
        : fallbackRpcs.has(contract.name);
      if (hasReasonFallback) {
        fallbackRpcs.add(contract.name);
      }
      hostServer.handle(contract, async (input, context) => {
        const remote = getRemote();
        if (!remote) return rpcHandler(input, context);
        try {
          return await invokeRemoteRpc(remote, contract.name, input, fetcher);
        } catch (err) {
          if (hasReasonFallback) {
            const message = err instanceof Error ? err.message : String(err);
            return { reason: `Remote center (${remote.url}): ${message}` };
          }
          throw err;
        }
      });
    },
  };

  return {
    server: proxyServer,
    reasonFallbackRpcs: fallbackRpcs,
    notifyModeChanged() {
      for (const listener of [...modeListeners]) listener();
    },
    mountHttp(app, requireUser, info, collector) {
      app.get('/plugin-rpc/ping', requireUser, (c) => c.json({ ok: true, serverId: info.serverId, version: info.version }));

      if (collector) {
        app.post(
          '/plugin-rpc/collector/enroll',
          requireUser,
          bodyLimit({ maxSize: MAX_INVOKE_BYTES, onError: (c) => c.json({ ok: false, error: 'request body too large' }, 413) }),
          async (c) => {
            const parsed = EnrollRequestSchema.safeParse(await c.req.json().catch(() => null));
            if (!parsed.success) return c.json({ ok: false, error: 'invalid collector enrollment request' }, 400);
            try {
              const res = collector.enroll(parsed.data);
              return c.json({ ok: true, ...res });
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              return c.json({ ok: false, error: message }, 503);
            }
          },
        );

        app.post(
          '/plugin-rpc/collector/:op',
          requireUser,
          bodyLimit({ maxSize: MAX_COLLECTOR_BYTES, onError: (c) => c.json({ ok: false, error: 'request body too large' }, 413) }),
          async (c) => {
            const op = c.req.param('op') as RemoteCollectorOp;
            if (!COLLECTOR_OPS.has(op)) return c.json({ ok: false, error: `unknown collector op: ${op}` }, 404);
            const parsed = CollectorIngestSchema.safeParse(await c.req.json().catch(() => null));
            if (!parsed.success) return c.json({ ok: false, error: 'invalid collector ingest request' }, 400);
            try {
              const result = await collector.ingest(op, parsed.data);
              return c.json({ ok: true, result });
            } catch (err) {
              if (err instanceof IngestError) {
                return c.json(
                  { error: err.code, message: err.message, ...(err.checkpoint ? { checkpoint: err.checkpoint } : {}) },
                  err.status,
                );
              }
              const message = err instanceof Error ? err.message : String(err);
              return c.json({ error: 'internal_error', message }, 500);
            }
          },
        );
      }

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
            // Handlers like baseChanges return void and stay active until signal aborts.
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
