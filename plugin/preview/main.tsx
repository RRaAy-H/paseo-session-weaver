import type { PluginTheme } from '@getpaseo/plugin';
import type { PluginClientContext, PluginPaseoApi } from '@getpaseo/plugin/client';
import { PaseoApiProvider, PluginRpcProvider, type PluginSubscribe } from '@getpaseo/plugin/client/host';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSyncExternalStore, type CSSProperties, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';

import { BaseSurface } from '../client/base/data.ts';
import { HomeSidebarRow } from '../client/base/home.tsx';
import { registerBaseScreens } from '../client/base/index.tsx';

import { checkFixtures, createFakeBase } from './fake-base.ts';
import { Gallery } from './gallery.tsx';
import { createAgentHost, fixtureAgents, SettingsStandIn, type Agent } from './surfaces.tsx';

// The preview's host: it does for the base screens what Paseo does (theme, layout, navigation, RPC), in a browser tab.
// The address bar is the route: `?screen=<id>&theme=<dark|light>&layout=<desktop|panel|phone>&bare=1&p.<name>=<param>`.
// Its RPC is answered by the fake base, or, when `serve-copy.ts` started it, by the plugin's handlers on a database copy.

declare const PREVIEW_DATABASE: boolean;

const THEMES: Record<'dark' | 'light', PluginTheme['colors']> = {
  dark: {
    surface0: '#131316', surface1: '#1a1a1e', surface2: '#26262c', border: '#35353d', foreground: '#ededf0', foregroundMuted: '#9d9da8',
    accent: '#8aa4ff', accentForeground: '#0d1230', statusSuccess: '#4fc48d', statusWarning: '#e2b04a', statusDanger: '#f0736a',
  },
  light: {
    surface0: '#ffffff', surface1: '#f6f6f7', surface2: '#e9e9ed', border: '#d6d6dc', foreground: '#1b1b1f', foregroundMuted: '#62626e',
    accent: '#3554d1', accentForeground: '#ffffff', statusSuccess: '#177a4a', statusWarning: '#7a6500', statusDanger: '#c81e4f',
  },
};
/** The three widths the mockups were drawn at; only the phone is a compact host. */
const LAYOUTS = { desktop: 1280, panel: 420, phone: 390 } as const;
const PARAM_PREFIX = 'p.';

const routeListeners = new Set<() => void>();
let hostNotice = '';
function setRoute(change: (search: URLSearchParams) => void): void {
  const search = new URLSearchParams(location.search);
  change(search);
  history.pushState(null, '', '?' + search.toString());
  for (const listener of routeListeners) listener();
}
function subscribeToRoute(listener: () => void): () => void {
  routeListeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => { routeListeners.delete(listener); window.removeEventListener('popstate', listener); };
}
const openScreen: PluginClientContext['openScreen'] = ({ screenId, params = {} }) => setRoute((search) => {
  for (const name of [...search.keys()]) if (name.startsWith(PARAM_PREFIX)) search.delete(name);
  search.set('screen', screenId);
  for (const [name, value] of Object.entries(params)) search.set(PARAM_PREFIX + name, value);
});
/** What the real host would have done outside the plugin's screens; the toolbar shows the last one. */
function hostDid(action: string): void {
  hostNotice = action;
  for (const listener of routeListeners) listener();
}
const openSettings = (id: string): void => hostDid(`Paseo would open the settings page “${id}”`);

const fake = createFakeBase(new Date());
/** A call to the copy's server, which answers with the handler's value, or with its failure's message. */
async function invokeCopy(method: string, input: unknown): Promise<unknown> {
  const response = await fetch('/rpc?method=' + encodeURIComponent(method), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const answer: unknown = await response.json();
  if (!response.ok) throw new Error((answer as { message: string }).message);
  return answer;
}
// Only the base announces changes; the old board's subscription is accepted and stays silent, as with the fixtures.
const subscribeCopy: PluginSubscribe = (method, input, observer) => {
  const stream = method === 'base.changes' ? new EventSource(`/subscribe?method=${encodeURIComponent(method)}&input=${encodeURIComponent(JSON.stringify(input))}`) : null;
  if (stream) stream.onmessage = (message) => observer.event(JSON.parse(message.data));
  const stop = (): void => stream?.close();
  return Object.assign(stop, { ready: Promise.resolve(), release: async () => stop() });
};
const subscribeFake: PluginSubscribe = (method, input, observer) => {
  const stop = fake.subscribe(method, input, observer);
  return Object.assign(stop, { ready: Promise.resolve(), release: async () => stop() });
};
const transport = PREVIEW_DATABASE ? { invoke: invokeCopy, subscribe: subscribeCopy } : { invoke: fake.invoke, subscribe: subscribeFake };
const agentHost = createAgentHost(PREVIEW_DATABASE ? fetch('/agents').then((response) => response.json() as Promise<Agent[]>) : fixtureAgents(fake));
const screens = new Map<string, Parameters<PluginClientContext['addScreen']>[0]>();
const commands: Array<{ title: string; run(): void }> = [];
const client: Parameters<typeof registerBaseScreens>[0] = {
  ...agentHost.client,
  addScreen(screen) { screens.set(screen.id, screen); return () => {}; },
  addCommandCenterItem(item) {
    // The base registers only global commands, and they only navigate.
    if (item.context === 'global') commands.push({ title: String(item.title), run: () => void item.onSelect({ context: 'global', openScreen } as Parameters<typeof item.onSelect>[0]) });
    return () => {};
  },
  openScreen, openSettings,
};
registerBaseScreens(client);
client.addScreen({ id: 'preview-gallery', title: 'Primitives', Component: (props) => <BaseSurface surface={{ ...props, openScreen, openSettings }}><Gallery /></BaseSurface> });
// A conversation with its composer pills and the panel a pill opens (`p.agent`), and the settings screen's Projects tab.
client.addScreen({ id: 'preview-agent', title: 'Agent', Component: (props) => <BaseSurface surface={{ ...props, openScreen, openSettings }}><agentHost.Screen {...props} /></BaseSurface> });
client.addScreen({ id: 'preview-settings', title: 'Settings', Component: SettingsStandIn });

const queries = new QueryClient();

function App(): ReactElement {
  const search = new URLSearchParams(useSyncExternalStore(subscribeToRoute, () => location.search + '#' + hostNotice).split('#')[0]);
  const screenId = search.get('screen') ?? 'base-home';
  const themeName = search.get('theme') === 'light' ? 'light' : 'dark';
  const layoutName = (search.get('layout') ?? 'desktop') as keyof typeof LAYOUTS;
  const isBare = search.get('bare') === '1';
  const colors = THEMES[themeName];
  const params = Object.fromEntries([...search].filter(([name]) => name.startsWith(PARAM_PREFIX)).map(([name, value]) => [name.slice(PARAM_PREFIX.length), value]));
  const screen = screens.get(screenId);
  const set = (name: string, value: string) => (): void => setRoute((next) => next.set(name, value));
  const control = (isOn: boolean): CSSProperties => ({
    font: 'inherit', padding: '3px 9px', borderRadius: 6, border: `1px solid ${colors.border}`, cursor: 'pointer', background: isOn ? colors.surface0 : 'none',
    color: isOn ? colors.foreground : colors.foregroundMuted,
  });

  const surface = <div data-preview-screen={screenId} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: colors.surface0, color: colors.foreground }}>
    {screen
      ? <screen.Component key={screenId + JSON.stringify(params)} params={params} theme={{ colors }} host={{ id: 'preview-host', label: 'Preview' }}
        layout={{ compact: layoutName === 'phone', platform: 'web' }}
        navigation={{ openAgent: ({ agentId }) => hostDid(`Paseo would open the agent ${agentId}`), openWorkspace: ({ workspaceId }) => hostDid(`Paseo would open the workspace ${workspaceId}`) }} />
      : <div style={{ padding: 24 }}>
        <b>{screenId}</b> is not built yet.
        <pre style={{ color: colors.foregroundMuted }}>{JSON.stringify(params, null, 2)}</pre>
        <button style={control(true)} onClick={() => history.back()}>Back</button>
      </div>}
  </div>;
  if (isBare) return <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>{surface}</div>;

  return <div style={{ minHeight: '100vh', boxSizing: 'border-box', padding: '12px 16px 24px', background: colors.surface2, color: colors.foregroundMuted }}>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 10 }}>
      {[...screens.values()].map(({ id }) => <button key={id} style={control(id === screenId)} onClick={() => openScreen({ screenId: id })}>{id}</button>)}
      {commands.map(({ title, run }) => <button key={title} style={control(false)} onClick={run}>⌘ {title}</button>)}
      {/* The sidebar row is not registered until the old board is retired; here it shows what it will count. */}
      <div style={{ width: 190, color: colors.foreground }}>
        <BaseSurface surface={{ theme: { colors }, host: { id: 'preview-host', label: 'Preview' }, layout: { compact: false, platform: 'web' }, openScreen, openSettings }}>
          <HomeSidebarRow theme={{ colors }} host={{ id: 'preview-host', label: 'Preview' }} layout={{ compact: false, platform: 'web' }} currentScreen={null} openScreen={openScreen} openPopover={() => {}} />
        </BaseSurface>
      </div>
      <span style={{ flex: 1 }} />
      {Object.keys(LAYOUTS).map((name) => <button key={name} style={control(name === layoutName)} onClick={set('layout', name)}>{name} · {LAYOUTS[name as keyof typeof LAYOUTS]}</button>)}
      {Object.keys(THEMES).map((name) => <button key={name} style={control(name === themeName)} onClick={set('theme', name)}>{name}</button>)}
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', width: LAYOUTS[layoutName], maxWidth: '100%', height: 'calc(100vh - 110px)', margin: '0 auto', overflow: 'hidden',
      border: `1px solid ${colors.border}`, borderRadius: 10 }}>{surface}</div>
    <div style={{ marginTop: 8, textAlign: 'center', fontSize: 12 }}>
      {hostNotice || (PREVIEW_DATABASE ? 'A copy of a real database: what you change here changes the copy alone.' : 'Fixtures only: nothing here reads or writes a real database.')}
    </div>
  </div>;
}

const root = createRoot(document.getElementById('root')!);
// The copy's answers are parsed by the screens' own reads; only the fixtures are checked whole before anything is drawn.
(PREVIEW_DATABASE ? Promise.resolve() : checkFixtures(fake)).then(
  () => root.render(<QueryClientProvider client={queries}>
    <PluginRpcProvider invoke={transport.invoke} subscribe={transport.subscribe}>
      {/* Steward's pane asks for the host API when it renders and uses it only to send, which the fake RPC refuses first. */}
      <PaseoApiProvider paseo={{} as PluginPaseoApi}><App /></PaseoApiProvider>
    </PluginRpcProvider>
  </QueryClientProvider>),
  (error: Error) => root.render(<pre style={{ padding: 24, whiteSpace: 'pre-wrap' }}>{error.message}</pre>),
);
