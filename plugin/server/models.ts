import { randomUUID } from 'node:crypto';

import type { PaseoClient } from '@getpaseo/client';
import type { RpcInput, RpcOutput } from '@getpaseo/plugin';
import type { PluginServerContext } from '@getpaseo/plugin/server';

import type { RunningCenter } from '../../src/server/center.ts';
import type { Settings } from '../../src/server/settings.ts';
import {
  formatPaseoModel, LLM_ROLES, MODEL_PROVIDERS, modelRef, samePaseoModel,
  type CatalogModel, type ModelProvider,
} from '../../src/shared/model-settings.ts';
import { directAccess } from '../../src/understand/api-runner.ts';
import { modelCatalog, modelSettings, workerCheck } from '../shared/models.ts';

const ROLE_LABEL = { digest: 'Session digest', curate: 'Project curator', restage: 'Stage review' } as const;
const PASEO_PROVIDER_READY_TIMEOUT_MS = 15_000;
const PROBE_MAX_TURNS = 5;
const PROBE_TIMEOUT_MS = 120_000;

export type Probe = RpcOutput<typeof workerCheck>;
export type ProviderCatalog = RpcOutput<typeof modelCatalog>['providers'][number];
export type PaseoModelHost = Pick<PaseoClient, 'connect' | 'providers'>;

export type ModelHandlerAccess = {
  currentCenter: () => RunningCenter | undefined;
  isRemoteMode: () => boolean;
  isStopped: () => boolean;
};

/** Lists selectable Claude models from Paseo's Claude provider for Anthropic login / setup-token mode. */
export async function listPaseoClaudeModels(local: PaseoModelHost): Promise<CatalogModel[]> {
  await local.connect();
  const listed = await local.providers.listModels('claude');
  if (!listed.models || listed.models.length === 0) {
    throw new Error(listed.error ?? 'Paseo’s Claude provider is unavailable on this host. Configure Claude in Paseo, or enable an API key provider.');
  }
  return listed.models
    .filter((model) => model.isSelectable !== false)
    .map(({ id, label }) => ({ id, label }));
}

/** Lists selectable models across every ready Paseo provider configured on this host. */
export async function listPaseoModels(local: PaseoModelHost): Promise<CatalogModel[]> {
  await local.connect();
  const snapshot = await local.providers.waitForReady({ timeoutMs: PASEO_PROVIDER_READY_TIMEOUT_MS });
  const ready = snapshot.entries.filter((entry) => entry.enabled !== false && entry.status === 'ready');
  const seen = new Set<string>();
  const models: CatalogModel[] = [];
  for (const entry of ready) {
    let rawModels = entry.models;
    if (!rawModels || rawModels.length === 0) {
      try {
        const listed = await local.providers.listModels(entry.provider);
        rawModels = listed.models;
      } catch {
        // One broken provider listing must not block ready sibling providers.
        rawModels = [];
      }
    }
    const group = entry.label?.trim() || entry.provider;
    for (const model of rawModels ?? []) {
      if (model.isSelectable === false) continue;
      const id = formatPaseoModel(entry.provider, model.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const modelLabel = model.label?.trim() || model.id;
      models.push({ id, label: `${group} · ${modelLabel}`, group });
    }
  }
  if (models.length === 0) {
    throw new Error('No ready Paseo providers with selectable models were found on this host. Configure a provider in Paseo, or enable an API key provider.');
  }
  return models;
}

export function manageModels(center: RunningCenter, { change }: RpcInput<typeof modelSettings>): RpcOutput<typeof modelSettings> {
  const { settings } = center;
  if (change?.kind === 'model') settings.setSelection(change.role, { provider: change.provider, model: change.model });
  if (change?.kind === 'steward') settings.setStewardModel({ provider: change.provider, model: change.model });
  if (change?.kind === 'provider') settings.setProvider(change.provider, { enabled: change.enabled, account: change.account, baseUrl: change.baseUrl });
  if (change?.kind === 'secret') {
    if (change.value === undefined) settings.removeSecret(change.slot);
    else settings.setSecret(change.slot, change.value);
  }
  if (change && change.kind !== 'steward') center.scheduler?.resetErrors?.();
  return { steward: settings.stewardModel(), providers: MODEL_PROVIDERS.map((id) => providerState(settings, id)), ...status(center) };
}

function providerState(settings: Settings, provider: ModelProvider): RpcOutput<typeof modelSettings>['providers'][number] {
  const config = settings.providers()[provider];
  const key = provider === 'paseo' ? null : provider;
  const stored = settings.storedSecrets();
  const account = provider === 'anthropic' ? config.account : undefined;
  // Paseo and the Claude Code login need nothing. Every other way in is checked for the secret it needs.
  const direct = key !== null && (provider !== 'anthropic' || account === 'api_key') ? directAccess(settings, key) : null;
  const missing = direct && 'problem' in direct ? direct.problem : account === 'oauth_token' ? settings.anthropicProblem() ?? undefined : undefined;
  return {
    provider, enabled: config.enabled, account, baseUrl: provider === 'custom' ? config.baseUrl : undefined,
    stored: { api_key: key === null ? undefined : stored[key], oauth_token: provider === 'anthropic' ? stored.claude_code : undefined },
    ready: missing === undefined, missing,
  };
}

function status(center: RunningCenter) {
  const selections = center.settings.selections();
  const usage = center.settings.callsLastWeek();
  const { enabled, pause_reason, paused_until } = center.status();
  return {
    enabled, pause_reason, paused_until,
    roles: LLM_ROLES.map((role) => {
      const recent = usage.find((row) => row.role === role);
      return { role, label: ROLE_LABEL[role], ...selections[role], calls: recent?.calls ?? 0, failures: recent?.failures ?? 0 };
    }),
  };
}

/** The models of every provider that is on, and of Paseo, which the Steward always runs on. */
export async function listCatalog(center: RunningCenter, { refresh }: RpcInput<typeof modelCatalog>): Promise<RpcOutput<typeof modelCatalog>> {
  const on = center.settings.providers();
  const list = (id: ModelProvider) => id !== 'paseo' && !on[id].enabled
    ? Promise.resolve<ProviderCatalog>({ provider: id, status: 'off', models: [], message: 'Off' })
    : center.catalog.list(id, refresh);
  return { providers: await Promise.all(MODEL_PROVIDERS.map(list)) };
}

/** A model to test `provider` with: the one given, else one a role already uses on it, else the first it offers. */
export async function probeModel(center: RunningCenter, provider: ModelProvider, model?: string): Promise<CatalogModel | undefined> {
  const models = (await center.catalog.list(provider)).models;
  const id = model ?? Object.values(center.settings.selections()).find((selection) => selection.provider === provider)?.model ?? models[0]?.id;
  if (!id) return undefined;
  const matched = models.find((entry) => provider === 'paseo' ? samePaseoModel(entry.id, id) : entry.id === id);
  return { id, label: matched?.label ?? id, ...(matched?.group ? { group: matched.group } : {}) };
}

/** Runs the synthetic tool call every provider gets as its test, the way a digest would run. */
export async function testProvider(center: RunningCenter, provider: ModelProvider, model?: string): Promise<Probe> {
  const chosen = await probeModel(center, provider, model);
  if (!chosen) return { status: 'failed', message: 'No model to test with. Load the provider’s models first.' };
  const token = randomUUID();
  const result = await center.run({
    role: 'digest',
    model: modelRef({ provider, model: chosen.id }),
    maxTurns: PROBE_MAX_TURNS,
    timeoutMs: PROBE_TIMEOUT_MS,
    system: 'This is a synthetic connection test. Read the token using read_probe, then return it.',
    prompt: 'Call read_probe to get the token, then return it as the result.',
    tools: [{ name: 'read_probe', description: 'Read the synthetic test token.', input: {}, handler: async () => ({ text: token }) }],
    outputSchema: { type: 'object', properties: { token: { type: 'string' } }, required: ['token'], additionalProperties: false },
  });
  const passed = result.ok && (result.structured as { token?: string } | null)?.token === token;
  if (passed) {
    return { status: 'passed', message: `${chosen.label} connected, called its tool and returned a validated result.` };
  }
  return { status: 'failed', message: result.ok ? 'The model returned an incorrect test result.' : result.message };
}

function affectedProvider(change: RpcInput<typeof modelSettings>['change']): ModelProvider | null {
  if (!change || change.kind === 'steward') return null;
  if (change.kind === 'secret') return change.slot === 'claude_code' ? 'anthropic' : change.slot;
  return change.provider;
}

/** Registers model settings, catalog discovery, and synthetic worker probe RPCs on the plugin host server. */
export function registerModelHandlers(server: Pick<PluginServerContext, 'handle'>, access: ModelHandlerAccess): void {
  const probes = new Map<ModelProvider, Probe>();
  const probeEpochs = new Map<ModelProvider, number>();
  let lastCenter: RunningCenter | undefined;
  let nextEpoch = 0;
  const idleProbe: Probe = {
    status: 'ready',
    message: 'The test calls one model, uses a tool and checks the structured result.',
  };

  const syncCenter = (): RunningCenter | undefined => {
    const center = access.isStopped() || access.isRemoteMode() ? undefined : access.currentCenter();
    if (center !== lastCenter) {
      probes.clear();
      probeEpochs.clear();
      nextEpoch += 1;
      lastCenter = center;
    }
    return center;
  };

  const clearProbe = (provider: ModelProvider): void => {
    probes.delete(provider);
    probeEpochs.set(provider, ++nextEpoch);
  };

  server.handle(workerCheck, ({ provider, model, start }) => {
    const center = syncCenter();
    if (start && probes.get(provider)?.status !== 'running') {
      if (!center || access.isStopped()) throw new Error('Center unavailable.');
      const epoch = ++nextEpoch;
      probeEpochs.set(provider, epoch);
      probes.set(provider, { status: 'running', message: 'Starting the test…' });
      const commit = (probe: Probe) => {
        if (probeEpochs.get(provider) !== epoch || lastCenter !== center || access.isStopped() || access.isRemoteMode()) {
          return;
        }
        probes.set(provider, probe);
      };
      // A failure to run at all is a failed test; the UI polls the outcome from `probes`.
      testProvider(center, provider, model).then(
        commit,
        () => commit({ status: 'failed', message: 'The test could not run.' }),
      );
    }
    return probes.get(provider) ?? idleProbe;
  });

  server.handle(modelSettings, (input) => {
    const center = syncCenter();
    if (access.isRemoteMode()) throw new Error('Models are managed on the primary center host.');
    if (!center) throw new Error('The center is not ready yet.');
    const result = manageModels(center, input);
    const affected = affectedProvider(input.change);
    if (affected) clearProbe(affected);
    return result;
  });

  server.handle(modelCatalog, (input) => {
    const center = syncCenter();
    if (access.isRemoteMode()) throw new Error('Models are managed on the primary center host.');
    if (!center) throw new Error('The center is not ready yet.');
    return listCatalog(center, input);
  });
}
