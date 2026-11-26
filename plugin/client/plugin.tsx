import { Pressable, Text, View } from 'react-native';
import type { PluginTheme, RpcOutput } from '@getpaseo/plugin';
import { useEffect, useState } from 'react';
import { useHosts, usePaseo, useSettings, useRpc, type PluginClientContext, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsInput, SettingsRow, SettingsSection, SettingsSwitch } from '@getpaseo/plugin/client/ui';
import { SourceSettings } from './source-settings.tsx';
import { DetailNavigation } from './detail-navigation.tsx';
import { StewardHost } from './steward.tsx';
import { localTime } from '../../src/shared/board-time.ts';
import { BoardScreen, BoardSidebar, openBoard } from './board.tsx';
import { ProjectScreen, SessionScreen, TurnScreen, WorkspacePanel } from './board-detail.tsx';
import { BoardSurface } from './board-ui.tsx';
import { StorageSettings } from './storage.tsx';
import { ModelSettings } from './models.tsx';
import { registerHost } from './register-host.ts';
import type { HostDirectory } from '@getpaseo/client';
import { centerStatus, importProgress, settings } from '../shared/settings.ts';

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

function DatabaseSettings() {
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
  return <SettingsSection title="Center">
    <SettingsRow label={state?.running ? 'Center online' : state?.reason || 'Checking center status…'} hint={state?.configPath} error={error || undefined} />
    {state?.reason && <SettingsAction label="Check database and configuration" actionLabel="Retry with recovered files" onPress={() => void recover('retry')} />}
    {state?.canStartFresh && <SettingsAction label={confirming ? 'Create a database and replace the saved identity' : 'Original database missing'}
      actionLabel={confirming ? 'Confirm new database' : 'Start fresh'} onPress={() => confirming ? void recover('fresh') : confirm(true)} />}
  </SettingsSection>;
}

function HostSettings({ theme }: PluginSurfaceProps) {
  const [expanded, expand] = useState(false);
  const [help, showHelp] = useState(false);
  const api = usePaseo();
  const prefs = useSettings(settings);
  const appHosts = useHosts();
  const progress = useRpc(importProgress);
  const [sync, setSync] = useState<RpcOutput<typeof importProgress>['lastSync']>([]);
  const [form, setForm] = useState<{ label: string; connection: string }>();
  const [formRevision, resetForm] = useState(0);
  const [adding, setAdding] = useState(false);
  const [hosts, setHosts] = useState<HostDirectory>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    const load = () => Promise.all([api.hosts.list(), progress({})]).then(([h, status]) => {
      if (active) { setHosts(h); setSync(status.lastSync); }
    })
      .catch(() => { if (active) setError('Could not load hosts'); });
    void load();
    const timer = setInterval(load, 10_000);
    return () => { active = false; clearInterval(timer); };
  }, [api, progress, expanded]);
  if (prefs.status !== 'ready') return <SettingsRow label={prefs.status === 'loading' ? 'Loading settings…' : 'Could not load settings'} />;
  const { selectedHosts, readClosed } = prefs.values;
  const setHostsSelected = (ids: string[]) => void prefs.save({ ...prefs.values, selectedHosts: [...new Set(ids)] }, prefs.revision);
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
  const lastSync = new Map(sync.flatMap(s => s.at ? [[s.serverId, localTime(s.at)] as const] : []));
  const ids = known.flatMap(h => h.serverId ? [h.serverId] : []);
  return <>
    <SettingsSection title="Collection">
      <SettingsAction label="Collection hosts" hint={selectedHosts.length + ' selected'} actionLabel={expanded ? 'Hide' : 'Manage'} onPress={() => expand(!expanded)} />
      {expanded && <>
        {error && <SettingsRow label={error} />}
        <SettingsSwitch label="Select all" disabled={prefs.saving || !ids.length} value={!!ids.length && ids.every(id => selectedHosts.includes(id))}
          onValueChange={on => setHostsSelected(on ? ids : [])} />
        {known.map(h => <SettingsSwitch key={h.serverId ?? ('registrationId' in h ? h.registrationId : h.label)} label={h.label ?? h.serverId ?? 'Pending host'}
          hint={('status' in h ? ({ online: 'Online', offline: 'Offline', connecting: 'Connecting', error: 'Connection error', disabled: 'Disabled' })[h.status] : 'Local host online')
            + ' · Last sync: ' + (lastSync.get(h.serverId ?? '') ?? 'Never synced')}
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
      <SettingsSwitch label="Import closed and archived session history" hint="Load conversation history as well as session metadata." disabled={prefs.saving} value={readClosed}
        onValueChange={value => void prefs.save({ ...prefs.values, readClosed: value }, prefs.revision)} />
      <SettingsAction label="History import behavior" actionLabel={help ? 'Hide details' : 'Details'} onPress={() => showHelp(!help)} />
      {help && <SettingsRow label="Reading saved sessions" hint={description} />}
      {readClosed && <HistoryProgress selected={selectedHosts} theme={theme} />}
      {prefs.saveError && <SettingsRow label={prefs.saveError} />}
    </SettingsSection>
  </>;
}
function StoragePreferences() {
  const prefs = useSettings(settings);
  if (prefs.status !== 'ready') return <SettingsRow label={prefs.status === 'loading' ? 'Loading storage…' : 'Storage settings unavailable'} />;
  return <><StorageSettings key={prefs.values.toolLimit} limit={prefs.values.toolLimit} saving={prefs.saving}
    save={toolLimit => void prefs.save({ ...prefs.values, toolLimit }, prefs.revision)} />
    {prefs.saveError && <SettingsRow label={prefs.saveError} />}</>;
}

function CollectionSettings(props: PluginSurfaceProps) {
  const tabs = ['Sources', 'Models', 'System'] as const;
  const [tab, select] = useState<typeof tabs[number]>('Sources');
  const { colors } = props.theme;
  return <View style={{ gap: 10 }}>
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', padding: 3, alignSelf: 'flex-start', backgroundColor: colors.surface2, borderRadius: 8 }}>
      {tabs.map(name => <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: tab === name }}
        onPress={() => select(name)} style={{ paddingHorizontal: 13, paddingVertical: 7, borderRadius: 6, backgroundColor: name === tab ? colors.surface1 : colors.surface2 }}>
        <Text style={{ color: name === tab ? colors.foreground : colors.foregroundMuted, fontWeight: name === tab ? '600' : '400' }}>{name}</Text>
      </Pressable>)}
    </View>
    {tab === 'Sources' && <><SourceSettings hostId={props.host.id} /><HostSettings {...props} /></>}
    {tab === 'Models' && <ModelSettings />}
    {tab === 'System' && <><DatabaseSettings /><StoragePreferences /></>}
  </View>;
}

export default function contribute(client: PluginClientContext) {
  const links = { openScreen: client.openScreen, openSettings: client.openSettings };
  const registrations = [
    client.addSettingsScreen({ id: 'collection', title: 'Task Manager', icon: 'Database', Component: CollectionSettings }),
    client.addSidebarHeaderItem({ id: 'board', title: 'Task Manager', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardSidebar {...props} /></BoardSurface> }),
    client.addScreen({ id: 'board', title: 'Task Manager', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardScreen key={props.params.entry} stewardRequest={props.params.steward} /></BoardSurface> }),
    ...([{ id: 'project', title: 'Project', Screen: ProjectScreen }, { id: 'session', title: 'Session', Screen: SessionScreen },
      { id: 'turn', title: 'Turn', Screen: TurnScreen }] as const).map(({ id, title, Screen }) =>
      client.addScreen({ id, title, Component: props => <BoardSurface surface={{ ...props, ...links }}>
        <StewardHost key={JSON.stringify(props.params)}><DetailNavigation origin={title} standalone><Screen {...props} /></DetailNavigation></StewardHost></BoardSurface> })),
    client.addScreen({ id: 'ask-steward', title: 'Ask Steward', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><BoardScreen stewardRequest="open" projectId={props.params.projectId}
        projectTitle={props.params.projectTitle} /></BoardSurface> }),
    client.addWorkspacePanel({ id: 'project-brief', title: 'Project Brief', icon: 'ListTodo', Component: props =>
      <BoardSurface surface={{ ...props, ...links }}><StewardHost key={props.workspaceId}>
        <DetailNavigation origin="Project Brief"><WorkspacePanel {...props} /></DetailNavigation>
      </StewardHost></BoardSurface> }),
    client.addCommandCenterItem({ id: 'ask-steward', title: 'Ask Steward', context: 'global', icon: 'MessageCircle',
      onSelect: ({ openScreen }) => openScreen({ screenId: 'board', params: { steward: String(Date.now()) } }) }),
    client.addCommandCenterItem({ id: 'open-board', title: 'Open Task Manager', context: 'global', icon: 'Columns3',
      onSelect: ({ openScreen }) => openBoard(openScreen) }),
  ];
  return async () => { for (const remove of registrations.reverse()) await remove(); };
}
