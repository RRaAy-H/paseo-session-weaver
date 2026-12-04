import type { PluginTheme } from '@getpaseo/plugin';
import { Icon, Modal } from '@getpaseo/plugin/client/ui';
import type { ReactElement, ReactNode, RefObject } from 'react';
import {
  ActivityIndicator, Image, Modal as RNModal, Pressable, ScrollView, Text, useWindowDimensions, View,
  type ScrollView as NativeScrollView,
} from 'react-native';

import { SESSION_WEAVER_ICON, SESSION_WEAVER_MARK_URI } from './brand.ts';
import { useGuideT } from './guide.tsx';

type Colors = PluginTheme['colors'];

const WIDTH = 640;
const HEIGHT = 560;
const INSET = 32;

export type SetupPage = { kind: 'cover' } | { kind: 'step'; index: number; count: number };

export function DialogButton({
  colors,
  compact,
  title,
  icon,
  kind = 'primary',
  disabled,
  loading,
  grow,
  accessibilityLabel,
  onPress,
}: {
  colors: Colors;
  compact?: boolean;
  title: string;
  icon?: string;
  kind?: 'primary' | 'secondary' | 'ghost';
  disabled?: boolean;
  loading?: boolean;
  grow?: boolean;
  accessibilityLabel?: string;
  onPress(): void;
}): ReactElement {
  const isPrimary = kind === 'primary';
  const isSecondary = kind === 'secondary';
  const fg = isPrimary ? colors.accentForeground : colors.foreground;
  const mutedFg = isPrimary ? colors.accentForeground : colors.foregroundMuted;

  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel ?? title}
    accessibilityState={{ disabled: disabled || loading }}
    disabled={disabled || loading}
    onPress={onPress}
    style={({ pressed }) => ({
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      flexGrow: grow ? 1 : 0,
      minHeight: compact ? 40 : 34,
      paddingHorizontal: isPrimary ? 16 : 12,
      borderRadius: 7,
      borderWidth: isSecondary ? 1 : 0,
      borderColor: colors.border,
      backgroundColor: isPrimary
        ? colors.accent
        : isSecondary
          ? colors.surface1
          : pressed ? colors.surface1 : 'transparent',
      opacity: disabled || loading ? 0.48 : pressed ? 0.78 : 1,
    })}
  >
    {loading ? (
      <ActivityIndicator size="small" color={fg} />
    ) : icon ? (
      <Icon name={icon} size={14} color={kind === 'ghost' ? mutedFg : fg} />
    ) : null}
    <Text numberOfLines={1} style={{
      fontSize: compact ? 14 : 13,
      lineHeight: compact ? 19 : 18,
      fontWeight: isPrimary ? '600' : '500',
      color: kind === 'ghost' ? colors.foregroundMuted : fg,
    }}>
      {title}
    </Text>
  </Pressable>;
}

/** Quiet left-aligned footer link (e.g. "Skip setup"). */
export function FooterLink({
  colors,
  compact,
  title,
  hint,
  icon,
  onPress,
}: {
  colors: Colors;
  compact?: boolean;
  title: string;
  hint?: string;
  icon?: string;
  onPress(): void;
}): ReactElement {
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={title}
    accessibilityHint={hint}
    onPress={onPress}
    hitSlop={compact ? 0 : 6}
    style={({ pressed }) => ({
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: compact ? 44 : 32,
      paddingHorizontal: 8,
      borderRadius: 6,
      backgroundColor: pressed ? colors.surface1 : 'transparent',
    })}
  >
    {icon && <Icon name={icon} size={14} color={colors.foregroundMuted} />}
    <Text style={{
      color: colors.foregroundMuted,
      fontSize: compact ? 13 : 12,
      lineHeight: compact ? 18 : 16,
      fontWeight: '500',
    }}>
      {title}
    </Text>
  </Pressable>;
}

/**
 * Fixed-height desktop dialog / native mobile Modal sheet for the Setup Wizard, adapted from Follow-up's
 * `SetupShell`. Stepping never resizes the dialog; cover pages omit the step header for a centered welcome/done card.
 */
export function SetupShell({
  colors,
  compact,
  open,
  page,
  onClose,
  footer,
  scrollRef,
  children,
}: {
  colors: Colors;
  compact: boolean;
  open: boolean;
  page: SetupPage;
  onClose(): void;
  footer: ReactNode;
  scrollRef?: RefObject<NativeScrollView | null>;
  children: ReactNode;
}): ReactElement {
  const t = useGuideT();
  const win = useWindowDimensions();
  const title = t('setupTitle');
  const progress = page.kind === 'step' && page.count > 0 ? (page.index + 1) / page.count : 0;

  const progressRule = page.kind === 'step' && (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={t('stepCounter', { current: page.index + 1, total: page.count })}
      accessibilityValue={{ min: 1, max: page.count, now: page.index + 1 }}
      style={{ height: 2, backgroundColor: colors.surface2 }}
    >
      <View style={{ width: `${Math.min(100, Math.round(progress * 100))}%`, height: 2, backgroundColor: colors.accent }} />
    </View>
  );

  const footerBar = (
    <View style={{
      borderTopWidth: 1,
      borderTopColor: colors.border,
      backgroundColor: compact ? colors.surface1 : colors.surface0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: compact ? 16 : INSET - 8,
      paddingVertical: compact ? 10 : 12,
    }}>
      {footer}
    </View>
  );

  if (compact) {
    const sheetTitle = page.kind === 'step'
      ? `${title} · ${t('stepCounter', { current: page.index + 1, total: page.count })}`
      : title;
    return <Modal title={sheetTitle} open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }} style={{ flex: 1 }}>
        {progressRule}
        <ScrollView
          ref={scrollRef}
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1, backgroundColor: colors.surface0 }}
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingTop: page.kind === 'cover' ? 24 : 16,
            paddingBottom: 24,
            ...(page.kind === 'cover' ? { flexGrow: 1, justifyContent: 'center' as const } : null),
          }}
        >
          {children}
        </ScrollView>
        {footerBar}
      </Modal.Content>
    </Modal>;
  }

  const closeButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close"
      onPress={onClose}
      style={({ pressed }) => ({
        padding: 8,
        borderRadius: 8,
        backgroundColor: pressed ? colors.surface1 : 'transparent',
      })}
    >
      {({ pressed }) => <Icon name="X" size={16} color={pressed ? colors.foreground : colors.foregroundMuted} />}
    </Pressable>
  );

  const cardWidth = Math.max(320, Math.min(WIDTH, (win.width || 960) - 48));
  const cardHeight = Math.max(420, Math.min(HEIGHT, (win.height || 720) - 48));

  return <RNModal transparent visible={open} animationType="fade" onRequestClose={onClose}>
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.55)' }}>
      <View
        accessibilityRole="none"
        accessibilityLabel={title}
        style={{
          width: cardWidth,
          height: cardHeight,
          overflow: 'hidden',
          backgroundColor: colors.surface0,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        {page.kind === 'step' ? (
          <View>
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingLeft: INSET,
              paddingRight: INSET - 16,
              paddingVertical: 11,
            }}>
              <Icon icon={SESSION_WEAVER_ICON} size={16} color={colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 14, fontWeight: '500' }}>
                {title}
              </Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, fontVariant: ['tabular-nums'] }}>
                {t('stepCounter', { current: page.index + 1, total: page.count })}
              </Text>
              {closeButton}
            </View>
            {progressRule}
          </View>
        ) : (
          <View style={{ position: 'absolute', top: 10, right: 10, zIndex: 2 }}>
            {closeButton}
          </View>
        )}

        <ScrollView
          ref={scrollRef}
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{
            paddingHorizontal: INSET,
            paddingTop: page.kind === 'cover' ? 30 : 22,
            paddingBottom: page.kind === 'cover' ? 28 : 24,
            ...(page.kind === 'cover' ? { flexGrow: 1, justifyContent: 'center' as const } : null),
          }}
        >
          {children}
        </ScrollView>

        {footerBar}
      </View>
    </View>
  </RNModal>;
}

/** Welcome cover: app icon tile, title, one-line tagline, 2×2 capabilities grid, and passive-sync note. */
export function WelcomeBody({ colors, compact }: { colors: Colors; compact: boolean }): ReactElement {
  const t = useGuideT();
  const features = [
    { icon: 'Columns3', title: t('featHomeTitle'), line: t('featHomeLine') },
    { icon: 'Layers', title: t('featProjectsTitle'), line: t('featProjectsLine') },
    { icon: 'Map', title: t('featMapTitle'), line: t('featMapLine') },
    { icon: 'MessageCircle', title: t('featStewardTitle'), line: t('featStewardLine') },
  ] as const;

  return <View style={{ gap: compact ? 22 : 28 }}>
    <View style={{ alignItems: 'center', gap: 12 }}>
      <View style={{
        width: compact ? 58 : 64,
        height: compact ? 58 : 64,
        borderRadius: 15,
        overflow: 'hidden',
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}>
        <Image
          accessibilityLabel="Session Weaver"
          source={{ uri: SESSION_WEAVER_MARK_URI }}
          style={{ width: '100%', height: '100%' }}
        />
      </View>
      <View style={{ alignItems: 'center', gap: 6 }}>
        <Text accessibilityRole="header" style={{
          color: colors.foreground,
          fontSize: compact ? 22 : 25,
          lineHeight: compact ? 28 : 31,
          fontWeight: '600',
          letterSpacing: -0.3,
          textAlign: 'center',
        }}>
          {t('welcomeHeading')}
        </Text>
        <Text style={{
          color: colors.foregroundMuted,
          fontSize: compact ? 14 : 13.5,
          lineHeight: compact ? 20 : 20,
          textAlign: 'center',
          maxWidth: 450,
        }}>
          {t('welcomeLead')}
        </Text>
      </View>
    </View>

    <View style={{ flexDirection: compact ? 'column' : 'row', flexWrap: 'wrap', rowGap: compact ? 14 : 20, columnGap: 22 }}>
      {features.map(item => (
        <View key={item.title} style={{ width: compact ? '100%' : '46%', flexGrow: 1, flexDirection: 'row', gap: 12 }}>
          <View style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}>
            <Icon name={item.icon} size={15} color={colors.foreground} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontSize: 13.5, lineHeight: 18, fontWeight: '600', color: colors.foreground }}>{item.title}</Text>
            <Text style={{ fontSize: 12.5, lineHeight: 17, color: colors.foregroundMuted }}>{item.line}</Text>
          </View>
        </View>
      ))}
    </View>

    <Text style={{
      fontSize: 12.5,
      lineHeight: 18,
      color: colors.foregroundMuted,
      textAlign: compact ? 'left' : 'center',
    }}>
      {t('welcomeMeta')}
    </Text>
  </View>;
}

export type DoneFact = { icon: string; tone?: 'success' | 'warning' | 'muted'; line: string };

/** Final cover: quiet green check, summary subtitle, and settled configuration facts card. */
export function DoneBody({
  colors,
  compact,
  isClientMode,
  facts,
}: {
  colors: Colors;
  compact: boolean;
  isClientMode: boolean;
  facts: readonly DoneFact[];
}): ReactElement {
  const t = useGuideT();
  return <View style={{ gap: compact ? 22 : 26 }}>
    <View style={{ alignItems: 'center', gap: 12 }}>
      <View style={{
        width: 54,
        height: 54,
        borderRadius: 27,
        borderWidth: 1.5,
        borderColor: colors.statusSuccess,
        backgroundColor: colors.surface1,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
        <Icon name="Check" size={26} color={colors.statusSuccess} />
      </View>
      <View style={{ alignItems: 'center', gap: 6 }}>
        <Text accessibilityRole="header" style={{
          color: colors.foreground,
          fontSize: compact ? 22 : 25,
          lineHeight: compact ? 28 : 31,
          fontWeight: '600',
          letterSpacing: -0.3,
        }}>
          {t('doneHeading')}
        </Text>
        <Text style={{
          color: colors.foregroundMuted,
          fontSize: compact ? 14 : 13.5,
          lineHeight: 20,
          textAlign: 'center',
          maxWidth: 440,
        }}>
          {isClientMode ? t('doneLeadClient') : t('doneLeadHost')}
        </Text>
      </View>
    </View>

    <View style={{
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      overflow: 'hidden',
      alignSelf: 'center',
      width: '100%',
      maxWidth: 490,
    }}>
      {facts.map((fact, index) => {
        const iconColor = fact.tone === 'success'
          ? colors.statusSuccess
          : fact.tone === 'warning'
            ? colors.statusWarning
            : colors.foregroundMuted;
        return <View key={fact.line} style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 16,
          paddingVertical: 11,
          borderTopWidth: index ? 1 : 0,
          borderTopColor: colors.border,
        }}>
          <Icon name={fact.icon} size={15} color={iconColor} />
          <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: colors.foreground }}>{fact.line}</Text>
        </View>;
      })}
    </View>

    <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.foregroundMuted, textAlign: 'center' }}>
      {t('doneHint')}
    </Text>
  </View>;
}
