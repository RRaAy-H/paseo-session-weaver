import type { PluginSvgIcon } from '@getpaseo/plugin';

import markUri from '../assets/icon-64.png';

/**
 * Monochrome brand mark mirroring `assets/icon.png` (interwoven strands converging into a focal milestone node),
 * sized to a crisp 24×24 Lucide-compatible grid for Paseo sidebar rows, panels, and Command Center items.
 */
export const SESSION_WEAVER_ICON: PluginSvgIcon = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><path d="M4.5 19.5C4.5 14.5 19.5 14 19.5 9.5C19.5 7.2 17.4 5.5 14.5 5"/><path d="M19.5 19.5C19.5 14.5 4.5 14 4.5 9.5C4.5 7.2 6.6 5.5 9.5 5"/></svg>',
};

/** Compact 64×64 RGBA data URI of the full-color Session Weaver app icon for in-app headers. */
export const SESSION_WEAVER_MARK_URI: string = markUri;
