import type { PluginTheme } from '@getpaseo/plugin';
import { useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, Markdown, SettingsRow as HostRow } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, Platform, Pressable, ScrollView, Text, View } from 'react-native';

import manifest from '../paseo-plugin.json' with { type: 'json' };
import pkg from '../package.json' with { type: 'json' };
import overview from '../OVERVIEW.md';
import boardPreview from '../assets/previews/board.jpg';
import inboxPreview from '../assets/previews/inbox.jpg';
import stewardPreview from '../assets/previews/steward.jpg';
import { DatabaseSettings, HostSettings, StoragePreferences } from './settings-controls.tsx';
import { SettingsLook, SettingsRow, SettingsSection, settingsLook, useSettingsLook } from './settings-look.tsx';
import { ModelSettings } from './models.tsx';
import { ReleaseNotes } from './release-notes.tsx';
import { useCatalogDetails } from './catalog-details.ts';
import { catalogOverview } from '../shared/settings.ts';
import { SourceSettings } from './source-settings.tsx';
import { AreaSettings, SessionMapSettings } from './base/settings.tsx';

declare const TASK_MANAGER_REVISION: string | null;
type Colors = PluginTheme['colors'];
const previews = [
  { name: 'Home', image: boardPreview, description: 'Track every project across Focus and Later, switch by area, and see which sessions need you.' },
  { name: 'Review', image: inboxPreview, description: 'Walk through Focus projects weekly, review model updates, and undo or reprioritize in one place.' },
  { name: 'Steward', image: stewardPreview, description: 'Ask about progress, experiments and decisions while keeping the project and its sources in view.' },
] as const;
const sections = [
  { name: 'Sources', icon: 'Server', hint: 'Choose the hosts to collect, then check their last sync.' },
  { name: 'Projects', icon: 'FolderKanban', hint: 'Name the areas Home switches between, and summarise sessions that have no map yet.' },
  { name: 'Models', icon: 'Cpu', hint: 'Turn providers on, then choose the model behind each part of the analysis.' },
  { name: 'System', icon: 'HardDrive', hint: 'Check the local database and set the storage limit for tool details.' },
  { name: 'Version', icon: 'Info', hint: 'Build history and published updates.' },
] as const;

// The gallery supplies the original media and resolves its relative links. Inside
// the settings screen the previews are already visible and links need a full URL.
const overviewBody = overview.replace(/^# .*\n/, '').replace(/^!\[.*?\]\(.*?\)\s*$/gm, '')
  .replace('(README.md)', '(https://github.com/yiju-zhao/paseo-task-manager/blob/main/plugin/README.md)').trim();

function ProductIntro({ colors, compact }: { colors: Colors; compact: boolean }) {
  const { font } = useSettingsLook();
  const [index, select] = useState(0);
  const preview = previews[index];
  return <View style={{ flexDirection: compact ? 'column' : 'row', overflow: 'hidden', borderRadius: 8,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
    <View style={{ flex: compact ? undefined : 1, minWidth: 0, padding: compact ? 12 : 16, gap: 6, justifyContent: 'center' }}>
      <Text accessibilityRole="header" style={{ color: colors.foreground, ...font(2), fontWeight: '600' }}>Task Manager</Text>
      <Text style={{ color: colors.foregroundMuted, ...font(-1) }}>{preview.description}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>{previews.map((p, i) =>
        <Pressable key={p.name} accessibilityRole="button" accessibilityLabel={'Preview ' + p.name} accessibilityState={{ selected: i === index }}
          onPress={() => select(i)} style={{ backgroundColor: i === index ? colors.surface2 : colors.surface1,
            borderRadius: 5, paddingHorizontal: 8, paddingVertical: 6 }}>
          <Text style={{ color: i === index ? colors.foreground : colors.foregroundMuted, ...font(-1), fontWeight: i === index ? '600' : '400' }}>{p.name}</Text>
        </Pressable>)}</View>
    </View>
    <Image accessible accessibilityLabel={preview.name + ' preview with example project data'} source={{ uri: preview.image }} resizeMode="cover"
      style={{ alignSelf: 'stretch', width: compact ? '100%' : '42%', height: compact ? 88 : 124, backgroundColor: colors.surface2 }} />
  </View>;
}

function Columns({ wide, left, right }: { wide: boolean; left: ReactNode; right: ReactNode }) {
  return <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 24 : 12 }}>
    {[left, right].map((content, i) => <View key={i} style={{ flex: wide && i === 0 ? 1 : undefined, width: wide && i === 1 ? '44%' : undefined, maxWidth: wide && i === 1 ? 640 : undefined, minWidth: 0 }}>{content}</View>)}
  </View>;
}

function SettingsFooter({ colors, host, embedded }: { colors: Colors; host: PluginSurfaceProps['host']; embedded: boolean }) {
  const { font } = useSettingsLook();
  const { source, attached } = useCatalogDetails(embedded);
  const readCatalog = useRpc(catalogOverview);
  const catalog = useQuery({ queryKey: ['task-manager-catalog-overview', host.id], queryFn: () => readCatalog({}),
    enabled: embedded, staleTime: Infinity, retry: false });
  const rows = [
    ['Package version', pkg.version], ['Source revision', TASK_MANAGER_REVISION ?? 'Unavailable'],
    ['Manifest ID', manifest.id], ['Paseo requirement', manifest.requirements.paseo],
    ['Node.js requirement', pkg.engines.node], ['Connected host', host.label || host.id],
  ];
  const value = (text: string) => <Text selectable numberOfLines={1} style={{ color: colors.foregroundMuted, maxWidth: 320, ...font() }}>{text}</Text>;
  const overview = !embedded || catalog.isError || catalog.data === false;
  return <>
    {/* Host rows for the gallery's Details card; each carries its own divider because the card adds none. */}
    {embedded && Platform.OS === 'web' && <View ref={source} style={{ display: 'none' }}>
      {rows.map(([label, text]) => <View key={label} style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
        <HostRow label={label}>{value(text)}</HostRow></View>)}
    </View>}
    {(overview || !attached) && <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 16, gap: 24 }}>
      {overview && <OverviewSection colors={colors} />}
      {!attached && <SettingsSection title="Details">
        {rows.map(([label, text]) => <SettingsRow key={label} label={label}>{value(text)}</SettingsRow>)}
      </SettingsSection>}
    </View>}
  </>;
}

function OverviewSection({ colors }: { colors: Colors }) {
  const { font } = useSettingsLook();
  const [expanded, setExpanded] = useState(true);
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityLabel="Overview" accessibilityState={{ expanded }}
      onPress={() => setExpanded(!expanded)} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 32 }}>
      <Text style={{ ...font(-1), fontWeight: '500', color: colors.foregroundMuted }}>Overview</Text>
      <Icon name={expanded ? 'ChevronUp' : 'ChevronDown'} size={15} color={colors.foregroundMuted} />
    </Pressable>
    {expanded && <View style={{ padding: 16, backgroundColor: colors.surface1, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}>
      <Markdown>{overviewBody}</Markdown>
    </View>}
  </View>;
}

type Tab = typeof sections[number]['name'];

export function SettingsScreen(props: PluginSurfaceProps & { params?: Record<string, string>; embedded?: boolean }) {
  const { theme: { colors } } = props;
  const [width, measure] = useState(0);
  const [tab, select] = useState<Tab>(props.params?.tab === 'Version' ? 'Version' : 'Sources');
  const compact = props.layout.compact;
  const wide = !compact && width >= 960;
  const look = settingsLook(props.theme, compact);
  const { font } = look;
  const root = useRef<View>(null);
  // The desktop gallery centres settings in a capped host column. Restore that
  // column on exit so the wider layout applies only while this plugin is open.
  useEffect(() => {
    if (!props.embedded || compact || Platform.OS !== 'web' || typeof getComputedStyle !== 'function') return;
    let el = (root.current as unknown as HTMLElement | null)?.parentElement;
    for (let i = 0; el && i < 12; i++, el = el.parentElement) {
      const max = /^(\d+(?:\.\d+)?)px$/.exec(getComputedStyle(el).maxWidth);
      if (!max) continue;
      if (Number(max[1]) >= 1440) return;
      const column = el, old = el.style.maxWidth;
      column.style.maxWidth = '1440px';
      return () => { if (column.style.maxWidth === '1440px') column.style.maxWidth = old; };
    }
  }, [props.embedded, compact]);
  const content = <SettingsLook.Provider value={look}>
    <ProductIntro colors={colors} compact={compact} />
    <View style={{ gap: 8 }}>
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-start', gap: 0, borderRadius: 6, padding: 2, minHeight: compact ? 32 : 28, backgroundColor: colors.surface2 }}>
        {sections.map(s => <Pressable key={s.name} accessibilityRole="tab" accessibilityLabel={s.name} accessibilityState={{ selected: tab === s.name }}
          onPress={() => select(s.name)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: compact ? 8 : 12, paddingVertical: 2, borderWidth: 1, borderColor: tab === s.name ? colors.border : 'transparent',
            borderRadius: 4, backgroundColor: tab === s.name ? colors.surface0 : colors.surface2 }}>
          {!compact && <Icon name={s.icon} size={14} color={tab === s.name ? colors.foreground : colors.foregroundMuted} />}
          <Text style={{ ...font(-1), color: tab === s.name ? colors.foreground : colors.foregroundMuted, fontWeight: tab === s.name ? '500' : '400' }}>{s.name}</Text>
        </Pressable>)}
      </View>
      <Text style={{ color: colors.foregroundMuted, ...font(-1) }}>{sections.find(s => s.name === tab)?.hint}</Text>
    </View>
    {tab === 'Sources' && <Columns wide={wide} left={<HostSettings {...props} />} right={<SourceSettings hostId={props.host.id} />} />}
    {tab === 'Projects' && <Columns wide={wide} left={<AreaSettings hostId={props.host.id} />} right={<SessionMapSettings hostId={props.host.id} />} />}
    {tab === 'Models' && <ModelSettings wide={wide} />}
    {tab === 'System' && <Columns wide={wide} left={<DatabaseSettings />} right={<StoragePreferences />} />}
    {tab === 'Version' && <ReleaseNotes colors={colors} />}
    <SettingsFooter colors={colors} host={props.host} embedded={!!props.embedded} />
  </SettingsLook.Provider>;
  if (props.embedded) {
    // The gallery already owns the vertical scroll view.
    return <View ref={root} onLayout={e => measure(e.nativeEvent.layout.width)} style={{ alignSelf: 'stretch', backgroundColor: colors.surface0, paddingVertical: 16, marginHorizontal: compact ? -4 : 0, gap: 24, minWidth: 0 }}>{content}</View>;
  }
  return <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} keyboardShouldPersistTaps="handled"
    onLayout={e => measure(e.nativeEvent.layout.width)}
    contentContainerStyle={{ alignSelf: 'center', width: '100%', maxWidth: 1440, paddingHorizontal: compact ? 12 : 16, paddingVertical: 16, gap: 24 }}>
    {content}
  </ScrollView>;
}
