import { parseAddress } from '../../src/context/address.ts';

type Destination = { screenId: 'project' | 'session' | 'turn' | 'source'; params: Record<string, string> };

/** Resolve board IDs independently of the current project. A global answer can cite several projects. */
export function boardAddressRoute(address: string): Destination | undefined {
  if (/^p_[A-Za-z0-9_-]+$/.test(address)) return { screenId: 'project', params: { id: address } };
  if (/^q_[A-Za-z0-9_-]+$/.test(address)) address = 'question:' + address;
  if (/^(?:[tmdb]_[A-Za-z0-9_-]+|question:q_[A-Za-z0-9_-]+|event:[1-9]\d*|(?:chunk|digest):[1-9]\d*(?:#L[1-9]\d*(?:-L[1-9]\d*)?)?)$/.test(address)) {
    return { screenId: 'source', params: { address } };
  }
  if (!address.startsWith('s:')) return;
  try {
    const parsed = parseAddress(address);
    if (parsed.kind === 'session') return { screenId: 'session', params: { address } };
    const params: Record<string, string> = { address: 's:' + parsed.session + '#' + parsed.turn };
    if (parsed.kind === 'item') params.item = address;
    return { screenId: 'turn', params };
  } catch { return; }
}
