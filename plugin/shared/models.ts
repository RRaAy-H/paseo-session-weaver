import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

import { ANTHROPIC_ACCOUNTS, LLM_ROLES, MODEL_PROVIDERS, SECRET_SLOTS } from '../../src/shared/model-settings.ts';

const provider = z.enum(MODEL_PROVIDERS);
const paseoProvider = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const slot = z.enum(SECRET_SLOTS);
const role = z.enum(LLM_ROLES);
const selection = z.object({ provider, model: z.string().min(1) });
const steward = z.object({ provider: paseoProvider, model: z.string().min(1) });
const change = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('model'), role }).extend(selection.shape),
  steward.extend({ kind: z.literal('steward') }),
  z.object({ kind: z.literal('provider'), provider, enabled: z.boolean().optional(), account: z.enum(ANTHROPIC_ACCOUNTS).optional(),
    baseUrl: z.string().optional() }),
  // Without `value` the stored secret is removed.
  z.object({ kind: z.literal('secret'), slot, value: z.string().optional() }),
]);

/** One provider's models. A provider that is off, not set up, or refusing says so instead of listing. */
const catalogModel = z.object({ id: z.string(), label: z.string(), group: z.string().optional() });
const catalog = z.object({ provider }).and(z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), models: z.array(catalogModel), at: z.string() }),
  z.object({ status: z.enum(['off', 'unconfigured', 'error']), models: z.array(catalogModel).length(0), message: z.string() }),
]));

export const modelSettings = defineRpc({
  name: 'models.settings',
  input: z.object({ change: change.optional() }),
  output: z.object({
    steward,
    roles: z.array(z.object({ ...selection.shape, role, label: z.string(), calls: z.number().int(), failures: z.number().int() })),
    providers: z.array(z.object({
      provider, enabled: z.boolean(),
      account: z.enum(ANTHROPIC_ACCOUNTS).optional(),
      baseUrl: z.string().optional(),
      /** The last four characters of each stored secret. */
      stored: z.object({ api_key: z.string().optional(), oauth_token: z.string().optional() }),
      /** Whether a call to this provider can start now; `missing` says why not. */
      ready: z.boolean(), missing: z.string().optional(),
    })),
    enabled: z.boolean(), pause_reason: z.string().nullable(), paused_until: z.string().nullable(),
  }),
});

/** Lists the models of every provider that is on, plus Paseo's for the Steward. */
export const modelCatalog = defineRpc({ name: 'models.catalog', input: z.object({ refresh: z.boolean().optional() }), output: z.object({ providers: z.array(catalog) }) });

export const askSteward = defineRpc({ name: 'steward.create', input: z.strictObject({ question: z.string().optional(), projectId: z.string().min(1).optional(), requestKey: z.string().min(1).max(128).optional() }),
  output: z.object({ serverId: z.string(), agentId: z.string() }) });

/** Runs a synthetic tool call through one provider, the way analysis or Steward would. `model` defaults to a model the provider offers. */
export const probeMode = z.enum(['analysis', 'steward']);
export type ProbeMode = z.infer<typeof probeMode>;
export const workerCheck = defineRpc({ name: 'models.worker-check',
  input: z.object({ provider, model: z.string().min(1).optional(), mode: probeMode.optional(), start: z.boolean().optional() }),
  output: z.object({ status: z.enum(['ready', 'running', 'passed', 'failed']), message: z.string() }) });
