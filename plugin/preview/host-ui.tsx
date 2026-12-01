import { icons } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { Modal as NativeModal, Pressable, Text, View } from 'react-native';

// Stands in for `@getpaseo/plugin/client/ui`, which the host provides at run time: just enough of each component for a
// screen to render in a browser. Its few colours are fixed neutrals: these parts are the host's to draw, not the plugin's.

export { ScrollView, TextInput, FlatList } from 'react-native';

export function Icon({ name, size = 16, color }: { name: string; size?: number; color?: string }): ReactElement | null {
  const Glyph = icons[name as keyof typeof icons];
  return Glyph ? <Glyph size={size} color={color} /> : null;
}

export function Markdown({ children }: { children: string }): ReactElement {
  return <Text style={{ color: 'inherit' }}>{children}</Text>;
}

export function SidebarRow({ label, icon, onPress, active, trailing }: { label?: string; icon?: string; onPress(): void; active?: boolean; trailing?: ReactNode }): ReactElement {
  return <Pressable accessibilityRole="button" onPress={onPress} style={{
    flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 6, backgroundColor: active ? '#8884' : 'transparent',
  }}>
    {icon && <Icon name={icon} color="#999" />}
    <Text style={{ flex: 1, color: '#8a8a94', fontSize: 13 }}>{label}</Text>
    {trailing}
  </Pressable>;
}

export function Modal({ title, open, onOpenChange, children }: { title: string; open: boolean; onOpenChange(open: boolean): void; children: ReactNode }): ReactElement {
  return <NativeModal transparent visible={open} onRequestClose={() => onOpenChange(false)}>
    <Pressable onPress={() => onOpenChange(false)} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0008' }}>
      <View style={{ width: 480, maxWidth: '90%', maxHeight: '80%', borderRadius: 10, backgroundColor: '#1a1a1e' }}>
        <Text style={{ padding: 16, color: '#ededf0', fontSize: 15, fontWeight: '600' }}>{title}</Text>
        {children}
      </View>
    </Pressable>
  </NativeModal>;
}
Modal.Content = function Content({ children }: { children: ReactNode }): ReactElement {
  return <View style={{ padding: 24, gap: 16 }}>{children}</View>;
};
