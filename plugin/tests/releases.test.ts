import { describe, expect, it } from 'vitest';
import { readLatestRelease } from '../server/releases.ts';
import pkg from '../package.json' with { type: 'json' };

describe('published release checks', () => {
  it.each([
    ['v' + pkg.version, 'same'], ['v10.0.0', 'newer'], ['v0.0.1', 'older'],
    ['v' + pkg.version + '-rc.1', 'older'], ['build-25', 'unknown'],
  ])('compares release tag %s to the installed package', async (tag, comparison) => {
    const result = await readLatestRelease(async () => Response.json({ tag_name: tag, published_at: '2026-11-26T12:00:00Z', body: 'Release notes' }));
    expect(result).toMatchObject({ tag, comparison, notes: 'Release notes' });
  });
  it('distinguishes an absent public release from a failed check', async () => {
    await expect(readLatestRelease(async () => new Response(null, { status: 404 }))).resolves.toBeNull();
    await expect(readLatestRelease(async () => new Response(null, { status: 403 }))).rejects.toThrow('HTTP 403');
  });
});
