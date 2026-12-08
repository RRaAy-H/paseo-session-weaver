import { Icon } from '@getpaseo/plugin/client/ui';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { localTime } from '../../src/shared/board-time.ts';
import {
  ANTHROPIC_ACCOUNTS, LLM_ROLES, formatPaseoModel, parsePaseoModel, samePaseoModel,
  type AnthropicAccount, type CatalogModel, type ModelProvider, type ModelSelection, type SecretSlot,
} from '../../src/shared/model-settings.ts';
import type { ProbeMode } from '../shared/models.ts';

type LlmRole = (typeof LLM_ROLES)[number];
import {
  MODELS_POLL_MS, providerProbeVersion, useModelProviders, useProviderProbe,
  type ModelCatalogEntry, type ModelChange, type ModelProviderState,
} from './center-state.ts';
import {
  SettingsAction, SettingsBadge, SettingsButton, SettingsField, SettingsRow, SettingsSection, SettingsToggle, useSettingsLook,
  type SettingsTone,
} from './settings-look.tsx';

type Save = (change: ModelChange) => Promise<boolean>;
type ProviderState = ModelProviderState;
type Catalog = ModelCatalogEntry;
/** What one picker may choose from: a provider and the models it offered. */
type Source = { provider: ModelProvider; catalog: Catalog };

const PROVIDERS = {
  paseo: { name: 'Paseo', about: 'Runs analysis as a background agent using any ready provider configured in Paseo (Claude, Codex, OpenCode, Antigravity, etc.). No key needed.' },
  anthropic: { name: 'Anthropic', about: 'Claude models through a Claude Code login or an Anthropic API key.' },
  openai: { name: 'OpenAI', about: 'GPT models with an OpenAI API key.' },
  gemini: { name: 'Gemini', about: 'Gemini models with a Google AI Studio API key.' },
  openrouter: { name: 'OpenRouter', about: 'Models from many vendors with one OpenRouter key.' },
  custom: { name: 'Custom endpoint', about: 'Any OpenAI-compatible API, such as another coding plan.' },
} as const satisfies Record<ModelProvider, { name: string; about: string }>;

function sameSelectionModel(provider: ModelProvider, a: string, b: string): boolean {
  return provider === 'paseo' ? samePaseoModel(a, b) : a === b;
}

function modelGroups(models: CatalogModel[]): string[] {
  const groups: string[] = [];
  for (const model of models) {
    if (model.group && !groups.includes(model.group)) groups.push(model.group);
  }
  return groups;
}

function stripGroupPrefix(label: string, group?: string): string {
  if (!group) return label;
  const prefix = group + ' · ';
  return label.startsWith(prefix) ? label.slice(prefix.length) : label;
}
const PLACEHOLDERS = {
  anthropic: 'sk-ant-api03-…', claude_code: 'sk-ant-oat01-…', openai: 'sk-…', gemini: 'AIza…', openrouter: 'sk-or-…', custom: 'API key',
} as const satisfies Record<SecretSlot, string>;
const ACCOUNTS: Record<AnthropicAccount, { label: string; hint: string }> = {
  login: { label: 'Claude Code login', hint: 'The coding plan or subscription of this machine’s Claude Code login.' },
  oauth_token: { label: 'Setup token', hint: 'A token from claude setup-token, on the same plan.' },
  api_key: { label: 'API key', hint: 'Billed per token to your Anthropic API account.' },
};

/** A key or token. It is saved on its own, and afterwards known only by its last four characters. */
function SecretField({ slot, label, hint, savedHint, provider, saving, save }: {
  slot: SecretSlot; label: string; hint: string; savedHint: string; provider: ProviderState; saving: boolean; save: Save;
}) {
  return <SettingsField label={label} secret placeholder={PLACEHOLDERS[slot]} saving={saving} hint={hint} savedHint={savedHint}
    saved={slot === 'claude_code' ? provider.stored.oauth_token : provider.stored.api_key}
    onSave={value => save({ kind: 'secret', slot, value })} onRemove={() => void save({ kind: 'secret', slot })} />;
}

function probeStatus(probeState: ReturnType<typeof useProviderProbe>): { text: string; tone: SettingsTone } | undefined {
  if (probeState.start.error) {
    return { text: probeState.start.error.message, tone: 'warning' };
  }
  if (!probeState.started || !probeState.probe.data) return undefined;
  const { status, message } = probeState.probe.data;
  const tone: SettingsTone = status === 'passed' ? 'success' : status === 'failed' ? 'warning' : 'muted';
  return { text: message, tone };
}

/** One of the ways into Anthropic. Choosing one leaves the others. */
function AccessMethod({ method, account, saving, save }: { method: AnthropicAccount; account: AnthropicAccount; saving: boolean; save: Save }) {
  const { colors, compact, font } = useSettingsLook();
  const chosen = method === account;
  return <Pressable accessibilityRole="radio" aria-checked={chosen} accessibilityLabel={ACCOUNTS[method].label} disabled={saving}
    onPress={() => void save({ kind: 'provider', provider: 'anthropic', account: method })}
    style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: compact ? 16 : 24, rowGap: compact ? 8 : 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 44, borderBottomWidth: 1, borderColor: colors.border }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', flexGrow: 1, flexShrink: 1, flexBasis: compact ? 140 : 220, minWidth: 0, gap: 10 }}>
      <View style={{ width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: chosen ? colors.accent : colors.foregroundMuted, alignItems: 'center', justifyContent: 'center' }}>
        {chosen && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }} />}
      </View>
      <Text style={{ ...font(), fontWeight: compact ? '400' : '500', color: colors.foreground }}>{ACCOUNTS[method].label}</Text>
    </View>
    <Text style={{ ...font(-1), color: colors.foregroundMuted, flexShrink: 1 }}>{ACCOUNTS[method].hint}</Text>
  </Pressable>;
}

/** A provider on one line: its name, status, and switch. Opening the row shows how to configure its access. */
function Provider({ provider, catalog, saving, save }: {
  provider: ProviderState;
  catalog?: Catalog;
  saving: boolean;
  save: Save;
}) {
  const { colors, compact, font } = useSettingsLook();
  const [open, setOpen] = useState(false);
  const id = provider.provider;
  const { name, about } = PROVIDERS[id];
  const account = provider.account ?? 'login';
  // Off says what the provider is. On says how far it is: what is missing, why it refused, or the way in and its models.
  const paseoGroups = id === 'paseo' && catalog?.status === 'ready' ? modelGroups(catalog.models) : [];
  const wayIn = id === 'anthropic'
    ? ACCOUNTS[account].label
    : id === 'paseo'
      ? (paseoGroups.length > 0 ? paseoGroups.join(', ') : undefined)
      : provider.stored.api_key === undefined ? undefined : 'Key saved';
  const summary = !provider.enabled ? about : !provider.ready ? provider.missing
    : catalog?.status === 'error' || catalog?.status === 'unconfigured' ? catalog.message
    : [wayIn, catalog?.status === 'ready' ? `${catalog.models.length} models` : undefined].filter(Boolean).join(' · ') || 'Loading models…';
  const details: ReactNode[] = [];
  if (id === 'anthropic') details.push(
    <View key="methods" accessibilityRole="radiogroup" accessibilityLabel="Access method">
      <Text accessibilityRole="header" style={{ ...font(-1), fontWeight: '500', color: colors.foregroundMuted, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 2 }}>Access method</Text>
      {ANTHROPIC_ACCOUNTS.map(method => <AccessMethod key={method} method={method} account={account} saving={saving} save={save} />)}
    </View>,
    account === 'oauth_token'
      ? <SecretField key="token" slot="claude_code" label="Setup token" provider={provider} saving={saving} save={save}
          hint={ACCOUNTS.oauth_token.hint} savedHint="Saved. Paste another token to replace it, or remove it." />
      : account === 'api_key'
        ? <SecretField key="key" slot="anthropic" label="API key" provider={provider} saving={saving} save={save}
            hint={ACCOUNTS.api_key.hint} savedHint="Saved. Paste another key to replace it, or remove it." />
        : <SettingsRow key="login" label="Nothing to fill in" hint="Calls use the Claude Code login of the machine the center runs on." />);
  if (id === 'custom') details.push(
    <SettingsField key="url" label="Base URL" placeholder="https://api.example.com/v1" saving={saving}
      hint={provider.baseUrl ? `Now ${provider.baseUrl}` : 'Its models load from <base URL>/models.'}
      onSave={value => save({ kind: 'provider', provider: id, baseUrl: value })} />);
  if (id === 'openai' || id === 'gemini' || id === 'openrouter' || id === 'custom') details.push(
    <SecretField key="key" slot={id} label="API key" provider={provider} saving={saving} save={save}
      hint="Billed to this key." savedHint="Saved. Paste another key to replace it, or remove it." />);
  return <>
    <View style={{ flexDirection: 'row', alignItems: 'center', borderBottomWidth: open ? 0 : 1, borderColor: colors.border, backgroundColor: open ? colors.surface0 : undefined }}>
      <Pressable accessibilityRole="button" accessibilityLabel={name} aria-expanded={open} onPress={() => setOpen(!open)}
        style={({ pressed }) => ({
          flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8,
          paddingLeft: 16, paddingRight: 10, paddingVertical: 12,
          backgroundColor: pressed ? colors.surface2 : 'transparent',
        })}>
        <View style={{ flex: 1, minWidth: 0, flexDirection: compact ? 'column' : 'row', alignItems: compact ? 'flex-start' : 'center', gap: compact ? 2 : 10 }}>
          <Text numberOfLines={1} style={{ ...font(), fontWeight: '500', color: colors.foreground, flexShrink: 0 }}>{name}</Text>
          <Text numberOfLines={compact ? 2 : 1} style={{ ...font(-1), flexShrink: 1, color: colors.foregroundMuted }}>{summary}</Text>
        </View>
        <Icon name={open ? 'ChevronDown' : 'ChevronRight'} size={14} color={colors.foregroundMuted} />
      </Pressable>
      <View style={{ paddingRight: 12, paddingLeft: 2, paddingVertical: 8 }}>
        <SettingsToggle label={name} value={provider.enabled} disabled={saving} onValueChange={enabled => void save({ kind: 'provider', provider: id, enabled })} />
      </View>
    </View>
    {open && <View style={{ padding: 12, gap: 10, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
      <Text style={{ ...font(-1), color: colors.foregroundMuted, paddingHorizontal: 4 }}>{about}</Text>
      {details.length > 0 && <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: 'hidden', backgroundColor: colors.surface1 }}>{details}</View>}
    </View>}
  </>;
}

const ROLE_ABOUT: Partial<Record<LlmRole, string>> = {
  digest: 'Session summaries, Session Maps & turn headers',
  curate: 'Project boards, modules & reviews',
};

/** One role's model. Expands in place to pick a model and includes a direct live Test button for the assigned model. */
function ModelPicker({ hostId, label, hint, value, sources, probeVersion, probeMode, canTest, saving, save }: {
  hostId?: string;
  label: string;
  hint: string;
  value: ModelSelection;
  sources: Source[];
  probeVersion: string;
  probeMode?: ProbeMode;
  canTest: boolean;
  saving: boolean;
  save(selection: ModelSelection): Promise<boolean>;
}) {
  const { colors, font } = useSettingsLook();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const probeState = useProviderProbe(hostId, value.provider, probeVersion, value.model, probeMode);
  const feedback = probeStatus(probeState);
  const current = sources.find(source => source.provider === value.provider)?.catalog.models.find(model => sameSelectionModel(value.provider, model.id, value.model));
  const search = query.trim().toLowerCase();
  const matches = (models: CatalogModel[], activeGroup: string | null) => models.filter(model => {
    if (activeGroup && model.group !== activeGroup) return false;
    if (!search) return true;
    return model.id.toLowerCase().includes(search)
      || model.label.toLowerCase().includes(search)
      || (model.group?.toLowerCase().includes(search) ?? false);
  });
  const choose = (selection: ModelSelection) => void save(selection).then(saved => { if (saved) setOpen(false); });
  const option = { minHeight: 32, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4 } as const;
  const pillStyle = (active: boolean) => ({
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: active ? colors.accent : colors.border,
    backgroundColor: active ? colors.surface2 : colors.surface0,
  });
  return <>
    <SettingsRow label={label} hint={hint} status={feedback}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', maxWidth: '100%' }}>
        <SettingsButton label={`${current?.label ?? value.model} · ${PROVIDERS[value.provider].name}`}
          accessibilityLabel={`${label} model: ${current?.label ?? value.model} on ${PROVIDERS[value.provider].name}`}
          expanded={open} disabled={saving} onPress={() => setOpen(!open)} />
        <SettingsButton label={probeState.isRunning ? 'Testing…' : 'Test'}
          accessibilityLabel={`Test ${label} model (${current?.label ?? value.model})`}
          disabled={saving || !canTest || probeState.isRunning}
          onPress={() => probeState.start.mutate()} />
      </View>
    </SettingsRow>
    {open && <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
      <TextInput accessibilityRole="search" accessibilityLabel={'Search models for ' + label} value={query} onChangeText={setQuery}
        placeholder="Search models or provider (claude, codex, opencode, antigravity…)" placeholderTextColor={colors.foregroundMuted} autoCapitalize="none" autoCorrect={false}
        style={{ ...font(), color: colors.foreground, minHeight: 32, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }} />
      {sources.length === 0 && <Text style={{ ...font(-1), color: colors.foregroundMuted }}>No provider is on yet. Turn one on under Providers.</Text>}
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 340 }}>
        {sources.map(({ provider, catalog }) => {
          const groups = catalog.status === 'ready' ? modelGroups(catalog.models) : [];
          const hasGroups = groups.length > 1;
          const activeGroup = hasGroups && groupFilter && groups.includes(groupFilter) ? groupFilter : null;
          const filtered = catalog.status === 'ready' ? matches(catalog.models, activeGroup) : [];
          const sections = hasGroups
            ? groups.flatMap(group => {
                const items = filtered.filter(model => model.group === group);
                return items.length > 0 ? [{ group, items }] : [];
              })
            : [{ group: undefined as string | undefined, items: filtered }];
          return <View key={provider}>
            <Text accessibilityRole="header" style={{ ...font(-1), fontWeight: '500', color: colors.foregroundMuted, paddingVertical: 6 }}>
              {PROVIDERS[provider].name}{catalog.status === 'ready' ? ` · ${catalog.models.length}` : ''}</Text>
            {hasGroups && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 6 }}>
              <Pressable accessibilityRole="button" accessibilityState={{ selected: activeGroup === null }} onPress={() => setGroupFilter(null)} style={pillStyle(activeGroup === null)}>
                <Text style={{ ...font(-2), color: activeGroup === null ? colors.foreground : colors.foregroundMuted, fontWeight: activeGroup === null ? '500' : '400' }}>All</Text>
              </Pressable>
              {groups.map(group => {
                const count = catalog.models.filter(model => model.group === group).length;
                const active = activeGroup === group;
                return <Pressable key={group} accessibilityRole="button" accessibilityState={{ selected: active }}
                  onPress={() => setGroupFilter(active ? null : group)} style={pillStyle(active)}>
                  <Text style={{ ...font(-2), color: active ? colors.foreground : colors.foregroundMuted, fontWeight: active ? '500' : '400' }}>{group} · {count}</Text>
                </Pressable>;
              })}
            </View>}
            {catalog.status !== 'ready' && <Text style={{ ...font(-1), color: colors.foregroundMuted }}>{catalog.message}</Text>}
            {catalog.status === 'ready' && sections.map(({ group, items }) => <View key={group ?? 'default'}>
              {group && <Text style={{ ...font(-2), fontWeight: '600', color: colors.foregroundMuted, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 2 }}>
                {group} · {items.length}</Text>}
              {items.map(model => {
                const selected = provider === value.provider && sameSelectionModel(provider, model.id, value.model);
                const displayLabel = hasGroups ? stripGroupPrefix(model.label, model.group) : model.label;
                return <Pressable key={model.id} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={`${model.label} (${model.id})`}
                  onPress={() => choose({ provider, model: model.id })}
                  style={{ ...option, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: selected ? colors.surface2 : 'transparent' }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={{ ...font(), color: colors.foreground }}>{displayLabel}</Text>
                    {model.id !== displayLabel && <Text numberOfLines={1} style={{ ...font(-2), color: colors.foregroundMuted }}>{model.id}</Text>}
                  </View>
                  {selected && <Icon name="Check" size={14} color={colors.accent} />}
                </Pressable>;
              })}
            </View>)}
            {/* A model the provider serves (including custom endpoints without /models) can still be chosen by typing its ID. */}
            {(catalog.status === 'ready' || (provider === 'custom' && catalog.status === 'error')) && search && !catalog.models.some(model => model.id === query.trim()) &&
              <Pressable accessibilityRole="button" accessibilityLabel={`Use ${query.trim()} as a model ID on ${PROVIDERS[provider].name}`}
                onPress={() => choose({ provider, model: query.trim() })} style={{ ...option, justifyContent: 'center' }}>
                <Text numberOfLines={1} style={{ ...font(), color: colors.accent }}>Use “{query.trim()}” as a model ID</Text>
              </Pressable>}
          </View>;
        })}
      </ScrollView>
    </View>}
  </>;
}

/** Splits configured providers into active (enabled) vs inactive (disabled) so disabled providers can stay folded. */
export function partitionProviders<T extends Pick<ProviderState, 'enabled'>>(providers: readonly T[]): {
  enabled: T[];
  disabled: T[];
} {
  const enabled: T[] = [];
  const disabled: T[] = [];
  for (const provider of providers) {
    if (provider.enabled) enabled.push(provider);
    else disabled.push(provider);
  }
  return { enabled, disabled };
}

export function ModelSettings({ wide, hostId }: { wide: boolean; hostId?: string }) {
  const { colors, compact, font } = useSettingsLook();
  const {
    state, readFailed, saving, save: persist, catalog, catalogFor, reloadCatalog, reloadFailed,
  } = useModelProviders({ hostId, pollMs: MODELS_POLL_MS });
  const [error, setError] = useState<{ where: 'providers' | 'models'; text: string }>();
  const [showInactiveProviders, setShowInactiveProviders] = useState(false);

  const save: Save = async change => {
    setError(undefined);
    const result = await persist(change);
    if (result.ok) return true;
    const models = change.kind === 'model' || change.kind === 'steward';
    const what = models ? 'the model' : change.kind === 'secret' ? 'the key or token' : 'the provider';
    const failure = result.error;
    setError({ where: models ? 'models' : 'providers', text: `Could not save ${what}: ${failure instanceof Error ? failure.message : 'check the value and try again.'}` });
    return false;
  };

  // The roles pick from every provider that is on. Steward is a Paseo agent, so it always picks from Paseo's models.
  const sources = (ids: ModelProvider[]): Source[] => ids.flatMap(id => { const item = catalogFor(id); return item ? [{ provider: id, catalog: item }] : []; });
  const { enabled: enabledProviders, disabled: disabledProviders } = partitionProviders(state?.providers ?? []);
  const roleSources = sources(enabledProviders.map(p => p.provider));
  const stewardSources = sources(['paseo']);
  const loaded = (catalog.data?.providers ?? []).flatMap(item => item.status === 'ready' && state?.providers.find(provider => provider.provider === item.provider)?.enabled ? [item] : []);

  const paseoProvider = state?.providers.find(item => item.provider === 'paseo');
  // Keep every provider visible on first setup when none is enabled yet; once at least one is on, fold inactive rows.
  const foldInactive = enabledProviders.length > 0 && disabledProviders.length > 0;
  const readyEnabledCount = enabledProviders.filter(p => p.ready).length;
  const providersTrailing = state ? (
    <SettingsBadge
      dot={enabledProviders.length > 0}
      tone={enabledProviders.length === 0 ? 'muted' : readyEnabledCount === enabledProviders.length ? 'success' : 'warning'}
      label={`${enabledProviders.length} enabled`}
    />
  ) : undefined;

  return <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 24 : 18 }}>
    {state && <View style={{ flex: wide ? 1 : undefined, minWidth: 0 }}><SettingsSection title="Providers" trailing={providersTrailing}>
      {(foldInactive ? enabledProviders : state.providers).map(provider => (
        <Provider key={provider.provider} provider={provider} catalog={catalogFor(provider.provider)} saving={saving} save={save} />
      ))}
      {foldInactive && (
        <View style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingHorizontal: 16,
          paddingVertical: compact ? 9 : 11,
          borderBottomWidth: 1,
          borderColor: colors.border,
        }}>
          <Text style={{ ...font(-1), fontWeight: '500', color: colors.foregroundMuted }}>
            {`More providers (${disabledProviders.length})`}
          </Text>
          <SettingsButton
            size="compact"
            label={showInactiveProviders ? 'Hide' : 'Show'}
            accessibilityLabel={showInactiveProviders ? 'Hide inactive providers' : 'Show inactive providers'}
            expanded={showInactiveProviders}
            onPress={() => setShowInactiveProviders(prev => !prev)}
          />
        </View>
      )}
      {foldInactive && showInactiveProviders && disabledProviders.map(provider => (
        <Provider key={provider.provider} provider={provider} catalog={catalogFor(provider.provider)} saving={saving} save={save} />
      ))}
      {error?.where === 'providers' && <SettingsRow label={error.text} />}
    </SettingsSection></View>}
    <View style={{ width: wide && state ? '44%' : undefined, maxWidth: wide && state ? 640 : undefined, minWidth: 0 }}><SettingsSection title="Analysis models">
      {!state && <SettingsRow label={readFailed ? 'Could not load model settings. Check the center status.' : 'Loading model settings…'} />}
      {state && <>
        {(!state.enabled || state.paused_until) && <SettingsRow label={!state.enabled ? 'Analysis disabled' : 'Analysis paused'}
          hint={state.paused_until ? `Resumes at ${localTime(state.paused_until)}` : undefined} />}
        <SettingsAction label="Model lists" actionLabel="Reload" disabled={catalog.isFetching}
          hint={catalog.isError || reloadFailed ? 'Could not load models. Check the center status, then reload.'
            : catalog.isPending ? 'Loading models…' : loaded.length === 0 ? 'No provider is on yet.'
            : `Loaded ${localTime(loaded.map(item => item.at).sort().at(-1)!)} from ${loaded.length} ${loaded.length === 1 ? 'provider' : 'providers'}.`}
          onPress={reloadCatalog} />
        {state.roles.filter(row => row.role !== 'restage').map(row => {
          const provider = state.providers.find(item => item.provider === row.provider);
          const problem = !provider?.enabled ? `${PROVIDERS[row.provider].name} is off.` : !provider.ready ? provider.missing : undefined;
          const usage = `${row.calls} calls in 7 days · ${row.failures} failed`;
          return <ModelPicker key={row.role} hostId={hostId} label={row.label} value={{ provider: row.provider, model: row.model }}
            sources={roleSources} probeVersion={provider ? providerProbeVersion(provider) : ''} canTest={Boolean(provider?.enabled && provider.ready)} saving={saving}
            hint={[problem, ROLE_ABOUT[row.role], usage].filter(Boolean).join(' · ')}
            save={({ provider: next, model }) => save({ kind: 'model', role: row.role, provider: next, model })} />;
        })}
        <ModelPicker
          hostId={hostId}
          label="Steward"
          value={{ provider: 'paseo', model: formatPaseoModel(state.steward.provider, state.steward.model) }}
          sources={stewardSources}
          probeVersion={paseoProvider ? providerProbeVersion(paseoProvider) : ''}
          probeMode="steward"
          canTest={Boolean(paseoProvider?.ready)}
          saving={saving}
          hint="Used for Ask Steward conversations. Runs on any ready provider configured in Paseo."
          save={({ model }) => {
            const parsed = parsePaseoModel(model);
            return save({ kind: 'steward', provider: parsed.provider, model: parsed.model });
          }}
        />
      </>}
      {error?.where === 'models' && <SettingsRow label={error.text} />}
    </SettingsSection></View>
  </View>;
}
