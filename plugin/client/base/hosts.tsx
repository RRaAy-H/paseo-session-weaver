import { useRef, useState, type ReactElement } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';

import { hostColor } from './host-model.ts';
import { useBase } from './data.ts';
import { LinkButton, Spacer, Txt, useLayout, useScreenWidth, useUiFont } from './ui.tsx';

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
  const { base, fontFamily } = useUiFont();
  const color = hostColor(host);
  const textSize = Math.max(10.5, compact ? base - 2.5 : base - 1.5);
  const textLineHeight = Math.round(textSize * 1.38);
  const content = (
    <View style={{
      flexDirection: 'row',
      alignItems: 'center',
      gap: compact ? 4 : 5,
      flexShrink: 0,
      paddingVertical: compact ? 2 : 3.5,
      paddingHorizontal: compact ? 7 : 9,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: isSelected ? color : `${color}48`,
      backgroundColor: isSelected ? `${color}26` : `${color}12`,
    }}>
      <View style={{ width: compact ? 5.5 : 6.5, height: compact ? 5.5 : 6.5, borderRadius: 4, backgroundColor: color }} />
      <Text numberOfLines={1} style={{
        fontSize: textSize,
        lineHeight: textLineHeight,
        fontFamily,
        fontWeight: isSelected ? '600' : '500',
        color: colors.foreground,
        fontVariant: ['tabular-nums'],
      }}>{host}</Text>
      {count !== undefined && (
        <Text numberOfLines={1} style={{
          fontSize: Math.max(10, textSize - 0.5),
          lineHeight: textLineHeight,
          fontFamily,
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

const DROPDOWN_WIDTH = 252;

function HostOptionRow({ host, count, color, checked, onPress }: {
  host: string;
  count: number;
  color: string;
  checked: boolean;
  onPress(): void;
}): ReactElement {
  const { colors } = useBase().theme;
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={`Filter by host ${host}`}
      accessibilityState={{ checked }}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        paddingVertical: 7,
        paddingHorizontal: 9,
        borderRadius: 6,
        backgroundColor: hovered ? colors.surface2 : checked ? `${color}14` : 'transparent',
        opacity: pressed ? 0.78 : 1,
      })}
    >
      <View style={{
        width: 15,
        height: 15,
        borderRadius: 4,
        borderWidth: 1.5,
        borderColor: checked ? color : colors.border,
        backgroundColor: checked ? color : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}>
        {checked && <Text style={{ color: '#ffffff', fontSize: 10, lineHeight: 11, fontWeight: '700' }}>✓</Text>}
      </View>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color, flexShrink: 0 }} />
      <Txt size="small" isBold={checked} lines={1} style={{ flex: 1, minWidth: 0 }}>{host}</Txt>
      <Txt size="small" tone="muted">{count}</Txt>
    </Pressable>
  );
}

/**
 * Compact multi-select Host dropdown designed to sit inline on the Home filter row between Areas and Templates.
 * Keeps color-coded host dots on the trigger and lets the user toggle multiple hosts without closing the menu.
 */
export function HostFilterDropdown({ hosts, selected, onToggle, onClear }: {
  hosts: ReadonlyArray<{ host: string; count: number; color: string }>;
  selected: readonly string[];
  onToggle(host: string): void;
  onClear(): void;
}): ReactElement | null {
  const { colors } = useBase().theme;
  const isSheet = useLayout() === 'phone';
  const screenWidth = useScreenWidth();
  const triggerRef = useRef<View>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number; width: number; height: number }>();
  const [hovered, setHovered] = useState(false);

  if (hosts.length === 0) return null;

  const isAll = selected.length === 0;
  const isOpen = anchor !== undefined;
  const singleColor = selected.length === 1 ? hostColor(selected[0]!) : undefined;
  const previewColors = isAll
    ? hosts.slice(0, 4).map((h) => h.color)
    : selected.slice(0, 3).map((name) => hostColor(name));
  const triggerText = isAll
    ? 'All'
    : selected.length === 1
      ? selected[0]!
      : `${selected.length} selected`;

  const openMenu = (): void => {
    triggerRef.current?.measureInWindow((x, y, width, height) => {
      setAnchor({ x, y, width, height });
    });
  };
  const closeMenu = (): void => setAnchor(undefined);

  const dropdownLeft = anchor
    ? Math.max(8, Math.min(anchor.x + anchor.width / 2 - DROPDOWN_WIDTH / 2, Math.max(8, screenWidth - DROPDOWN_WIDTH - 8)))
    : 8;

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
      <View ref={triggerRef} collapsable={false}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isAll ? 'Hosts filter: All hosts' : `Hosts filter: ${selected.join(', ')}`}
          accessibilityState={{ expanded: isOpen }}
          onPress={() => (isOpen ? closeMenu() : openMenu())}
          onHoverIn={() => setHovered(true)}
          onHoverOut={() => setHovered(false)}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            paddingVertical: 4,
            paddingHorizontal: 10,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: singleColor
              ? singleColor
              : !isAll || isOpen || hovered
                ? colors.foregroundMuted
                : colors.border,
            backgroundColor: singleColor
              ? `${singleColor}18`
              : !isAll || isOpen || hovered
                ? colors.surface2
                : colors.surface1,
            opacity: pressed ? 0.78 : 1,
          })}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
            {previewColors.map((color, index) => (
              <View key={index} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
            ))}
          </View>
          <Txt size="small" tone="muted">Hosts</Txt>
          <Txt size="small" tone={isAll ? 'normal' : 'normal'} isBold={!isAll} lines={1}>{triggerText}</Txt>
          <Txt size="tiny" tone="muted">{isOpen ? '▴' : '▾'}</Txt>
        </Pressable>
      </View>

      {!isAll && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear host filter"
          hitSlop={6}
          onPress={onClear}
          style={({ pressed }) => ({
            paddingHorizontal: 5,
            paddingVertical: 2,
            borderRadius: 5,
            opacity: pressed ? 0.65 : 1,
          })}
        >
          <Txt size="small" tone="muted">×</Txt>
        </Pressable>
      )}

      <Modal transparent visible={isOpen} animationType={isSheet ? 'slide' : 'none'} onRequestClose={closeMenu}>
        <Pressable accessibilityLabel="Close host filter menu" onPress={closeMenu} style={{ flex: 1 }}>
          {isSheet && <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.surface0, opacity: 0.6 }} />}
          {anchor && (
            <Pressable
              onPress={() => {}}
              style={[
                {
                  position: 'absolute',
                  padding: 8,
                  gap: 2,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                },
                isSheet
                  ? { left: 0, right: 0, bottom: 0, borderTopLeftRadius: 12, borderTopRightRadius: 12, paddingBottom: 24 }
                  : { top: anchor.y + anchor.height + 6, left: dropdownLeft, width: DROPDOWN_WIDTH, borderRadius: 10 },
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 2, paddingBottom: 6 }}>
                <Txt size="label" tone="muted" isBold>Filter by host</Txt>
                <Spacer />
                {!isAll && <LinkButton label="Clear" onPress={onClear} />}
              </View>

              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel="All hosts"
                accessibilityState={{ checked: isAll }}
                onPress={onClear}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 9,
                  paddingVertical: 7,
                  paddingHorizontal: 9,
                  borderRadius: 6,
                  backgroundColor: isAll ? colors.surface2 : 'transparent',
                  opacity: pressed ? 0.78 : 1,
                })}
              >
                <Txt size="small" isBold={isAll} style={{ flex: 1 }}>All hosts</Txt>
                {isAll && <Txt size="small" tone="accent" isBold>✓</Txt>}
              </Pressable>

              <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 4 }} />

              {hosts.map(({ host, count, color }) => (
                <HostOptionRow
                  key={host}
                  host={host}
                  count={count}
                  color={color}
                  checked={selected.includes(host)}
                  onPress={() => onToggle(host)}
                />
              ))}

              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingTop: 6, paddingHorizontal: 6, marginTop: 2, borderTopWidth: 1, borderColor: colors.border }}>
                <LinkButton label="Done" isUnderlined={false} onPress={closeMenu} />
              </View>
            </Pressable>
          )}
        </Pressable>
      </Modal>
    </View>
  );
}

/** Inline multi-select host filter bar (used inside Unassigned sessions card). */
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
