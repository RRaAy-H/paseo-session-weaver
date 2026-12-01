import { z } from 'zod';

export const MODULE_IDS = [
  'status', 'goal', 'now_next', 'sessions',
  'path', 'hypotheses', 'experiments', 'options', 'pipeline', 'readiness', 'cadence', 'decisions',
] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

/** `done` and `superseded` items have left the active list and are kept as history. */
export type ItemState = 'active' | 'done' | 'superseded';

/** A stored item that is not deleted, as positions and reads see it. */
export type ModuleItem<Content = Record<string, unknown>> = {
  id: string;
  /** Its number within its list, in the order items were added; never reused, so `H2` keeps meaning the same item. */
  seq: number;
  state: ItemState;
  /** When it left the active list: completion for `done`, the instant it held until for `superseded`. */
  ended_at: string | null;
  content: Content;
  sources: string[];
  /** Content fields (and `rank`, `state`) an AI may not change. */
  locks: string[];
  created_by: string;
  created_at: string;
};

/** One project's items of a list: active ones in rank order, then done, then superseded. */
export type ItemsOf = (module: ModuleId, slot: string) => ModuleItem[];

/** A list inside a module, such as Now and Next. */
export type SlotDefinition = {
  id: string;
  /** English, shown above the list. */
  label: string;
  /** How many active items are shown. More may be stored: the rest sit below the line. */
  cap: number;
  /** One item's fields. Every key is always present in stored content; optional ones hold `null`. */
  fields: z.ZodObject;
  /** The field that names an item in one line: an AI's add is compared on it against live items and tombstones. */
  headline: string;
  /** A field holding ids of other items of this module, which must be live items of `slot`. */
  refers?: { field: string; slot: string };
};

export type ModuleDefinition = {
  id: ModuleId;
  /** English name of the card. */
  label: string;
  /** English: the question the card answers, shown as its title. */
  question: string;
  /** Empty for a module whose content is computed (Sessions). */
  slots: SlotDefinition[];
  /** For the model that fills it, in Chinese: what belongs, what does not, and one example per list. */
  guidance: { belongs: string; excludes: string; example: Record<string, Array<Record<string, unknown>>> };
  /** Progress modules only: where the project stands, for its home line. `null` while there is nothing to say. */
  position?: (itemsOf: ItemsOf, now: Date) => string | null;
};

// A model's structured output cannot enforce lengths, so these limits are what the operations check.
const SENTENCE_CHARS = 200;
const PHRASE_CHARS = 60;
const TITLE_WORDS = 8;

/** Prose on one line: trimmed, not empty, at most `max` characters. */
export function line(max: number): z.ZodString {
  return z.string().trim().min(1).max(max).regex(/^[^\r\n]*$/, 'must be a single line');
}

export const sentence = line(SENTENCE_CHARS);
export const phrase = line(PHRASE_CHARS);
/** Words are counted by whitespace, which says nothing about Chinese, so the character limit is the one that binds there. */
export const title = phrase.refine((text) => text.split(/\s+/).length <= TITLE_WORDS, `at most ${TITLE_WORDS} words`);
export const day = z.iso.date();
export const instant = z.iso.datetime();
export const itemId = z.string().min(1).max(PHRASE_CHARS);

/** The item of every list that is just sentences. */
export const Line = z.strictObject({ text: sentence.describe('一句话') });
export type LineContent = z.infer<typeof Line>;

const DAY_MS = 86_400_000;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** How long `ms` is, in the largest unit that fits: `40 分钟`, `2 小时`, `9 天`. */
export function elapsed(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} 小时`;
  return `${Math.floor(ms / DAY_MS)} 天`;
}

/** Whole days from the reader's today to the calendar day `date`; negative when it has passed. */
export function daysUntil(date: string, now: Date): number {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.parse(date) - today) / DAY_MS);
}

export function monthDay(date: string): string {
  return `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日`;
}

export function weekday(date: string): string {
  return WEEKDAYS[new Date(date).getUTCDay()];
}
