import { useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import { TEMPLATE_IDS } from '../../src/domain/modules/templates.ts';
import { PRIORITIES } from '../../src/shared/vocab.ts';
import {
  AlignedRow, Box, BoxRow, Button, CountChip, Fold, HealthBar, HoverRow, LinkButton, LockMark, Menu, MenuButton, PriorityTag, Screen, SectionHeader, Segments, SESSION_STATES,
  SessionMark, SessionMarks, SourceChip, SourceList, Spacer, TemplateLabel, ToneChip, Txt, UndoNotice, useLayout, type MenuItem,
} from '../client/base/ui.tsx';

const MENU: MenuItem[] = [{ label: 'Edit', onPress() {} }, { label: 'Change priority', onPress() {} }, { label: 'Delete', isDestructive: true, onPress() {} }];

/** Every shared primitive in each of its states: what a screen should be built from, and a page to check the two themes on. */
export function Gallery(): ReactElement {
  return <Screen bar={<><Txt size="title" isBold>Primitives</Txt><Spacer /><MenuButton label="⋯" accessibilityLabel="More" items={MENU} /></>}><Samples /></Screen>;
}

function Samples(): ReactElement {
  const layout = useLayout();
  const [area, setArea] = useState('all');
  const [isFiltered, setFiltered] = useState(true);
  const [isOpen, setOpen] = useState(true);
  const [hasSources, setSources] = useState(true);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();
  const sample = (title: string, content: ReactNode): ReactNode => <View style={{ marginBottom: 6 }}>
    <SectionHeader title={title} />
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>{content}</View>
  </View>;
  return <>
    <Txt size="small" tone="muted">Layout: {layout}</Txt>
    {sample('Txt', (['title', 'lead', 'body', 'row', 'small', 'label', 'tiny'] as const).map((size) => <Txt key={size} size={size}>{size} 文字</Txt>))}
    {sample('Tones', (['normal', 'muted', 'warning', 'danger', 'success', 'accent'] as const).map((tone) => <Txt key={tone} tone={tone}>{tone}</Txt>))}
    {sample('Button', <><Button label="Plain" onPress={() => {}} /><Button label="Primary" kind="primary" onPress={() => {}} /><Button label="Line" kind="line" onPress={() => {}} />
      <Button label="Small" size="small" kind="line" onPress={() => {}} /><Button label="Large" size="large" kind="primary" onPress={() => {}} /><Button label="Disabled" isDisabled onPress={() => {}} />
      <LinkButton label="Link" onPress={() => {}} /></>)}
    {sample('HealthBar', (['needs_you', 'moving', 'quiet'] as const).map((health) => <View key={health} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><HealthBar health={health} /><Txt size="small">{health}</Txt></View>))}
    {sample('SessionMark, SessionMarks', <>{SESSION_STATES.map((state) => <SessionMark key={state} state={state} count={2} />)}
      <SessionMarks counts={{ needs_input: 1, failed: 0, review: 1, running: 2 }} /><SessionMarks counts={{ needs_input: 0, failed: 0, review: 0, running: 0 }} /></>)}
    {sample('TemplateLabel, PriorityTag, ToneChip', <>{TEMPLATE_IDS.map((template) => <TemplateLabel key={template} template={template} />)}
      <TemplateLabel template="build" isSelected onPress={() => {}} />{PRIORITIES.map((priority) => <PriorityTag key={priority} priority={priority} />)}
      <ToneChip label="pass" tone="success" /><ToneChip label="fail" tone="danger" /><ToneChip label="undecided" tone="warning" /><ToneChip label="active" tone="accent" /><ToneChip label="planned" /></>)}
    {sample('Segments, CountChip', <><Segments value={area} onChange={setArea} options={[{ value: 'all', label: 'All', count: 28 }, { value: 'co', label: 'Company', count: 12 }, { value: 'pe', label: 'Personal', count: 10 }]} />
      <CountChip label="Build" count={9} isSelected={isFiltered} onPress={() => setFiltered(!isFiltered)} /><CountChip label="Research" count={4} isSelected={false} onPress={() => {}} /></>)}
    <SectionHeader title="Box, AlignedRow, HoverRow" count={3} note="rows given the same columns line up" trailing={<LinkButton label="Trailing" onPress={() => {}} />} />
    <Box>
      {['One line of text that is long enough to be cut off at the end of its column when the row is narrow.', '第二行，中文内容。'].map((line, index) =>
        <HoverRow key={line} onLongPress={setMenuAt}>{(isHovered) => <AlignedRow columns={[4, { flex: 1 }, 60, 24]} align="center" style={{ paddingVertical: 6, paddingHorizontal: 10 }}>
          <HealthBar health={index === 0 ? 'needs_you' : 'moving'} /><Txt size="row" lines={1}>{line}</Txt>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, justifyContent: 'flex-end' }}>{index === 0 && <LockMark />}<SourceChip count={3} isOpen={false} onPress={() => {}} /></View>
          {isHovered ? <LinkButton label="×" isUnderlined={false} onPress={() => {}} /> : <View />}
        </AlignedRow>}</HoverRow>)}
      <BoxRow><Txt size="row" tone="muted">BoxRow: point at a row above for its delete; long-press it for the menu.</Txt></BoxRow>
    </Box>
    <Menu at={menuAt} items={MENU} onClose={() => setMenuAt(undefined)} />
    <SectionHeader title="SourceChip, SourceList, LockMark, Fold, UndoNotice" />
    <Box><View style={{ padding: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
        <Txt style={{ flex: 1 }}>Keep relay edits for 30 days.</Txt><LockMark /><SourceChip count={2} isOpen={hasSources} onPress={() => setSources(!hasSources)} />
      </View>
      {hasSources && <SourceList addresses={['s:9e3779b1#c2', 's:3c6ef362@studio#14', 'not an address']}
        label={(address) => (address === 's:9e3779b1#c2' ? 'Relay replay ordering › Find the per-device log flaw' : address)} />}
      <Fold count={2} isOpen={isOpen} onToggle={() => setOpen(!isOpen)} trailing={<LinkButton label="Clear below the line" onPress={() => {}} />} />
      {isOpen && <View style={{ opacity: 0.75, paddingTop: 4 }}><Txt>Sync status icons are being renamed.</Txt></View>}
      <UndoNotice text="Deleted. The model will not add it back without new facts." onUndo={() => {}} />
    </View></Box>
  </>;
}
