import type { PluginTheme } from '@getpaseo/plugin';
import type { SettingsInputHandle } from '@getpaseo/plugin/client/ui';
import { createContext, useContext, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { Platform, Pressable, Switch, Text, TextInput, View } from 'react-native';

export type { SettingsInputHandle };
export type SettingsTone = 'muted' | 'accent' | 'success' | 'warning' | 'danger';
type Look = { colors: PluginTheme['colors']; compact: boolean; font: (offset?: number) => { fontSize: number; lineHeight: number; fontFamily?: string } };
export const SettingsLook = createContext<Look | null>(null);
export function useSettingsLook() { return useContext(SettingsLook)!; }
export function settingsLook(theme: PluginTheme, compact: boolean): Look {
  const typography = (theme as PluginTheme & { typography?: { fontFamily?: { ui?: string }; fontSize?: { ui?: number } } }).typography;
  const family = typography?.fontFamily?.ui;
  const fontFamily = Platform.OS === 'web' ? family || 'System' : family && family !== 'system-ui' && !family.includes(',') ? family : undefined;
  const ui = typography?.fontSize?.ui;
  const base = typeof ui === 'number' && Number.isFinite(ui) && ui > 0 ? ui : 14;
  return { colors: theme.colors, compact, font(offset = 0) {
    const fontSize = Math.max(10, base + offset);
    return { fontSize, lineHeight: Math.round(fontSize * 1.4), fontFamily };
  } };
}

function toneColor(colors: PluginTheme['colors'], tone: SettingsTone): string {
  return {
    muted: colors.foregroundMuted,
    accent: colors.accent,
    success: colors.statusSuccess,
    warning: colors.statusWarning,
    danger: colors.statusDanger,
  }[tone];
}

/** A compact status or count pill that adapts cleanly to both dark and light Paseo themes. */
export function SettingsBadge({ label, tone = 'muted', dot = false }: { label: string; tone?: SettingsTone; dot?: boolean }) {
  const { colors, font } = useSettingsLook();
  const accent = toneColor(colors, tone);
  return <View style={{
    flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0,
    paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999,
    borderWidth: 1, borderColor: tone === 'muted' ? colors.border : accent,
    backgroundColor: colors.surface0,
  }}>
    {dot && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accent }} />}
    <Text numberOfLines={1} style={{ ...font(-2), fontWeight: '500', color: tone === 'muted' ? colors.foregroundMuted : colors.foreground, fontVariant: ['tabular-nums'] }}>{label}</Text>
  </View>;
}

export function SettingsSection({ title, description, trailing, children }: { title: string; description?: string; trailing?: ReactNode; children: ReactNode }) {
  const { colors, compact, font } = useSettingsLook();
  return <View style={{ gap: 8, minWidth: 0 }}>
    <View style={{ gap: 2, paddingHorizontal: compact ? 16 : 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <Text accessibilityRole="header" style={{ ...font(-1), fontWeight: '600', color: colors.foregroundMuted }}>{title}</Text>
        {trailing}
      </View>
      {!!description && <Text style={{ ...font(-1), color: colors.foregroundMuted }}>{description}</Text>}
    </View>
    <View style={{ backgroundColor: colors.surface1, borderWidth: compact ? 0 : 1, borderColor: colors.border, borderRadius: 10, overflow: 'hidden' }}>
      {/* Clip the trailing row's bottom divider cleanly against the card edge. */}
      <View style={{ marginBottom: -1 }}>{children}</View>
    </View>
  </View>;
}
type Row = { label: string; hint?: string; error?: string | null; children?: ReactNode };
export function SettingsRow({ label, hint, error, children }: Row) {
  const { colors, compact, font } = useSettingsLook();
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: compact ? 44 : undefined,
    columnGap: compact ? 16 : 24, rowGap: compact ? 8 : 12, paddingHorizontal: 16, paddingVertical: compact ? 11 : 14,
    borderBottomWidth: 1, borderColor: colors.border }}>
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: compact ? 140 : 220, minWidth: 0, gap: 2 }}>
      <Text style={{ ...font(), fontWeight: compact ? '400' : '500', color: colors.foreground }}>{label}</Text>
      {!!hint && <Text style={{ ...font(-1), color: colors.foregroundMuted }}>{hint}</Text>}
      {!!error && <Text style={{ ...font(-1), color: colors.statusWarning }}>{error}</Text>}
    </View>
    {children}
  </View>;
}
function Button({ label, onPress, disabled, accessibilityLabel, expanded, variant = 'default' }: {
  label: string; onPress(): void; disabled?: boolean; accessibilityLabel?: string; expanded?: boolean; variant?: 'default' | 'accent';
}) {
  const { colors, compact, font } = useSettingsLook();
  const isAccent = variant === 'accent';
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled, expanded }} onPress={onPress} disabled={disabled}
    hitSlop={compact ? 4 : 0}
    style={({ pressed }) => ({ alignSelf: 'center', justifyContent: 'center', maxWidth: '100%', minHeight: 32, paddingHorizontal: 12,
      borderWidth: 1, borderRadius: 6, borderColor: isAccent ? colors.accent : colors.border,
      backgroundColor: isAccent ? colors.accent : colors.surface0, opacity: disabled ? 0.45 : pressed ? 0.72 : 1 })}>
    <Text style={{ ...font(-1), color: isAccent ? colors.accentForeground : colors.foreground, fontWeight: '500' }}>{label}</Text>
  </Pressable>;
}
export { Button as SettingsButton };
export function SettingsAction({ actionLabel, onPress, disabled, accessibilityLabel, ...row }: Row & {
  actionLabel: string; onPress(): void; disabled?: boolean; accessibilityLabel?: string;
}) {
  return <SettingsRow {...row}><Button label={actionLabel} onPress={onPress} disabled={disabled} accessibilityLabel={accessibilityLabel} /></SettingsRow>;
}
/** The switch every setting uses, on its own. */
export function SettingsToggle({ label, value, onValueChange, disabled }: { label: string; value: boolean; onValueChange(value: boolean): void; disabled?: boolean }) {
  const { colors } = useSettingsLook();
  return <Switch accessibilityLabel={label} value={value} onValueChange={onValueChange} disabled={disabled}
    style={Platform.OS === 'web' ? { width: 40, height: 24 } : undefined} trackColor={{ true: colors.accent, false: colors.surface2 }} />;
}
export function SettingsSwitch({ value, onValueChange, disabled, ...row }: Row & { value: boolean; onValueChange(value: boolean): void; disabled?: boolean }) {
  return <SettingsRow {...row}><SettingsToggle label={row.label} value={value} onValueChange={onValueChange} disabled={disabled} /></SettingsRow>;
}
export function SettingsSelect<T extends string>({ options, value, onValueChange, disabled, ...row }: Row & {
  value: T; options: readonly { label: string; value: T }[]; onValueChange(value: T): void; disabled?: boolean;
}) {
  const { colors, font } = useSettingsLook();
  const [open, show] = useState(false);
  const choice = options.find(o => o.value === value)?.label ?? value;
  return <><SettingsRow {...row}><Button label={choice + '  ▾'} accessibilityLabel={row.label + ' · ' + choice} expanded={open}
    disabled={disabled} onPress={() => show(!open)} /></SettingsRow>
    {open && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 4, borderBottomWidth: 1, borderColor: colors.border }}>
      {options.map(o => <Pressable key={o.value} accessibilityRole="button" disabled={disabled} accessibilityState={{ selected: o.value === value }}
        onPress={() => { show(false); onValueChange(o.value); }} style={({ pressed }) => ({ padding: 8, borderRadius: 4, backgroundColor: o.value === value ? colors.surface2 : colors.surface1, opacity: pressed ? 0.75 : 1 })}>
        <Text style={{ ...font(-1), color: colors.foreground }}>{o.label}</Text></Pressable>)}</View>}
  </>;
}
export function SettingsInput({ initialValue, onChangeText, disabled, secureTextEntry, ref, ...row }: Row & {
  initialValue?: string; onChangeText(text: string): void; disabled?: boolean; secureTextEntry?: boolean; ref?: Ref<SettingsInputHandle>;
}) {
  const { colors, font } = useSettingsLook();
  const [text, setText] = useState(initialValue ?? '');
  const input = useRef<TextInput>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus(), blur: () => input.current?.blur(), getText: () => text,
    replaceText: setText }), [text]);
  return <SettingsRow {...row}><TextInput ref={input} accessibilityLabel={row.label} value={text} editable={!disabled} secureTextEntry={secureTextEntry}
    autoCapitalize="none" autoCorrect={false} onChangeText={v => { setText(v); onChangeText(v); }}
    style={{ ...font(), borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0,
      color: colors.foreground, minHeight: 32, minWidth: 100, maxWidth: '100%', paddingHorizontal: 8, flexGrow: 1 }} /></SettingsRow>;
}
/** A text field with its own Save button, for a value that is saved on its own: a key, a token or an endpoint. */
export function SettingsField({ label, hint, savedHint, saved, secret, placeholder, onSave, onRemove, saving }: Row & {
  saved?: string; savedHint?: string; secret?: boolean; placeholder?: string;
  onSave(text: string): Promise<boolean>; onRemove?(): void; saving: boolean;
}) {
  const { colors, font } = useSettingsLook();
  const [draft, setDraft] = useState('');
  return <SettingsRow label={label} hint={saved ? savedHint : hint}>
    <View style={{ flexDirection: 'row', flexShrink: 1, gap: 8 }}>
      <TextInput accessibilityLabel={label} value={draft} onChangeText={setDraft} placeholder={placeholder} placeholderTextColor={colors.foregroundMuted}
        secureTextEntry={secret} autoCapitalize="none" autoCorrect={false}
        style={{ ...font(), borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, flexGrow: 1, flexBasis: 220,
          color: colors.foreground, minHeight: 32, paddingHorizontal: 8 }} />
      <Button label="Save" disabled={saving || !draft.trim()} onPress={() => void onSave(draft.trim()).then(ok => { if (ok) setDraft(''); })} />
      {saved && onRemove && <Button label="Remove" disabled={saving} onPress={onRemove} />}
    </View>
  </SettingsRow>;
}

/** Segmented single-choice radio control inside a `SettingsRow` (e.g. Weaving mode, Map language). */
export function SettingsSegments<T extends string>({
  label,
  hint,
  error,
  options,
  value,
  disabled = false,
  onChange,
}: Row & {
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  disabled?: boolean;
  onChange(value: T): void;
}) {
  const { colors, font } = useSettingsLook();
  return <SettingsRow label={label} hint={hint} error={error}>
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        padding: 3,
        borderRadius: 8,
        backgroundColor: colors.surface2,
      }}
    >
      {options.map(option => {
        const selected = value === option.id;
        return <Pressable
          key={option.id}
          accessibilityRole="radio"
          accessibilityLabel={option.label}
          accessibilityState={{ checked: selected, disabled }}
          disabled={disabled}
          onPress={() => { if (!selected) onChange(option.id); }}
          style={({ pressed }) => ({
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: selected ? colors.border : 'transparent',
            backgroundColor: selected ? colors.surface0 : 'transparent',
            opacity: disabled ? 0.5 : pressed ? 0.78 : 1,
          })}
        >
          <Text style={{
            ...font(-1),
            fontWeight: selected ? '600' : '400',
            color: selected ? colors.foreground : colors.foregroundMuted,
          }}>
            {option.label}
          </Text>
        </Pressable>;
      })}
    </View>
  </SettingsRow>;
}
