export const LLM_ROLES = ['digest', 'curate', 'restage'] as const;
export const CREDENTIAL_MODES = ['login', 'oauth_token', 'api_key'] as const;

export type StewardModel = { provider: 'claude'; model: string };

export const ANALYSIS_ROLE_LABEL = 'task-manager/role';
export type AnalysisExecutor = 'sdk' | 'paseo';

export function isAnalysisWorker(agent: { labels?: Record<string, string> }) {
  return agent.labels?.[ANALYSIS_ROLE_LABEL] === 'analysis';
}
