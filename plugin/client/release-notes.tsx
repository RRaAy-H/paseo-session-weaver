import { useRpc } from '@getpaseo/plugin/client';
import { ExternalLink, Markdown } from '@getpaseo/plugin/client/ui';
import type { PluginTheme } from '@getpaseo/plugin';
import { useQuery } from '@tanstack/react-query';
import { Pressable, Text, View } from 'react-native';
import notes from '../CHANGELOG.md';
import pkg from '../package.json' with { type: 'json' };
import { latestRelease, repository } from '../shared/releases.ts';

const comparisons = {
  newer: 'Update available', same: 'Installed version matches', older: 'Installed version is ahead', unknown: 'Published release',
};

export function ReleaseNotes({ colors }: { colors: PluginTheme['colors'] }) {
  const read = useRpc(latestRelease);
  const check = useQuery({ queryKey: ['task-manager-published-release', pkg.version], queryFn: () => read({}),
    enabled: false, retry: false, staleTime: Infinity });
  const release = check.data;
  return <View style={{ gap: 8, padding: 12, borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
      <View style={{ gap: 2 }}><Text accessibilityRole="header" style={{ fontSize: 16, fontWeight: '600', color: colors.foreground }}>Release notes</Text>
        <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>Installed build · v{pkg.version}</Text>
      </View>
      <Pressable accessibilityRole="button" disabled={check.isFetching} onPress={() => void check.refetch()}
        style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 6, backgroundColor: colors.surface2 }}>
        <Text style={{ color: colors.foreground, fontSize: 13 }}>{check.isFetching ? 'Checking…' : 'Check for updates'}</Text>
      </Pressable>
    </View>
    {check.isError && <Text style={{ color: colors.statusWarning }}>Could not check published releases. Try again.</Text>}
    {check.isSuccess && (release ? <View style={{ gap: 4 }}>
      <Text style={{ color: release.comparison === 'newer' ? colors.accent : colors.foreground, fontWeight: '600' }}>
        {comparisons[release.comparison]} · {release.tag}
      </Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Published {release.publishedAt.slice(0, 10)}</Text>
      {!!release.notes && <Text numberOfLines={4} style={{ color: colors.foreground }}>{release.notes}</Text>}
      <ExternalLink href={repository + '/releases/tag/' + encodeURIComponent(release.tag)}>View published release</ExternalLink>
    </View> : <Text style={{ color: colors.foregroundMuted }}>No public release found for this repository.</Text>)}
    {check.isSuccess && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Checked {new Date(check.dataUpdatedAt).toLocaleString()}</Text>}
    <Markdown>{notes}</Markdown>
  </View>;
}
