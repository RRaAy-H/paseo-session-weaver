import type { PluginButton, PluginButtonRegistration, PluginClientContext } from '@getpaseo/plugin/client';

// What the Session map panel and the record viewer compute for display, kept apart from their views so it can be
// tested: how a time and a stretch of turns are written, and the composer pill that follows Paseo's agents.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (value: number): string => String(value).padStart(2, '0');

/** A moment in the reader's time zone, as the mockups write it: `28 Nov 09:15`, with the year when it is not this one. */
export function stamp(at: string, now: number): string {
  const date = new Date(at);
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ' ' + date.getFullYear();
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * When a chapter ran: `28 Nov 09:15–17:30`, `22 Nov 11:05–24 Nov 16:20` across days, `30 Nov 09:40–now` while it is
 * open. `null` when its first turn has no time.
 */
export function timeSpan(startedAt: string | null, endedAt: string | null, isOpen: boolean, now: number): string | null {
  if (startedAt === null) return null;
  const start = stamp(startedAt, now);
  if (isOpen) return start + '–now';
  const end = endedAt === null ? start : stamp(endedAt, now);
  if (end === start) return start;
  const day = (text: string): string => text.slice(0, text.lastIndexOf(' '));
  return start + '–' + (day(end) === day(start) ? end.slice(end.lastIndexOf(' ') + 1) : end);
}

/** The number of the turn an address names: `44` for `s:9e3779b1#44` or `s:9e3779b1@studio#44.2`. */
export const turnOf = (address: string): number => Number.parseInt(address.split('#')[1], 10);

/** The turns a chapter covers: `turns 40–52`, or `turn 9` when it is one. */
export function turnSpan(firstTurn: string, lastTurn: string): string {
  const [first, last] = [turnOf(firstTurn), turnOf(lastTurn)];
  return first === last ? `turn ${first}` : `turns ${first}–${last}`;
}

type Agent = { id: string; workspaceId?: string | null };

/**
 * Puts `button` on the composer of every agent Paseo lists, and keeps it there as agents come, move workspace and go:
 * a pill belongs to one agent in one workspace. Returns what removes them all and stops following.
 */
export function followAgents(
  client: Pick<PluginClientContext, 'paseo' | 'addComposerPill'>, id: string, button: (agent: { agentId: string; workspaceId: string }) => PluginButton,
): () => void {
  const pills = new Map<string, { workspaceId: string; registration: PluginButtonRegistration }>();
  const lifetime = new AbortController();
  const remove = (agentId: string): void => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };
  const add = ({ id: agentId, workspaceId }: Agent): void => {
    // An agent still being created has no workspace yet, and an update can arrive after the cleanup.
    if (!workspaceId || lifetime.signal.aborted || pills.get(agentId)?.workspaceId === workspaceId) return;
    remove(agentId);
    pills.set(agentId, { workspaceId, registration: client.addComposerPill({ id, workspaceId, agentId, button: button({ agentId, workspaceId }) }) });
  };
  void client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal }).then(({ subscription }) => {
    subscription.subscribe({
      snapshot({ entries }) {
        const listed = new Set(entries.map(({ agent }) => agent.id));
        for (const agentId of [...pills.keys()]) if (!listed.has(agentId)) remove(agentId);
        for (const { agent } of entries) add(agent);
      },
      update(message) {
        if (message.type !== 'agent_update') return;
        if (message.payload.kind === 'remove') remove(message.payload.agentId);
        else add(message.payload.agent);
      },
    });
  }).catch((error: unknown) => {
    // The host went away or the plugin stopped; the pills come back with the next start.
    if (!lifetime.signal.aborted) console.error('Task Manager could not follow the agent list', error);
  });
  return () => {
    lifetime.abort();
    for (const agentId of [...pills.keys()]) remove(agentId);
  };
}
