import type { PluginCleanup } from '@getpaseo/plugin';
import type { PluginClientContext, PluginScreenProps } from '@getpaseo/plugin/client';
import type { ComponentType } from 'react';

import { BoardSurface } from '../board-ui.tsx';
import { SESSION_WEAVER_ICON } from '../brand.ts';
import { StewardHost, StewardThreads } from '../steward.tsx';

import { SCREENS } from './address.ts';
import { BaseSurface } from './data.ts';
import { Home } from './home.tsx';
import { Project } from './project.tsx';
import { RecordScreen } from './record.tsx';
import { Review } from './review.tsx';
import { registerSessionMap, SessionMapByAddress } from './session-map.tsx';

function RecordOrSession({ params }: Pick<PluginScreenProps, 'params'>) {
  return typeof params.address === 'string' && params.address.startsWith('s:') && !params.address.includes('#')
    ? <SessionMapByAddress address={params.address} />
    : <RecordScreen params={params} />;
}

/**
 * Registers all Task Manager screens and panels: Home, Weekly review, Project, Record / Session map, and Ask Steward.
 * Every screen receives `useBase` and can open the Steward pane (`useOpenSteward`).
 */
export function registerBaseScreens(
  client: Pick<PluginClientContext, 'addScreen' | 'addCommandCenterItem' | 'openScreen' | 'openSettings' | 'addWorkspacePanel' | 'addComposerPill' | 'openPanel' | 'paseo'> &
    Partial<Pick<PluginClientContext, 'composers'>>,
): PluginCleanup[] {
  const screen = (id: string, title: string, Content: ComponentType<Pick<PluginScreenProps, 'params'>>, defaultSteward?: string): PluginCleanup => client.addScreen({
    id, title, Component: (props) => {
      const surface = { ...props, openScreen: client.openScreen, openSettings: client.openSettings };
      return <BaseSurface surface={surface}><BoardSurface surface={surface}><StewardThreads>
        <StewardHost active request={props.params.steward ?? defaultSteward} projectId={props.params.projectId} projectTitle={props.params.projectTitle} openSource={client.openScreen}>
          <Content params={props.params} />
        </StewardHost>
      </StewardThreads></BoardSurface></BaseSurface>;
    },
  });
  return [
    screen(SCREENS.home, 'Session Weaver', Home),
    screen(SCREENS.review, 'Weekly review', Review),
    screen(SCREENS.project, 'Project', Project),
    screen(SCREENS.record, 'Record', RecordOrSession),
    screen('ask-steward', 'Ask Steward', Home, 'open'),
    ...registerSessionMap(client),
    client.addCommandCenterItem({
      id: 'open-base', title: 'Open Session Weaver', context: 'global', icon: SESSION_WEAVER_ICON, onSelect: ({ openScreen }) => openScreen({ screenId: SCREENS.home }),
    }),
    client.addCommandCenterItem({
      id: 'ask-steward', title: 'Ask Steward', context: 'global', icon: 'MessageCircle',
      onSelect: ({ openScreen }) => openScreen({ screenId: SCREENS.home, params: { steward: String(Date.now()) } }),
    }),
  ];
}
