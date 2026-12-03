import type { RpcOutput } from '@getpaseo/plugin';
import { useHosts, useRpc, useSettings, type PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useState, type ReactElement, type ReactNode } from 'react';
import { Image, Pressable, Text, TextInput, View } from 'react-native';

import { TEMPLATE_IDS, TEMPLATES, type TemplateId } from '../../../src/domain/modules/templates.ts';
import { PRIORITIES, type Priority } from '../../../src/shared/vocab.ts';
import { baseAreas, baseHome, baseSearch } from '../../shared/base.ts';
import { centerStatus, settings } from '../../shared/settings.ts';
import { SESSION_WEAVER_ICON, SESSION_WEAVER_MARK_URI } from '../brand.ts';
import { HomeOnboardingCard, HomeQuickGuide, shouldShowSidebarRow, useGuideT } from '../guide.tsx';
import { useOpenSteward } from '../steward.tsx';

import { projectRoute, recordRoute, SCREENS } from './address.ts';
import { useBase, useBaseQuery, useNow, useOperate } from './data.ts';
import { ago } from './layout.ts';
import {
  AlignedRow, Box, BoxRow, Button, CountChip, HEALTH_LABELS, HealthBar, LinkButton, Loaded, Screen, SectionHeader, Segments, SESSION_STATE_LABELS, SESSION_STATES, SessionMark,
  SessionMarks, Spacer, TemplateLabel, ToneChip, Txt, useLayout, type Column, type SessionState,
} from './ui.tsx';

type Home = Extract<RpcOutput<typeof baseHome>, { value: unknown }>['value'];
type Line = Home['lines'][number];
type Hit = Extract<RpcOutput<typeof baseSearch>, { value: unknown }>['value'][number];

// Positions are interface text, so they follow the interface; what they quote stays in the project's own language.
const LANGUAGE = 'en';
// Health, project, position, one sentence, next step, sessions, updated.
const FOCUS_COLUMNS: Column[] = [4, 190, 230, { flex: 1.15 }, { flex: 1 }, 124, 52];
// Health, project, template, position, sessions, updated.
const LATER_COLUMNS: Column[] = [4, 190, 100, { flex: 1 }, 124, 52];
// Under the health bar's place, project, template, how it ended, when.
const CLOSED_COLUMNS: Column[] = [4, 190, 100, { flex: 1 }, 52];
const ALL_AREAS = '';
const ENDINGS: Record<Home['closed'][number]['stage'], string> = { done: 'Done', abandoned: 'Abandoned', merged: 'Merged' };
const SOURCE_STATES: Record<NonNullable<Home['sources']['worst']>, string> = { never_reported: 'never reported', offline: 'offline', daemon_down: 'daemon down', ok: 'ok' };
const HIT_KINDS: Record<Hit['kind'], string> = { project: 'Project', module_item: 'Item', message: 'Message', digest: 'Digest' };

const waitingOf = (line: Line): number => line.sessions.needs_input + line.sessions.failed + line.sessions.review;

/** The sidebar's row: how many sessions of Focus projects need the user. Auto-hides on Remote Center hosts when the primary host is already in the app. */
export function HomeSidebarRow({ openScreen, currentScreen, theme, host }: PluginSidebarItemProps): ReactElement | null {
  const appHosts = useHosts();
  const prefs = useSettings(settings);
  const readCenter = useRpc(centerStatus);
  const center = useQuery({
    queryKey: ['task-manager-center-status', host.id],
    queryFn: () => readCenter({}),
    staleTime: 10_000,
    retry: false,
  });
  const home = useBaseQuery(baseHome, { language: LANGUAGE });
  const visible = shouldShowSidebarRow({
    mode: center.data?.mode,
    remoteServerId: center.data?.remoteServerId,
    showSidebarInRemote: prefs.status === 'ready' ? prefs.values.showSidebarInRemote : false,
    appHosts,
  });
  if (!visible) return null;
  const lines = home.data && 'value' in home.data ? home.data.value.lines : [];
  const waiting = lines.filter((line) => line.tier === 'focus').reduce((sum, line) => sum + waitingOf(line), 0);
  return <SidebarRow label="Session Weaver" icon={SESSION_WEAVER_ICON} active={!!currentScreen} onPress={() => openScreen({ screenId: SCREENS.home })}
    trailing={waiting > 0 ? <Text style={{ color: theme.colors.foregroundMuted }}>{waiting}</Text> : undefined} />;
}

/** Whether collection is healthy, in the words of the header line: "sources ok", "1 of 4 sources offline". */
function sourcesNote({ total, not_ok, worst }: Home['sources']): string {
  if (total === 0) return 'no sources';
  return not_ok === 0 ? 'sources ok' : `${not_ok} of ${total} sources ${SOURCE_STATES[worst!]}`;
}

function Bar({ home, query, onQuery, onCreate, guideOpen, onToggleGuide }: {
  home: Home | undefined;
  query: string;
  onQuery(query: string): void;
  onCreate(): void;
  guideOpen: boolean;
  onToggleGuide(): void;
}): ReactElement {
  const { openScreen, openSettings, theme: { colors } } = useBase();
  const openSteward = useOpenSteward();
  const t = useGuideT();
  const isNarrow = useLayout() !== 'desktop';
  const groups = home ? [...home.lines, ...(home.no_project ? [home.no_project] : [])] : [];
  const totals = Object.fromEntries(SESSION_STATES.map((state) => [state, groups.reduce((sum, group) => sum + group.sessions[state], 0)])) as Record<SessionState, number>;
  const status = home && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
    <SessionMarks counts={totals} />
    <Txt size="small" tone="muted">
      · {home.lines.length} projects · <Txt size="small" tone={home.sources.not_ok === 0 && home.sources.total > 0 ? 'muted' : 'warning'}>{sourcesNote(home.sources)}</Txt>
    </Txt>
  </View>;
  const search = <TextInput accessibilityLabel="Search projects and records" placeholder={isNarrow ? 'Search' : 'Search projects and records'} placeholderTextColor={colors.foregroundMuted}
    value={query} onChangeText={onQuery} style={{
      width: isNarrow ? undefined : 260, flex: isNarrow ? 1 : undefined, minWidth: 0, paddingVertical: 5, paddingHorizontal: 10, borderWidth: 1, borderRadius: 6,
      borderColor: colors.border, backgroundColor: colors.surface0, color: colors.foreground, fontSize: 13,
    }} />;
  const review = <Button label="Weekly review" kind="line" onPress={() => openScreen({ screenId: SCREENS.review })} />;
  const steward = <Button label="Ask Steward" kind="primary" onPress={() => openSteward()} />;
  const create = <Button label={isNarrow ? '+ New' : '+ New project'} accessibilityLabel="New project" onPress={onCreate} />;
  const guide = <Button label={guideOpen ? t('guideClose') : t('guideBtn')} kind="line" onPress={onToggleGuide} />;
  const settingsBtn = <Button label="Settings" kind="line" onPress={() => openSettings('collection')} />;
  const brand = <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    <Image accessibilityLabel="Session Weaver" source={{ uri: SESSION_WEAVER_MARK_URI }} style={{ width: 26, height: 26, borderRadius: 6 }} />
    <Txt size="title" isBold>Session Weaver</Txt>
  </View>;
  if (isNarrow) return <>
    {brand}<Spacer />{steward}{create}
    <View style={{ flexBasis: '100%' }}>{status}</View>
    {search}{review}{guide}{settingsBtn}
  </>;
  return <><View style={{ gap: 2 }}>{brand}{status}</View><Spacer />{search}{review}{steward}{create}{guide}{settingsBtn}</>;
}

function NewProject({ onClose }: { onClose(): void }): ReactElement {
  const { openScreen, theme: { colors } } = useBase();
  const { run, isRunning, error } = useOperate();
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<Priority | null>(null);
  async function create(): Promise<void> {
    const created = await run({ op: 'create_project', args: { title: title.trim(), priority } });
    if (created) openScreen(projectRoute(created.id!));
  }
  return <View style={{ marginBottom: 14 }}><Box>
    <View style={{ gap: 8, padding: 10 }}>
      <Txt isBold>New project</Txt>
      <TextInput autoFocus accessibilityLabel="Project title" placeholder="What is it called?" placeholderTextColor={colors.foregroundMuted} value={title} onChangeText={setTitle}
        onSubmitEditing={() => void create()} style={{
          paddingVertical: 5, paddingHorizontal: 10, borderWidth: 1, borderRadius: 6, borderColor: colors.border, backgroundColor: colors.surface0, color: colors.foreground, fontSize: 13,
        }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Txt size="small" tone="muted">Priority</Txt>
        {PRIORITIES.map((choice) => <Button key={choice} label={choice} size="small" kind={priority === choice ? 'primary' : 'line'}
          onPress={() => setPriority(priority === choice ? null : choice)} />)}
        <Txt size="small" tone="muted">The model picks the template from the project’s first sessions.</Txt>
      </View>
      {error !== '' && <Txt size="small" tone="warning">{error}</Txt>}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label={isRunning ? 'Creating…' : 'Create'} kind="primary" isDisabled={isRunning || title.trim() === ''} onPress={() => void create()} />
        <Button label="Cancel" kind="line" onPress={onClose} />
      </View>
    </View>
  </Box></View>;
}

/** One project of a tier. Focus rows show all six things; Later rows only where the project stands. */
function ProjectRow({ line, filter, onFilter }: { line: Line; filter: TemplateId | undefined; onFilter(template: TemplateId): void }): ReactElement {
  const { openScreen } = useBase();
  const now = useNow();
  const isNarrow = useLayout() !== 'desktop';
  const isFocus = line.tier === 'focus';
  // The server's `quiet` and the greyed row are one clock: a week with nothing said in the project's sessions. A greyed
  // row is all in the muted colour, not faded, so that it stays readable in the light theme.
  const tone = line.health === 'quiet' ? 'muted' : 'normal';
  const hasSessions = SESSION_STATES.some((state) => line.sessions[state] > 0);
  const title = <Txt size={isFocus ? 'body' : 'row'} tone={tone} isBold={isFocus} lines={1} style={{ flexShrink: 1 }}>{line.title}</Txt>;
  const template = line.template && <TemplateLabel template={line.template} isSelected={filter === line.template} onPress={() => onFilter(line.template!)} />;
  // Same clock as greying (`quiet` after a week without session activity), so background writes never make stale rows look fresh.
  const updated = <Txt size="small" tone="muted" style={{ textAlign: 'right' }}>{ago(line.last_activity_at, now)}</Txt>;
  const cell = (text: string | null, lines: number, isMuted = false): ReactNode => <Txt size="row" tone={text === null || isMuted ? 'muted' : tone} lines={lines}>{text ?? '—'}</Txt>;

  let body: ReactNode;
  if (isNarrow) {
    body = <View style={{ paddingVertical: 9, paddingHorizontal: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <HealthBar health={line.health} />{title}{template}<Spacer />{!isFocus && hasSessions && <SessionMarks counts={line.sessions} />}{updated}
      </View>
      <View style={{ marginLeft: 12, marginTop: 3, gap: 3 }}>
        {cell(line.position, 2, true)}
        {isFocus && cell(line.sentence, 1)}
        {isFocus && line.next_step !== null && <Txt size="row" tone={tone} lines={1}><Txt size="row" tone="muted">Next </Txt>{line.next_step}</Txt>}
        {isFocus && hasSessions && <View style={{ marginTop: 2 }}><SessionMarks counts={line.sessions} /></View>}
      </View>
    </View>;
  } else if (isFocus) {
    body = <AlignedRow columns={FOCUS_COLUMNS} style={{ paddingVertical: 8, paddingHorizontal: 12 }}>
      <View style={{ marginTop: 2 }}><HealthBar health={line.health} /></View>
      <View style={{ gap: 3, alignItems: 'flex-start' }}>{title}{template}</View>
      {cell(line.position, 2)}{cell(line.sentence, 1)}{cell(line.next_step, 1)}
      <SessionMarks counts={line.sessions} />{updated}
    </AlignedRow>;
  } else {
    body = <AlignedRow columns={LATER_COLUMNS} align="center" style={{ paddingVertical: 5, paddingHorizontal: 12 }}>
      <HealthBar health={line.health} />{title}<View style={{ alignItems: 'flex-start' }}>{template}</View>{cell(line.position, 1, true)}<SessionMarks counts={line.sessions} />{updated}
    </AlignedRow>;
  }
  return <Pressable accessibilityRole="link" accessibilityLabel={line.title + ', ' + HEALTH_LABELS[line.health]} onPress={() => openScreen(projectRoute(line.project_id))}
    style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>{body}</Pressable>;
}

/** The rows of one tier in a box; on a desktop the Focus table names its columns. */
function Tier({ lines, empty, filter, onFilter }: { lines: Line[]; empty: string; filter: TemplateId | undefined; onFilter(template: TemplateId): void }): ReactElement {
  const hasHead = useLayout() === 'desktop' && lines.some((line) => line.tier === 'focus');
  const label = (text: string, isLast = false): ReactNode => <Txt size="label" tone="muted" style={{ textAlign: isLast ? 'right' : 'left' }}>{text}</Txt>;
  return <Box>
    {hasHead && <AlignedRow columns={FOCUS_COLUMNS} style={{ paddingVertical: 5, paddingHorizontal: 12 }}>
      <View />{label('Project')}{label('Position')}{label('In one sentence')}{label('Next step')}{label('Sessions')}{label('Updated', true)}
    </AlignedRow>}
    {lines.map((line) => <ProjectRow key={line.project_id} line={line} filter={filter} onFilter={onFilter} />)}
    {lines.length === 0 && <BoxRow><Txt size="row" tone="muted">{empty}</Txt></BoxRow>}
  </Box>;
}

function NoProjectRow({ sessions }: { sessions: NonNullable<Home['no_project']> }): ReactElement {
  const { openScreen } = useBase();
  const now = useNow();
  const isNarrow = useLayout() !== 'desktop';
  const active = SESSION_STATES.reduce((sum, state) => sum + sessions.sessions[state], 0);
  const note = <Txt size="row" tone="muted" lines={1}>{active} active {active === 1 ? 'session' : 'sessions'} linked to no project</Txt>;
  const updated = <Txt size="small" tone="muted" style={{ textAlign: 'right' }}>{sessions.last_activity_at === null ? '—' : ago(sessions.last_activity_at, now)}</Txt>;
  return <Pressable accessibilityRole="link" accessibilityLabel="Sessions linked to no project" onPress={() => openScreen(projectRoute(null))}>
    {isNarrow ? <View style={{ paddingVertical: 9, paddingHorizontal: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <HealthBar health={sessions.health} /><Txt isBold>No project</Txt><Spacer /><SessionMarks counts={sessions.sessions} />{updated}
      </View>
      <View style={{ marginLeft: 12, marginTop: 3 }}>{note}</View>
    </View> : <AlignedRow columns={LATER_COLUMNS} align="center" style={{ paddingVertical: 5, paddingHorizontal: 12 }}>
      <HealthBar health={sessions.health} /><Txt isBold>No project</Txt><View />{note}<SessionMarks counts={sessions.sessions} />{updated}
    </AlignedRow>}
  </Pressable>;
}

/** A project that ended, under the fold of Closed. */
function ClosedRow({ line }: { line: Home['closed'][number] }): ReactElement {
  const { openScreen } = useBase();
  const now = useNow();
  const isNarrow = useLayout() !== 'desktop';
  const title = <Txt size="row" lines={1} style={{ flexShrink: 1 }}>{line.title}</Txt>;
  const template = line.template && <TemplateLabel template={line.template} />;
  const ended = <Txt size="small" tone="muted" lines={1}>{ENDINGS[line.stage]}{line.area === null ? '' : ' · ' + line.area}</Txt>;
  const when = <Txt size="small" tone="muted" style={{ textAlign: 'right' }}>{ago(line.ended_at, now)}</Txt>;
  return <Pressable accessibilityRole="link" accessibilityLabel={line.title + ', ' + ENDINGS[line.stage]} onPress={() => openScreen(projectRoute(line.project_id))}
    style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
    {isNarrow
      ? <BoxRow>{title}{template}<Spacer />{ended}{when}</BoxRow>
      : <AlignedRow columns={CLOSED_COLUMNS} align="center" style={{ paddingVertical: 5, paddingHorizontal: 12 }}>
        <View />{title}<View style={{ alignItems: 'flex-start' }}>{template}</View>{ended}{when}
      </AlignedRow>}
  </Pressable>;
}

/** One search hit: what it is, the matching text, and where it is; pressing it opens the project or the record. */
function SearchRow({ hit }: { hit: Hit }): ReactElement {
  const { openScreen } = useBase();
  const now = useNow();
  let where: string;
  let route: { screenId: string; params: Record<string, string> };
  if (hit.kind === 'project') {
    where = '';
    route = projectRoute(hit.project_id);
  } else if (hit.kind === 'module_item') {
    where = `${hit.project_title} · ${hit.list}`;
    route = projectRoute(hit.project_id);
  } else {
    where = [hit.session_title ?? hit.address, hit.project_title, hit.at && ago(hit.at, now)].filter(Boolean).join(' · ');
    route = recordRoute(hit.address)!;
  }
  return <Pressable accessibilityRole="link" onPress={() => openScreen(route)} style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 7, paddingHorizontal: 12 }}>
      <View style={{ width: 64, alignItems: 'flex-start', paddingTop: 1 }}><ToneChip label={HIT_KINDS[hit.kind]} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Txt size="row" isBold={hit.kind === 'project'} lines={2}>{hit.kind === 'project' ? hit.title : hit.snippet}</Txt>
        {where !== '' && <Txt size="small" tone="muted" lines={1}>{where}</Txt>}
      </View>
    </View>
  </Pressable>;
}

/** What the search finds, in place of the tiers while there is a query. */
function SearchResults({ query, area, onClear }: { query: string; area: string | undefined; onClear(): void }): ReactElement {
  const search = useBaseQuery(baseSearch, { query, area });
  return <Loaded query={search}>{(hits) => <>
    <SectionHeader isFirst title="Search" count={hits.length} note={area === undefined ? 'projects, then records' : 'projects, then records, in ' + area}
      trailing={<LinkButton label="Clear" onPress={onClear} />} />
    <Box>
      {hits.map((hit, index) => <SearchRow key={index} hit={hit} />)}
      {hits.length === 0 && <BoxRow><Txt size="row" tone="muted">Nothing matches “{query}”.</Txt></BoxRow>}
    </Box>
  </>}</Loaded>;
}

function Legend(): ReactElement {
  const entry = (mark: ReactNode, label: string): ReactNode => <View key={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>{mark}<Txt size="label" tone="muted">{label}</Txt></View>;
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginTop: 10 }}>
    {(['needs_you', 'moving', 'quiet'] as const).map((health) => entry(<HealthBar health={health} />, HEALTH_LABELS[health].toLowerCase()))}
    {SESSION_STATES.map((state) => entry(<SessionMark state={state} />, SESSION_STATE_LABELS[state].toLowerCase()))}
    <Txt size="label" tone="muted">greyed: quiet for a week</Txt>
  </View>;
}

/** The home page: every open project on one line, Focus before Later, with what waits for the user counted by session state. */
export function Home(): ReactElement {
  const { openSettings, host, theme: { colors } } = useBase();
  const isNarrow = useLayout() !== 'desktop';
  const appHosts = useHosts();
  const otherHosts = appHosts.filter(h => h.serverId !== host.id);
  const [area, setArea] = useState(ALL_AREAS);
  const [template, setTemplate] = useState<TemplateId>();
  const [isCreating, setCreating] = useState(false);
  const [isClosedOpen, setClosedOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [query, setQuery] = useState('');
  // Typing redraws the field at once; the search follows when there is time for it.
  const searched = useDeferredValue(query.trim());
  const areas = useBaseQuery(baseAreas, {});
  // The lines of every area, open and closed, are read once and narrowed here, so switching area redraws nothing but the rows.
  const everything = useBaseQuery(baseHome, { language: LANGUAGE });
  const areaNames = areas.data && 'value' in areas.data ? areas.data.value : [];
  const toggleTemplate = (chosen: TemplateId): void => setTemplate(template === chosen ? undefined : chosen);
  const bar = <Bar home={everything.data && 'value' in everything.data ? everything.data.value : undefined} query={query} onQuery={setQuery}
    onCreate={() => setCreating(true)} guideOpen={guideOpen} onToggleGuide={() => setGuideOpen(open => !open)} />;

  return <Screen bar={bar}>
    {guideOpen && <HomeQuickGuide colors={colors} narrow={isNarrow} onClose={() => setGuideOpen(false)} onOpenSettings={() => openSettings('collection')} />}
    {isCreating && <NewProject onClose={() => setCreating(false)} />}
    <Loaded query={everything}>{(home) => {
      const inArea = home.lines.filter((line) => area === ALL_AREAS || line.area === area);
      const lines = inArea.filter((line) => template === undefined || line.template === template);
      const closed = home.closed.filter((line) => (area === ALL_AREAS || line.area === area) && (template === undefined || line.template === template));
      const needsOnboarding = searched === '' && (home.sources.total === 0 || (home.lines.length === 0 && !home.no_project));
      return <>
        {needsOnboarding && <HomeOnboardingCard colors={colors} otherHosts={otherHosts} onOpenSettings={() => openSettings('collection')} />}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 12, marginBottom: 14 }}>
          <Segments value={area} onChange={setArea} options={[
            { value: ALL_AREAS, label: 'All', count: home.lines.length },
            ...areaNames.map((name) => ({ value: name, label: name, count: home.lines.filter((line) => line.area === name).length })),
          ]} />
          <View style={{ flexGrow: 1 }} />
          {/* The search reads across templates, so the filter by one stays out of its way. */}
          {searched === '' && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1 }}>
            {TEMPLATE_IDS.map((id) => <CountChip key={id} label={TEMPLATES[id].label} count={inArea.filter((line) => line.template === id).length}
              isSelected={template === id} onPress={() => toggleTemplate(id)} />)}
          </View>}
        </View>
        {searched !== '' ? <SearchResults query={searched} area={area === ALL_AREAS ? undefined : area} onClear={() => setQuery('')} /> : <>
          <SectionHeader isFirst title="Focus" count={lines.filter((line) => line.tier === 'focus').length} note="P0 and P1" />
          <Tier lines={lines.filter((line) => line.tier === 'focus')} empty="No Focus project here." filter={template} onFilter={toggleTemplate} />
          {home.no_project && area === ALL_AREAS && template === undefined && <View style={{ marginTop: 10 }}><Box><NoProjectRow sessions={home.no_project} /></Box></View>}
          <SectionHeader title="Later" count={lines.filter((line) => line.tier === 'later').length} note="P2, P3 and parked" />
          <Tier lines={lines.filter((line) => line.tier === 'later')} empty="No Later project here." filter={template} onFilter={toggleTemplate} />
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: isClosedOpen }} disabled={closed.length === 0} onPress={() => setClosedOpen(!isClosedOpen)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 20, marginBottom: 8, alignSelf: 'flex-start' }}>
            <Txt tone="muted">{isClosedOpen && closed.length > 0 ? '▾' : '▸'}</Txt><Txt>Closed</Txt><Txt tone="muted">{closed.length}</Txt>
          </Pressable>
          {isClosedOpen && closed.length > 0 && <Box>{closed.map((line) => <ClosedRow key={line.project_id} line={line} />)}</Box>}
          <Legend />
        </>}
      </>;
    }}</Loaded>
  </Screen>;
}
