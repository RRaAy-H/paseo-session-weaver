import { parseAddress, parseChapterAddress } from '../../src/context/address.ts';

import { projectRoute, SCREENS } from './base/address.ts';

type Destination = { screenId: typeof SCREENS.project | typeof SCREENS.record; params: Record<string, string> };

/** Resolve board IDs independently of the current project into the new base's project and record screens. */
export function boardAddressRoute(address: string): Destination | undefined {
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
  } catch { return; }
}
