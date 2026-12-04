import type { PluginClientContext } from '@getpaseo/plugin/client';
import { onboardingAct } from '../shared/onboarding.ts';
import { SESSION_WEAVER_ICON } from './brand.ts';
import { SettingsScreen } from './settings-screen.tsx';
import { createSettings } from './settings-screens.ts';
import { stewardTimeline } from './steward-timeline.tsx';
import { BoardSurface } from './board-ui.tsx';
import { StewardHost, StewardThreads } from './steward.tsx';
import { SCREENS } from './base/address.ts';
import { BaseSurface } from './base/data.ts';
import { HomeSidebarRow } from './base/home.tsx';
import { registerBaseScreens } from './base/index.tsx';
import { WorkspacePanel } from './base/workspace.tsx';

export default function contribute(client: PluginClientContext) {
  const settings = createSettings(client, (props) => (
    <SettingsScreen
      {...props}
      openSettings={(category) => settings.open(category)}
      openHome={() => client.openScreen({ screenId: SCREENS.home })}
    />
  ));
  const links = {
    openScreen: client.openScreen,
    openSettings: (id: string) => settings.open(id),
  };
  const registrations = [
    ...stewardTimeline(client),
    ...registerBaseScreens({ ...client, openSettings: links.openSettings }),
    settings.remove,
    client.addCommandCenterItem({
      id: 'session-weaver-setup',
      title: 'Session Weaver: Set up again',
      icon: 'ListChecks',
      keywords: ['setup', 'set up again', 'onboarding', 'guide', 'getting started', 'host mode', 'client mode', 'pairing'],
      context: 'global',
      onSelect: ({ rpc, openScreen }) => {
        void rpc(onboardingAct, { action: 'restart' })
          .catch(() => undefined)
          .then(() => openScreen({ screenId: SCREENS.home, params: { setup: String(Date.now()) } }));
      },
    }),
    client.addSidebarHeaderItem({ id: 'board', title: 'Session Weaver', Component: props =>
      <BaseSurface surface={{ ...props, ...links }}><HomeSidebarRow {...props} /></BaseSurface> }),
    client.addWorkspacePanel({ id: 'project-brief', title: 'Project Brief', icon: SESSION_WEAVER_ICON, Component: props => {
      const surface = { ...props, ...links };
      return <BaseSurface surface={surface}><BoardSurface surface={surface}><StewardThreads>
        <StewardHost active openSource={client.openScreen}><WorkspacePanel {...props} /></StewardHost>
      </StewardThreads></BoardSurface></BaseSurface>;
    } }),
  ];
  return async () => { for (const remove of registrations.reverse()) await remove(); };
}
