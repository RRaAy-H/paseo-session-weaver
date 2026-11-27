import type { PluginTheme } from '@getpaseo/plugin';
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, Markdown } from '@getpaseo/plugin/client/ui';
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
  { name: 'Version', icon: 'Info', hint: 'Build history, published updates and compatibility.' },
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
      style={{ alignSelf: 'stretch', width: compact ? '100%' : '42%', height: compact ? 98 : 140, backgroundColor: colors.surface2 }} />
  </View>;
}

function Columns({ wide, left, right }: { wide: boolean; left: ReactNode; right: ReactNode }) {
  return <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 16 : 10 }}>
    {[left, right].map((content, i) => <View key={i} style={{ flex: wide ? 1 : undefined, minWidth: 0 }}>{content}</View>)}
  </View>;
}

function VersionInfo({ colors, wide, host }: { colors: Colors; wide: boolean; host: PluginSurfaceProps['host'] }) {
  const [expanded, setExpanded] = useState(true);
  const rows = [
    ['Package version', pkg.version], ['Source revision', TASK_MANAGER_REVISION ?? 'Unavailable'],
    ['Manifest ID', manifest.id], ['Paseo requirement', manifest.requirements.paseo],
    ['Node.js requirement', pkg.engines.node], ['Connected host', host.label || host.id],
  ];
  const title = { fontSize: 16, fontWeight: '600', color: colors.foreground } as const;
  const box = { backgroundColor: colors.surface1, borderRadius: 9, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 8 };
  return <View style={{ gap: 12 }}>
    <Columns wide={wide} left={<ReleaseNotes colors={colors} />} right={<View style={box}>
      <Text accessibilityRole="header" style={title}>Details</Text>
      {rows.map(([label, value]) => <View key={label} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12,
        paddingTop: 6, borderTopWidth: 1, borderColor: colors.border }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{label}</Text>
        <Text selectable style={{ color: colors.foreground, fontSize: 13, fontWeight: '500', flexShrink: 1, textAlign: 'right' }}>{value}</Text>
      </View>)}
    </View>} />
    <View style={box}>
      <Pressable accessibilityRole="button" accessibilityLabel="Overview" accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 3 }}>
        <Text style={title}>Overview</Text><Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={16} color={colors.foregroundMuted} />
      </Pressable>
      {expanded && <Markdown>{overviewBody}</Markdown>}
    </View>
  </View>;
}

type Tab = typeof sections[number]['name'];

export function SettingsScreen(props: PluginSurfaceProps & { params?: Record<string, string>; openVersion?: () => void }) {
  const { theme: { colors } } = props;
  const [width, measure] = useState(0);
  const [tab, select] = useState<Tab>(props.params?.tab === 'Version' ? 'Version' : 'Sources');
  const wide = width >= 810;
  const compact = width < 580;
  function choose(next: Tab) {
    // Paseo appends its catalog metadata after the embedded settings contribution.
    // Render Version on the plugin screen so its overview and details appear once.
    if (next === 'Version' && props.openVersion) props.openVersion();
    else select(next);
  }
  const content = <>
    <ProductIntro colors={colors} compact={compact} />
    <View style={{ gap: 7 }}>
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-start', gap: 2, borderRadius: 7, padding: 2, backgroundColor: colors.surface2 }}>
        {sections.map(s => <Pressable key={s.name} accessibilityRole="tab" accessibilityLabel={s.name} accessibilityState={{ selected: tab === s.name }}
          onPress={() => choose(s.name)} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: compact ? 8 : 12, paddingVertical: 8,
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
    {tab === 'Version' && <VersionInfo colors={colors} wide={wide} host={props.host} />}
  </>;
  if (props.openVersion) {
    // The gallery already owns the vertical scroll view.
    return <View onLayout={e => measure(e.nativeEvent.layout.width)} style={{ gap: 12, minWidth: 0 }}>{content}</View>;
  }
  return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} keyboardShouldPersistTaps="handled"
    onLayout={e => measure(e.nativeEvent.layout.width)}
    contentContainerStyle={{ alignSelf: 'center', width: '100%', maxWidth: 1040, padding: compact ? 10 : 18, gap: 12 }}>
    {content}
  </ScrollView>;
}
