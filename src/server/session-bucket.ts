import type { AgentState } from '../shared/ingest-v2.ts';
import type { EffectiveStatus, SourceView } from './sources-repo.ts';

// What a session is waiting for, read from what Paseo itself reports and sorted by Paseo's own rule
// (`deriveAgentStateBucket` in @getpaseo/protocol), so a board built on it agrees with the Paseo sidebar: nothing here
// is a model's judgment. `review` is Paseo's `attention` bucket: the agent finished and the user has not opened it.

export type SessionBucket = 'needs_input' | 'failed' | 'review' | 'running' | 'done';

export type SessionState = {
  bucket: SessionBucket;
  /** `permission` or `question` when input is needed; the error's first line when failed; `finished` to review; `offline` when the source went silent. */
  reason: string | null;
  /** When the session entered this state, as far as Paseo or the center recorded it. */
  since: string | null;
};

/** Paseo's order of urgency: a session several observations disagree on shows the most urgent one. */
const URGENCY: SessionBucket[] = ['needs_input', 'failed', 'running', 'review', 'done'];
const REASON_CHARS = 120;

export type AgentFacts = Pick<SourceView, 'raw_status' | 'attention' | 'agent_state'>;

/**
 * One Paseo agent's bucket. Paseo's rule, with the two deliberate differences of Better Paseo's task board: a new
 * agent that is still initializing counts as running (loading a known agent's history also initializes it, with a
 * user message already there and no turn in flight: that one stays settled), and a settled agent that still carries
 * its last error is failed even after the user opened it, since the daemon keeps the error until the next turn (a
 * usage limit, a quota). Background work the agent left running counts as running, as in Paseo since 0.17.
 */
export function agentBucket(agent: AgentFacts): Pick<SessionState, 'bucket' | 'reason'> {
  const status = agent.raw_status;
  // A row an older collector wrote only has the summary string: `permission:<count>` or `error:<message>`.
  const state: AgentState = agent.agent_state ?? {
    pending_permissions: agent.attention?.startsWith('permission:') ? Number(agent.attention.slice('permission:'.length)) : 0,
    has_pending_question: false,
    requires_attention: false,
    attention_reason: null,
    attention_at: null,
    last_error: agent.attention?.startsWith('error:') ? agent.attention.slice('error:'.length) : null,
    last_user_message_at: null,
    has_active_turn: false,
    background_running: 0,
  };
  const failed = { bucket: 'failed' as const, reason: state.last_error?.trim().split('\n')[0].slice(0, REASON_CHARS) || 'error' };

  if (state.pending_permissions > 0 || state.attention_reason === 'permission') {
    return { bucket: 'needs_input', reason: state.has_pending_question ? 'question' : 'permission' };
  }
  if (status === 'error' || state.attention_reason === 'error') return failed;
  if (status === 'running' || state.background_running > 0) return { bucket: 'running', reason: null };
  const isRestoring = status === 'initializing' && state.last_user_message_at !== null && !state.has_active_turn;
  if (status === 'initializing' && !isRestoring && !state.requires_attention) return { bucket: 'running', reason: null };
  if (state.last_error && (status === 'idle' || status === 'closed' || isRestoring)) return failed;
  if (state.requires_attention) return { bucket: 'review', reason: 'finished' };
  return { bucket: 'done', reason: null };
}

/**
 * A session's bucket from every source's observation of it. Paseo keeps a closed agent on its board until it is
 * archived, so live and closed Paseo observations count; the most urgent wins. Running cannot be confirmed through a
 * source that went silent, so there it reads as done with reason `offline`; the other buckets wait for the user and
 * stay. A session no Paseo source shows (herdr only, or archived) follows the status the center already had.
 */
export function sessionState(
  session: { status_changed_at: string | null },
  effective: EffectiveStatus,
  observations: SourceView[],
): SessionState {
  let best: SessionState | null = null;
  for (const o of observations) {
    if (o.kind !== 'paseo' || !(o.lifecycle === 'live' || (o.lifecycle === 'ended' && o.end_reason === 'closed'))) continue;
    const derived = agentBucket(o);
    const isUnconfirmed = derived.bucket === 'running' && !o.fresh;
    const state: SessionState = {
      bucket: isUnconfirmed ? 'done' : derived.bucket,
      reason: isUnconfirmed ? 'offline' : derived.reason,
      since: (o.agent_state?.requires_attention ? o.agent_state.attention_at : null) ?? o.status_changed_at,
    };
    if (best === null || URGENCY.indexOf(state.bucket) < URGENCY.indexOf(best.bucket)) best = state;
  }
  if (best !== null) return best;
  const bucket: SessionBucket = effective === 'working' ? 'running' : effective === 'blocked' ? 'needs_input' : 'done';
  return { bucket, reason: null, since: session.status_changed_at };
}
