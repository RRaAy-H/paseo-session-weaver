import { Icon } from '@getpaseo/plugin/client/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { DetailNavigation } from './detail-navigation.tsx';
import { StewardHost, useOpenSteward } from './steward.tsx';
import { Action, row, Tabs, useBoard, Words } from './board-ui.tsx';

export const boardTabs = ['Projects', 'Inbox', 'Activity'] as const;
export type BoardTab = typeof boardTabs[number];

// On web the RN root ref is a DOM element. Detect the capability on that element,
// so native and embedded hosts can keep their own window controls.
type FullscreenRoot = {
  requestFullscreen(): Promise<void>;
  ownerDocument: {
    fullscreenEnabled: boolean;
    fullscreenElement: unknown;
    exitFullscreen(): Promise<void>;
    addEventListener(event: 'fullscreenchange', listener: () => void): void;
    removeEventListener(event: 'fullscreenchange', listener: () => void): void;
  };
};

function StewardButton() {
  const open = useOpenSteward();
  return <Action label="Ask Steward" primary onPress={() => open()} />;
}

export function BoardFrame({ tab, change, children, counts, stewardRequest, projectId, projectTitle }: { stewardRequest?: string; projectId?: string; projectTitle?: string; counts: Partial<Record<BoardTab, number>>; tab: BoardTab; change(tab: BoardTab): void; children: ReactNode }) {
  const { theme: { colors }, layout, openSettings } = useBoard();
  const root = useRef<View>(null);
  const [fullscreenRoot, setRoot] = useState<FullscreenRoot>();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const [width, setWidth] = useState(0);
  const wide = width >= 800;
  useEffect(() => {
    const el = root.current as unknown as FullscreenRoot | null;
    if (!el?.requestFullscreen || !el.ownerDocument?.fullscreenEnabled) return;
    setRoot(el);
    const sync = () => setExpanded(el.ownerDocument.fullscreenElement === el);
    el.ownerDocument.addEventListener('fullscreenchange', sync);
    return () => el.ownerDocument.removeEventListener('fullscreenchange', sync);
  }, []);
  async function toggleFullscreen() {
    if (!fullscreenRoot) return;
    setError('');
    try {
      if (fullscreenRoot.ownerDocument.fullscreenElement === fullscreenRoot) await fullscreenRoot.ownerDocument.exitFullscreen();
      else await fullscreenRoot.requestFullscreen();
    } catch { setError('This window could not switch full-screen mode.'); }
  }
  return <View ref={root} collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0, alignSelf: 'stretch', backgroundColor: colors.surface0 }}>
    <StewardHost request={stewardRequest} projectId={projectId} projectTitle={projectTitle}>
      <DetailNavigation origin={tab}>
        <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ paddingHorizontal: layout.compact ? 12 : 18, paddingTop: wide ? 0 : 8, gap: 4, backgroundColor: colors.surface1,
          borderBottomWidth: 1, borderColor: colors.border }}>
          <View style={{ ...row, justifyContent: 'space-between', minHeight: wide ? 52 : 38 }}>
            <View style={{ ...row, gap: 9 }}>
              <Icon name="PanelsTopLeft" size={19} color={colors.accent} />
              <Text style={{ fontWeight: '600', fontSize: 20, color: colors.foreground }}>Task Manager</Text>
            </View>
            {wide && <Tabs options={boardTabs} value={tab} change={change} counts={counts} />}
            <View style={row}><StewardButton />
              <Pressable accessibilityRole="button" accessibilityLabel="Task Manager settings" onPress={async () => {
                if (fullscreenRoot && fullscreenRoot.ownerDocument.fullscreenElement === fullscreenRoot) {
                  try { await fullscreenRoot.ownerDocument.exitFullscreen(); }
                  catch { setError('Exit full screen to open settings.'); return; }
                }
                openSettings('collection');
              }} style={{ padding: 9 }}><Icon name="Settings" size={17} color={colors.foregroundMuted} /></Pressable>
              {fullscreenRoot && <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Exit full screen' : 'Enter full screen'}
                onPress={() => void toggleFullscreen()} style={{ padding: 9 }}>
                <Icon name={expanded ? 'Minimize2' : 'Maximize2'} size={16} color={colors.foregroundMuted} />
              </Pressable>}
            </View>
          </View>
          {!wide && <Tabs options={boardTabs} value={tab} change={change} counts={counts} />}
          {!!error && <Words tone="warning">{error}</Words>}
        </View>
        {children}
      </DetailNavigation>
    </StewardHost>
  </View>;
}
