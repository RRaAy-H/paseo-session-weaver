import type { PluginTheme } from '@getpaseo/plugin';
import { defineTranslations, useTranslation, type PluginHostSummary } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { SettingsBadge, useSettingsLook } from './settings-look.tsx';

type Colors = PluginTheme['colors'];
export type CenterUiMode = 'host' | 'client';

const ZH_MESSAGES = {
  modeHeading: '运行模式',
  modeHint: '1 台常开主机开 Host Mode 就能管理并查看所有主机的看板与 Map；只有需要本机聊天框「Map」按钮的常用机才需装 Client Mode。',
  hostModeTitle: 'Host Mode（主中心）',
  hostModeDesc: '运行唯一 SQLite 数据库、采集与模型分析，提供统一看板；仅装这 1 台即可在项目页直接点开所有已配对主机的 Session Map，也可生成配对码。',
  clientModeTitle: 'Client Mode（可选伴侣）',
  clientModeDesc: '完全可选——仅当你想在这台机器的聊天框上方直接看到原生「Map」按钮时开启（Paseo 按主机隔离聊天框 UI）。不建本地库、自动隐藏重复侧栏并自动推送本机会话。',
  modeActiveBadge: '当前运行',
  modePreviewBadge: '切换预览',
  quickStartTitle: '快速上手与配置向导',
  setupReady: '配置已就绪',
  setupProgress: '已完成 {{done}} / {{total}} 项核心配置',
  showGuide: '展开引导',
  hideGuide: '收起引导',
  companionBannerTitle: '已在其他主机（如 {{host}}）跑了 Host Mode 主中心？',
  companionBannerBody: '不用在这台机器重复建库或消耗双份 Token。切到 Client Mode 粘贴一条 sw-pair:// 配对码，即可隐藏重复侧栏、自动同步本机会话并获得原生 Map 按钮。',
  companionBannerCta: '切换到 Client Mode',
  step1Title: '1. 选择要采集的主机',
  step1Body: '在 Sources 中勾选当前或已配对的 Paseo 主机，后台自动同步会话（默认不打扰 Agent）。',
  step1Done: '已选 {{count}} 台采集主机。',
  step1Cta: '去 Sources 配置',
  step2Title: '2. 启用并测试一个模型',
  step2Body: '在 Models 中开启 Paseo（免 Key 用本机 Claude）、Anthropic（本地登录 / Setup Token / API Key）或 OpenAI / Gemini / OpenRouter / 自定义端点，点 Test 验证连通。',
  step2Done: '已有可用分析模型。',
  step2Cta: '去 Models 配置',
  step3Title: '3. 在任意对话点 Map 按钮',
  step3Body: '打开任意 Agent 对话，点击输入框上方的「Map」胶囊，即可在右侧 Explorer 展开自动跟随的实时 Session Map，点击条目直达对应对话回合。',
  step3Tag: '输入框上方',
  step4Title: '4. 邀请其他主机加入（可选）',
  step4Body: '在 System 中开启「Accept client hosts」并点「Copy pairing code」，去其他主机切到 Client Mode 粘贴即可。',
  step4Cta: '去 System 获取配对码',
  clientStep1Title: '1. 粘贴 Host Mode 主机生成的配对码',
  clientStep1Body: '在主中心的 Settings → System 点「Copy pairing code」，粘到下方 Connection 输入框并点 Connect。',
  clientStep1Done: '已接入主中心 {{url}}，重复侧栏已自动隐藏。',
  clientStep2Title: '2. 在本机任意对话点 Map 按钮',
  clientStep2Body: '连上后本机会话会自动推送到主中心，打开任意 Agent 对话点击输入框上方「Map」即可查看实时 Session Map。',
  homeEmptyTitle: '欢迎使用 Session Weaver',
  homeEmptySubtitle: '3 步把多台主机的 Agent 会话编织成项目看板与实时 Session Map',
  homeEmptyStep1: '① 主机模式：打开 Settings → Sources，勾选要采集的主机；',
  homeEmptyStep2: '② 打开 Settings → Models，启用一个模型并点击 Test 验证；',
  homeEmptyStep3: '③ 回到任意 Agent 对话，点输入框上方「Map」按钮即可实时查看章节地图与项目进展。',
  homeEmptyCompanion: '如果你已在 {{host}} 上跑了 Host Mode 主中心，直接进 Settings 切到「Client Mode」粘贴 sw-pair:// 配对码即可，无需重复配置 Sources 和 Models。',
  homeEmptyCta: '打开 Settings 开始配置',
  guideBtn: '使用指南',
  guideHeading: '日常使用速查',
  guideClose: '收起',
  cardMapTitle: '实时 Session Map',
  cardMapWhere: 'Agent 输入框上方「Map」',
  cardMapBody: '自动跟随当前聊天标签页，顶部展示 Overview，下方按章节和回合提炼进度，点击任意要点直接跳转对话位置。',
  cardBriefTitle: '工作区 Project Brief',
  cardBriefWhere: '工作区右侧「Project Brief」标签',
  cardBriefBody: '在代码工作区旁直接查看关联到当前目录的所有进行中项目、下一步行动和关键决策。',
  cardReviewTitle: 'Weekly Review 每周复盘',
  cardReviewWhere: 'Home 顶部「Weekly review」',
  cardReviewBody: '逐一审计 AI 对 Focus 项目做的变更，支持一键撤销、锁定字段和快速调整 P0–P3 优先级。',
  cardStewardTitle: 'Ask Steward 与多机模式',
  cardStewardWhere: '「Ask Steward」/ Host & Client Mode',
  cardStewardBody: '带可点击证据引用的跨项目问答（发消息或新建 Agent 前强制二次确认）；1 台 Host Mode + 多台 Client Mode，左侧只保留一个统一入口。',
  openSettingsLink: '前往 Settings →',
} as const;

export const guideMessages = defineTranslations({
  resources: {
    en: {
      modeHeading: 'Operating Mode',
      modeHint: 'One Host Mode machine covers all hosts in the dashboard and Session Maps; install Client Mode only on machines where you want native Map pills above chat composers.',
      hostModeTitle: 'Host Mode (Primary)',
      hostModeDesc: 'Runs the single SQLite database, session collectors, analysis models, and unified dashboard. Sufficient on its own to view every paired host’s projects and Session Maps.',
      clientModeTitle: 'Client Mode (Optional Companion)',
      clientModeDesc: 'Optional — only needed on machines where you want the native Map pill directly above chat composers (Paseo scopes composer UI per host). No local DB; auto-hides the duplicate sidebar and auto-pushes local sessions.',
      modeActiveBadge: 'Active',
      modePreviewBadge: 'Switch',
      quickStartTitle: 'Quick Start & Setup Guide',
      setupReady: 'Setup ready',
      setupProgress: '{{done}} of {{total}} core steps complete',
      showGuide: 'Show guide',
      hideGuide: 'Hide guide',
      companionBannerTitle: 'Already running Host Mode on {{host}}?',
      companionBannerBody: 'Skip creating a second database or spending duplicate tokens. Switch to Client Mode and paste one sw-pair:// code to hide duplicate sidebar items, auto-sync sessions, and get native Map buttons.',
      companionBannerCta: 'Switch to Client Mode',
      step1Title: '1. Choose hosts to collect',
      step1Body: 'Open Sources and select your local or paired Paseo hosts. Collection runs passively in the background without prompting your agents.',
      step1Done: '{{count}} host(s) selected for collection.',
      step1Cta: 'Open Sources',
      step2Title: '2. Enable & test a model provider',
      step2Body: 'Open Models and enable Paseo (uses local Claude, no key), Anthropic (Claude Code login, Setup token, or API key), or OpenAI / Gemini / OpenRouter / Custom endpoint, then click Test.',
      step2Done: 'Analysis provider ready.',
      step2Cta: 'Open Models',
      step3Title: '3. Click Map in any agent chat',
      step3Body: 'Open any agent conversation and click the Map pill above the composer to open an auto-following Session Map in Explorer. Click any chapter or item to jump straight to that turn.',
      step3Tag: 'Above composer',
      step4Title: '4. Pair Client Mode hosts (optional)',
      step4Body: 'In System, enable Accept client hosts and click Copy pairing code, then switch your other machines to Client Mode and paste it.',
      step4Cta: 'Open System',
      clientStep1Title: '1. Paste the sw-pair:// code from your Host Mode machine',
      clientStep1Body: 'Open Settings → System on your Host Mode machine, click Copy pairing code, paste it in Connection below, and click Connect.',
      clientStep1Done: 'Connected to Host Mode center {{url}} (duplicate sidebar auto-hidden).',
      clientStep2Title: '2. Click Map in any agent chat on this host',
      clientStep2Body: 'This host’s sessions sync automatically to your Host Mode center. Click the Map pill above any composer for a live clickable Session Map.',
      homeEmptyTitle: 'Welcome to Session Weaver',
      homeEmptySubtitle: 'Turn multi-host Paseo agent sessions into modular project boards and live Session Maps in 3 steps',
      homeEmptyStep1: '1. Host Mode: open Settings → Sources and select which hosts to collect.',
      homeEmptyStep2: '2. Open Settings → Models, enable one provider, and click Test.',
      homeEmptyStep3: '3. Open any agent chat and click the Map pill above the composer for a live clickable roadmap.',
      homeEmptyCompanion: 'Already running Host Mode on {{host}}? Open Settings, switch to Client Mode, and paste its sw-pair:// pairing code — no need to configure Sources or Models here.',
      homeEmptyCta: 'Open Settings to configure',
      guideBtn: 'Guide',
      guideHeading: 'How to use Session Weaver',
      guideClose: 'Hide',
      cardMapTitle: 'Live Session Map',
      cardMapWhere: 'Map pill above any composer',
      cardMapBody: 'Follows your active chat tab automatically — Overview on top, recency-faded chapters, LLM turn headers, and one-click jump anchors back into chat.',
      cardBriefTitle: 'Workspace Project Brief',
      cardBriefWhere: 'Project Brief tab in workspace',
      cardBriefBody: 'Inspect open projects, next steps, and key decisions linked to the repository you are currently working in.',
      cardReviewTitle: 'Weekly Review',
      cardReviewWhere: 'Weekly review button on Home',
      cardReviewBody: 'Audit AI updates across Focus projects, undo unwanted edits, lock curated fields, and adjust P0–P3 priorities.',
      cardStewardTitle: 'Ask Steward & Multi-Host',
      cardStewardWhere: 'Ask Steward · Host & Client Mode',
      cardStewardBody: 'Ask cross-project questions with clickable citations (every agent action requires your confirmation); run 1 Host Mode machine + Client Mode companions with one sidebar dashboard.',
      openSettingsLink: 'Open Settings →',
    },
    'zh-CN': ZH_MESSAGES,
    zh: ZH_MESSAGES,
  },
});

export function useGuideT() {
  try {
    return useTranslation(guideMessages).t;
  } catch {
    return ((key: keyof typeof ZH_MESSAGES, vars?: Record<string, string | number>) => {
      const en = guideMessages.resources.en[key];
      if (!vars) return en;
      return en.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => String(vars[k] ?? ''));
    }) as ReturnType<typeof useTranslation<typeof guideMessages.resources.en>>['t'];
  }
}

/**
 * Prevents duplicate `Session Weaver` entries in Paseo App's left sidebar when the plugin is installed
 * on multiple hosts: secondary hosts in Client Mode auto-hide their sidebar row whenever their
 * Host Mode center is present in the app's host list, unless the user explicitly enables it.
 */
export function shouldShowSidebarRow(input: {
  mode?: 'local' | 'remote';
  remoteServerId?: string | null;
  showSidebarInRemote?: boolean;
  appHosts?: ReadonlyArray<Pick<PluginHostSummary, 'serverId'>>;
}): boolean {
  if (input.mode !== 'remote') return true;
  if (input.showSidebarInRemote) return true;
  if (!input.remoteServerId) return true;
  const hasPrimaryInApp = (input.appHosts ?? []).some(host => host.serverId === input.remoteServerId);
  return !hasPrimaryInApp;
}

export function deriveQuickStartState(input: {
  isRemoteMode: boolean;
  remoteConnected: boolean;
  selectedHostsCount?: number;
  hasReadyProvider?: boolean;
  otherHosts: ReadonlyArray<{ serverId: string; label: string }>;
}) {
  const hostsDone = input.isRemoteMode ? input.remoteConnected : (input.selectedHostsCount ?? 0) > 0;
  const modelsDone = input.isRemoteMode ? input.remoteConnected : Boolean(input.hasReadyProvider);
  const doneCount = input.isRemoteMode ? Number(input.remoteConnected) : Number(hostsDone) + Number(modelsDone);
  const totalCore = input.isRemoteMode ? 1 : 2;
  const isComplete = input.isRemoteMode ? input.remoteConnected : (hostsDone && modelsDone);
  const showCompanionBanner = !input.isRemoteMode && input.selectedHostsCount === 0 && input.otherHosts.length > 0;
  return { hostsDone, modelsDone, doneCount, totalCore, isComplete, showCompanionBanner };
}

/** Explicit top-level Host Mode vs Client Mode selector so each mode only renders its own relevant configuration. */
export function ModeSwitcher({
  colors,
  compact,
  actualMode,
  selectedMode,
  onSelectMode,
}: {
  colors: Colors;
  compact: boolean;
  actualMode: CenterUiMode;
  selectedMode: CenterUiMode;
  onSelectMode(mode: CenterUiMode): void;
}): ReactElement {
  const t = useGuideT();
  const { font } = useSettingsLook();
  const cards: ReadonlyArray<{
    id: CenterUiMode;
    icon: 'Server' | 'Laptop';
    title: string;
    desc: string;
  }> = [
    { id: 'host', icon: 'Server', title: t('hostModeTitle'), desc: t('hostModeDesc') },
    { id: 'client', icon: 'Laptop', title: t('clientModeTitle'), desc: t('clientModeDesc') },
  ];

  return <View style={{ gap: 8, paddingHorizontal: compact ? 0 : 4 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
      <Text accessibilityRole="header" style={{ ...font(-1), fontWeight: '600', color: colors.foregroundMuted }}>{t('modeHeading')}</Text>
      <Text style={{ ...font(-2), color: colors.foregroundMuted }}>{t('modeHint')}</Text>
    </View>
    <View accessibilityRole="radiogroup" accessibilityLabel={t('modeHeading')}
      style={{ flexDirection: compact ? 'column' : 'row', gap: 10 }}>
      {cards.map(card => {
        const selected = selectedMode === card.id;
        const isActive = actualMode === card.id;
        return <Pressable
          key={card.id}
          accessibilityRole="radio"
          accessibilityLabel={card.title}
          accessibilityState={{ checked: selected }}
          onPress={() => onSelectMode(card.id)}
          style={({ pressed }) => ({
            flex: 1, minWidth: 0, padding: compact ? 11 : 13, borderRadius: 10,
            borderWidth: selected ? 1.5 : 1,
            borderColor: selected ? colors.accent : colors.border,
            backgroundColor: selected ? colors.surface1 : colors.surface0,
            gap: 5, opacity: pressed ? 0.8 : 1,
          })}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 }}>
              <View style={{
                width: 14, height: 14, borderRadius: 7, borderWidth: 1.5,
                borderColor: selected ? colors.accent : colors.foregroundMuted,
                alignItems: 'center', justifyContent: 'center',
              }}>
                {selected && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }} />}
              </View>
              <Icon name={card.icon} size={14} color={selected ? colors.accent : colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ ...font(-1), fontWeight: '600', color: colors.foreground }}>{card.title}</Text>
            </View>
            {isActive
              ? <SettingsBadge dot tone="success" label={t('modeActiveBadge')} />
              : selected ? <SettingsBadge tone="accent" label={t('modePreviewBadge')} /> : null}
          </View>
          <Text style={{ ...font(-2), color: colors.foregroundMuted }}>{card.desc}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

export function SettingsQuickStart({
  colors,
  compact,
  viewMode,
  isRemoteMode,
  remoteConnected,
  remoteUrl,
  selectedHostsCount,
  hasReadyProvider,
  otherHosts,
  onSelectTab,
  onConnectCompanion,
}: {
  colors: Colors;
  compact: boolean;
  viewMode: CenterUiMode;
  isRemoteMode: boolean;
  remoteConnected: boolean;
  remoteUrl: string;
  selectedHostsCount?: number;
  hasReadyProvider?: boolean;
  otherHosts: ReadonlyArray<{ serverId: string; label: string }>;
  onSelectTab(tab: 'Sources' | 'Projects' | 'Models' | 'System' | 'Version'): void;
  onConnectCompanion(): void;
}): ReactElement {
  const t = useGuideT();
  const { font } = useSettingsLook();
  const state = deriveQuickStartState({
    isRemoteMode: viewMode === 'client',
    remoteConnected: isRemoteMode && remoteConnected,
    selectedHostsCount,
    hasReadyProvider,
    otherHosts,
  });
  const [manualOpen, setManualOpen] = useState<boolean>();
  const open = manualOpen ?? !state.isComplete;

  const stepRow = (opts: {
    key: string;
    done: boolean;
    optional?: boolean;
    title: string;
    body: string;
    ctaLabel?: string;
    tag?: string;
    onPress?: () => void;
    isFirst?: boolean;
  }) => (
    <View key={opts.key} style={{
      flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: compact ? 12 : 14, paddingVertical: 10,
      borderTopWidth: opts.isFirst ? 0 : 1, borderColor: colors.border,
    }}>
      <View style={{ paddingTop: 2 }}>
        <Icon
          name={opts.done ? 'CheckCircle2' : opts.optional ? 'Sparkles' : 'Circle'}
          size={16}
          color={opts.done ? colors.statusSuccess : opts.optional ? colors.accent : colors.foregroundMuted}
        />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ ...font(-1), fontWeight: '600', color: colors.foreground }}>{opts.title}</Text>
        <Text style={{ ...font(-2), color: colors.foregroundMuted }}>{opts.body}</Text>
      </View>
      {opts.ctaLabel && opts.onPress && (
        <Pressable accessibilityRole="button" accessibilityLabel={opts.ctaLabel} onPress={opts.onPress}
          style={({ pressed }) => ({
            paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, borderWidth: 1,
            borderColor: opts.done ? colors.border : colors.accent,
            backgroundColor: opts.done ? colors.surface0 : colors.surface1,
            opacity: pressed ? 0.72 : 1, alignSelf: 'center',
          })}>
          <Text style={{ ...font(-2), fontWeight: '500', color: opts.done ? colors.foregroundMuted : colors.accent }}>{opts.ctaLabel}</Text>
        </Pressable>
      )}
      {opts.tag && (
        <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4, backgroundColor: colors.surface2, alignSelf: 'center' }}>
          <Text style={{ ...font(-3), color: colors.foregroundMuted }}>{opts.tag}</Text>
        </View>
      )}
    </View>
  );

  return <View style={{
    borderRadius: 10, borderWidth: 1, borderColor: state.showCompanionBanner ? colors.accent : colors.border,
    backgroundColor: colors.surface1, overflow: 'hidden',
  }}>
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={() => setManualOpen(!open)}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8,
        paddingHorizontal: compact ? 12 : 14, paddingVertical: 10,
        backgroundColor: colors.surface1, opacity: pressed ? 0.8 : 1,
      })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 1 }}>
        <Icon name="Compass" size={15} color={colors.accent} />
        <Text style={{ ...font(-1), fontWeight: '600', color: colors.foreground }}>{t('quickStartTitle')}</Text>
        <SettingsBadge
          dot
          tone={state.isComplete ? 'success' : 'accent'}
          label={state.isComplete ? t('setupReady') : t('setupProgress', { done: state.doneCount, total: state.totalCore })}
        />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Text style={{ ...font(-2), color: colors.foregroundMuted }}>{open ? t('hideGuide') : t('showGuide')}</Text>
        <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={14} color={colors.foregroundMuted} />
      </View>
    </Pressable>

    {open && <View style={{ borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
      {viewMode === 'client' ? <>
        {stepRow({
          key: 'client-pair',
          isFirst: true,
          done: isRemoteMode && remoteConnected,
          title: t('clientStep1Title'),
          body: isRemoteMode && remoteConnected
            ? t('clientStep1Done', { url: remoteUrl || 'primary center' })
            : t('clientStep1Body'),
        })}
        {stepRow({
          key: 'client-map',
          done: false,
          optional: true,
          title: t('clientStep2Title'),
          body: t('clientStep2Body'),
          tag: t('step3Tag'),
        })}
      </> : <>
        {state.showCompanionBanner && (
          <View style={{
            flexDirection: compact ? 'column' : 'row', alignItems: compact ? 'flex-start' : 'center', gap: 10,
            paddingHorizontal: compact ? 12 : 14, paddingVertical: 12,
            borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
          }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ ...font(-1), fontWeight: '600', color: colors.foreground }}>
                {t('companionBannerTitle', { host: otherHosts[0]!.label })}
              </Text>
              <Text style={{ ...font(-2), color: colors.foregroundMuted }}>{t('companionBannerBody')}</Text>
            </View>
            <Pressable accessibilityRole="button" onPress={onConnectCompanion}
              style={({ pressed }) => ({
                paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6,
                backgroundColor: colors.accent, opacity: pressed ? 0.78 : 1, flexShrink: 0,
              })}>
              <Text style={{ ...font(-2), fontWeight: '600', color: colors.accentForeground }}>{t('companionBannerCta')}</Text>
            </Pressable>
          </View>
        )}
        {stepRow({
          key: 'sources',
          isFirst: true,
          done: state.hostsDone,
          title: t('step1Title'),
          body: state.hostsDone ? t('step1Done', { count: selectedHostsCount ?? 0 }) : t('step1Body'),
          ctaLabel: t('step1Cta'),
          onPress: () => onSelectTab('Sources'),
        })}
        {stepRow({
          key: 'models',
          done: state.modelsDone,
          title: t('step2Title'),
          body: state.modelsDone ? t('step2Done') : t('step2Body'),
          ctaLabel: t('step2Cta'),
          onPress: () => onSelectTab('Models'),
        })}
        {stepRow({
          key: 'map',
          done: false,
          optional: true,
          title: t('step3Title'),
          body: t('step3Body'),
          tag: t('step3Tag'),
        })}
        {stepRow({
          key: 'multihost',
          done: false,
          optional: true,
          title: t('step4Title'),
          body: t('step4Body'),
          ctaLabel: t('step4Cta'),
          onPress: () => onSelectTab('System'),
        })}
      </>}
    </View>}
  </View>;
}

export function HomeOnboardingCard({
  colors,
  otherHosts,
  onOpenSettings,
}: {
  colors: Colors;
  otherHosts: ReadonlyArray<{ serverId: string; label: string }>;
  onOpenSettings(): void;
}): ReactElement {
  const t = useGuideT();
  return <View style={{
    marginBottom: 16, padding: 16, borderRadius: 10, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.surface1, gap: 10,
  }}>
    <View style={{ gap: 2 }}>
      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.foreground }}>{t('homeEmptyTitle')}</Text>
      <Text style={{ fontSize: 13, color: colors.foregroundMuted }}>{t('homeEmptySubtitle')}</Text>
    </View>
    <View style={{ gap: 5 }}>
      <Text style={{ fontSize: 13, color: colors.foreground }}>{t('homeEmptyStep1')}</Text>
      <Text style={{ fontSize: 13, color: colors.foreground }}>{t('homeEmptyStep2')}</Text>
      <Text style={{ fontSize: 13, color: colors.foreground }}>{t('homeEmptyStep3')}</Text>
    </View>
    {otherHosts.length > 0 && (
      <View style={{ padding: 10, borderRadius: 8, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>
          {t('homeEmptyCompanion', { host: otherHosts[0]!.label })}
        </Text>
      </View>
    )}
    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
      <Pressable accessibilityRole="button" onPress={onOpenSettings}
        style={({ pressed }) => ({
          paddingHorizontal: 12, paddingVertical: 7, borderRadius: 6,
          backgroundColor: colors.accent, opacity: pressed ? 0.78 : 1,
        })}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.accentForeground }}>{t('homeEmptyCta')}</Text>
      </Pressable>
    </View>
  </View>;
}

export function HomeQuickGuide({
  colors,
  narrow,
  onClose,
  onOpenSettings,
}: {
  colors: Colors;
  narrow: boolean;
  onClose(): void;
  onOpenSettings(): void;
}): ReactElement {
  const t = useGuideT();
  const cards = [
    { icon: 'Map', title: t('cardMapTitle'), where: t('cardMapWhere'), body: t('cardMapBody') },
    { icon: 'FolderKanban', title: t('cardBriefTitle'), where: t('cardBriefWhere'), body: t('cardBriefBody') },
    { icon: 'CheckCircle2', title: t('cardReviewTitle'), where: t('cardReviewWhere'), body: t('cardReviewBody') },
    { icon: 'MessageCircle', title: t('cardStewardTitle'), where: t('cardStewardWhere'), body: t('cardStewardBody') },
  ] as const;
  return <View style={{
    marginBottom: 16, padding: 14, borderRadius: 10, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.surface1, gap: 10,
  }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="BookOpen" size={14} color={colors.accent} />
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{t('guideHeading')}</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Pressable accessibilityRole="button" onPress={onOpenSettings} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
          <Text style={{ fontSize: 12, fontWeight: '500', color: colors.accent }}>{t('openSettingsLink')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onClose} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
          <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{t('guideClose')}</Text>
        </Pressable>
      </View>
    </View>
    <View style={{ flexDirection: narrow ? 'column' : 'row', flexWrap: 'wrap', gap: 10 }}>
      {cards.map(card => (
        <View key={card.title} style={{
          flexGrow: 1, flexBasis: narrow ? undefined : 240, minWidth: 0,
          padding: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, gap: 4,
        }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name={card.icon} size={13} color={colors.accent} />
              <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{card.title}</Text>
            </View>
            <Text style={{ fontSize: 11, color: colors.foregroundMuted }}>{card.where}</Text>
          </View>
          <Text style={{ fontSize: 12, color: colors.foregroundMuted, lineHeight: 17 }}>{card.body}</Text>
        </View>
      ))}
    </View>
  </View>;
}
