// Scrolls the adjacent Paseo agent conversation (`[data-testid="agent-chat-scroll"]`) to the message matching a
// Session Map turn, without navigating the user away from the Paseo session window.
// Guarded behind DOM feature checks and `Platform.OS === 'web'` at the call site so native clients remain safe.

export const CHAT_SCROLL_SELECTOR = '[data-testid="agent-chat-scroll"]';
const IGNORED_SELECTOR = 'input, textarea, svg, script, style, [aria-hidden="true"]';
const BLOCK_SELECTOR = 'div, p, li, td, th, pre, h1, h2, h3, h4, h5, h6, blockquote';
const LOAD_EARLIER_PATTERN = /^(?:load|show)\s+(?:earlier|older|more|previous)|加载更早|显示更早/i;
const SUBAGENT_CALLBACK_PATTERN = /^agent\s+[0-9a-f-]{8,}\b.*\bfinished\.?$/i;

const STRONG_MIN_WEIGHT = 14;
const WEAK_MIN_CHARS = 3;
const MAX_NEEDLE_CHARS = 64;
const SHORT_SLICE_CHARS = 30;
const MAX_LOAD_PAGES = 16;
const MAX_VIRTUAL_SWEEP_STEPS = 14;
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
 * Order: strong user phrases (>= 14 non-space chars) -> strong assistant phrases (non-boilerplate first) ->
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
          const compactLen = effectiveAnchorWeight(compactForMatch(needle));
          const isStrong = compactLen >= STRONG_MIN_WEIGHT;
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

/**
 * Finds the visible Paseo `[data-testid="agent-chat-scroll"]` belonging to the same pane as `panelElement`.
 * Climbs ancestors until one holds a visible chat; if multiple chats sit side-by-side, chooses the one closest
 * to `panelElement` horizontally (preferring the chat immediately to the left of the Explorer sidebar).
 */
export function findChatScrollContainer(panelElement: HTMLElement | null): HTMLElement | null {
  if (typeof document === 'undefined' || typeof NodeFilter === 'undefined') return null;

  const pickClosest = (chats: HTMLElement[]): HTMLElement | null => {
    if (chats.length === 0) return null;
    if (chats.length === 1 || !panelElement) return chats[0] ?? null;
    const panelRect = panelElement.getBoundingClientRect();
    let best = chats[0]!;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const chat of chats) {
      const rect = chat.getBoundingClientRect();
      // Prefer a chat directly beside (left of) this panel, otherwise smallest horizontal gap.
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

/** Returns `chat` itself when scrollable, otherwise its largest scrollable descendant (for nested virtualizers). */
function resolveScrollElement(chat: HTMLElement): HTMLElement {
  if (chat.scrollHeight > chat.clientHeight + 8) return chat;
  let best = chat;
  let bestSpan = 0;
  for (const child of Array.from(chat.querySelectorAll<HTMLElement>('div'))) {
    const span = child.scrollHeight - child.clientHeight;
    if (span > bestSpan + 8 && isVisible(child)) {
      const overflowY = typeof getComputedStyle === 'function' ? getComputedStyle(child).overflowY : '';
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        best = child;
        bestSpan = span;
      }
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

/** Scrolls `element` into the centre of the Paseo chat viewport and plays a non-destructive focus pulse. */
export function scrollAndHighlight(element: HTMLElement): void {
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

/** Waits for `chat` to mutate (e.g. Paseo prepending earlier turns) and settle, or times out after `maxWaitMs`. */
function waitForChatUpdate(chat: HTMLElement, maxWaitMs: number, settleMs: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    let mutated = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(maxTimer);
      if (settleTimer !== undefined) clearTimeout(settleTimer);
      observer?.disconnect();
      signal.removeEventListener('abort', finish);
      resolve(mutated);
    };
    const maxTimer = setTimeout(finish, maxWaitMs);
    const observer = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
        mutated = true;
        if (settleTimer !== undefined) clearTimeout(settleTimer);
        settleTimer = setTimeout(finish, settleMs);
      })
      : null;
    observer?.observe(chat, { childList: true, subtree: true });
    signal.addEventListener('abort', finish, { once: true });
  });
}

function clickLoadEarlierIfPresent(chat: HTMLElement): boolean {
  const chatTop = chat.getBoundingClientRect().top;
  for (const el of Array.from(chat.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
    if (!isVisible(el)) continue;
    if (el.getBoundingClientRect().top > chatTop + 180) continue;
    const label = (el.textContent ?? '').trim();
    if (label !== '' && LOAD_EARLIER_PATTERN.test(label)) {
      el.click();
      return true;
    }
  }
  return false;
}

function firstTextFingerprint(chat: HTMLElement): string {
  const blocks = collectVisibleBlocks(chat);
  return blocks.slice(0, 3).map((b) => b.compact.slice(0, 40)).join('|');
}

function setScrollTopAndNotify(scroller: HTMLElement, top: number): void {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
}

/**
 * Locates a turn in the adjacent Paseo chat scroll container and scrolls smoothly to it.
 *
 * Strategy:
 * 0. Immediate search of the currently rendered DOM (zero scroll jitter for loaded turns).
 * 1. Virtualization probe at `maxScroll * turnRatio` for already-loaded long chats.
 * 2. Progressive scroll-to-top / load-earlier pagination (up to 10 pages) when Paseo has only loaded tail history.
 * 3. Bounded viewport sweep outward from `turnRatio` if a virtualized list mounted rows outside the first probe.
 * Restores the original scroll position if no match can be found.
 */
export async function jumpToTurnInChat(input: {
  panelElement: HTMLElement | null;
  anchors: readonly TurnAnchor[];
  turnRatio: number;
  signal: AbortSignal;
}): Promise<TurnJumpOutcome> {
  const { panelElement, anchors, turnRatio, signal } = input;
  if (signal.aborted) return { status: 'aborted' };

  const chat = findChatScrollContainer(panelElement);
  if (!chat) return { status: 'not_found', reason: 'no_chat' };
  if (anchors.length === 0) return { status: 'not_found', reason: 'no_record' };

  const immediate = findBestMatchInChat(chat, anchors, turnRatio);
  if (immediate) {
    scrollAndHighlight(immediate.element);
    return { status: 'jumped', matchedText: immediate.matchedText };
  }

  const scroller = resolveScrollElement(chat);
  const originalScrollTop = scroller.scrollTop;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (maxScroll <= 10) return { status: 'not_found', reason: 'not_in_chat' };

  // Pass 1: Probe estimated vertical position in case the list is virtualized with history already loaded.
  if (turnRatio < 0.92 && scroller.scrollHeight > scroller.clientHeight * 2.5) {
    setScrollTopAndNotify(scroller, Math.round(maxScroll * turnRatio));
    await waitMs(160, signal);
    if (signal.aborted) return { status: 'aborted' };
    const probed = findBestMatchInChat(chat, anchors, turnRatio);
    if (probed) {
      scrollAndHighlight(probed.element);
      return { status: 'jumped', matchedText: probed.matchedText };
    }
  }

  // Pass 2: Trigger Paseo's load-earlier history pagination at the top of the chat.
  for (let page = 0; page < MAX_LOAD_PAGES; page += 1) {
    if (signal.aborted) return { status: 'aborted' };
    const prevHeight = scroller.scrollHeight;
    const prevTop = firstTextFingerprint(chat);
    // Nudge away from 0 first on subsequent passes so edge-triggered onScroll listeners still fire.
    if (scroller.scrollTop <= 2 && scroller.scrollHeight > scroller.clientHeight + 20) {
      setScrollTopAndNotify(scroller, 24);
      await waitMs(32, signal);
      if (signal.aborted) return { status: 'aborted' };
    }
    const updatePromise = waitForChatUpdate(chat, 1000, 160, signal);
    setScrollTopAndNotify(scroller, 0);
    clickLoadEarlierIfPresent(chat);
    await updatePromise;
    if (signal.aborted) return { status: 'aborted' };

    const loaded = findBestMatchInChat(chat, anchors, turnRatio);
    if (loaded) {
      scrollAndHighlight(loaded.element);
      return { status: 'jumped', matchedText: loaded.matchedText };
    }
    const grew = scroller.scrollHeight > prevHeight + 20 || firstTextFingerprint(chat) !== prevTop;
    if (!grew) break;
  }

  // Pass 3: Bounded sweep outward from the estimated position for virtualized chats whose turns vary in height.
  const latestMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const stepSize = Math.max(240, Math.round(scroller.clientHeight * 0.85));
  if (latestMax > stepSize * 2) {
    const center = Math.round(latestMax * turnRatio);
    const offsets: number[] = [];
    for (let k = 1; offsets.length < MAX_VIRTUAL_SWEEP_STEPS; k += 1) {
      const up = center - k * stepSize;
      const down = center + k * stepSize;
      if (up >= 0) offsets.push(up);
      if (down <= latestMax && offsets.length < MAX_VIRTUAL_SWEEP_STEPS) offsets.push(down);
      if (up < 0 && down > latestMax) break;
    }
    for (const offset of offsets) {
      if (signal.aborted) return { status: 'aborted' };
      setScrollTopAndNotify(scroller, offset);
      await waitMs(90, signal);
      if (signal.aborted) return { status: 'aborted' };
      const swept = findBestMatchInChat(chat, anchors, turnRatio);
      if (swept) {
        scrollAndHighlight(swept.element);
        return { status: 'jumped', matchedText: swept.matchedText };
      }
    }
  }

  // Nothing matched; leave the user's scroll position where they started.
  if (!signal.aborted) setScrollTopAndNotify(scroller, originalScrollTop);
  return { status: 'not_found', reason: 'not_in_chat' };
}
