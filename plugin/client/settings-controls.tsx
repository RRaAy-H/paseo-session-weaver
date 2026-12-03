import { Text, View } from 'react-native';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PluginTheme, RpcOutput } from '@getpaseo/plugin';
import { useHosts, usePaseo, useSettings, useRpc, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsBadge, SettingsButton, SettingsInput, SettingsRow, SettingsSection, SettingsSwitch, useSettingsLook } from './settings-look.tsx';
import type { HostDirectory } from '@getpaseo/client';

import { localTime } from '../../src/shared/board-time.ts';
import { centerStatus, importProgress, remoteCenterConfig, settings } from '../shared/settings.ts';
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

function isLoopbackListen(listen: string | null | undefined): boolean {
  if (!listen) return false;
  return listen === '127.0.0.1' || listen === '::1' || listen === 'localhost';
}

export function RemoteCenterSettings({ autoOpenForm = 0 }: { autoOpenForm?: number }) {
  const { colors, font } = useSettingsLook();
  const remoteRpc = useRpc(remoteCenterConfig);
  const prefs = useSettings(settings);
  const queryClient = useQueryClient();
  const [state, setState] = useState<RpcOutput<typeof remoteCenterConfig>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [revealedPairing, setRevealedPairing] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [manualFields, setManualFields] = useState(false);
  const [formRevision, bumpForm] = useState(0);
  const [draftPairing, setDraftPairing] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftToken, setDraftToken] = useState('');
  const [confirmLocal, setConfirmLocal] = useState(false);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['task-manager-center-status'] });
    void queryClient.invalidateQueries({ queryKey: ['task-board'] });
    void queryClient.invalidateQueries({ queryKey: ['task-base'] });
    void queryClient.invalidateQueries({ queryKey: ['task-manager-areas'] });
    void queryClient.invalidateQueries({ queryKey: ['task-manager-map-queue'] });
  };

  useEffect(() => {
    let active = true;
    void remoteRpc({ action: 'get' }).then(value => {
      if (!active) return;
      setState(value);
      setDraftUrl(value.remoteUrl);
    }).catch(() => {
      if (active) setError('Could not load center connection settings.');
    });
    return () => { active = false; };
  }, [remoteRpc]);

  useEffect(() => {
    if (autoOpenForm > 0) {
      setError('');
      setNotice('');
      setDraftPairing('');
      setManualFields(false);
      bumpForm(value => value + 1);
      setShowForm(true);
    }
  }, [autoOpenForm]);

  async function copyText(text: string, label: string) {
    try {
      const clip = (globalThis as { navigator?: { clipboard?: { writeText?(value: string): Promise<void> } } }).navigator?.clipboard;
      if (clip?.writeText) {
        await clip.writeText(text);
        setNotice(`${label} copied to clipboard.`);
        return;
      }
    } catch { /* fall through to selectable text */ }
    setNotice(`${label} revealed below — select and copy it.`);
  }

  function toggleForm() {
    setError('');
    setNotice('');
    setConfirmLocal(false);
    if (!showForm) {
      setDraftPairing('');
      setDraftUrl(state?.remoteUrl ?? '');
      setDraftToken('');
      setManualFields(false);
      bumpForm(value => value + 1);
    }
    setShowForm(open => !open);
  }

  async function toggleNetwork(allowNetwork: boolean) {
    setBusy(true);
    setError('');
    setNotice('');
    setRevealedPairing(null);
    try {
      const next = await remoteRpc({ action: 'set_network', allowNetwork });
      setState(next);
      setNotice(allowNetwork
        ? `Primary center is now reachable on 0.0.0.0:${next.localPort ?? 7718}.`
        : `Primary center is now restricted to 127.0.0.1:${next.localPort ?? 7718}.`);
      invalidateAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update network listening.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleRevealPairing() {
    if (revealedPairing) {
      setRevealedPairing(null);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await remoteRpc({ action: 'reveal_pairing' });
      setState(next);
      setRevealedPairing(next.pairingCode ?? null);
      if (next.pairingCode) await copyText(next.pairingCode, 'Pairing code');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not build pairing code.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleRevealToken() {
    if (revealedToken) {
      setRevealedToken(null);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const next = await remoteRpc({ action: 'reveal_local_token' });
      setState(next);
      setRevealedToken(next.localToken ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load bearer token.');
    } finally {
      setBusy(false);
    }
  }

  function draftPayload() {
    if (!manualFields && draftPairing.trim()) {
      return { pairingCode: draftPairing.trim() };
    }
    return { url: draftUrl, token: draftToken || undefined };
  }

  const canSubmitDraft = manualFields
    ? Boolean(draftUrl.trim() && (state?.mode === 'remote' || draftToken.trim()))
    : Boolean(draftPairing.trim());

  async function testConnection(useDraft: boolean) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await remoteRpc({
        action: 'test',
        ...(useDraft ? draftPayload() : {}),
      });
      setState(next);
      if (next.remoteConnected) {
        setNotice(`Connected to primary center (${next.remoteServerId ?? 'verified'}).`);
      } else {
        setError(next.remoteError || 'Could not reach remote center.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusy(false);
    }
  }

  async function saveRemote() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await remoteRpc({ action: 'save', ...draftPayload() });
      setState(next);
      setShowForm(false);
      setDraftPairing('');
      setDraftToken('');
      setRevealedToken(null);
      setRevealedPairing(null);
      setNotice(`Connected to remote center at ${next.remoteUrl}. Local database stopped; this host’s sessions will sync automatically.`);
      invalidateAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch to remote center.');
    } finally {
      setBusy(false);
    }
  }

  async function switchBackToLocal() {
    if (!confirmLocal) {
      setConfirmLocal(true);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    setConfirmLocal(false);
    try {
      const next = await remoteRpc({ action: 'clear' });
      setState(next);
      setShowForm(false);
      setNotice('Switched back to local center.');
      invalidateAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch back to local center.');
    } finally {
      setBusy(false);
    }
  }

  const isRemote = state?.mode === 'remote';
  const networkEnabled = Boolean(state?.localListen && !isLoopbackListen(state.localListen));
  const badge = !state
    ? <SettingsBadge dot tone="muted" label="Checking" />
    : isRemote
      ? (state.remoteConnected
        ? <SettingsBadge dot tone="success" label="Remote online" />
        : <SettingsBadge dot tone="warning" label="Remote offline" />)
      : <SettingsBadge dot tone="accent" label="Local primary" />;

  const collectionHint = state?.remoteCollectionMode === 'push'
    ? 'Auto-pushing this host’s sessions to the primary center (no daemon pairing needed).'
    : state?.remoteCollectionMode === 'collected_by_primary'
      ? 'Sessions on this host are already collected directly by the primary center.'
      : 'Negotiating automatic session sync with the primary center…';

  const pairingForm = <View key={formRevision}>
    {!manualFields ? (
      <SettingsInput
        label="Pairing code"
        hint="Paste the sw-pair:// code from the primary host’s Settings → System."
        initialValue={draftPairing}
        secureTextEntry
        onChangeText={setDraftPairing}
        disabled={busy}
      />
    ) : <>
      <SettingsInput label="Primary center URL" hint="Example: http://100.x.y.z:7718 or http://mac-mini:7718"
        initialValue={draftUrl} onChangeText={setDraftUrl} disabled={busy} />
      <SettingsInput label="Primary center token"
        hint={isRemote && state?.remoteTokenLast4 ? `Leave blank to keep the saved token (••••${state.remoteTokenLast4}).` : 'Reveal the bearer token on the primary host under Settings → System.'}
        initialValue="" secureTextEntry onChangeText={setDraftToken} disabled={busy} />
    </>}
    <SettingsAction
      label={manualFields ? 'Have a one-click pairing code?' : 'Prefer typing URL and token separately?'}
      actionLabel={manualFields ? 'Use pairing code' : 'Manual URL & token'}
      disabled={busy}
      onPress={() => { setManualFields(m => !m); setError(''); }}
    />
    <SettingsRow label={isRemote ? 'Save remote connection' : 'Connect to primary center'}>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        <SettingsButton label="Test" disabled={busy || !canSubmitDraft} onPress={() => void testConnection(true)} />
        <SettingsButton label={isRemote ? 'Save' : 'Connect'} variant="accent" disabled={busy || !canSubmitDraft} onPress={() => void saveRemote()} />
      </View>
    </SettingsRow>
  </View>;

  return <SettingsSection
    title="Center mode & remote pairing"
    description="Primary host (e.g. always-on Mac mini) keeps the single database, models, and sidebar dashboard. Secondary hosts paste one sw-pair:// code to hide duplicate sidebar items, auto-push local sessions, and get native Map buttons."
    trailing={badge}>
    {!state ? <SettingsRow label="Checking center mode…" error={error || undefined} /> : isRemote ? <>
      <SettingsRow
        label={state.remoteConnected ? `Connected to ${state.remoteServerId || 'primary center'}` : 'Remote center unreachable'}
        hint={`${state.remoteUrl}${state.remoteTokenLast4 ? ` · token ••••${state.remoteTokenLast4}` : ''}\n${collectionHint}`}
        error={error || state.remoteError || undefined}
      />
      {!!notice && <SettingsRow label={notice} />}
      {prefs.status === 'ready' && <SettingsSwitch
        label="Show sidebar entry on this host"
        hint="Off by default while the primary host is connected in Paseo App so you only see one Session Weaver dashboard on the left."
        disabled={prefs.saving}
        value={prefs.values.showSidebarInRemote}
        onValueChange={value => void prefs.save({ ...prefs.values, showSidebarInRemote: value }, prefs.revision)}
      />}
      <SettingsAction label="Verify primary center" hint="Test authenticated RPC reachability."
        actionLabel={busy ? 'Testing…' : 'Test connection'} disabled={busy} onPress={() => void testConnection(false)} />
      <SettingsAction label="Remote connection" hint="Update the pairing code, URL, or bearer token."
        actionLabel={showForm ? 'Close' : 'Edit'} disabled={busy} onPress={toggleForm} />
      {showForm && pairingForm}
      <SettingsAction
        label={confirmLocal ? 'Start this host’s own local database and collectors?' : 'Return to local center'}
        hint="Stops remote forwarding and resumes running Session Weaver locally on this host."
        actionLabel={confirmLocal ? 'Confirm switch' : 'Use local center'}
        disabled={busy}
        onPress={() => void switchBackToLocal()}
      />
    </> : <>
      <SettingsRow
        label="Local center (primary host)"
        hint={state.localPort
          ? `Listening on ${state.localListen ?? '0.0.0.0'}:${state.localPort}${state.suggestedLocalUrl ? ` · ${state.suggestedLocalUrl}` : ''}`
          : 'Starting local center…'}
        error={error || undefined}
      />
      {!!notice && <SettingsRow label={notice} />}
      <SettingsSwitch
        label="Accept remote hosts"
        hint="Bind on 0.0.0.0 so secondary hosts can connect and auto-sync their sessions. Keep off for loopback-only access."
        disabled={busy || !state.localPort}
        value={networkEnabled}
        onValueChange={value => void toggleNetwork(value)}
      />
      <SettingsAction
        label="One-click pairing code"
        hint={networkEnabled
          ? `Bundles ${state.suggestedLocalUrl ?? 'this center URL'} and bearer token into one sw-pair:// code for secondary hosts.`
          : 'Turn on Accept remote hosts above so secondary hosts can reach this address.'}
        actionLabel={revealedPairing ? 'Hide code' : 'Copy pairing code'}
        disabled={busy || !state.localTokenLast4}
        onPress={() => void toggleRevealPairing()}
      />
      {revealedPairing && <SettingsRow label="Pairing code (select to copy)" hint="Paste this single code on mbp or gx10 under Settings → System → Connect.">
        <Text selectable style={{ ...font(-1), color: colors.foreground, maxWidth: '100%' }}>{revealedPairing}</Text>
      </SettingsRow>}
      <SettingsAction
        label="Primary center token"
        hint={state.localTokenLast4 ? `Bearer token ending in ••••${state.localTokenLast4} (for manual setup or API access).` : 'Generated when the local center starts.'}
        actionLabel={revealedToken ? 'Hide token' : 'Reveal token'}
        disabled={busy || !state.localTokenLast4}
        onPress={() => void toggleRevealToken()}
      />
      {revealedToken && <SettingsRow label="Bearer token (select to copy)" hint="Keep private; grants read and RPC access to this center.">
        <Text selectable style={{ ...font(-1), color: colors.foreground, maxWidth: '100%' }}>{revealedToken}</Text>
      </SettingsRow>}
      <SettingsAction
        label="Connect to a remote center instead"
        hint="Turn this host into a lightweight client backed by another Session Weaver host."
        actionLabel={showForm ? 'Cancel' : 'Configure'}
        disabled={busy}
        onPress={toggleForm}
      />
      {showForm && pairingForm}
    </>}
  </SettingsSection>;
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
  if (state?.mode === 'remote') {
    const badge = state.remoteConnected
      ? <SettingsBadge dot tone="success" label="Remote" />
      : <SettingsBadge dot tone="warning" label="Offline" />;
    return <SettingsSection title="Database" trailing={badge}>
      <SettingsRow
        label="Managed on primary center"
        hint={state.remoteUrl ? `No local SQLite database runs on this host. Reads and writes forward to ${state.remoteUrl}.` : 'No local SQLite database runs on this host.'}
        error={error || state.reason || undefined}
      />
      {!state.remoteConnected && <SettingsAction label="Check primary center connection" actionLabel="Retry" onPress={() => void recover('retry')} />}
    </SettingsSection>;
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
