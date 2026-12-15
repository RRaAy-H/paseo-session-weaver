import { describe, expect, it } from 'vitest';
import { listContextEvents } from '../../src/context/events.ts';
import { openDb } from '../../src/server/db.ts';
import {
  createContextJumpBridge,
  registerContextLifecycleHooks,
  type ContextJumpWireEvent,
} from '../server/context-hooks.ts';

describe('plugin Paseo lifecycle hooks & ctx_jump bridge', () => {
  it('emits context.turn.completed and context.agent.attention on interactive agents and skips background agents', async () => {
    const db = openDb(':memory:');
    const hooks = new Map<string, (payload: any, ctx: any) => Promise<void>>();
    const fakeServer = {
      addHook(name: string, fn: (payload: any, ctx: any) => Promise<void>) {
        hooks.set(name, fn);
        return () => { hooks.delete(name); };
      },
    };

    const remove = registerContextLifecycleHooks(fakeServer as any, {
      serverId: 'srv-local',
      machine: 'mac-mini',
      currentDb: () => db,
      now: () => new Date('2026-12-14T06:00:00.000Z'),
    });

    // Background agent is ignored
    await hooks.get('agent.turn.after')!(
      { agent: { id: 'bg-1', background: true, cwd: '/work/repo' }, turnId: 't1', outcome: { kind: 'completed' } },
      {},
    );
    expect(listContextEvents(db).events).toHaveLength(0);

    // Interactive agent fires permission before -> permission after -> turn after
    const interactive = { id: 'ag-1', background: false, cwd: '/work/repo' };
    await hooks.get('agent.permission.before')!({ agent: interactive, request: { kind: 'tool' } }, {});
    await hooks.get('agent.permission.after')!({ agent: interactive, requestId: 'r1', resolution: { behavior: 'allow' } }, {});
    await hooks.get('agent.turn.after')!({ agent: interactive, turnId: 't2', outcome: { kind: 'completed' } }, {});

    const events = listContextEvents(db).events;
    expect(events.map((e) => [e.kind, e.payload.state ?? e.payload.outcome])).toEqual([
      ['context.agent.attention', 'pending'],
      ['context.agent.attention', 'resolved'],
      ['context.turn.completed', 'completed'],
    ]);

    remove();
    expect(hooks.size).toBe(0);
  });

  it('dispatches ctx_jump events to subscribed Paseo clients and reports false with no subscribers', async () => {
    const bridge = createContextJumpBridge();
    let subHandler: ((input: any, ctx: { push: (ev: ContextJumpWireEvent) => Promise<void>; signal: AbortSignal }) => void) | null = null;
    bridge.register({
      handle(_contract: any, handler: any) {
        subHandler = handler;
      },
    } as any);

    const sampleResolved = {
      uri: 'ctx://session/ab12cd34#turn/3',
      kind: 'session' as const,
      exists: true,
      target: {
        type: 'paseo_agent_turn' as const,
        server_id: 'srv-1',
        agent_id: 'ag-1',
        workspace_id: 'ws-1',
        session_key: 'claude:ab12cd34',
        session_uri: 'ctx://session/ab12cd34',
        legacy_address: 's:ab12cd34#3',
        turn: 3,
        match_texts: ['hello'],
      },
    };

    // No active subscriber -> dispatched = false
    expect(await bridge.dispatcher(sampleResolved)).toBe(false);

    // Subscribe one client
    const ac = new AbortController();
    const pushed: ContextJumpWireEvent[] = [];
    subHandler!({}, {
      push: async (ev) => { pushed.push(ev); },
      signal: ac.signal,
    });
    expect(bridge.subscriberCount()).toBe(1);

    expect(await bridge.dispatcher(sampleResolved)).toBe(true);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.target).toMatchObject({ type: 'paseo_agent_turn', agent_id: 'ag-1', turn: 3 });

    // Unsubscribe on abort
    ac.abort();
    expect(bridge.subscriberCount()).toBe(0);
    expect(await bridge.dispatcher(sampleResolved)).toBe(false);
  });
});
