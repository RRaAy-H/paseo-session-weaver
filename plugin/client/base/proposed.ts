import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

import { MODULE_IDS } from '../../../src/domain/modules/definition.ts';

// Reads the base's screens need and the server does not answer yet. Each is written as it should stand in
// shared/base.ts, so it moves there unchanged once it has a handler; until then the part of a screen that reads it
// shows the call's failure, and the preview answers it from fixtures.

/**
 * What the model changed in a project's modules since `since` (a week before now), newest first, one entry per event.
 * `text` is the item as the change left it, `list` the card and list it is in ("Now / Next · Next"). `reverted_by` is
 * the event that undid it and is itself not undone: reverting that one brings the change back.
 */
export const baseProjectChanges = defineRpc({
  name: 'base.project-changes',
  input: z.strictObject({ project: z.string().min(1) }),
  output: z.union([z.object({ reason: z.string() }), z.object({
    value: z.object({
      since: z.string(),
      changes: z.object({
        event_id: z.int(), at: z.string(),
        op: z.enum(['add_module_item', 'edit_module_item', 'rank_module_items', 'complete_module_item', 'supersede_module_item']),
        module: z.enum(MODULE_IDS), list: z.string(), text: z.string(), reverted_by: z.int().nullable(),
      }).array(),
    }),
  })]),
});
