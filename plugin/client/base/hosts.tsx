import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { hostColor } from './host-model.ts';
import { useBase } from './data.ts';
import { LinkButton, Txt } from './ui.tsx';

export { collectHostCounts, HOST_PALETTE, hostColor, matchesHostFilter, toggleHostSelection } from './host-model.ts';

/** Compact color-coded host pill; optionally clickable to toggle host filtering. */
export function HostChip({ host, count, isSelected = false, onPress, compact = false }: {
  host: string;
  count?: number;
  isSelected?: boolean;
  onPress?(): void;
  compact?: boolean;
}): ReactElement {
  const { colors } = useBase().theme;
  const color = hostColor(host);
  const content = (
    <View style={{
      flexDirection: 'row',
      alignItems: 'center',
      gap: compact ? 4 : 5,
      flexShrink: 0,
      paddingVertical: compact ? 1 : 3,
      paddingHorizontal: compact ? 6 : 8,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: isSelected ? color : `${color}48`,
      backgroundColor: isSelected ? `${color}26` : `${color}12`,
    }}>
      <View style={{ width: compact ? 5 : 6, height: compact ? 5 : 6, borderRadius: 3, backgroundColor: color }} />
      <Text numberOfLines={1} style={{
        fontSize: compact ? 10.5 : 12,
        lineHeight: compact ? 14 : 16,
        fontWeight: isSelected ? '600' : '500',
        color: isSelected ? colors.foreground : colors.foreground,
        fontVariant: ['tabular-nums'],
      }}>{host}</Text>
      {count !== undefined && (
        <Text numberOfLines={1} style={{
          fontSize: compact ? 10 : 11.5,
          lineHeight: compact ? 14 : 16,
          color: colors.foregroundMuted,
          fontVariant: ['tabular-nums'],
        }}>{count}</Text>
      )}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Filter by host ${host}`}
      accessibilityState={{ selected: isSelected }}
      onPress={onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
    >
      {content}
    </Pressable>
  );
}

/** Compact row of host badges (at most `max` plus a "+N" indicator) for project cards and headers. */
export function HostBadges({ hosts, selected = [], onToggle, max = 2 }: {
  hosts?: readonly string[];
  selected?: readonly string[];
  onToggle?(host: string): void;
  max?: number;
}): ReactElement | null {
  if (!hosts || hosts.length === 0) return null;
  const shown = hosts.slice(0, max);
  const overflow = hosts.length - shown.length;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
      {shown.map((host) => (
        <HostChip key={host} host={host} compact isSelected={selected.includes(host)} onPress={onToggle ? () => onToggle(host) : undefined} />
      ))}
      {overflow > 0 && <Txt size="tiny" tone="muted">+{overflow}</Txt>}
    </View>
  );
}

/** Multi-select host filter bar for the Home dashboard. */
export function HostFilterBar({ hosts, selected, onToggle, onClear }: {
  hosts: ReadonlyArray<{ host: string; count: number; color: string }>;
  selected: readonly string[];
  onToggle(host: string): void;
  onClear(): void;
}): ReactElement | null {
  const { colors } = useBase().theme;
  if (hosts.length === 0) return null;
  const isAll = selected.length === 0;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
      <Txt size="label" tone="muted" style={{ marginRight: 2 }}>Hosts</Txt>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="All hosts"
        accessibilityState={{ selected: isAll }}
        onPress={onClear}
        style={({ pressed }) => ({
          paddingVertical: 3,
          paddingHorizontal: 9,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: isAll ? colors.foregroundMuted : colors.border,
          backgroundColor: isAll ? colors.surface2 : 'transparent',
          opacity: pressed ? 0.72 : 1,
        })}
      >
        <Txt size="small" tone={isAll ? 'normal' : 'muted'} isBold={isAll}>All</Txt>
      </Pressable>
      {hosts.map(({ host, count }) => (
        <HostChip key={host} host={host} count={count} isSelected={selected.includes(host)} onPress={() => onToggle(host)} />
      ))}
      {!isAll && <LinkButton label="Clear" onPress={onClear} />}
    </View>
  );
}
