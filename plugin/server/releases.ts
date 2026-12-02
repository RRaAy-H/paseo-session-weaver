import { compare, valid } from 'semver';
import { z } from 'zod';
import pkg from '../package.json' with { type: 'json' };

const metadata = z.object({ tag_name: z.string().min(1), published_at: z.string(), body: z.string().nullable() });

export async function readLatestRelease(fetcher = fetch) {
  const response = await fetcher('https://api.github.com/repos/yiju-zhao/paseo-session-weaver/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'task-manager/' + pkg.version },
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status + '.');
  const release = metadata.parse(await response.json());
  const published = valid(release.tag_name);
  const installed = valid(pkg.version);
  const order = published && installed ? compare(published, installed) : null;
  const comparison = order === null ? 'unknown' : order > 0 ? 'newer' : order < 0 ? 'older' : 'same';
  return { tag: release.tag_name, publishedAt: release.published_at, notes: release.body?.trim() ?? '', comparison } as const;
}
