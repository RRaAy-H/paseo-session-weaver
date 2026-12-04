import { ContextAddressError, parseAddress, parseChapterAddress } from '../../../src/context/address.ts';

/** The base's screens. The old board keeps `board`, `project`, `session`, `turn` and `source` until it is retired. */
export const SCREENS = { home: 'base-home', review: 'base-review', project: 'base-project', record: 'base-record' } as const;

type Route<Screen extends keyof typeof SCREENS> = { screenId: (typeof SCREENS)[Screen]; params: Record<string, string> };

/** A project's page; `null` is the page of the sessions linked to no project, which has only the Sessions card. */
export function projectRoute(id: string | null): Route<'project'> {
  return { screenId: SCREENS.project, params: id === null ? {} : { id } };
}

/**
 * Where an evidence address opens: the record viewer, for everything `base.record` reads (a turn, one item of a turn,
 * a chapter, `chunk:`, `digest:`, `event:`, `question:`). `undefined` for anything else, a bare session address
 * included: a session is opened in Paseo or as its map, not as a record.
 */
export function recordRoute(address: string): Route<'record'> | undefined {
  const route = { screenId: SCREENS.record, params: { address } };
  if (parseChapterAddress(address) !== null || /^(?:event|question|chunk|digest):\S/.test(address)) return route;
  if (!address.startsWith('s:')) return undefined;
  try {
    return parseAddress(address).kind === 'session' ? undefined : route;
  } catch (error) {
    // A model may cite an address that was never valid; it is shown as text, not as a link.
    if (error instanceof ContextAddressError) return undefined;
    throw error;
  }
}

/** Where a bare session address (`s:<short>`) opens: its standalone Session Map screen. */
export function sessionMapRoute(address: string): Route<'record'> | undefined {
  if (!address.startsWith('s:')) return undefined;
  try {
    return parseAddress(address).kind === 'session' ? { screenId: SCREENS.record, params: { address } } : undefined;
  } catch (error) {
    if (error instanceof ContextAddressError) return undefined;
    throw error;
  }
}

/** Resolve any Steward/board citation address into a project or record screen route. */
export function boardAddressRoute(address: string): Route<'project' | 'record'> | undefined {
  if (/^p_[A-Za-z0-9_-]+$/.test(address)) return projectRoute(address);
  if (/^q_[A-Za-z0-9_-]+$/.test(address)) address = 'question:' + address;
  if (/^(?:question:q_[A-Za-z0-9_-]+|event:[1-9]\d*|(?:chunk|digest):[1-9]\d*(?:#L[1-9]\d*(?:-L[1-9]\d*)?)?)$/.test(address)) {
    return { screenId: SCREENS.record, params: { address } };
  }
  if (!address.startsWith('s:')) return;
  if (parseChapterAddress(address) !== null) return { screenId: SCREENS.record, params: { address } };
  try {
    parseAddress(address);
    return { screenId: SCREENS.record, params: { address } };
  } catch (error) {
    if (error instanceof ContextAddressError) return undefined;
    throw error;
  }
}
