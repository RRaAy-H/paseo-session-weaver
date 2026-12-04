import type { RpcInput, RpcOutput } from '@getpaseo/plugin';

import { LLM_ROLES, MODEL_PROVIDERS, samePaseoModel, type CatalogModel, type ModelProvider } from '../../src/shared/model-settings.ts';
import { directAccess } from '../../src/understand/api-runner.ts';
import type { RunningCenter } from '../../src/server/center.ts';
import type { SecretSlot, Settings } from '../../src/server/settings.ts';
import { modelCatalog, modelSettings, workerCheck } from '../shared/models.ts';

const ROLE_LABEL = { digest: 'Session digest', curate: 'Project curator', restage: 'Stage review' } as const;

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
    ? Promise.resolve<RpcOutput<typeof modelCatalog>['providers'][number]>({ provider: id, status: 'off', models: [], message: 'Off' })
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

export type Probe = RpcOutput<typeof workerCheck>;
export type ProviderCatalog = RpcOutput<typeof modelCatalog>['providers'][number];
