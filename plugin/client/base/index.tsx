import type { PluginCleanup } from '@getpaseo/plugin';
import type { PluginClientContext, PluginScreenProps } from '@getpaseo/plugin/client';
import type { ComponentType } from 'react';

import { BoardSurface } from '../board-ui.tsx';
import { StewardHost, StewardThreads } from '../steward.tsx';

import { SCREENS } from './address.ts';
import { BaseSurface } from './data.ts';
import { Home } from './home.tsx';
import { Project } from './project.tsx';
import { RecordScreen } from './record.tsx';
import { Review } from './review.tsx';
import { registerSessionMap } from './session-map.tsx';

/**
 * Registers the base's screens beside the old board, under their own ids, so both run until the old one is retired.
 * Every base screen is given the host's surface (`useBase`) and can open the Steward pane (`useOpenSteward`); the pane
 * is the old board's, which is why its surface is provided here too.
 */
export function registerBaseScreens(
  client: Pick<PluginClientContext, 'addScreen' | 'addCommandCenterItem' | 'openScreen' | 'openSettings' | 'addAgentPanel' | 'addComposerPill' | 'openPanel' | 'paseo'>,
): PluginCleanup[] {
  const screen = (id: string, title: string, Content: ComponentType<Pick<PluginScreenProps, 'params'>>): PluginCleanup => client.addScreen({
    id, title, Component: (props) => {
      const surface = { ...props, openScreen: client.openScreen, openSettings: client.openSettings };
      return <BaseSurface surface={surface}><BoardSurface surface={surface}><StewardThreads><StewardHost active openSource={client.openScreen}>
        <Content params={props.params} />
      </StewardHost></StewardThreads></BoardSurface></BaseSurface>;
    },
  });
  return [
    screen(SCREENS.home, 'Task Manager', Home),
    screen(SCREENS.review, 'Weekly review', Review),
    screen(SCREENS.project, 'Project', Project),
    screen(SCREENS.record, 'Record', RecordScreen),
    ...registerSessionMap(client),
    client.addCommandCenterItem({
      id: 'open-base', title: 'Open Task Manager (new)', context: 'global', icon: 'Columns3', onSelect: ({ openScreen }) => openScreen({ screenId: SCREENS.home }),
    }),
  ];
}
