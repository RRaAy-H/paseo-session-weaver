import type { PluginTheme } from '@getpaseo/plugin';
import { useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, Markdown } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';

import manifest from '../paseo-plugin.json' with { type: 'json' };
import pkg from '../package.json' with { type: 'json' };
import overview from '../OVERVIEW.md';
import boardPreview from '../assets/previews/board.jpg';
import inboxPreview from '../assets/previews/inbox.jpg';
import stewardPreview from '../assets/previews/steward.jpg';
import { DatabaseSettings, HostSettings, StoragePreferences } from './settings-controls.tsx';
import { ModelSettings } from './models.tsx';
import { ReleaseNotes } from './release-notes.tsx';
import { catalogOverview } from '../shared/settings.ts';
import { SourceSettings } from './source-settings.tsx';

declare const TASK_MANAGER_REVISION: string | null;
type Colors = PluginTheme['colors'];
const previews = [
  { name: 'Board', image: boardPreview, description: 'See which projects need your input and which milestone is next.' },
  { name: 'Inbox', image: inboxPreview, description: 'Answer project questions, open the source session or snooze a reminder.' },
  { name: 'Steward', image: stewardPreview, description: 'Ask about progress, blockers and decisions while keeping the project in view.' },
] as const;
const sections = [
  { name: 'Sources', icon: 'Server', hint: 'Choose the hosts to collect, then check their last sync.' },
  { name: 'Models', icon: 'Cpu', hint: 'Choose a provider account and the models used for analysis and Steward.' },
  { name: 'System', icon: 'HardDrive', hint: 'Check the local database and set the storage limit for tool details.' },
  { name: 'Version', icon: 'Info', hint: 'Build history and published updates.' },
] as const;

// The gallery supplies the original media and resolves its relative links. Inside
// the settings screen the previews are already visible and links need a full URL.
const overviewBody = overview.replace(/^# .*\n/, '').replace(/^!\[.*?\]\(.*?\)\s*$/gm, '')
  .replace('(README.md)', '(https://github.com/yiju-zhao/paseo-task-manager/blob/main/plugin/README.md)').trim();

function ProductIntro({ colors, compact }: { colors: Colors; compact: boolean }) {
  const [index, select] = useState(0);
  const preview = previews[index];
  return <View style={{ flexDirection: compact ? 'column' : 'row', overflow: 'hidden', borderRadius: 10,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
    <View style={{ flex: compact ? undefined : 1, minWidth: 0, padding: compact ? 12 : 16, gap: 6, justifyContent: 'center' }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 21, fontWeight: '600' }}>Task Manager</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 14, lineHeight: 19 }}>{preview.description}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>{previews.map((p, i) =>
        <Pressable key={p.name} accessibilityRole="button" accessibilityLabel={'Preview ' + p.name} accessibilityState={{ selected: i === index }}
          onPress={() => select(i)} style={{ backgroundColor: i === index ? colors.surface2 : colors.surface1,
            borderRadius: 5, paddingHorizontal: 8, paddingVertical: 6 }}>
          <Text style={{ color: i === index ? colors.foreground : colors.foregroundMuted, fontSize: 12, fontWeight: i === index ? '600' : '400' }}>{p.name}</Text>
        </Pressable>)}</View>
    </View>
    <Image accessible accessibilityLabel={preview.name + ' preview with example project data'} source={{ uri: preview.image }} resizeMode="cover"
      style={{ alignSelf: 'stretch', width: compact ? '100%' : '42%', height: compact ? 88 : 124, backgroundColor: colors.surface2 }} />
  </View>;
}

function Columns({ wide, left, right }: { wide: boolean; left: ReactNode; right: ReactNode }) {
  return <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 18 : 10 }}>
    {[left, right].map((content, i) => <View key={i} style={{ flex: wide ? 1 : undefined, minWidth: 0 }}>{content}</View>)}
  </View>;
}

function SettingsFooter({ colors, host, embedded, width }: { colors: Colors; host: PluginSurfaceProps['host']; embedded: boolean; width: number }) {
  const readCatalog = useRpc(catalogOverview);
  const catalog = useQuery({ queryKey: ['task-manager-catalog-overview', host.id], queryFn: () => readCatalog({}),
    enabled: embedded, staleTime: Infinity, retry: false });
  const cellWidth = width >= 940 ? '16.666%' : width >= 580 ? '33.333%' : '50%';
  const rows = [
    ['Package version', pkg.version], ['Source revision', TASK_MANAGER_REVISION ?? 'Unavailable'],
    ['Manifest ID', manifest.id], ['Paseo requirement', manifest.requirements.paseo],
    ['Node.js requirement', pkg.engines.node], ['Connected host', host.label || host.id],
  ];
  return <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 16, gap: 14 }}>
    {(!embedded || catalog.isError || catalog.data === false) && <OverviewSection colors={colors} />}
    <View style={{ gap: 7 }}>
      <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '600', color: colors.foreground }}>
        {embedded ? 'Build information' : 'Details'}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', borderWidth: 1, borderColor: colors.border, borderRadius: 8,
        backgroundColor: colors.surface1, paddingHorizontal: 12, paddingVertical: 10, rowGap: 10 }}>
        {rows.map(([label, value]) => <View key={label} style={{ width: cellWidth, paddingRight: 10, minWidth: 0, gap: 2 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
          <Text selectable style={{ color: colors.foreground, fontSize: 13, fontWeight: '500' }}>{value}</Text>
        </View>)}
      </View>
    </View>
  </View>;
}

function OverviewSection({ colors }: { colors: Colors }) {
  const [expanded, setExpanded] = useState(true);
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Overview" accessibilityState={{ expanded }}
      onPress={() => setExpanded(!expanded)} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 32 }}>
      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.foreground }}>Overview</Text>
      <Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={15} color={colors.foregroundMuted} />
    </Pressable>
    {expanded && <View style={{ padding: 14, backgroundColor: colors.surface1, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}>
      <Markdown>{overviewBody}</Markdown>
    </View>}
  </View>;
}

type Tab = typeof sections[number]['name'];

export function SettingsScreen(props: PluginSurfaceProps & { params?: Record<string, string>; embedded?: boolean }) {
  const { theme: { colors } } = props;
  const [width, measure] = useState(0);
  const [tab, select] = useState<Tab>(props.params?.tab === 'Version' ? 'Version' : 'Sources');
  const wide = width >= 810;
  const compact = width < 580;
  const content = <>
    <ProductIntro colors={colors} compact={compact} />
    <View style={{ gap: 7 }}>
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-start', gap: 2, borderRadius: 7, padding: 2, backgroundColor: colors.surface2 }}>
        {sections.map(s => <Pressable key={s.name} accessibilityRole="tab" accessibilityLabel={s.name} accessibilityState={{ selected: tab === s.name }}
          onPress={() => select(s.name)} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: compact ? 8 : 12, paddingVertical: 8,
            borderRadius: 5, backgroundColor: tab === s.name ? colors.surface1 : colors.surface2 }}>
          {!compact && <Icon name={s.icon} size={14} color={tab === s.name ? colors.foreground : colors.foregroundMuted} />}
          <Text style={{ fontSize: 13, color: tab === s.name ? colors.foreground : colors.foregroundMuted, fontWeight: tab === s.name ? '600' : '400' }}>{s.name}</Text>
        </Pressable>)}
      </View>
      <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{sections.find(s => s.name === tab)?.hint}</Text>
    </View>
    {tab === 'Sources' && <Columns wide={wide} left={<HostSettings {...props} />} right={<SourceSettings hostId={props.host.id} />} />}
    {tab === 'Models' && <ModelSettings wide={wide} />}
    {tab === 'System' && <Columns wide={wide} left={<DatabaseSettings />} right={<StoragePreferences />} />}
    {tab === 'Version' && <ReleaseNotes colors={colors} />}
    <SettingsFooter width={width} colors={colors} host={props.host} embedded={!!props.embedded} />
  </>;
  if (props.embedded) {
    // The gallery already owns the vertical scroll view.
    return <View onLayout={e => measure(e.nativeEvent.layout.width)} style={{ gap: compact ? 12 : 16, minWidth: 0 }}>{content}</View>;
  }
  return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} keyboardShouldPersistTaps="handled"
    onLayout={e => measure(e.nativeEvent.layout.width)}
    contentContainerStyle={{ alignSelf: 'center', width: '100%', maxWidth: 1040, padding: compact ? 10 : 18, gap: compact ? 12 : 16 }}>
    {content}
  </ScrollView>;
}
