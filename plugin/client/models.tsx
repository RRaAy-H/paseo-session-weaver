import { View as LayoutView } from 'react-native';
import { useEffect, useRef, useState } from 'react';
import type { RpcInput, RpcOutput } from '@getpaseo/plugin';
import { useRpc } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, type SettingsInputHandle } from './settings-look.tsx';

import { localTime } from '../../src/shared/board-time.ts';
import { CREDENTIAL_MODES } from '../../src/shared/model-settings.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { modelSettings, workerCheck } from '../shared/models.ts';

type View = RpcOutput<typeof modelSettings>;
type Save = (change: NonNullable<RpcInput<typeof modelSettings>['change']>) => Promise<boolean>;

function ModelChoice({ label, model, hint, options, saving, save }: {
  label: string; model: string; hint: string; options: View['model_options']; saving: boolean; save(model: string): Promise<boolean>;
}) {
  const [custom, setCustom] = useState(!options.some(option => option.id === model));
  const [draft, setDraft] = useState(model);
  return <>
    <SettingsSelect label={label}
      hint={hint}
      value={custom ? '' : model} disabled={saving}
      options={[...options.map(option => ({ value: option.id, label: option.label })), { value: '', label: 'Custom model ID' }]}
      onValueChange={choice => {
        if (!choice || choice === model) {
          setDraft(model);
          setCustom(!choice);
        }
        else void save(choice);
      }} />
    {custom && <>
      <SettingsInput label={label + ' model ID'} initialValue={model} onChangeText={setDraft} disabled={saving} />
      <SettingsAction label={label + ' custom model'} actionLabel="Save model" disabled={saving || !draft.trim() || draft.trim() === model}
        onPress={() => void save(draft.trim())} />
    </>}
  </>;
}

const accountNames = { login: 'Local login', oauth_token: 'OAuth token', api_key: 'API key' };
const origins = { settings: 'Selected in settings', config: 'Configured OAuth token file', default: 'Default' };
function Account({ provider, saving, save }: { provider: View['provider']; saving: boolean; save: Save }) {
  const [mode, setMode] = useState(provider.mode);
  const input = useRef<SettingsInputHandle>(null);
  const [entered, setEntered] = useState(false);
  const suffix = mode === 'login' ? undefined : provider.stored[mode];
  async function apply() {
    const secret = mode === 'login' ? undefined : input.current?.getText().trim() || undefined;
    if (await save({ kind: 'provider', mode, secret })) {
      input.current?.replaceText('');
      setEntered(false);
    }
  }
  return <>
    <SettingsSelect<View['provider']['mode']> label="Provider account" hint={`Active: ${accountNames[provider.mode]} (${origins[provider.origin]})`}
      value={mode} disabled={saving} onValueChange={value => { setMode(value); setEntered(false); }}
      options={CREDENTIAL_MODES.map(value => ({ value, label: accountNames[value] }))} />
    {mode !== 'login' && <SettingsInput ref={input} key={mode} label={accountNames[mode]} secureTextEntry disabled={saving} onChangeText={text => setEntered(Boolean(text.trim()))}
      hint={suffix ? `Saved, ending in ${suffix}. Leave blank to keep.` : 'Enter the credential to use'} />}
    <SettingsAction label="Apply account selection" actionLabel="Save account" disabled={saving || (mode !== 'login' && !suffix && !entered)} onPress={() => void apply()} />
  </>;
}

function WorkerCheck() {
  const check = useRpc(workerCheck);
  const cache = useQueryClient();
  const key = ['task-manager-worker-check'];
  const state = useQuery({ queryKey: key, queryFn: () => check({}), refetchInterval: q => q.state.data?.status === 'running' ? 2000 : false });
  const start = useMutation({ mutationFn: () => check({ start: true }), onSuccess: data => cache.setQueryData(key, data) });
  return <SettingsAction label="Test background worker" actionLabel="Test worker"
    hint={start.error?.message || state.data?.message || 'Runs a synthetic tool call with the digest model on this host.'}
    disabled={start.isPending || state.data?.status === 'running'} onPress={() => start.mutate()} />;
}

export function ModelSettings({ wide }: { wide: boolean }) {
  const rpc = useRpc(modelSettings);
  const [state, setState] = useState<View>();
  const [saving, setSaving] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [error, setError] = useState('');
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
    setError('');
    try {
      setState(await rpc({ change }));
      return true;
    } catch {
      setError(change.kind === 'executor' ? 'Could not save the analysis executor.' : change.kind !== 'provider' ? 'Could not save the model. Check its ID and try again.' : 'Could not save the account. Check your credentials and try again.');
      return false;
    } finally {
      setSaving(false);
    }
  };
  return <LayoutView style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 24 : 12 }}>
    {state && <LayoutView style={{ flex: wide ? 1 : undefined, minWidth: 0 }}><SettingsSection title="Analysis execution">
      <SettingsSelect label="Run analysis with" value={state.executor} disabled={saving}
        options={[{ value: 'sdk', label: 'Claude Agent SDK' }, { value: 'paseo', label: 'Paseo background agent' }]}
        hint={state.executor === 'paseo' ? 'Uses the Claude provider login on this Paseo host. Each job has a separate worker. Its history remains in Paseo after archiving.'
          : 'Uses the account selected below for summaries, project curation and stage review.'}
        onValueChange={executor => void save({ kind: 'executor', executor })} />
      {state.executor === 'sdk' && <Account key={state.provider.mode + ':' + state.provider.origin} provider={state.provider} saving={saving} save={save} />}
      <WorkerCheck />
    </SettingsSection></LayoutView>}
    <LayoutView style={{ width: wide && state ? '44%' : undefined, maxWidth: wide && state ? 640 : undefined, minWidth: 0 }}><SettingsSection title="Analysis models">
      {readFailed && <SettingsRow label="Could not load model settings. Check the center status." />}
      {!state && !readFailed && <SettingsRow label="Loading model settings…" />}
      {state && <>
        <SettingsRow label={!state.enabled ? 'Analysis disabled' : state.paused_until ? 'Analysis paused' : 'Analysis enabled'}
          hint={state.paused_until ? `Resumes at ${localTime(state.paused_until)}` : undefined} />
        {state.roles.map(row => <ModelChoice key={row.role + ':' + row.model} label={row.label} model={row.model}
          hint={`${row.calls} calls in 7 days · ${row.failures} failed`}
          options={state.model_options} saving={saving} save={model => save({ kind: 'model', role: row.role, model })} />)}
        <ModelChoice key={'steward:' + state.steward.model} label="Steward" model={state.steward.model} options={state.model_options} saving={saving}
          hint="Used for Ask Steward conversations."
          save={model => save({ kind: 'steward', provider: 'claude', model })} />
      </>}
      {error && <SettingsRow label={error} />}
    </SettingsSection></LayoutView>
  </LayoutView>;
}
