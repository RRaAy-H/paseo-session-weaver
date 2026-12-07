import { Markdown } from '@getpaseo/plugin/client/ui';
import { ScrollView } from 'react-native';

import notes from '../CHANGELOG.md';
import pkg from '../package.json' with { type: 'json' };
import { SettingsSection, useSettingsLook } from './settings-look.tsx';
import { Disclosure } from './settings-shell.tsx';

/** Bounded scroll height so a growing changelog never stretches the General settings section. */
export const RELEASE_NOTES_MAX_HEIGHT = {
  desktop: 340,
  compact: 280,
} as const;

export function ReleaseNotes({ collapsible = true }: { collapsible?: boolean }) {
  const { compact } = useSettingsLook();
  const maxHeight = compact ? RELEASE_NOTES_MAX_HEIGHT.compact : RELEASE_NOTES_MAX_HEIGHT.desktop;

  const changelogBody = (
    <ScrollView nestedScrollEnabled style={{ maxHeight }} contentContainerStyle={{ padding: 16 }}>
      <Markdown>{notes}</Markdown>
    </ScrollView>
  );

  if (collapsible) {
    return (
      <Disclosure id="general.release-notes" title="Release notes" summary={'v' + pkg.version} defaultOpen={false}>
        {changelogBody}
      </Disclosure>
    );
  }

  return (
    <SettingsSection title={`Release notes · v${pkg.version}`}>
      {changelogBody}
    </SettingsSection>
  );
}
