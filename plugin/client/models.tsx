import type { RpcInput, RpcOutput } from '@getpaseo/plugin';
import { useRpc } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { localTime } from '../../src/shared/board-time.ts';
import type { AnthropicAccount, CatalogModel, ModelProvider, ModelSelection, SecretSlot } from '../../src/shared/model-settings.ts';
import { modelCatalog, modelSettings, workerCheck } from '../shared/models.ts';
import { SettingsAction, SettingsField, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, useSettingsLook } from './settings-look.tsx';

type Settings = RpcOutput<typeof modelSettings>;
type Change = NonNullable<RpcInput<typeof modelSettings>['change']>;
type Save = (change: Change) => Promise<boolean>;
type ProviderState = Settings['providers'][number];
type Catalog = RpcOutput<typeof modelCatalog>['providers'][number];
/** What one picker may choose from: a provider and the models it offered. */
type Source = { provider: ModelProvider; catalog: Catalog };

const PROVIDERS = {
  paseo: { name: 'Paseo', about: 'Runs analysis as a background agent on this host’s Claude provider. No key needed.' },
  anthropic: { name: 'Anthropic', about: 'Claude models through a Claude Code login or an Anthropic API key.' },
  openai: { name: 'OpenAI', about: 'GPT models with an OpenAI API key.' },
  gemini: { name: 'Gemini', about: 'Gemini models with a Google AI Studio API key.' },
  openrouter: { name: 'OpenRouter', about: 'Models from many vendors with one OpenRouter key.' },
  custom: { name: 'Custom endpoint', about: 'Any OpenAI-compatible API, such as another coding plan.' },
} as const satisfies Record<ModelProvider, { name: string; about: string }>;
const PLACEHOLDERS = {
  anthropic: 'sk-ant-api03-…', claude_code: 'sk-ant-oat01-…', openai: 'sk-…', gemini: 'AIza…', openrouter: 'sk-or-…', custom: 'API key',
} as const satisfies Record<SecretSlot, string>;
const ACCOUNTS: Record<AnthropicAccount, { label: string; hint: string }> = {
  claude_code: { label: 'Claude Code login', hint: 'The coding plan or subscription behind this machine’s Claude Code login, or a setup token.' },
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

/** The test of one provider: one of its models calls a tool and returns a checked result. */
function Test({ provider, version }: { provider: ModelProvider; version: string }) {
  const check = useRpc(workerCheck);
  const cache = useQueryClient();
  const [started, setStarted] = useState(false);
  const key = ['task-manager-probe', provider, version];
  const probe = useQuery({ queryKey: key, queryFn: () => check({ provider }), enabled: started, retry: false,
    refetchInterval: query => query.state.data?.status === 'running' ? 1500 : false });
  const start = useMutation({ mutationFn: () => check({ provider, start: true }), onSuccess: data => { cache.setQueryData(key, data); setStarted(true); } });
  return <SettingsAction label={'Test ' + PROVIDERS[provider].name} actionLabel="Test"
    hint={start.error?.message || (started ? probe.data?.message : undefined) || 'Calls one of its models, uses a tool and checks the result.'}
    disabled={start.isPending || probe.data?.status === 'running'} onPress={() => start.mutate()} />;
}

function Provider({ provider, catalog, saving, save }: { provider: ProviderState; catalog?: Catalog; saving: boolean; save: Save }) {
  const id = provider.provider;
  const { name, about } = PROVIDERS[id];
  const account = provider.account ?? 'claude_code';
  // Say what is missing before anything else: a provider that is off, has no key, or refused to list its models.
  const hint = !provider.enabled ? about : !provider.ready ? provider.missing
    : catalog?.status === 'error' || catalog?.status === 'unconfigured' ? catalog.message
    : catalog?.status === 'ready' ? `${about} ${catalog.models.length} models.` : `${about} Loading models…`;
  const details: ReactNode[] = [];
  if (provider.enabled) {
    if (id === 'anthropic') details.push(
      <SettingsSelect<AnthropicAccount> key="account" label="Account" hint={ACCOUNTS[account].hint} value={account} disabled={saving}
        options={[{ value: 'claude_code', label: ACCOUNTS.claude_code.label }, { value: 'api_key', label: ACCOUNTS.api_key.label }]}
        onValueChange={next => void save({ kind: 'provider', provider: id, account: next })} />,
      account === 'claude_code'
        ? <SecretField key="token" slot="claude_code" label="Setup token" provider={provider} saving={saving} save={save}
            hint="Optional. Without one this machine’s Claude Code login is used." savedHint="Saved. Remove it to use this machine’s Claude Code login." />
        : <SecretField key="key" slot="anthropic" label="API key" provider={provider} saving={saving} save={save}
            hint={ACCOUNTS.api_key.hint} savedHint="Saved. Paste another key to replace it, or remove it." />);
    if (id === 'custom') details.push(
      <SettingsField key="url" label="Base URL" placeholder="https://api.example.com/v1" saving={saving}
        hint={provider.baseUrl ? `Now ${provider.baseUrl}` : 'Its models load from <base URL>/models.'}
        onSave={value => save({ kind: 'provider', provider: id, baseUrl: value })} />,
      <SecretField key="key" slot="custom" label="API key" provider={provider} saving={saving} save={save}
        hint="Billed to this key." savedHint="Saved. Paste another key to replace it, or remove it." />);
    if (id === 'openai' || id === 'gemini' || id === 'openrouter') details.push(
      <SecretField key="key" slot={id} label="API key" provider={provider} saving={saving} save={save}
        hint="Billed to this key." savedHint="Saved. Paste another key to replace it, or remove it." />);
    if (provider.ready) details.push(
      <Test key="test" provider={id} version={[provider.account, provider.baseUrl, provider.stored.api_key, provider.stored.oauth_token].join(':')} />);
  }
  return <>
    <SettingsSwitch label={name} hint={hint} value={provider.enabled} disabled={saving} onValueChange={enabled => void save({ kind: 'provider', provider: id, enabled })} />
    {details}
  </>;
}

/** One role's model. The picker expands in place and lists the providers that are on, behind a search box. */
function ModelPicker({ label, hint, value, sources, saving, save }: {
  label: string; hint: string; value: ModelSelection; sources: Source[]; saving: boolean; save(selection: ModelSelection): Promise<boolean>;
}) {
  const { colors, font } = useSettingsLook();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = sources.find(source => source.provider === value.provider)?.catalog.models.find(model => model.id === value.model);
  const search = query.trim().toLowerCase();
  const matches = (models: CatalogModel[]) => search ? models.filter(model => model.id.toLowerCase().includes(search) || model.label.toLowerCase().includes(search)) : models;
  const choose = (selection: ModelSelection) => void save(selection).then(saved => { if (saved) setOpen(false); });
  const option = { minHeight: 32, paddingHorizontal: 8, borderRadius: 4 } as const;
  return <>
    <SettingsAction label={label} hint={hint} actionLabel={`${current?.label ?? value.model} · ${PROVIDERS[value.provider].name}`}
      accessibilityLabel={`${label} model: ${current?.label ?? value.model} on ${PROVIDERS[value.provider].name}`} disabled={saving} onPress={() => setOpen(!open)} />
    {open && <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
      <TextInput accessibilityRole="search" accessibilityLabel={'Search models for ' + label} value={query} onChangeText={setQuery}
        placeholder="Search models" placeholderTextColor={colors.foregroundMuted} autoCapitalize="none" autoCorrect={false}
        style={{ ...font(), color: colors.foreground, minHeight: 32, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }} />
      {sources.length === 0 && <Text style={{ ...font(-1), color: colors.foregroundMuted }}>No provider is on yet. Turn one on under Providers.</Text>}
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 320 }}>
        {sources.map(({ provider, catalog }) => <View key={provider}>
          <Text accessibilityRole="header" style={{ ...font(-1), fontWeight: '500', color: colors.foregroundMuted, paddingVertical: 6 }}>
            {PROVIDERS[provider].name}{catalog.status === 'ready' ? ` · ${catalog.models.length}` : ''}</Text>
          {catalog.status !== 'ready' && <Text style={{ ...font(-1), color: colors.foregroundMuted }}>{catalog.message}</Text>}
          {catalog.status === 'ready' && matches(catalog.models).map(model => {
            const selected = provider === value.provider && model.id === value.model;
            return <Pressable key={model.id} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={`${model.label} (${model.id})`}
              onPress={() => choose({ provider, model: model.id })}
              style={{ ...option, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: selected ? colors.surface2 : 'transparent' }}>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={{ ...font(), color: colors.foreground }}>{model.label}</Text>
                {model.id !== model.label && <Text numberOfLines={1} style={{ ...font(-2), color: colors.foregroundMuted }}>{model.id}</Text>}
              </View>
              {selected && <Icon name="Check" size={14} color={colors.accent} />}
            </Pressable>;
          })}
          {/* A model the provider serves but its list lacks can still be chosen by typing its ID. */}
          {catalog.status === 'ready' && search && !catalog.models.some(model => model.id === query.trim()) &&
            <Pressable accessibilityRole="button" accessibilityLabel={`Use ${query.trim()} as a model ID on ${PROVIDERS[provider].name}`}
              onPress={() => choose({ provider, model: query.trim() })} style={{ ...option, justifyContent: 'center' }}>
              <Text numberOfLines={1} style={{ ...font(), color: colors.accent }}>Use “{query.trim()}” as a model ID</Text>
            </Pressable>}
        </View>)}
      </ScrollView>
    </View>}
  </>;
}

export function ModelSettings({ wide }: { wide: boolean }) {
  const rpc = useRpc(modelSettings);
  const list = useRpc(modelCatalog);
  const cache = useQueryClient();
  const [state, setState] = useState<Settings>();
  const [saving, setSaving] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  const [error, setError] = useState<{ where: 'providers' | 'models'; text: string }>();
  useEffect(() => {
    if (saving) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const current = await rpc({});
        if (active) {
          setState(current);
          setReadFailed(false);
        }
      } catch {
        if (active) setReadFailed(true);
      } finally {
        if (active) timer = setTimeout(refresh, 30_000);
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [rpc, saving]);

  const save: Save = async change => {
    setSaving(true);
    setError(undefined);
    try {
      setState(await rpc({ change }));
      return true;
    } catch (failure) {
      const models = change.kind === 'model' || change.kind === 'steward';
      const what = models ? 'the model' : change.kind === 'secret' ? 'the key or token' : 'the provider';
      setError({ where: models ? 'models' : 'providers', text: `Could not save ${what}: ${failure instanceof Error ? failure.message : 'check the value and try again.'}` });
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Models load from every provider that is on, and again whenever a provider, its key or its endpoint changes.
  const signature = state?.providers.map(p => [p.provider, p.enabled, p.account, p.baseUrl, p.stored.api_key, p.stored.oauth_token].join(':')).join('|');
  const key = ['task-manager-model-catalog', signature];
  const catalog = useQuery({ queryKey: key, queryFn: () => list({}), enabled: signature !== undefined, retry: false });
  const entry = (id: ModelProvider) => catalog.data?.providers.find(item => item.provider === id);
  // The roles pick from every provider that is on. Steward is a Paseo agent, so it always picks from Paseo's models.
  const sources = (ids: ModelProvider[]): Source[] => ids.flatMap(id => { const item = entry(id); return item ? [{ provider: id, catalog: item }] : []; });
  const roleSources = sources(state?.providers.filter(p => p.enabled).map(p => p.provider) ?? []);
  const stewardSources = sources(['paseo']);
  const reload = () => void list({ refresh: true }).then(fresh => { cache.setQueryData(key, fresh); setReloadFailed(false); }, () => setReloadFailed(true));

  return <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 24 : 12 }}>
    {state && <View style={{ flex: wide ? 1 : undefined, minWidth: 0 }}><SettingsSection title="Providers">
      <SettingsRow label="Providers run the models" hint="Turn a provider on and give it what it needs. Its models then appear under Analysis models." />
      {state.providers.map(provider => <Provider key={provider.provider} provider={provider} catalog={entry(provider.provider)} saving={saving} save={save} />)}
      {error?.where === 'providers' && <SettingsRow label={error.text} />}
    </SettingsSection></View>}
    <View style={{ width: wide && state ? '44%' : undefined, maxWidth: wide && state ? 640 : undefined, minWidth: 0 }}><SettingsSection title="Analysis models">
      {!state && <SettingsRow label={readFailed ? 'Could not load model settings. Check the center status.' : 'Loading model settings…'} />}
      {state && <>
        <SettingsRow label={!state.enabled ? 'Analysis disabled' : state.paused_until ? 'Analysis paused' : 'Analysis enabled'}
          hint={state.paused_until ? `Resumes at ${localTime(state.paused_until)}` : undefined} />
        <SettingsAction label="Model lists" actionLabel="Reload" disabled={catalog.isFetching}
          hint={catalog.isError || reloadFailed ? 'Could not load models. Check the center status, then reload.' : catalog.isPending ? 'Loading models…' : 'Loaded from every provider that is on.'}
          onPress={reload} />
        {state.roles.map(row => {
          const provider = state.providers.find(item => item.provider === row.provider);
          const problem = !provider?.enabled ? `${PROVIDERS[row.provider].name} is off.` : !provider.ready ? provider.missing : undefined;
          return <ModelPicker key={row.role} label={row.label} value={{ provider: row.provider, model: row.model }} sources={roleSources} saving={saving}
            hint={[problem, `${row.calls} calls in 7 days · ${row.failures} failed`].filter(Boolean).join(' ')}
            save={({ provider: next, model }) => save({ kind: 'model', role: row.role, provider: next, model })} />;
        })}
        <ModelPicker label="Steward" value={{ provider: 'paseo', model: state.steward.model }} sources={stewardSources} saving={saving}
          hint="Used for Ask Steward conversations. Runs on Paseo’s Claude provider." save={({ model }) => save({ kind: 'steward', provider: 'claude', model })} />
      </>}
      {error?.where === 'models' && <SettingsRow label={error.text} />}
    </SettingsSection></View>
  </View>;
}
