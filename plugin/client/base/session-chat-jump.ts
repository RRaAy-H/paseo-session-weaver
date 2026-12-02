// Scrolls the adjacent Paseo agent conversation (`[data-testid="agent-chat-scroll"]`) to the message matching a
// Session Map item/turn, without navigating the user away from the Paseo session window.
//
// Designed specifically for Paseo's web stream strategy (`strategy-web.tsx`):
// - Dispatches upward `WheelEvent` input evidence (`deltaY < 0`) before upward scroll adjustments so Paseo detaches
//   `followOutput` cleanly and re-arms `historyStartPagination` from `dormant` -> `ready`.
// - Detects `[data-testid="load-older-history-spinner"]` and `[data-testid="older-history-slot"]` so we wait for
//   real async daemon fetches (`fetch_agent_timeline_request`) instead of bailing out on the spinner mount.
// - Sweeps through `@tanstack/react-virtual` viewport windows (including newly prepended regions shifted above
//   Paseo's reading anchor after an older page loads) so virtualized rows mount and match reliably.

export const CHAT_SCROLL_SELECTOR = '[data-testid="agent-chat-scroll"]';
const OLDER_SLOT_SELECTOR = '[data-testid="older-history-slot"]';
const OLDER_SPINNER_SELECTOR = '[data-testid="load-older-history-spinner"]';
const IGNORED_SELECTOR = 'input, textarea, svg, script, style, [aria-hidden="true"]';
const BLOCK_SELECTOR = 'div, p, li, td, th, pre, h1, h2, h3, h4, h5, h6, blockquote';
const LOAD_EARLIER_PATTERN = /^(?:load|show)\s+(?:earlier|older|more|previous)|retry|加载更早|显示更早|重试/i;
const SUBAGENT_CALLBACK_PATTERN = /^agent\s+[0-9a-f-]{8,}\b.*\bfinished\.?$/i;

const STRONG_MIN_WEIGHT = 14;
const WEAK_MIN_CHARS = 3;
const MAX_NEEDLE_CHARS = 64;
const SHORT_SLICE_CHARS = 30;
const MAX_LOAD_PAGES = 25;
const MAX_LOCAL_SWEEP_STEPS = 48;
// Keep local sweeps just below Paseo's HISTORY_START_THRESHOLD_PX (96px) so `requestOlderPage` cleanly owns
// recording `prevHeight` before crossing the threshold to fetch the next older page.
const HISTORY_SWEEP_STOP_PX = 104;
const SPINNER_APPEAR_WAIT_MS = 650;
const SPINNER_LOAD_TIMEOUT_MS = 8000;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

/** Information weight of a compact needle: CJK ideographs count as 2 units so concise 7+ char Chinese prompts stay strong. */
export function effectiveAnchorWeight(compact: string): number {
  let weight = 0;
  for (const ch of compact) weight += CJK_RE.test(ch) ? 2 : 1;
  return weight;
}

export type TurnRecordItem = {
  kind: string;
  text: string;
  tool?: { name: string; input: string } | null;
};

export type TurnAnchor = {
  normalized: string;
  compact: string;
  strong: boolean;
  source: 'user' | 'assistant' | 'tool' | 'summary';
};

export type TurnJumpOutcome =
  | { status: 'jumped'; matchedText: string }
  | { status: 'not_found'; reason: 'no_chat' | 'no_record' | 'not_in_chat' }
  | { status: 'aborted' };

/** Normalises text from either stored Markdown or rendered DOM into a common lowercase form for substring matching. */
export function normalizeForMatch(raw: string): string {
  return raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Whitespace-stripped lowercase form used as a secondary check when inline spans alter spacing around CJK/code. */
export function compactForMatch(normalized: string): string {
  return normalized.replace(/\s+/g, '');
}

/** Strips Markdown syntax and bare URLs (which plugins like Better Paseo may replace with page titles) from one line. */
function cleanMarkdownLine(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed === '' || /^```/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed) || /^<\/?[a-zA-Z][\w-]*[^>]*>$/.test(trimmed)) {
    return [];
  }
  const stripped = trimmed
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>+\s*/, '')
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]+/g, '')
    .replace(/<\/?[a-zA-Z][\w-]*[^>]*>/g, ' ');

  // Bare URLs may be rendered as title chips in chat; extract clean text segments around URLs.
  const withoutUrls = stripped.split(/https?:\/\/\S+/g).map(normalizeForMatch).filter((part) => part.length > 0);
  if (withoutUrls.length > 0) return withoutUrls;
  const full = normalizeForMatch(stripped);
  return full.length > 0 ? [full] : [];
}

/** Slices a cleaned line into resilient matching needles (full/leading phrase plus a shorter prefix for long lines). */
function needlesFromLine(cleaned: string): string[] {
  const results: string[] = [];
  if (cleaned.length <= MAX_NEEDLE_CHARS) {
    results.push(cleaned);
    if (cleaned.length > SHORT_SLICE_CHARS + 10) results.push(cleaned.slice(0, SHORT_SLICE_CHARS).trim());
    return results;
  }
  results.push(cleaned.slice(0, MAX_NEEDLE_CHARS).trim());
  results.push(cleaned.slice(0, SHORT_SLICE_CHARS).trim());
  return results;
}

/**
 * Builds direct item-level anchors from server-extracted `match_texts` (and optional display fallback) so clicking
 * any Level-2 node scrolls straight to THAT specific user prompt, final output, tool outcome, subagent, or question
 * without falling back to the start of a 200-item turn.
 */
export function buildDirectAnchors(
  matchTexts: readonly string[],
  source: TurnAnchor['source'] = 'assistant',
  fallbackText?: string,
): TurnAnchor[] {
  const strong: TurnAnchor[] = [];
  const weak: TurnAnchor[] = [];
  const seen = new Set<string>();

  const push = (raw: string, anchorSource: TurnAnchor['source']): void => {
    for (const part of cleanMarkdownLine(raw)) {
      for (const needle of needlesFromLine(part)) {
        const normalized = normalizeForMatch(needle);
        const compact = compactForMatch(normalized);
        if (compact.length < 2 || seen.has(compact)) continue;
        seen.add(compact);
        const isStrong = effectiveAnchorWeight(compact) >= STRONG_MIN_WEIGHT;
        (isStrong ? strong : weak).push({ normalized, compact, strong: isStrong, source: anchorSource });
      }
    }
  };

  for (const text of matchTexts) push(text, source);
  if (fallbackText) push(fallbackText, 'summary');
  return [...strong, ...weak];
}

/**
 * Builds prioritised plain-text anchors from a turn's stored items so the live Paseo chat DOM can be matched
 * reliably across default, Better Paseo, and Beautiful Chat renderers.
 *
 * Order: strong user phrases (>= 14 weight) -> strong assistant phrases (non-boilerplate first) ->
 * weak user phrases -> weak assistant phrases -> tool inputs -> optional summary fallback.
 */
export function buildTurnAnchors(items: readonly TurnRecordItem[], fallbackSummary?: string): TurnAnchor[] {
  const strongUser: TurnAnchor[] = [];
  const strongAssistant: TurnAnchor[] = [];
  const strongCallback: TurnAnchor[] = [];
  const weakUser: TurnAnchor[] = [];
  const weakAssistant: TurnAnchor[] = [];
  const toolAnchors: TurnAnchor[] = [];
  const summaryAnchors: TurnAnchor[] = [];
  const seen = new Set<string>();

  const push = (bucket: TurnAnchor[], text: string, source: TurnAnchor['source'], strong: boolean): void => {
    const normalized = normalizeForMatch(text);
    const compact = compactForMatch(normalized);
    if (compact.length < WEAK_MIN_CHARS || seen.has(compact)) return;
    seen.add(compact);
    bucket.push({ normalized, compact, strong, source });
  };

  for (const item of items) {
    if (item.tool) {
      const input = normalizeForMatch(item.tool.input ?? '');
      if (compactForMatch(input).length >= 10) {
        for (const needle of needlesFromLine(input)) {
          if (compactForMatch(needle).length >= 10) push(toolAnchors, needle, 'tool', false);
        }
      }
      continue;
    }
    if (item.kind !== 'user' && item.kind !== 'assistant') continue;
    const isCallback = item.kind === 'assistant' && SUBAGENT_CALLBACK_PATTERN.test(item.text.trim().split('\n')[0] ?? '');
    const lines = item.text.split(/\r?\n/);
    let lineBudget = 6;
    for (const rawLine of lines) {
      if (lineBudget <= 0) break;
      const parts = cleanMarkdownLine(rawLine);
      if (parts.length === 0) continue;
      lineBudget -= 1;
      for (const part of parts) {
        for (const needle of needlesFromLine(part)) {
          const compactWeight = effectiveAnchorWeight(compactForMatch(needle));
          const isStrong = compactWeight >= STRONG_MIN_WEIGHT;
          if (item.kind === 'user') {
            push(isStrong ? strongUser : weakUser, needle, 'user', isStrong);
          } else if (isCallback) {
            push(isStrong ? strongCallback : weakAssistant, needle, 'assistant', isStrong);
          } else {
            push(isStrong ? strongAssistant : weakAssistant, needle, 'assistant', isStrong);
          }
        }
      }
    }
  }

  if (fallbackSummary) {
    for (const part of cleanMarkdownLine(fallbackSummary)) {
      for (const needle of needlesFromLine(part)) {
        if (compactForMatch(needle).length >= 8) push(summaryAnchors, needle, 'summary', false);
      }
    }
  }

  return [...strongUser, ...strongAssistant, ...strongCallback, ...weakUser, ...weakAssistant, ...toolAnchors, ...summaryAnchors];
}

function isVisible(element: Element): boolean {
  if (element.getClientRects().length === 0) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function visibleChats(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(CHAT_SCROLL_SELECTOR)).filter(isVisible);
}

function isDomElement(value: unknown): value is HTMLElement {
  return Boolean(value && typeof value === 'object' && 'getBoundingClientRect' in value && 'parentElement' in value);
}

/** Finds the nearest pane container holding an agent's composer pill and its single visible chat scroll container. */
function findAgentPane(pillElement: HTMLElement): { pane: HTMLElement; chat: HTMLElement } | null {
  if (!pillElement.isConnected || !isVisible(pillElement)) return null;
  for (let current: Element | null = pillElement.parentElement; current; current = current.parentElement) {
    const chats = visibleChats(current);
    if (chats.length === 1) return { pane: current as HTMLElement, chat: chats[0]! };
    if (chats.length > 1) return null;
  }
  return null;
}

/**
 * Detects which agent in a workspace is currently active in Paseo's web DOM:
 *   1. If `document.activeElement` sits inside one visible agent pane (outside `panelElement`), returns that agent.
 *   2. If exactly one mounted composer pill in this workspace is visible on screen, returns that agent (handles
 *      tabbed multi-agent workspaces immediately on every tab switch).
 *   3. If `window.location.href` contains a whole-segment match for one of the workspace's agent IDs, returns it.
 */
export function detectActiveAgentInDom(
  agentIds: readonly string[],
  pillElements: ReadonlyArray<{ agentId: string; element: unknown }>,
  panelElement: HTMLElement | null,
): string | null {
  if (typeof document === 'undefined') return null;

  const visiblePills: Array<{ agentId: string; element: HTMLElement }> = [];
  for (const entry of pillElements) {
    if (isDomElement(entry.element) && entry.element.isConnected && isVisible(entry.element)) {
      visiblePills.push({ agentId: entry.agentId, element: entry.element });
    }
  }

  // 1. Focus inside a visible agent pane (disambiguates split-view workspaces with 2+ visible agent panes).
  const activeEl = document.activeElement;
  if (activeEl && (!panelElement || !panelElement.contains(activeEl))) {
    for (const { agentId, element } of visiblePills) {
      const found = findAgentPane(element);
      if (found && found.pane.contains(activeEl)) return agentId;
    }
  }

  // 2. Single visible agent pane in this workspace (standard multi-tab workspace).
  if (visiblePills.length === 1) return visiblePills[0]!.agentId;

  // 3. URL segment match (e.g. `/agents/<agentId>` or `?p.agent=<agentId>`).
  if (typeof window !== 'undefined' && window.location?.href) {
    const href = window.location.href;
    for (const agentId of agentIds) {
      if (agentId.length < 4) continue;
      const escaped = agentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|[/?=&#])${escaped}(?:$|[/?=&#])`).test(href)) return agentId;
    }
  }

  return null;
}

/** Observes visibility transitions of a mounted composer pill on web (catches display:none tab switches). */
export function observePillVisibility(element: unknown, onChange: () => void): () => void {
  if (!isDomElement(element) || typeof IntersectionObserver === 'undefined') return () => {};
  let lastVisible: boolean | undefined;
  const observer = new IntersectionObserver((entries) => {
    const nextVisible = entries.some((entry) => entry.isIntersecting);
    if (nextVisible !== lastVisible) {
      lastVisible = nextVisible;
      onChange();
    }
  });
  observer.observe(element);
  return () => observer.disconnect();
}

/** Subscribes to passive web focus/navigation events while the workspace Session Map panel is mounted. */
export function subscribeActiveAgentDomEvents(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let queued = false;
  const schedule = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      onChange();
    });
  };
  document.addEventListener('focusin', schedule, true);
  document.addEventListener('pointerdown', schedule, true);
  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);
  return () => {
    document.removeEventListener('focusin', schedule, true);
    document.removeEventListener('pointerdown', schedule, true);
    window.removeEventListener('popstate', schedule);
    window.removeEventListener('hashchange', schedule);
  };
}

/**
 * Finds the visible Paseo `[data-testid="agent-chat-scroll"]` belonging to the active agent pane.
 * Prefers climbing from `agentAnchorElement` (that agent's own composer pill) so split-pane workspaces always target
 * the exact active agent's chat, then falls back to climbing from `panelElement`.
 */
export function findChatScrollContainer(
  panelElement: HTMLElement | null,
  agentAnchorElement?: unknown,
): HTMLElement | null {
  if (typeof document === 'undefined' || typeof NodeFilter === 'undefined') return null;

  if (isDomElement(agentAnchorElement)) {
    const exact = findAgentPane(agentAnchorElement);
    if (exact) return exact.chat;
  }

  const pickClosest = (chats: HTMLElement[]): HTMLElement | null => {
    if (chats.length === 0) return null;
    if (chats.length === 1 || !panelElement) return chats[0] ?? null;
    const panelRect = panelElement.getBoundingClientRect();
    let best = chats[0]!;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const chat of chats) {
      const rect = chat.getBoundingClientRect();
      const leftGap = Math.abs(rect.right - panelRect.left);
      const rightGap = Math.abs(panelRect.right - rect.left);
      const score = Math.min(leftGap, rightGap + 40);
      if (score < bestScore) {
        bestScore = score;
        best = chat;
      }
    }
    return best;
  };

  for (let current: Element | null = panelElement; current; current = current.parentElement) {
    if (current.matches(CHAT_SCROLL_SELECTOR) && isVisible(current)) return current as HTMLElement;
    const chats = visibleChats(current);
    if (chats.length > 0) return pickClosest(chats);
  }

  const all = visibleChats(document);
  return all.length === 1 ? (all[0] ?? null) : null;
}

function isOverflowScrollable(el: HTMLElement): boolean {
  if (typeof getComputedStyle !== 'function') return true;
  const oy = getComputedStyle(el).overflowY;
  return oy === 'auto' || oy === 'scroll' || oy === 'overlay';
}

/** Returns `chat` itself when scrollable, otherwise its largest scrollable descendant. */
function resolveScrollElement(chat: HTMLElement): HTMLElement {
  if (chat.scrollHeight > chat.clientHeight + 4 && isOverflowScrollable(chat)) return chat;
  let best = chat;
  let bestSpan = 0;
  for (const child of Array.from(chat.querySelectorAll<HTMLElement>('div'))) {
    const span = child.scrollHeight - child.clientHeight;
    if (span > bestSpan + 8 && isVisible(child) && isOverflowScrollable(child)) {
      best = child;
      bestSpan = span;
    }
  }
  return best;
}

type TextBlock = {
  element: HTMLElement;
  normalized: string;
  compact: string;
};

/** Collects visible leaf text blocks in reading order inside `chat`, joining inline spans per block. */
function collectVisibleBlocks(chat: HTMLElement): TextBlock[] {
  const groups = new Map<HTMLElement, string[]>();
  const doc = chat.ownerDocument;
  const walker = doc.createTreeWalker(chat, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !(node.nodeValue ?? '').trim()) continue;
    if (parent.closest(IGNORED_SELECTOR) || !isVisible(parent)) continue;
    const block = (parent.closest(BLOCK_SELECTOR) as HTMLElement | null) ?? chat;
    const parts = groups.get(block) ?? [];
    parts.push(node.nodeValue ?? '');
    groups.set(block, parts);
  }
  const blocks: TextBlock[] = [];
  for (const [element, parts] of groups.entries()) {
    const normalized = normalizeForMatch(parts.join(''));
    if (normalized === '') continue;
    blocks.push({ element, normalized, compact: compactForMatch(normalized) });
  }
  return blocks;
}

/**
 * Searches `chat`'s currently rendered text blocks for the highest-priority anchor.
 * When multiple blocks match the same anchor, picks the one whose reading position is closest to `turnRatio`.
 */
export function findBestMatchInChat(
  chat: HTMLElement,
  anchors: readonly TurnAnchor[],
  turnRatio: number,
): { element: HTMLElement; matchedText: string } | null {
  if (anchors.length === 0) return null;
  const blocks = collectVisibleBlocks(chat);
  if (blocks.length === 0) return null;

  const pickByRatio = (indices: number[]): number => {
    if (indices.length === 1) return indices[0]!;
    const denom = Math.max(1, blocks.length - 1);
    let bestIndex = indices[0]!;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const index of indices) {
      const dist = Math.abs(index / denom - turnRatio);
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = index;
      }
    }
    return bestIndex;
  };

  for (const anchor of anchors) {
    const hits: number[] = [];
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i]!;
      if (block.normalized.includes(anchor.normalized)) {
        hits.push(i);
      } else if (anchor.strong && effectiveAnchorWeight(anchor.compact) >= STRONG_MIN_WEIGHT && block.compact.includes(anchor.compact)) {
        hits.push(i);
      }
    }
    if (hits.length > 0) {
      const chosen = blocks[pickByRatio(hits)]!;
      return { element: chosen.element, matchedText: anchor.normalized };
    }
  }
  return null;
}

/**
 * Dispatches upward wheel input evidence on `scroller` so Paseo's `strategy-web.tsx` recognises intentional upward
 * navigation (detaching `followOutput` and re-arming `historyStartPagination` when near the top).
 */
function signalUpwardUserIntent(scroller: HTMLElement): void {
  if (typeof WheelEvent === 'function') {
    scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, deltaMode: 0, bubbles: true, cancelable: true }));
  }
}

function setScrollTopWithIntent(scroller: HTMLElement, top: number): void {
  const clamped = Math.max(0, Math.min(top, Math.max(0, scroller.scrollHeight - scroller.clientHeight)));
  if (clamped < scroller.scrollTop - 0.5) {
    signalUpwardUserIntent(scroller);
  }
  scroller.scrollTop = clamped;
  scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
}

/** Scrolls `element` into the centre of the Paseo chat viewport (detaching follow-output if needed) and highlights it. */
export function scrollAndHighlight(element: HTMLElement, scroller?: HTMLElement): void {
  if (scroller) {
    // Detach bottom-following if the matched element sits above the bottom of the scroll viewport.
    const scrollerRect = scroller.getBoundingClientRect();
    const elemRect = element.getBoundingClientRect();
    if (elemRect.bottom < scrollerRect.bottom - 32 || scroller.scrollTop < scroller.scrollHeight - scroller.clientHeight - 32) {
      signalUpwardUserIntent(scroller);
    }
  }
  element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (typeof element.animate === 'function') {
    element.animate(
      [
        { boxShadow: '0 0 0 2px rgba(96, 165, 250, 0.9)', backgroundColor: 'rgba(96, 165, 250, 0.16)', borderRadius: '6px' },
        { boxShadow: '0 0 0 2px rgba(96, 165, 250, 0.9)', backgroundColor: 'rgba(96, 165, 250, 0.16)', borderRadius: '6px', offset: 0.6 },
        { boxShadow: '0 0 0 0 rgba(96, 165, 250, 0)', backgroundColor: 'transparent', borderRadius: '6px' },
      ],
      { duration: 1600, easing: 'ease-out' },
    );
  }
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function waitFrames(count: number, signal: AbortSignal): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return waitMs(count * 20, signal);
  return new Promise((resolve) => {
    let remaining = count;
    const step = () => {
      if (signal.aborted || remaining <= 0) return resolve();
      remaining -= 1;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function isOlderSpinnerVisible(chat: HTMLElement): boolean {
  const spinner = chat.querySelector(OLDER_SPINNER_SELECTOR);
  return spinner !== null && isVisible(spinner);
}

function clickOlderSlotOrButton(chat: HTMLElement): boolean {
  // Paseo renders a Retry button inside `[data-testid="older-history-slot"]` if an older fetch failed.
  const slotButton = chat.querySelector<HTMLElement>(`${OLDER_SLOT_SELECTOR} button, ${OLDER_SLOT_SELECTOR} [role="button"]`);
  if (slotButton && isVisible(slotButton)) {
    slotButton.click();
    return true;
  }
  const chatTop = chat.getBoundingClientRect().top;
  for (const el of Array.from(chat.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
    if (!isVisible(el)) continue;
    if (el.getBoundingClientRect().top > chatTop + 200) continue;
    const label = (el.textContent ?? '').trim();
    if (label !== '' && LOAD_EARLIER_PATTERN.test(label)) {
      el.click();
      return true;
    }
  }
  return false;
}

function topRowFingerprint(chat: HTMLElement): string {
  const firstRow = chat.querySelector<HTMLElement>('[data-history-row-id]');
  if (firstRow) return `row:${firstRow.getAttribute('data-history-row-id') ?? ''}:${firstRow.getAttribute('data-index') ?? ''}`;
  const blocks = collectVisibleBlocks(chat);
  return blocks.slice(0, 2).map((b) => b.compact.slice(0, 36)).join('|');
}

/**
 * Sweeps `scroller` through `[fromTop .. toTop]` in ~85%-viewport steps so `@tanstack/react-virtual` mounts every
 * virtualised row in that band and checks `findBestMatchInChat` at each window.
 */
async function sweepRange(input: {
  chat: HTMLElement;
  scroller: HTMLElement;
  anchors: readonly TurnAnchor[];
  turnRatio: number;
  fromTop: number;
  toTop: number;
  maxSteps: number;
  signal: AbortSignal;
}): Promise<{ element: HTMLElement; matchedText: string } | null> {
  const { chat, scroller, anchors, turnRatio, fromTop, toTop, maxSteps, signal } = input;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const start = Math.max(0, Math.min(fromTop, maxScroll));
  const end = Math.max(0, Math.min(toTop, maxScroll));
  const step = Math.max(220, Math.round(scroller.clientHeight * 0.85));
  const direction = end >= start ? 1 : -1;
  const distance = Math.abs(end - start);
  const steps = Math.min(maxSteps, Math.max(1, Math.ceil(distance / step)));

  for (let i = 0; i <= steps; i += 1) {
    if (signal.aborted) return null;
    const targetTop = i === steps ? end : Math.round(start + direction * Math.min(distance, i * step));
    setScrollTopWithIntent(scroller, targetTop);
    await waitFrames(2, signal);
    await waitMs(24, signal);
    if (signal.aborted) return null;
    const hit = findBestMatchInChat(chat, anchors, turnRatio);
    if (hit) return hit;
  }
  return null;
}

/**
 * Triggers Paseo's older-history pagination at `scrollTop === 0` using real upward `WheelEvent` evidence, then waits
 * for the async daemon fetch (`[data-testid="load-older-history-spinner"]` or scrollHeight/top-row growth) to settle.
 */
async function requestOlderPage(input: {
  chat: HTMLElement;
  scroller: HTMLElement;
  signal: AbortSignal;
}): Promise<{ loaded: boolean; addedHeight: number; newScrollTop: number }> {
  const { chat, scroller, signal } = input;
  const prevHeight = scroller.scrollHeight;
  const prevTopFp = topRowFingerprint(chat);

  const triggerAtTop = async () => {
    if (scroller.scrollTop > 1) {
      setScrollTopWithIntent(scroller, 0);
      await waitFrames(1, signal);
    }
    // Directly satisfies Paseo's `markUpwardViewportInput` at scrollTop <= 1 -> `rearmHistoryStartFromUserIntent()`.
    signalUpwardUserIntent(scroller);
    clickOlderSlotOrButton(chat);
  };

  await triggerAtTop();
  if (signal.aborted) return { loaded: false, addedHeight: 0, newScrollTop: scroller.scrollTop };

  let sawSpinner = isOlderSpinnerVisible(chat);
  let grew = false;
  let retryNudged = false;
  const startedAt = Date.now();

  while (!signal.aborted) {
    await waitMs(60, signal);
    if (signal.aborted) break;

    const nowSpinner = isOlderSpinnerVisible(chat);
    if (nowSpinner) sawSpinner = true;

    const heightDelta = scroller.scrollHeight - prevHeight;
    const fpChanged = topRowFingerprint(chat) !== prevTopFp;
    const anchorShifted = scroller.scrollTop > 40 && heightDelta > 20;
    if (heightDelta > 20 || fpChanged || anchorShifted) {
      grew = true;
    }

    const elapsed = Date.now() - startedAt;

    // If a load started (spinner seen) and now finished (spinner gone) with new content, settle 2 frames and return.
    if (grew && !nowSpinner) {
      await waitFrames(2, signal);
      await waitMs(40, signal);
      return { loaded: true, addedHeight: Math.max(0, scroller.scrollHeight - prevHeight), newScrollTop: scroller.scrollTop };
    }

    // Spinner appeared and disappeared with no height growth (rare: empty page or failed fetch).
    if (sawSpinner && !nowSpinner && elapsed > 300) {
      if (clickOlderSlotOrButton(chat) && elapsed < SPINNER_LOAD_TIMEOUT_MS / 2) {
        sawSpinner = isOlderSpinnerVisible(chat);
        continue;
      }
      return { loaded: false, addedHeight: 0, newScrollTop: scroller.scrollTop };
    }

    // No spinner and no growth yet: try one clean down->up scroll gesture in case Paseo needed an upward delta.
    if (!sawSpinner && !grew && !retryNudged && elapsed >= 280) {
      retryNudged = true;
      if (scroller.scrollHeight > scroller.clientHeight + 80) {
        setScrollTopWithIntent(scroller, 120);
        await waitFrames(2, signal);
        if (signal.aborted) break;
      }
      await triggerAtTop();
      continue;
    }

    if (!sawSpinner && !grew && elapsed >= SPINNER_APPEAR_WAIT_MS) {
      return { loaded: false, addedHeight: 0, newScrollTop: scroller.scrollTop };
    }
    if (elapsed >= SPINNER_LOAD_TIMEOUT_MS) {
      return { loaded: grew, addedHeight: Math.max(0, scroller.scrollHeight - prevHeight), newScrollTop: scroller.scrollTop };
    }
  }

  return { loaded: false, addedHeight: 0, newScrollTop: scroller.scrollTop };
}

/**
 * Locates an item/turn in the adjacent Paseo chat scroll container and scrolls smoothly to it.
 *
 * Strategy:
 * 0. Immediate search of the currently mounted DOM (0ms, zero scroll jitter for visible rows).
 * 1. Virtualization probe at `maxScroll * turnRatio` for already-loaded long chats.
 * 2. Upward sweep through already-loaded virtualised history from current position to top (`scrollTop = 0`).
 * 3. Progressive older-history pagination (up to 25 async pages using Paseo's upward wheel-input trigger + spinner
 *    observer), sweeping through EACH newly prepended band `[newScrollTop .. 0]` as it arrives.
 * 4. Downward sweep from `originalScrollTop` to bottom (in case user was reading older history and clicked a recent node).
 * Restores the original scroll position if nothing can be matched.
 */
export async function jumpToTurnInChat(input: {
  panelElement: HTMLElement | null;
  agentAnchorElement?: unknown;
  anchors: readonly TurnAnchor[];
  turnRatio: number;
  signal: AbortSignal;
}): Promise<TurnJumpOutcome> {
  const { panelElement, agentAnchorElement, anchors, turnRatio, signal } = input;
  if (signal.aborted) return { status: 'aborted' };

  const chat = findChatScrollContainer(panelElement, agentAnchorElement);
  if (!chat) return { status: 'not_found', reason: 'no_chat' };
  if (anchors.length === 0) return { status: 'not_found', reason: 'no_record' };

  const scroller = resolveScrollElement(chat);

  // Pass 0: Check currently mounted DOM first.
  const immediate = findBestMatchInChat(chat, anchors, turnRatio);
  if (immediate) {
    scrollAndHighlight(immediate.element, scroller);
    return { status: 'jumped', matchedText: immediate.matchedText };
  }

  const originalScrollTop = scroller.scrollTop;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const canPaginateUp = chat.querySelector(OLDER_SLOT_SELECTOR) !== null || maxScroll > 10;
  if (!canPaginateUp) return { status: 'not_found', reason: 'not_in_chat' };

  // Pass 1: Fast probe near estimated position if already-loaded content is tall.
  if (maxScroll > scroller.clientHeight * 1.5) {
    const probeTop = Math.round(maxScroll * turnRatio);
    setScrollTopWithIntent(scroller, probeTop);
    await waitFrames(2, signal);
    await waitMs(40, signal);
    if (signal.aborted) return { status: 'aborted' };
    const probed = findBestMatchInChat(chat, anchors, turnRatio);
    if (probed) {
      scrollAndHighlight(probed.element, scroller);
      return { status: 'jumped', matchedText: probed.matchedText };
    }
  }

  // Pass 2: Sweep upward through already-loaded virtualised history down to just before Paseo's auto-load threshold.
  if (maxScroll > 10) {
    const localUp = await sweepRange({
      chat, scroller, anchors, turnRatio,
      fromTop: Math.min(originalScrollTop, maxScroll),
      toTop: Math.min(HISTORY_SWEEP_STOP_PX, maxScroll),
      maxSteps: MAX_LOCAL_SWEEP_STEPS,
      signal,
    });
    if (signal.aborted) return { status: 'aborted' };
    if (localUp) {
      scrollAndHighlight(localUp.element, scroller);
      return { status: 'jumped', matchedText: localUp.matchedText };
    }
  }

  // Pass 3: Load older pages from Paseo's daemon one page at a time, scanning each newly prepended region.
  for (let page = 0; page < MAX_LOAD_PAGES; page += 1) {
    if (signal.aborted) return { status: 'aborted' };
    const { loaded, addedHeight, newScrollTop } = await requestOlderPage({ chat, scroller, signal });
    if (signal.aborted) return { status: 'aborted' };
    if (!loaded) break;

    // Paseo shifts `scrollTop` down by ~addedHeight to preserve the reading anchor; sweep the newly loaded band above it!
    const scanStart = Math.max(newScrollTop, addedHeight);
    const hitInNewPage = await sweepRange({
      chat, scroller, anchors, turnRatio,
      fromTop: scanStart,
      toTop: Math.min(HISTORY_SWEEP_STOP_PX, scanStart),
      maxSteps: MAX_LOCAL_SWEEP_STEPS,
      signal,
    });
    if (signal.aborted) return { status: 'aborted' };
    if (hitInNewPage) {
      scrollAndHighlight(hitInNewPage.element, scroller);
      return { status: 'jumped', matchedText: hitInNewPage.matchedText };
    }
  }

  // Final check at the very top (`scrollTop = 0`) once all older pages have been exhausted, in case row 0 sits above 104px.
  if (scroller.scrollTop > 0) {
    setScrollTopWithIntent(scroller, 0);
    await waitFrames(2, signal);
    await waitMs(30, signal);
    if (signal.aborted) return { status: 'aborted' };
    const veryTop = findBestMatchInChat(chat, anchors, turnRatio);
    if (veryTop) {
      scrollAndHighlight(veryTop.element, scroller);
      return { status: 'jumped', matchedText: veryTop.matchedText };
    }
  }

  // Pass 4: If user was scrolled up reading old history and clicked a newer node below `originalScrollTop`, sweep down.
  const finalMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (originalScrollTop < finalMax - scroller.clientHeight * 0.5) {
    const localDown = await sweepRange({
      chat, scroller, anchors, turnRatio,
      fromTop: originalScrollTop,
      toTop: finalMax,
      maxSteps: MAX_LOCAL_SWEEP_STEPS,
      signal,
    });
    if (signal.aborted) return { status: 'aborted' };
    if (localDown) {
      scrollAndHighlight(localDown.element, scroller);
      return { status: 'jumped', matchedText: localDown.matchedText };
    }
  }

  // Nothing matched; restore the user's starting scroll position cleanly.
  if (!signal.aborted) setScrollTopWithIntent(scroller, originalScrollTop);
  return { status: 'not_found', reason: 'not_in_chat' };
}
