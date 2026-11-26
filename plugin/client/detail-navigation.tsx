import type { PluginClientContext, PluginScreenProps } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { SettingsScreen } from './settings-screen.tsx';
import { ProjectScreen, SessionScreen, TurnScreen } from './board-detail.tsx';
import { BoardNavigationProvider, useBoard } from './board-ui.tsx';

const details = {
  settings: { title: 'Settings', Screen: SettingsScreen },
  project: { title: 'Project', Screen: ProjectScreen },
  session: { title: 'Session', Screen: SessionScreen },
  turn: { title: 'Turn', Screen: TurnScreen },
} as const;
type Route = { screenId: keyof typeof details; params: PluginScreenProps['params'] };

// Keep the entry surface and each preceding detail mounted so Back returns to
// the same inspector, filters, expanded inbox item and scroll position.
export function DetailNavigation({ children, origin, returnTo }: {
  children: ReactNode; origin: string; returnTo?: 'board' | 'catalog';
}) {
  const surface = useBoard();
  const { colors } = surface.theme;
  const [stack, setStack] = useState<Route[]>([]);
  const openScreen: PluginClientContext['openScreen'] = input => {
    const { screenId, params = {} } = input;
    if (screenId !== 'project' && screenId !== 'session' && screenId !== 'turn' && screenId !== 'settings') {
      surface.openScreen(input);
      return;
    }
    setStack(prior => {
      const last = prior.at(-1);
      return last?.screenId === screenId && JSON.stringify(last.params) === JSON.stringify(params)
        ? prior : [...prior, { screenId, params }];
    });
  };
  const parent = stack.at(-2);
  const destination = parent ? details[parent.screenId].title : stack.length ? origin : returnTo === 'catalog' ? 'Plugin details' : 'Task Manager';
  const back = () => {
    if (stack.length) setStack(prior => prior.slice(0, -1));
    else if (returnTo === 'catalog') surface.openSettings('collection');
    else surface.openScreen({ screenId: 'board' });
  };
  return <BoardNavigationProvider openScreen={openScreen}>
    {(returnTo || stack.length > 0) && <View style={{ backgroundColor: colors.surface1, borderBottomWidth: 1, borderColor: colors.border }}>
      <Pressable accessibilityRole="button" onPress={back} style={({ pressed }) => ({
        flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', minHeight: 44, gap: 6, paddingHorizontal: 14,
        backgroundColor: pressed ? colors.surface2 : colors.surface1,
      })}><Icon name="ArrowLeft" size={16} color={colors.foreground} />
        <Text style={{ fontSize: 14, fontWeight: '500', color: colors.foreground }}>Back to {destination}</Text>
      </Pressable>
    </View>}
    <View style={{ flex: 1, minHeight: 0, minWidth: 0, display: stack.length ? 'none' : 'flex' }}>{children}</View>
    {stack.map((route, i) => {
      const Screen = details[route.screenId].Screen;
      return <View key={i} style={{ flex: 1, minHeight: 0, minWidth: 0, display: i === stack.length - 1 ? 'flex' : 'none' }}>
        <Screen {...surface} params={route.params} />
      </View>;
    })}
  </BoardNavigationProvider>;
}
