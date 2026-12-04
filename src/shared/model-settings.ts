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

export const ANALYSIS_ROLE_LABEL = 'task-manager/role';


export function isAnalysisWorker(agent: { labels?: Record<string, string> }) {
  return agent.labels?.[ANALYSIS_ROLE_LABEL] === 'analysis';
}
