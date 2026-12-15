import { hostname } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';

import type { PluginServerContext } from '@getpaseo/plugin/server';
import type { z } from 'zod';

import { recordAgentHookContextEvent } from '../../src/context/session-context-sync.ts';
import type { CtxJumpDispatcher, CtxResolveResult } from '../../src/context/v2-read.ts';
import { contextJumpEvent } from '../shared/base.ts';

// Bridges Paseo daemon lifecycle hooks (`agent.turn.after`, `agent.permission.before`, `agent.permission.after`)
// into Layer 1's `context_events` stream, and bridges `ctx_jump` calls to live Paseo UI client subscribers.

export type ContextJumpWireEvent = z.output<(typeof contextJumpEvent)['event']>;

export type ContextJumpBridge = {
  dispatcher: CtxJumpDispatcher;
  register(server: Pick<PluginServerContext, 'handle'>): void;
  subscriberCount(): number;
};

function toWireJumpEvent(resolved: CtxResolveResult): ContextJumpWireEvent | null {
  if (!resolved.exists || !resolved.target) return null;
  if (resolved.target.type === 'paseo_agent_turn') {
    return {
      uri: resolved.uri,
      kind: resolved.kind,
      target: {
        type: 'paseo_agent_turn',
        server_id: resolved.target.server_id,
        agent_id: resolved.target.agent_id,
        workspace_id: resolved.target.workspace_id,
        session_uri: resolved.target.session_uri,
        legacy_address: resolved.target.legacy_address,
        ...(resolved.target.turn !== undefined ? { turn: resolved.target.turn } : {}),
        ...(resolved.target.item !== undefined ? { item: resolved.target.item } : {}),
        ...(resolved.target.chapter !== undefined ? { chapter: resolved.target.chapter } : {}),
        match_texts: resolved.target.match_texts,
      },
    };
  }
  if (resolved.target.type === 'workspace_file') {
    return {
      uri: resolved.uri,
      kind: resolved.kind,
      target: {
        type: 'workspace_file',
        host_id: resolved.target.host_id,
        repo_id: resolved.target.repo_id,
        root_path: resolved.target.root_path,
        rel_path: resolved.target.rel_path,
        abs_path: resolved.target.abs_path,
        file_url: resolved.target.file_url,
        ...(resolved.target.lines ? { lines: resolved.target.lines } : {}),
      },
    };
  }
  return {
    uri: resolved.uri,
    kind: resolved.kind,
    target: {
      type: 'git_commit',
      host_id: resolved.target.host_id,
      repo_id: resolved.target.repo_id,
      root_path: resolved.target.root_path,
      sha: resolved.target.sha,
      ...(resolved.target.rel_path ? { rel_path: resolved.target.rel_path } : {}),
      ...(resolved.target.abs_path ? { abs_path: resolved.target.abs_path } : {}),
      ...(resolved.target.file_url ? { file_url: resolved.target.file_url } : {}),
      ...(resolved.target.lines ? { lines: resolved.target.lines } : {}),
      subject: resolved.target.subject,
    },
  };
}

/** Creates a live pub/sub bridge from server-side `ctx_jump` calls to subscribed Paseo UI clients. */
export function createContextJumpBridge(): ContextJumpBridge {
  const listeners = new Set<(event: ContextJumpWireEvent) => void>();

  const dispatcher: CtxJumpDispatcher = (resolved) => {
    const wire = toWireJumpEvent(resolved);
    if (!wire || listeners.size === 0) return false;
    for (const listener of [...listeners]) {
      try {
        listener(wire);
      } catch {
        // Isolate subscriber errors.
      }
    }
    return true;
  };

  return {
    dispatcher,
    subscriberCount: () => listeners.size,
    register(server) {
      server.handle(contextJumpEvent, (_, { push, signal }) => {
        if (signal.aborted) return;
        const onJump = (event: ContextJumpWireEvent): void => {
          void push(event).catch((err) => {
            if (!signal.aborted) console.warn('context.jump push failed', String(err));
          });
        };
        listeners.add(onJump);
        signal.addEventListener('abort', () => { listeners.delete(onJump); }, { once: true });
      });
    },
  };
}

export type ContextLifecycleHookDeps = {
  serverId: string;
  machine?: string;
  currentDb(): DatabaseSync | undefined;
  now?: () => Date;
  /** Optional predicate to skip internal helper agents (e.g. Ask Steward). */
  shouldSkipAgent?(agentId: string): boolean;
};

/**
 * Creates pure Paseo lifecycle hook handlers (`onTurnAfter`, `onPermissionBefore`, `onPermissionAfter`) so callers
 * can either register them standalone via `registerContextLifecycleHooks` or compose them with an existing hook
 * (such as Steward's `agent.permission.before` guard) without double-registering the same hook name.
 */
export function createContextLifecycleHandlers(deps: ContextLifecycleHookDeps) {
  const machine = deps.machine ?? hostname();
  const clock = deps.now ?? (() => new Date());

  const skip = (agent: { id: string; background?: boolean; metadata?: Record<string, unknown> }): boolean =>
    Boolean(agent.background)
    || agent.metadata?.['task-manager.role'] === 'steward'
    || Boolean(deps.shouldSkipAgent?.(agent.id));

  return {
    onTurnAfter(input: { agent: { id: string; background?: boolean; cwd: string; metadata?: Record<string, unknown> }; turnId: string | null; outcome: { kind: string } }): void {
      if (skip(input.agent)) return;
      const db = deps.currentDb();
      if (!db) return;
      try {
        recordAgentHookContextEvent(db, {
          kind: 'context.turn.completed',
          serverId: deps.serverId,
          machine,
          agentId: input.agent.id,
          cwd: input.agent.cwd,
          turnId: input.turnId,
          outcome: input.outcome.kind,
          ts: clock().toISOString(),
        });
      } catch (err) {
        console.warn('context hook agent.turn.after failed', input.agent.id, String(err));
      }
    },
    onPermissionBefore(input: { agent: { id: string; background?: boolean; cwd: string; metadata?: Record<string, unknown> }; request: { kind?: string } }): void {
      if (skip(input.agent)) return;
      const db = deps.currentDb();
      if (!db) return;
      try {
        recordAgentHookContextEvent(db, {
          kind: 'context.agent.attention',
          serverId: deps.serverId,
          machine,
          agentId: input.agent.id,
          cwd: input.agent.cwd,
          state: 'pending',
          requestKind: input.request.kind ?? 'permission',
          ts: clock().toISOString(),
        });
      } catch (err) {
        console.warn('context hook agent.permission.before failed', input.agent.id, String(err));
      }
    },
    onPermissionAfter(input: { agent: { id: string; background?: boolean; cwd: string; metadata?: Record<string, unknown> } }): void {
      if (skip(input.agent)) return;
      const db = deps.currentDb();
      if (!db) return;
      try {
        recordAgentHookContextEvent(db, {
          kind: 'context.agent.attention',
          serverId: deps.serverId,
          machine,
          agentId: input.agent.id,
          cwd: input.agent.cwd,
          state: 'resolved',
          requestKind: 'permission',
          ts: clock().toISOString(),
        });
      } catch (err) {
        console.warn('context hook agent.permission.after failed', input.agent.id, String(err));
      }
    },
  };
}

/**
 * Registers Paseo lifecycle hooks (`agent.turn.after`, `agent.permission.before`, `agent.permission.after`) so
 * Layer 1's SSE stream receives immediate `context.turn.completed` and `context.agent.attention` notifications.
 * Skips background/internal agents to avoid polluting project context streams.
 */
export function registerContextLifecycleHooks(
  server: Pick<PluginServerContext, 'addHook'>,
  deps: ContextLifecycleHookDeps,
): () => void {
  const handlers = createContextLifecycleHandlers(deps);
  const removeTurnAfter = server.addHook('agent.turn.after', async (payload) => { handlers.onTurnAfter(payload); });
  const removePermBefore = server.addHook('agent.permission.before', async (payload) => { handlers.onPermissionBefore(payload); });
  const removePermAfter = server.addHook('agent.permission.after', async (payload) => { handlers.onPermissionAfter(payload); });

  return () => {
    removeTurnAfter();
    removePermBefore();
    removePermAfter();
  };
}
