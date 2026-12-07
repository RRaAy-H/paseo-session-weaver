import type { PluginTheme } from '@getpaseo/plugin';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import {
  readOpen, SETTINGS_CATEGORIES, subscribeView, viewSnapshot, writeOpen,
  type SettingsCategory, type SettingsCategoryItem,
} from '../shared/settings-nav.ts';
import { useSettingsLook } from './settings-look.tsx';

export const useViewVersion = (): number =>
  useSyncExternalStore(subscribeView, viewSnapshot, viewSnapshot);

type Colors = PluginTheme['colors'];

/**
 * Clean collapsible block for secondary settings content (Release notes, Overview & Reference),
 * remembering open/closed state per device, modeled on Follow-up's `Disclosure`.
 */
export function Disclosure({
  id,
  title,
  summary,
  trailing,
  defaultOpen = false,
  children,
}: {
  id: string;
  title: string;
  summary?: string | null;
  trailing?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}): ReactElement {
  const { colors, compact, font } = useSettingsLook();
  useViewVersion();
  const open = readOpen(id, defaultOpen);
  const toggle = () => writeOpen(id, !open);

  return <View style={{
    borderRadius: 10,
    borderWidth: compact ? 0 : 1,
    borderColor: colors.border,
    backgroundColor: colors.surface1,
    overflow: 'hidden',
  }}>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}${summary ? `, ${summary}` : ''}`}
      accessibilityState={{ expanded: open }}
      onPress={toggle}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        minHeight: compact ? 48 : 40,
        paddingHorizontal: 16,
        paddingVertical: 8,
        backgroundColor: pressed ? colors.surface2 : 'transparent',
      })}
    >
      <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={14} color={colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ ...font(), fontWeight: '500', color: colors.foreground, flexShrink: 0 }}>{title}</Text>
      {!!summary && (
        <Text numberOfLines={1} style={{ ...font(-1), color: colors.foregroundMuted, flex: 1, minWidth: 0 }}>{summary}</Text>
      )}
      {!summary && <View style={{ flex: 1 }} />}
      {trailing}
    </Pressable>
    {open && (
      <View style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
        {children}
      </View>
    )}
  </View>;
}

/** Desktop underline category tabs (used only when Paseo does not supply native plugin settings tabs). */
export function CategoryTabs({
  value,
  onChange,
  alerts,
  categories = SETTINGS_CATEGORIES,
}: {
  value: SettingsCategory;
  onChange(id: SettingsCategory): void;
  alerts?: Partial<Record<SettingsCategory, 'warning' | 'danger' | 'accent'>>;
  categories?: ReadonlyArray<SettingsCategoryItem>;
}): ReactElement {
  const { colors, font } = useSettingsLook();
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface0 }}>
    <View accessibilityRole="tablist" accessibilityLabel="Session Weaver settings" style={{ flexDirection: 'row', gap: 4 }}>
      {categories.map(cat => {
        const active = cat.id === value;
        const alert = alerts?.[cat.id];
        return <Pressable
          key={cat.id}
          accessibilityRole="tab"
          accessibilityState={{ selected: active }}
          accessibilityLabel={alert ? `${cat.title}, needs attention` : cat.title}
          onPress={() => onChange(cat.id)}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            height: 38,
            paddingHorizontal: 10,
            marginBottom: -1,
            borderBottomWidth: 2,
            borderBottomColor: active ? colors.foreground : 'transparent',
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <Icon name={cat.icon} size={14} color={active ? colors.foreground : colors.foregroundMuted} />
          <Text style={{ ...font(-1), color: active ? colors.foreground : colors.foregroundMuted, fontWeight: active ? '600' : '400' }}>
            {cat.title}
          </Text>
          {alert && (
            <View style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: alert === 'danger' ? colors.statusDanger : alert === 'warning' ? colors.statusWarning : colors.accent,
            }} />
          )}
        </Pressable>;
      })}
    </View>
  </ScrollView>;
}

/** Phone fallback: category list drilling into each category. */
export function CategoryList({
  onOpen,
  summaries,
  categories = SETTINGS_CATEGORIES,
}: {
  onOpen(id: SettingsCategory): void;
  summaries: Partial<Record<SettingsCategory, string | null>>;
  categories?: ReadonlyArray<SettingsCategoryItem>;
}): ReactElement {
  const { colors, font } = useSettingsLook();
  return <View style={{ borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, overflow: 'hidden' }}>
    {categories.map((cat, index) => (
      <Pressable
        key={cat.id}
        accessibilityRole="button"
        accessibilityLabel={cat.title}
        accessibilityHint={summaries[cat.id] ?? cat.blurb}
        onPress={() => onOpen(cat.id)}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: 56,
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderTopWidth: index ? 1 : 0,
          borderTopColor: colors.border,
          backgroundColor: pressed ? colors.surface2 : 'transparent',
        })}
      >
        <Icon name={cat.icon} size={18} color={colors.foregroundMuted} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ ...font(), fontWeight: '500', color: colors.foreground }}>{cat.title}</Text>
          <Text numberOfLines={1} style={{ ...font(-1), color: colors.foregroundMuted }}>{summaries[cat.id] ?? cat.blurb}</Text>
        </View>
        <Icon name="ChevronRight" size={16} color={colors.foregroundMuted} />
      </Pressable>
    ))}
  </View>;
}

/** Phone fallback: back button above a drilled-in category. */
export function BackHeader({ title, onBack, colors }: { title: string; onBack(): void; colors: Colors }): ReactElement {
  const { font } = useSettingsLook();
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={`Back to settings from ${title}`}
    onPress={onBack}
    style={({ pressed }) => ({
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 8,
      borderRadius: 8,
      backgroundColor: pressed ? colors.surface2 : 'transparent',
    })}
  >
    <Icon name="ChevronLeft" size={18} color={colors.foregroundMuted} />
    <Text accessibilityRole="header" style={{ ...font(2), fontWeight: '600', color: colors.foreground }}>{title}</Text>
  </Pressable>;
}
