import type { PluginTheme } from '@getpaseo/plugin';
import { useRpc } from '@getpaseo/plugin/client';
import { ExternalLink, Markdown } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { ScrollView, Text, View } from 'react-native';

import notes from '../CHANGELOG.md';
import pkg from '../package.json' with { type: 'json' };
import { latestRelease, repository } from '../shared/releases.ts';
import { SettingsAction, SettingsSection, useSettingsLook } from './settings-look.tsx';
import { Disclosure } from './settings-shell.tsx';

/** Bounded scroll height so a growing changelog never stretches the General/Version settings section. */
export const RELEASE_NOTES_MAX_HEIGHT = {
  desktop: 340,
  compact: 280,
} as const;

const comparisons = {
  newer: 'Update available',
  same: 'Installed version matches',
  older: 'Installed version is ahead',
  unknown: 'Published release',
};

export function ReleaseNotes({ colors, collapsible = true }: { colors: PluginTheme['colors']; collapsible?: boolean }) {
  const { compact, font } = useSettingsLook();
  const read = useRpc(latestRelease);
  const check = useQuery({
    queryKey: ['task-manager-published-release', pkg.version],
    queryFn: () => read({}),
    enabled: false,
    retry: false,
    staleTime: Infinity,
  });
  const release = check.data;
  const maxHeight = compact ? RELEASE_NOTES_MAX_HEIGHT.compact : RELEASE_NOTES_MAX_HEIGHT.desktop;

  const changelogBody = (
    <ScrollView nestedScrollEnabled style={{ maxHeight }} contentContainerStyle={{ padding: 16 }}>
      <Markdown>{notes}</Markdown>
    </ScrollView>
  );

  return <View style={{ gap: 12 }}>
    <SettingsSection title="Version & updates">
      <SettingsAction
        label={'Installed build · v' + pkg.version}
        hint={release && check.isSuccess
          ? `${comparisons[release.comparison]} · ${release.tag} (${release.publishedAt.slice(0, 10)})`
          : 'Check GitHub for newer public releases.'}
        actionLabel={check.isFetching ? 'Checking…' : 'Check for updates'}
        disabled={check.isFetching}
        onPress={() => void check.refetch()}
      />
      {(check.isError || check.isSuccess) && (
        <View style={{ gap: 6, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
          {check.isError && <Text style={{ ...font(-1), color: colors.statusWarning }}>Could not check published releases. Try again.</Text>}
          {check.isSuccess && (release ? (
            <View style={{ gap: 4 }}>
              <Text style={{ color: release.comparison === 'newer' ? colors.accent : colors.foreground, fontWeight: '600' }}>
                {comparisons[release.comparison]} · {release.tag}
              </Text>
              <Text style={{ color: colors.foregroundMuted, ...font(-1) }}>Published {release.publishedAt.slice(0, 10)}</Text>
              {!!release.notes && <Text numberOfLines={4} style={{ ...font(), color: colors.foreground }}>{release.notes}</Text>}
              <ExternalLink href={repository + '/releases/tag/' + encodeURIComponent(release.tag)}>View published release</ExternalLink>
            </View>
          ) : (
            <Text style={{ ...font(-1), color: colors.foregroundMuted }}>No public release found for this repository.</Text>
          ))}
          {check.isSuccess && <Text style={{ color: colors.foregroundMuted, ...font(-1) }}>Checked {new Date(check.dataUpdatedAt).toLocaleString()}</Text>}
        </View>
      )}
      {!collapsible && (
        <View style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
          {changelogBody}
        </View>
      )}
    </SettingsSection>

    {collapsible && (
      <Disclosure id="general.release-notes" title="Release notes" summary={'v' + pkg.version} defaultOpen={false}>
        {changelogBody}
      </Disclosure>
    )}
  </View>;
}
