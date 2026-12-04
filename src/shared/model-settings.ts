export const LLM_ROLES = ['digest', 'curate', 'restage'] as const;
/** Where a model runs. `paseo` runs through any ready provider configured in Paseo; each of the others is called directly. */
export const MODEL_PROVIDERS = ['paseo', 'anthropic', 'openai', 'gemini', 'openrouter', 'custom'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];
/**
 * How Anthropic is reached, one at a time: the coding plan or subscription through this machine's Claude Code login
 * (`login`) or a `claude setup-token` token (`oauth_token`), or an API key billed per token (`api_key`).
 */
export const ANTHROPIC_ACCOUNTS = ['login', 'oauth_token', 'api_key'] as const;
export type AnthropicAccount = (typeof ANTHROPIC_ACCOUNTS)[number];
/** What the center may store for a provider: each vendor's API key, and the Claude Code setup token. */
export const SECRET_SLOTS = ['anthropic', 'claude_code', 'openai', 'gemini', 'openrouter', 'custom'] as const;
export type SecretSlot = (typeof SECRET_SLOTS)[number];

/** One role's model and the provider that runs it. */
export type ModelSelection = { provider: ModelProvider; model: string };
/** The same selection as one string, `<provider>/<model>`, which is what a call carries as its model. */
export function modelRef({ provider, model }: ModelSelection): string {
  return provider + '/' + model;
}
export function parseModelRef(ref: string): ModelSelection {
  const slash = ref.indexOf('/');
  const provider = ref.slice(0, slash);
  if (slash < 1 || !(MODEL_PROVIDERS as readonly string[]).includes(provider)) throw new Error(`unknown model provider in ${JSON.stringify(ref)}`);
  return { provider: provider as ModelProvider, model: ref.slice(slash + 1) };
}

/**
 * Splits a Paseo model value into its Paseo provider ID and inner model ID.
 * Multi-provider values use `<paseoProvider>/<modelId>` (splitting on the first `/` so
 * nested IDs such as OpenCode's `zhipuai-coding-plan/glm-5.4` stay intact).
 * Legacy bare values without `/` default to `claude`.
 */
export function parsePaseoModel(value: string): { provider: string; model: string } {
  const slash = value.indexOf('/');
  if (slash < 1) return { provider: 'claude', model: value };
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}

export function formatPaseoModel(provider: string, model: string): string {
  return `${provider}/${model}`;
}

export function samePaseoModel(a: string, b: string): boolean {
  const left = parsePaseoModel(a);
  const right = parsePaseoModel(b);
  return left.provider === right.provider && left.model === right.model;
}

/** A Steward is a Paseo agent, so it runs on any ready Paseo provider (e.g. `claude`, `codex`, `opencode`, `antigravity`). */
export type StewardModel = { provider: string; model: string };

/** A model a provider offers, as the UI lists it. */
export type CatalogModel = { id: string; label: string; group?: string };
/** One provider's models. `off` and `unconfigured` are not asked yet; `error` is a provider that answered with a problem. */
export type ProviderCatalog =
  | { provider: ModelProvider; status: 'ready'; models: CatalogModel[]; at: string }
  | { provider: ModelProvider; status: 'off' | 'unconfigured' | 'error'; models: []; message: string };

const NON_CHAT_PROBE_MODEL = /(embedding|rerank|whisper|tts|dall-e|image|audio|realtime|transcribe|moderation)/i;

const FAST_PROBE_PATTERNS: Record<ModelProvider, readonly RegExp[]> = {
  paseo: [/haiku/i, /mini/i, /flash/i, /sonnet/i],
  anthropic: [/haiku/i, /sonnet/i],
  openai: [/^gpt-(?:5|4\.1|4o)-mini\b/i, /^gpt-(?:5|4\.1)-nano\b/i, /^gpt-.*mini\b/i, /^gpt-(?:5|4\.1|4o)\b/i],
  gemini: [/^gemini-2\.5-flash(?!.*(?:image|tts|audio))/i, /^gemini-2\.0-flash/i, /flash/i],
  openrouter: [/claude.*haiku/i, /gpt-(?:5|4\.1|4o)-mini/i, /gemini-2\.[05]-flash/i, /haiku|mini|flash/i],
  custom: [],
};

/** Canonical model identifier for probe cache keys (normalizing legacy bare Paseo Claude IDs). */
export function canonicalProbeModel(provider: ModelProvider, model?: string): string {
  const trimmed = model?.trim();
  if (!trimmed) return '';
  if (provider === 'paseo') {
    const parsed = parsePaseoModel(trimmed);
    return formatPaseoModel(parsed.provider, parsed.model);
  }
  return trimmed;
}

function findCatalogModel(provider: ModelProvider, models: readonly CatalogModel[], id: string): CatalogModel | undefined {
  return models.find((entry) => (provider === 'paseo' ? samePaseoModel(entry.id, id) : entry.id === id));
}

function toProbeModel(provider: ModelProvider, models: readonly CatalogModel[], id: string): CatalogModel {
  const matched = findCatalogModel(provider, models, id);
  return { id, label: matched?.label ?? id, ...(matched?.group ? { group: matched.group } : {}) };
}

/** Picks a fast, tool-capable default probe model from a provider's catalog when no explicit/configured model applies. */
export function pickFastProbeModel(provider: ModelProvider, models: readonly CatalogModel[]): CatalogModel | undefined {
  if (models.length === 0) return undefined;
  const candidates = provider === 'custom'
    ? models.filter((entry) => !NON_CHAT_PROBE_MODEL.test(entry.id))
    : models;
  const pool = candidates.length > 0 ? candidates : models;
  for (const pattern of FAST_PROBE_PATTERNS[provider]) {
    const hit = pool.find((entry) => pattern.test(entry.id));
    if (hit) return hit;
  }
  return pool[0];
}

/**
 * Resolves which model a provider test targets, shared identically between server execution and UI previews:
 * 1. Explicit `model` (even if the catalog is empty, e.g. custom endpoints without `/models`),
 * 2. First configured analysis role using `provider`,
 * 3. For `paseo`, the configured Steward model if present in Paseo's ready catalog,
 * 4. A fast chat+tool fallback from the catalog.
 */
export function resolveProbeModel(input: {
  provider: ModelProvider;
  model?: string;
  models: readonly CatalogModel[];
  selections?: readonly ModelSelection[];
  steward?: StewardModel;
}): CatalogModel | undefined {
  const explicit = input.model?.trim();
  if (explicit) return toProbeModel(input.provider, input.models, explicit);
  const roleSelection = input.selections?.find((selection) => selection.provider === input.provider);
  if (roleSelection) return toProbeModel(input.provider, input.models, roleSelection.model);
  if (input.provider === 'paseo' && input.steward) {
    const stewardId = formatPaseoModel(input.steward.provider, input.steward.model);
    const stewardEntry = findCatalogModel('paseo', input.models, stewardId);
    if (stewardEntry) return stewardEntry;
  }
  return pickFastProbeModel(input.provider, input.models);
}

/** Picks the best Paseo model to test within one Paseo sub-provider group (e.g. Claude, Codex, OpenCode, Antigravity). */
export function resolveGroupProbeModel(input: {
  group: string;
  models: readonly CatalogModel[];
  selections?: readonly ModelSelection[];
  steward?: StewardModel;
}): CatalogModel | undefined {
  const groupModels = input.models.filter((entry) => entry.group === input.group);
  if (groupModels.length === 0) return undefined;
  const roleMatch = input.selections?.find(
    (selection) => selection.provider === 'paseo' && groupModels.some((entry) => samePaseoModel(entry.id, selection.model)),
  );
  if (roleMatch) return toProbeModel('paseo', groupModels, roleMatch.model);
  if (input.steward) {
    const stewardId = formatPaseoModel(input.steward.provider, input.steward.model);
    const stewardMatch = findCatalogModel('paseo', groupModels, stewardId);
    if (stewardMatch) return stewardMatch;
  }
  return pickFastProbeModel('paseo', groupModels);
}

export const ANALYSIS_ROLE_LABEL = 'task-manager/role';


export function isAnalysisWorker(agent: { labels?: Record<string, string> }) {
  return agent.labels?.[ANALYSIS_ROLE_LABEL] === 'analysis';
}
