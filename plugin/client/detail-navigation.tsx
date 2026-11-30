import type { PluginClientContext, PluginScreenProps } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { SourceScreen } from './board-source.tsx';
import { StewardHost, StewardThreads } from './steward.tsx';
import { SettingsScreen } from './settings-screen.tsx';
import { ProjectScreen, SessionScreen, TurnScreen } from './board-detail.tsx';
import { BoardNavigationProvider, useBoard } from './board-ui.tsx';

const details = {
  settings: { title: 'Settings', Screen: SettingsScreen },
  project: { title: 'Project', Screen: ProjectScreen },
  session: { title: 'Session', Screen: SessionScreen },
  source: { title: 'Source', Screen: SourceScreen },
  turn: { title: 'Turn', Screen: TurnScreen },
} as const;
type Route = { screenId: keyof typeof details; params: PluginScreenProps['params']; fromSteward: boolean };

// Keep the entry surface and each preceding detail mounted so Back returns to
// the same filters, conversation, expanded inbox item and scroll position.
export function DetailNavigation({ children, origin, returnTo, returnAgent, stewardRequest, projectId, projectTitle }: {
  children: ReactNode; origin: string; returnTo?: 'board' | 'catalog'; returnAgent?: string; stewardRequest?: string; projectId?: string; projectTitle?: string;
}) {
  const surface = useBoard();
  const { colors } = surface.theme;
  const [stack, setStack] = useState<Route[]>([]);
  const navigate = (input: Parameters<PluginClientContext['openScreen']>[0], fromSteward = false) => {
    const { screenId, params = {} } = input;
    if (screenId !== 'project' && screenId !== 'session' && screenId !== 'turn' && screenId !== 'settings' && screenId !== 'source') {
      surface.openScreen(input);
      return;
    }
    setStack(prior => {
      const last = prior.at(-1);
      return !fromSteward && last?.screenId === screenId && JSON.stringify(last.params) === JSON.stringify(params)
        ? prior : [...prior, { screenId, params, fromSteward }];
    });
  };
  const back = () => {
    if (stack.length) setStack(prior => prior.slice(0, -1));
    else if (returnAgent && surface.navigation) surface.navigation.openAgent({ agentId: returnAgent, serverId: surface.host.id });
    else if (returnTo === 'catalog') surface.openSettings('collection');
    else surface.openScreen({ screenId: 'board' });
  };
  const backBar = (destination: string) => <View style={{ backgroundColor: colors.surface1, borderBottomWidth: 1, borderColor: colors.border }}>
    <Pressable accessibilityRole="button" onPress={back} style={({ pressed }) => ({
      flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', minHeight: 44, gap: 6, paddingHorizontal: 14,
      backgroundColor: pressed ? colors.surface2 : colors.surface1,
    })}><Icon name="ArrowLeft" size={16} color={colors.foreground} />
      <Text style={{ fontSize: 14, fontWeight: '500', color: colors.foreground }}>Back to {destination}</Text>
    </Pressable>
  </View>;
  const openSource: PluginClientContext['openScreen'] = input => navigate(input, true);
  return <StewardThreads><BoardNavigationProvider openScreen={navigate}>
    <View style={{ flex: 1, minHeight: 0, minWidth: 0, display: stack.length ? 'none' : 'flex' }}>
      <StewardHost active={!stack.length} openSource={openSource} request={stewardRequest} projectId={projectId} projectTitle={projectTitle}>
        {returnTo && backBar(returnAgent && surface.navigation ? 'Steward conversation' : returnTo === 'catalog' ? 'Plugin details' : 'Task Manager')}
        {children}
      </StewardHost>
    </View>
    {stack.map((route, i) => {
      const Screen = details[route.screenId].Screen;
      const destination = route.fromSteward ? 'Steward' : i > 0 ? details[stack[i - 1].screenId].title : origin;
      return <View key={i} style={{ flex: 1, minHeight: 0, minWidth: 0, display: i === stack.length - 1 ? 'flex' : 'none' }}>
        <StewardHost active={i === stack.length - 1} openSource={openSource}>
          {backBar(destination)}
          <Screen {...surface} params={route.params} />
        </StewardHost>
      </View>;
    })}
  </BoardNavigationProvider></StewardThreads>;
}
