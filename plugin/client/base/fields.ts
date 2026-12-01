import { z } from 'zod';

import type { SlotDefinition } from '../../../src/domain/modules/definition.ts';

// What editing an item in place needs to know about its list, read off the list's own schema, and the conversions
// between an item's content and what its inputs hold. The server checks every value; this only shapes the inputs.

/**
 * How one field is edited. `text`, `date`, `instant` and `number` are typed; `lines` is a list of sentences, one per
 * line; `choice` one of `options`; `item` and `items` name other items of the list the field refers to.
 */
export type Field = {
  name: string;
  kind: 'text' | 'date' | 'instant' | 'number' | 'boolean' | 'lines' | 'choice' | 'item' | 'items';
  options: readonly string[];
  /** Left empty, it is stored as `null`. */
  isNullable: boolean;
};

/** What the inputs hold: text as typed, a switch, or the ids picked. */
export type Draft = Record<string, string | boolean | string[]>;
type Content = Record<string, unknown>;

/** The fields of a list's items, in the order its schema gives them. */
export function fieldsOf(slot: SlotDefinition): Field[] {
  const schema = z.toJSONSchema(slot.fields, { io: 'input' });
  return Object.entries(schema.properties ?? {}).map(([name, property]): Field => {
    // Every property of a list's schema is an object schema; `true` and `false` stand for no schema at all.
    const described = property as z.core.JSONSchema.JSONSchema;
    const isNullable = described.anyOf?.some((each) => each.type === 'null') ?? false;
    const value = isNullable ? described.anyOf!.find((each) => each.type !== 'null')! : described;
    const field = (kind: Field['kind'], options: readonly string[] = []): Field => ({ name, kind, options, isNullable });
    if (slot.refers?.field === name) return field(value.type === 'array' ? 'items' : 'item');
    if (value.enum) return field('choice', value.enum.map(String));
    if (value.type === 'boolean') return field('boolean');
    if (value.type === 'number' || value.type === 'integer') return field('number');
    if (value.type === 'array') return field('lines');
    if (value.format === 'date') return field('date');
    if (value.format === 'date-time') return field('instant');
    return field('text');
  });
}

/** The inputs for an item as it is, or for a new one when `content` is empty. */
export function draftOf(fields: readonly Field[], content: Content): Draft {
  return Object.fromEntries(fields.map((field) => {
    const value = content[field.name];
    if (field.kind === 'boolean') return [field.name, value === true];
    if (field.kind === 'items') return [field.name, (value as string[] | undefined) ?? []];
    if (field.kind === 'lines') return [field.name, ((value as string[] | undefined) ?? []).join('\n')];
    if (field.kind === 'choice' && value === undefined) return [field.name, field.options[0]];
    return [field.name, value === undefined || value === null ? '' : String(value)];
  }));
}

/**
 * The content the inputs say. A sentence is one line, so a line break typed into one becomes a space; an empty
 * nullable field is `null`; a number left empty is `null`, which the server refuses with its own message.
 */
export function contentOf(fields: readonly Field[], draft: Draft): Content {
  return Object.fromEntries(fields.map((field) => {
    const value = draft[field.name];
    if (typeof value !== 'string') return [field.name, value];
    if (field.kind === 'lines') return [field.name, value.split('\n').map((line) => line.trim()).filter((line) => line !== '')];
    const typed = value.replace(/\s*\n\s*/g, ' ').trim();
    if (field.kind === 'number') return [field.name, typed === '' ? null : Number(typed)];
    return [field.name, typed === '' && field.isNullable ? null : typed];
  }));
}

/** Only the fields the user changed: what an edit sends, and so all it locks. */
export function changedContent(fields: readonly Field[], content: Content, draft: Draft): Content {
  return Object.fromEntries(Object.entries(contentOf(fields, draft)).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(content[name])));
}

/**
 * What `rank_module_items` takes to move `id` by one place (`by` is -1 or 1) in `order`, the list as shown: the ids
 * down to the lower of the two that swap, since the ids given become the top of the list. `undefined` at either end.
 */
export function movedOrder(order: readonly string[], id: string, by: -1 | 1): string[] | undefined {
  const from = order.indexOf(id);
  const to = from + by;
  if (to < 0 || to >= order.length) return undefined;
  const moved = order.slice(0, Math.max(from, to) + 1);
  [moved[from], moved[to]] = [moved[to], moved[from]];
  return moved;
}
