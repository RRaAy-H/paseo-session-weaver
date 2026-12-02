import { View } from 'react-native';
import { useEffect, useState } from 'react';
import type { PluginTheme, RpcOutput } from '@getpaseo/plugin';
import { useHosts, usePaseo, useSettings, useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsBadge, SettingsInput, SettingsRow, SettingsSection, SettingsSwitch } from './settings-look.tsx';
import type { HostDirectory } from '@getpaseo/client';

import { localTime } from '../../src/shared/board-time.ts';
import { centerStatus, importProgress, settings } from '../shared/settings.ts';
import { registerHost } from './register-host.ts';
import { StorageSettings } from './storage.tsx';

const description = [
  'By default, closed and archived sessions contribute metadata such as their name, status and working directory.',
  'Enable this to import their conversation history. Paseo loads saved sessions without sending prompts, starting turns or incurring model charges.',
  'Closed sessions become idle. Claude loads into daemon memory and Codex starts a persistent process.',
  'Archived sessions keep their archive flag. On 0.17.3 both providers can appear idle after reading archived history, with no persistent provider process.',
  'Turning this off stops future imports and keeps imported history. Restarting the daemon releases loaded sessions.',
].join('\n');

function HistoryProgress({ selected, theme }: { selected: string[]; theme: PluginTheme }) {
  const getProgress = useRpc(importProgress);
  const [result, setResult] = useState<RpcOutput<typeof importProgress>>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const state = await getProgress({});
        if (active) { setResult(state); setError(false); }
      } catch { if (active) setError(true); }
      finally { if (active) timer = setTimeout(poll, 2000); }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [getProgress]);
  if (!selected.length) return <SettingsRow label="Select hosts to import" />;
  const sources = result?.sources.filter(s => selected.includes(s.serverId)) ?? [];
  const ready = !error && sources.length === selected.length && sources.every(s => s.ready);
  const completed = sources.reduce((n, s) => n + s.completed, 0);
  const total = sources.reduce((n, s) => n + s.total, 0);
  const percent = total ? Math.floor(100 * completed / total) : ready ? 100 : 0;
  const hint = error ? 'Progress unavailable. Retrying…' : !ready ? 'Waiting for the selected hosts to finish listing sessions'
    : completed === total ? 'Import complete. You can turn off history import.' : 'Based on sessions acknowledged by the center';
  return <SettingsRow label={`History import · ${completed} / ${total} sessions`} hint={hint}>
    <View accessibilityRole="progressbar" accessibilityLabel="History import" accessibilityValue={{ min: 0, max: 100, now: percent }}
      style={{ width: 100, height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: theme.colors.surface2 }}>
      <View style={{ width: `${percent}%`, height: 6, backgroundColor: theme.colors.accent }} />
    </View>
  </SettingsRow>;
}

export function DatabaseSettings() {
  const status = useRpc(centerStatus);
  const [state, setState] = useState<RpcOutput<typeof centerStatus>>();
  const [confirming, confirm] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const poll = () => status({}).then(value => { if (active) setState(value); })
      .catch(() => { if (active) setError('Could not load center status'); });
    void poll();
    const timer = setInterval(poll, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [status]);
  async function recover(action: 'retry' | 'fresh') {
    confirm(false);
    try { setState(await status({ action })); setError(''); }
    catch { setError('Operation failed. Try again.'); }
  }
  const badge = state?.running
    ? <SettingsBadge dot tone="success" label="Online" />
    : state ? <SettingsBadge dot tone="warning" label="Attention" />
      : <SettingsBadge dot tone="muted" label="Checking" />;
  return <SettingsSection title="Database" trailing={badge}>
    <SettingsRow label={state?.running ? 'Center online' : state?.reason || 'Checking center status…'} hint={state?.configPath} error={error || undefined} />
    {state?.reason && <SettingsAction label="Check database and configuration" actionLabel="Retry with recovered files" onPress={() => void recover('retry')} />}
    {state?.canStartFresh && <SettingsAction label={confirming ? 'Create a database and replace the saved identity' : 'Original database missing'}
      actionLabel={confirming ? 'Confirm new database' : 'Start fresh'} onPress={() => confirming ? void recover('fresh') : confirm(true)} />}
  </SettingsSection>;
}

export function HostSettings({ theme }: PluginSurfaceProps) {
  const [showHosts, expand] = useState<boolean>();
  const [help, showHelp] = useState(false);
  const api = usePaseo();
  const prefs = useSettings(settings);
  const expanded = showHosts ?? (prefs.status === 'ready' && prefs.values.selectedHosts.length === 0);
  const appHosts = useHosts();
  const progress = useRpc(importProgress);
  const [sync, setSync] = useState<RpcOutput<typeof importProgress>['lastSync']>();
  const [form, setForm] = useState<{ label: string; connection: string }>();
  const [formRevision, resetForm] = useState(0);
  const [adding, setAdding] = useState(false);
  const [hosts, setHosts] = useState<HostDirectory>();
  const [directoryFailed, setDirectoryFailed] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    const load = () => {
      void api.hosts.list().then(h => { if (active) { setHosts(h); setDirectoryFailed(false); } })
        .catch(() => { if (active) setDirectoryFailed(true); });
      void progress({}).then(status => { if (active) setSync(status.lastSync); }).catch(() => {});
    };
    void load();
    const timer = setInterval(load, 10_000);
    return () => { active = false; clearInterval(timer); };
  }, [api, progress, expanded]);
  if (prefs.status !== 'ready') return <SettingsSection title="Collection hosts"><SettingsRow label={prefs.status === 'loading' ? 'Loading settings…' : 'Could not load settings'} /></SettingsSection>;
  const { selectedHosts, readClosed } = prefs.values;
  const setHostsSelected = (ids: string[]) => {
    expand(true);
    void prefs.save({ ...prefs.values, selectedHosts: [...new Set(ids)] }, prefs.revision);
  };
  const known = hosts ? [hosts.self, ...hosts.hosts] : [];
  function openForm(label: string) {
    setError('');
    resetForm(value => value + 1);
    setForm({ label, connection: '' });
  }
  async function add() {
    if (!form || adding) return;
    setAdding(true);
    const code = await registerHost(api.hosts, form.label, form.connection);
    setAdding(false);
    if (code) { setError(code); return; }
    setForm(undefined);
    setError('');
    try { setHosts(await api.hosts.list()); } catch { setError('Could not load hosts'); }
  }
  const lastSync = new Map((sync ?? []).flatMap(s => s.at ? [[s.serverId, localTime(s.at)] as const] : []));
  const ids = known.flatMap(h => h.serverId ? [h.serverId] : []);
  const badge = selectedHosts.length > 0
    ? <SettingsBadge dot tone="accent" label={`${selectedHosts.length} active`} />
    : <SettingsBadge dot tone="warning" label="None selected" />;
  return <>
    <SettingsSection title="Collection hosts" trailing={badge}>
      <SettingsAction label={selectedHosts.length ? selectedHosts.length + (selectedHosts.length === 1 ? ' host selected' : ' hosts selected') : 'Choose hosts to start collecting'} hint="Selections save automatically." actionLabel={expanded ? 'Hide list' : 'Manage hosts'} onPress={() => expand(!expanded)} />
      {expanded && <>
        {directoryFailed && <SettingsRow label="Host directory unavailable" hint="Retrying automatically." />}
        {!hosts && !directoryFailed && <SettingsRow label="Loading hosts…" />}
        {error && <SettingsRow label={error} />}
        <SettingsSwitch label="Select all" disabled={prefs.saving || !ids.length} value={!!ids.length && ids.every(id => selectedHosts.includes(id))}
          onValueChange={on => setHostsSelected(on ? ids : [])} />
        {known.map(h => <SettingsSwitch key={h.serverId ?? ('registrationId' in h ? h.registrationId : h.label)} label={h.label ?? h.serverId ?? 'Pending host'}
          hint={('status' in h ? ({ online: 'Online', offline: 'Offline', connecting: 'Connecting', error: 'Connection error', disabled: 'Disabled' })[h.status] : 'Local host online')
            + ' · Last sync: ' + (lastSync.get(h.serverId ?? '') ?? (sync ? 'Never synced' : 'Unavailable'))}
          disabled={!h.serverId || prefs.saving} value={!!h.serverId && selectedHosts.includes(h.serverId)}
          onValueChange={on => { if (h.serverId) setHostsSelected(on ? [...selectedHosts, h.serverId] : selectedHosts.filter(id => id !== h.serverId)); }} />)}
        {appHosts.filter(h => !ids.includes(h.serverId)).map(h =>
          <SettingsAction key={h.serverId} label={h.label} hint="Unregistered" actionLabel="Connect" onPress={() => openForm(h.label)} />)}
        <SettingsAction label="Other host" actionLabel="Add manually" onPress={() => openForm('')} />
        {form && <View key={formRevision}>
          <SettingsInput label="Host name" initialValue={form.label} onChangeText={label => setForm(value => value && { ...value, label })} />
          <SettingsInput label="Connection address" hint="Enter the daemon address (host:port) or a pairing link from paseo daemon pair on that host."
            initialValue="" onChangeText={connection => setForm(value => value && { ...value, connection })} />
          <SettingsAction label="Register host" actionLabel="Connect" disabled={adding || !form.connection.trim()} onPress={() => void add()} />
          <SettingsAction label="Discard registration" actionLabel="Cancel" disabled={adding} onPress={() => setForm(undefined)} />
        </View>}
      </>}
      <SettingsSwitch label="Import past conversations" hint="Include messages from closed and archived sessions." disabled={prefs.saving} value={readClosed}
        onValueChange={value => void prefs.save({ ...prefs.values, readClosed: value }, prefs.revision)} />
      <SettingsAction label="What gets loaded?" actionLabel={help ? 'Hide details' : 'Details'} onPress={() => showHelp(!help)} />
      {help && <SettingsRow label="Reading saved sessions" hint={description} />}
      {readClosed && <HistoryProgress selected={selectedHosts} theme={theme} />}
      {prefs.saveError && <SettingsRow label={prefs.saveError} />}
    </SettingsSection>
  </>;
}
export function StoragePreferences() {
  const prefs = useSettings(settings);
  if (prefs.status !== 'ready') return <SettingsSection title="Tool detail storage"><SettingsRow label={prefs.status === 'loading' ? 'Loading storage…' : 'Storage settings unavailable'} /></SettingsSection>;
  return <><StorageSettings key={prefs.values.toolLimit} limit={prefs.values.toolLimit} saving={prefs.saving}
    save={toolLimit => void prefs.save({ ...prefs.values, toolLimit }, prefs.revision)} />
    {prefs.saveError && <SettingsRow label={prefs.saveError} />}</>;
}
