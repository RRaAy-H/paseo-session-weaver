import { describe, expect, it, vi } from 'vitest';

import { isStale } from '../client/base/data.ts';
import {
  BASE_QUERY_PREFIX, buildRemoteDraftPayload, canSubmitRemoteDraft, invalidateCenterQueries,
  isLoopbackListen, providerCatalogSignature, queryKeys, type ModelProviderState,
} from '../client/center-state.ts';

function provider(overrides: Partial<ModelProviderState> = {}): ModelProviderState {
  return {
    provider: 'anthropic',
    enabled: true,
    ready: true,
    account: 'login',
    stored: {},
    ...overrides,
  };
}

describe('center-state canonical query keys and cache alignment', () => {
  it('aligns settings areas, map-queue, and overview keys with BaseSurface base.changes invalidation', () => {
    const areasKey = queryKeys.base('host-1', 'areas', {});
    const mapQueueKey = queryKeys.base('host-1', 'map-queue', {});
    const overviewKey = queryKeys.base('host-1', 'overview', {});

    expect(areasKey[0]).toBe(BASE_QUERY_PREFIX);
    expect(isStale({ home: true, projects: [], sessions: [] }, areasKey)).toBe(true);
    expect(isStale({ home: false, projects: ['p_1'], sessions: [] }, areasKey)).toBe(false);

    expect(isStale({ home: false, projects: [], sessions: ['s:abc123'] }, mapQueueKey)).toBe(true);
    expect(isStale({ home: true, projects: [], sessions: [] }, mapQueueKey)).toBe(false);

    expect(isStale({ home: true, projects: [], sessions: [] }, overviewKey)).toBe(true);
    expect(isStale({ home: false, projects: [], sessions: ['s:abc123'] }, overviewKey)).toBe(true);
    expect(isStale('ready', areasKey)).toBe(true);
    expect(isStale('ready', mapQueueKey)).toBe(true);
  });

  it('invalidates all center-dependent prefixes in one call', () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    invalidateCenterQueries({ invalidateQueries });

    expect(invalidateQueries.mock.calls.map(([arg]) => arg)).toEqual([
      { queryKey: queryKeys.centerStatusPrefix },
      { queryKey: queryKeys.basePrefix },
      { queryKey: queryKeys.modelsPrefix },
      { queryKey: queryKeys.remoteConfigPrefix },
    ]);
  });

  it('produces host-scoped keys when hostId is provided and prefix keys when omitted', () => {
    expect(queryKeys.centerStatus('srv_1')).toEqual(['task-manager-center-status', 'srv_1']);
    expect(queryKeys.centerStatus()).toEqual(['task-manager-center-status']);
    expect(queryKeys.models('srv_1')).toEqual(['task-manager-models-ready', 'srv_1']);
    expect(queryKeys.models()).toEqual(['task-manager-models-ready']);
    expect(queryKeys.providerProbe('paseo', 'wizard')).toEqual(['task-manager-probe', 'paseo', 'wizard']);
  });
});

describe('remote pairing draft helpers and listen classification', () => {
  it('builds pairing-code payloads when pairing mode is active and URL/token payloads in manual mode', () => {
    expect(buildRemoteDraftPayload({
      manual: false, pairingCode: '  sw-pair://abc  ', url: 'http://ignored:7718', token: 'ignored',
    })).toEqual({ pairingCode: 'sw-pair://abc' });

    expect(buildRemoteDraftPayload({
      manual: true, pairingCode: 'sw-pair://ignored', url: 'http://100.64.0.1:7718', token: 'tok_123',
    })).toEqual({ url: 'http://100.64.0.1:7718', token: 'tok_123' });

    expect(buildRemoteDraftPayload({
      manual: true, pairingCode: '', url: 'http://100.64.0.1:7718', token: '',
    })).toEqual({ url: 'http://100.64.0.1:7718', token: undefined });
  });

  it('validates submission requirements for fresh pairing vs updating an existing client connection', () => {
    expect(canSubmitRemoteDraft({ manual: false, pairingCode: '   ', url: '', token: '', isConnectedClient: false })).toBe(false);
    expect(canSubmitRemoteDraft({ manual: false, pairingCode: 'sw-pair://x', url: '', token: '', isConnectedClient: false })).toBe(true);

    // Fresh manual setup requires both URL and token.
    expect(canSubmitRemoteDraft({ manual: true, pairingCode: '', url: 'http://h:7718', token: '', isConnectedClient: false })).toBe(false);
    expect(canSubmitRemoteDraft({ manual: true, pairingCode: '', url: 'http://h:7718', token: 'secret', isConnectedClient: false })).toBe(true);

    // Editing an existing remote connection may omit token to keep the saved one.
    expect(canSubmitRemoteDraft({ manual: true, pairingCode: '', url: 'http://h:7718', token: '', isConnectedClient: true })).toBe(true);
    expect(canSubmitRemoteDraft({ manual: true, pairingCode: '', url: '   ', token: '', isConnectedClient: true })).toBe(false);
  });

  it('classifies loopback vs network-reachable listen addresses', () => {
    expect(isLoopbackListen('127.0.0.1')).toBe(true);
    expect(isLoopbackListen('::1')).toBe(true);
    expect(isLoopbackListen('localhost')).toBe(true);
    expect(isLoopbackListen('0.0.0.0')).toBe(false);
    expect(isLoopbackListen('100.64.0.2')).toBe(false);
    expect(isLoopbackListen(null)).toBe(false);
    expect(isLoopbackListen(undefined)).toBe(false);
  });
});

describe('providerCatalogSignature', () => {
  it('changes when credentials, account, endpoint, or enabled state change, and ignores transient readiness', () => {
    const base = [provider(), provider({ provider: 'openai', enabled: false, account: undefined })];
    const same = [provider({ ready: false, missing: 'Checking' }), provider({ provider: 'openai', enabled: false, account: undefined })];
    expect(providerCatalogSignature(base)).toBe(providerCatalogSignature(same));

    expect(providerCatalogSignature([provider({ account: 'api_key' }), base[1]])).not.toBe(providerCatalogSignature(base));
    expect(providerCatalogSignature([provider({ stored: { api_key: '1234' } }), base[1]])).not.toBe(providerCatalogSignature(base));
    expect(providerCatalogSignature([provider({ baseUrl: 'https://example.com/v1' }), base[1]])).not.toBe(providerCatalogSignature(base));
    expect(providerCatalogSignature([provider({ enabled: false }), base[1]])).not.toBe(providerCatalogSignature(base));
  });
});
