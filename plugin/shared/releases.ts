import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const repository = 'https://github.com/yiju-zhao/paseo-session-weaver';
export const latestRelease = defineRpc({
  name: 'releases.latest',
  input: z.object({}),
  output: z.object({
    tag: z.string(), publishedAt: z.string(), notes: z.string(),
    comparison: z.enum(['newer', 'same', 'older', 'unknown']),
  }).nullable(),
});
