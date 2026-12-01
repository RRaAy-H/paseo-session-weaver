import type { ItemState, ModuleId } from '../../src/domain/modules/definition.ts';
import type { TemplateId } from '../../src/domain/modules/templates.ts';
import type { Priority, Stage } from '../../src/shared/vocab.ts';

// The preview's world: invented projects, sessions and model changes. Every name here is made up. Times are given as
// distances from "now", so the pages look the same whenever the preview is opened.

export type Bucket = 'needs_input' | 'failed' | 'review' | 'running' | 'done';
export type SessionSeed = { title: string; bucket: Bucket; reason: string | null; minutesAgo: number };
export type ItemSeed = {
  module: ModuleId; slot: string; content: Record<string, unknown>;
  /** Anything but `active` is history, ended `endedDaysAgo` days ago; `deleted` is what the user removed. */
  state?: ItemState | 'deleted'; endedDaysAgo?: number;
  /** The user edited it: its headline field is locked. */
  isLocked?: boolean;
  /** Indexes, among the project's outcomes, of the outcomes this one requires. */
  requires?: number[];
};
export type ChangeSeed = { op: 'add_module_item' | 'edit_module_item' | 'rank_module_items' | 'complete_module_item' | 'supersede_module_item'; module: ModuleId; list: string; text: string };
export type ProjectSeed = {
  title: string; area: string | null; priority: Priority | null; template: TemplateId; stage?: Stage;
  items: ItemSeed[]; sessions: SessionSeed[];
  /** Days since anything was said in its sessions, for a project none of whose sessions is listed. */
  idleDays: number; updatedMinutesAgo: number;
  remark?: { template: TemplateId; reason: string };
  changes?: ChangeSeed[];
};

export const AREAS = ['Company', 'Personal', 'Side business'];
/** The collection sources, as the home page's header line reports them. */
export const SOURCES = { total: 3, not_ok: 0, worst: 'ok' } as const;

export type ClosedSeed = { title: string; area: string; template: TemplateId; stage: 'done' | 'abandoned' | 'merged'; endedDaysAgo: number };
/** Projects that ended, 8, 4 and 2 by area: the home page folds them under Closed. */
export const CLOSED_PROJECTS: ClosedSeed[] = [
  { title: 'Heron billing export', area: 'Company', template: 'build', stage: 'done', endedDaysAgo: 3 },
  { title: '旧版搜索下线', area: 'Company', template: 'operations', stage: 'done', endedDaysAgo: 9 },
  { title: 'Wren onboarding survey', area: 'Company', template: 'research', stage: 'abandoned', endedDaysAgo: 12 },
  { title: '日志采样率评估', area: 'Company', template: 'research', stage: 'done', endedDaysAgo: 20 },
  { title: 'Pike staging cleanup', area: 'Company', template: 'operations', stage: 'merged', endedDaysAgo: 26 },
  { title: '客服工单标签整理', area: 'Company', template: 'pipeline', stage: 'done', endedDaysAgo: 33 },
  { title: 'Larch vendor choice', area: 'Company', template: 'decision', stage: 'done', endedDaysAgo: 41 },
  { title: 'Quarterly roadmap deck', area: 'Company', template: 'recurring', stage: 'abandoned', endedDaysAgo: 58 },
  { title: '换一台新笔记本', area: 'Personal', template: 'decision', stage: 'done', endedDaysAgo: 6 },
  { title: 'Garden watering timer', area: 'Personal', template: 'build', stage: 'done', endedDaysAgo: 17 },
  { title: '旧照片扫描', area: 'Personal', template: 'operations', stage: 'abandoned', endedDaysAgo: 40 },
  { title: 'Half-marathon training', area: 'Personal', template: 'recurring', stage: 'done', endedDaysAgo: 70 },
  { title: '春季礼盒预售', area: 'Side business', template: 'pipeline', stage: 'done', endedDaysAgo: 24 },
  { title: 'Etching studio price list', area: 'Side business', template: 'build', stage: 'merged', endedDaysAgo: 49 },
];

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const HOUR = 60;
const DAY = 24 * HOUR;

const text = (module: ModuleId, slot: string) => (line: string, extra: Partial<ItemSeed> = {}): ItemSeed => ({ module, slot, content: { text: line }, ...extra });
const sentence = text('status', 'sentence');
const now = text('now_next', 'now');
const next = text('now_next', 'next');
const objective = text('goal', 'objective');
const doneWhen = text('goal', 'done_criteria');
const why = text('goal', 'why');
const notDoing = text('goal', 'non_goals');
const criterion = text('options', 'criteria');
const todo = text('cadence', 'checklist');

type OutcomeStatus = 'planned' | 'doing' | 'done' | 'dropped';
const outcome = (status: OutcomeStatus, title: string, done_when: string, requires: number[] = []): ItemSeed =>
  ({ module: 'path', slot: 'outcomes', content: { title, done_when, status, depends_on: [] }, requires });
const hypothesis = (status: 'open' | 'supported' | 'refuted' | 'dropped', statement: string, metric: string, strongest_evidence: string | null = null): ItemSeed =>
  ({ module: 'hypotheses', slot: 'hypotheses', content: { statement, metric, status, strongest_evidence } });
const experiment = (slot: 'baseline' | 'best' | 'recent', change: string, metric: string, value: number, unit: string | null, conclusion: string): ItemSeed =>
  ({ module: 'experiments', slot, content: { change, metric, value, unit, conclusion } });
const option = (title: string, pros: string[], cons: string[]): ItemSeed => ({ module: 'options', slot: 'options', content: { title, pros, cons } });
const stage = (name: string, count: number, terminal = false): ItemSeed => ({ module: 'pipeline', slot: 'stages', content: { name, count, terminal } });

/** The invented projects as of `clock`: 28 open ones over the six templates and three areas, half of them in Chinese. */
export function projectSeeds(clock: Date): ProjectSeed[] {
  const day = (daysFromNow: number): string => new Date(clock.getTime() + daysFromNow * DAY_MS).toISOString().slice(0, 10);
  const hoursAgo = (hours: number): string => new Date(clock.getTime() - hours * HOUR * MINUTE_MS).toISOString();
  const decision = (statement: string, reason: string, daysAgo: number, extra: Partial<ItemSeed> = {}): ItemSeed =>
    ({ module: 'decisions', slot: 'decisions', content: { decision: statement, reason, decided_on: day(-daysAgo) }, ...extra });
  const deadline = (daysAhead: number): ItemSeed => ({ module: 'options', slot: 'deadline', content: { due: day(daysAhead) } });
  const stuck = (item: string, at: string, daysAgo: number): ItemSeed => ({ module: 'pipeline', slot: 'stuck', content: { item, stage: at, since: day(-daysAgo) } });
  const check = (name: string, passing: boolean, verifiedHoursAgo: number): ItemSeed =>
    ({ module: 'readiness', slot: 'checks', content: { name, passing, verified_at: hoursAgo(verifiedHoursAgo) } });
  const incident = (summary: string, daysAgo: number): ItemSeed => ({ module: 'readiness', slot: 'incidents', content: { summary, on: day(-daysAgo) } });
  const schedule = (period: string, dueInDays: number): ItemSeed => ({ module: 'cadence', slot: 'schedule', content: { period, next_due: day(dueInDays) } });
  const delivery = (daysAgo: number, on_time: boolean, note: string | null = null): ItemSeed =>
    ({ module: 'cadence', slot: 'last_delivery', content: { delivered_on: day(-daysAgo), on_time, note } });

  return [
    {
      title: 'Tidewater offline sync', area: 'Company', priority: 'P0', template: 'build', idleDays: 0, updatedMinutesAgo: 12,
      sessions: [
        { title: 'Catch-up spike', bucket: 'needs_input', reason: 'permission', minutesAgo: 38 },
        { title: 'Queue storage spike', bucket: 'review', reason: 'finished', minutesAgo: 3 * HOUR },
        { title: 'Relay replay ordering', bucket: 'running', reason: null, minutesAgo: 14 },
        { title: 'Fuzz at 2,000 runs', bucket: 'running', reason: null, minutesAgo: HOUR },
        { title: 'Conflict catalogue', bucket: 'done', reason: 'finished', minutesAgo: 6 * DAY },
      ],
      items: [
        sentence('Replay order and memory use are fixed; catching up a device that fell far behind is the open work.'),
        now('Catch-up for a device 10k edits behind passes 3 of 5 cases; the reconnect burst still fails.'),
        now('The client queue is moving to on-device storage so it survives a forced quit.'),
        now('The ordering fuzz test runs 2,000 interleavings in CI, split four ways.', { isLocked: true }),
        now('Sync status icons are being renamed.'),
        now('CI on the mobile runner fails about one run in six.'),
        next('Fix the reconnect-burst case in catch-up.'),
        next('Migrate existing installs to the new queue store.'),
        next('Run two devices offline for a day and compare.'),
        next('Recruit ten field users for the week-long trial.', { isLocked: true }),
        next('Write the rollback note for the relay change.'),
        next('Trim the relay’s debug logging.'),
        next('Raise ordering fuzz to 2,000 runs.', { state: 'done', endedDaysAgo: 4 }),
        next('Add an ordering fuzz test.', { state: 'done', endedDaysAgo: 7 }),
        next('Prototype a peer-to-peer fallback.', { state: 'archived', endedDaysAgo: 20 }),
        next('Evaluate a hosted sync vendor.', { state: 'deleted', endedDaysAgo: 2 }),
        outcome('done', 'Conflict cases catalogued', 'Every conflict seen in support tickets has a test case.'),
        outcome('done', 'Merge passes the conflict suite', 'All 14 catalogued cases converge to the same text.', [0]),
        outcome('dropped', 'Last-write-wins plus audit log', 'An audit log lets support restore an overwritten edit.', [0]),
        outcome('doing', 'Relay stores and replays edits', 'A device offline for 24 h receives every missed edit, in order.', [1]),
        outcome('doing', 'Client queue survives app restart', 'A forced quit loses no queued edit.', [1]),
        outcome('planned', 'Two devices converge after offline day', 'Both devices show the same text after a day apart.', [3, 4]),
        outcome('planned', 'Ten field users sync for a week', 'Zero lost edits reported in the trial week.', [5]),
        decision('Store edits per document, not per device.', 'Per-device storage replays a device’s own edits before earlier ones from other devices.', 9),
        decision('Keep relay edits for 30 days.', 'Field crews are sometimes offline for three weeks.', 3, { isLocked: true }),
        decision('Replay in pages of 500 edits, not one batch.', 'A 50k-edit backlog exhausted relay memory in one batch.', 3),
        decision('Signal backpressure per document.', 'One busy note should not slow the rest of a device’s sync.', 1),
        decision('Merge with a CRDT, not last-write-wins.', 'Last-write-wins lost edits in 3 of 14 conflict cases.', 25),
        decision('Compress edit payloads above 4 kB.', 'Large pastes dominated relay storage.', 30),
        decision('Keep relay edits for 7 days.', 'A week covers a normal holiday.', 21, { state: 'superseded', endedDaysAgo: 3 }),
        objective('Two devices that edited the same note offline end with the same text, and nothing is lost.', { isLocked: true }),
        doneWhen('Ten field users sync for a week with zero lost edits.', { isLocked: true }),
        doneWhen('A device offline for 24 h catches up in order.'),
        doneWhen('A forced quit loses no queued edit.'),
        doneWhen('Sync finishes within five seconds on a slow link.'),
        why('Overwritten notes are the top support complaint: 31 reports last quarter.'),
        notDoing('A web client.'),
        notDoing('Live cursors or presence.'),
        notDoing('Merging attachments; they stay last-write-wins.'),
      ],
      changes: [
        { op: 'add_module_item', module: 'now_next', list: 'Now / Next · Now', text: 'Catch-up for a device 10k edits behind passes 3 of 5 cases; the reconnect burst still fails.' },
        { op: 'supersede_module_item', module: 'decisions', list: 'Decisions', text: 'Keep relay edits for 30 days (was 7 days until three days ago).' },
        { op: 'complete_module_item', module: 'now_next', list: 'Now / Next · Next', text: 'Raise ordering fuzz to 2,000 runs.' },
        { op: 'rank_module_items', module: 'now_next', list: 'Now / Next · Next', text: '“Fix the reconnect-burst case in catch-up” moved to the top.' },
      ],
    },
    {
      title: '长文档问答掉点排查', area: 'Company', priority: 'P0', template: 'research', idleDays: 0, updatedMinutesAgo: 40,
      sessions: [
        { title: '头消融 200 条试跑', bucket: 'review', reason: 'finished', minutesAgo: 40 },
        { title: '寄存器 token 微调', bucket: 'running', reason: null, minutesAgo: 25 },
      ],
      items: [
        sentence('掉点的主因是注意力塌缩到少数几个头上，已经确认；两种修复方案还没有分出高下。'),
        now('在 2000 条样本上对比头消融与寄存器 token 两种方案。'),
        now('统一长文档评测集的标注口径。'),
        next('在 2000 条样本上跑完两种方案的对比。'),
        next('把更好的方案合进训练配置。'),
        next('写一页结论给评测组。'),
        hypothesis('supported', '掉点随文档长度单调加重。', '分桶准确率', '8k 以上的桶比 2k 的桶低 14 分。'),
        hypothesis('refuted', '掉点来自位置编码外推。', '换位置编码后的准确率', '换成相对位置编码后只回升 0.6 分。'),
        hypothesis('supported', '少数注意力头在长输入上塌缩到分隔符。', '头的注意力熵', '9 到 11 层有 6 个头的熵降到 0.3 以下。'),
        hypothesis('open', '消融这些头能恢复大部分精度。', '长文档准确率', '200 条样本试跑：72.5，比基线高 11.2。'),
        hypothesis('open', '加入寄存器 token 的效果不低于消融。', '长文档准确率'),
        hypothesis('open', '上下文窗口越长，掉点越重。', '按窗口长度分桶的准确率'),
        hypothesis('open', '检索片段的顺序影响掉点幅度。', '打乱顺序后的准确率'),
        hypothesis('open', '短文档精度不受消融影响。', '短文档准确率'),
        hypothesis('open', '分隔符换成换行可以缓解塌缩。', '头的注意力熵'),
        experiment('baseline', '原始模型，不做任何修改。', '长文档准确率', 61.3, '%', '作为之后所有对比的基准。'),
        experiment('best', '消融 9 到 11 层的 6 个头。', '长文档准确率', 72.5, '%', '200 条样本上最好，等大样本确认。'),
        experiment('recent', '加入 4 个寄存器 token 后微调 1 轮。', '长文档准确率', 70.1, '%', '接近消融，训练成本更高。'),
        experiment('recent', '只消融第 11 层的 2 个头。', '长文档准确率', 66.8, '%', '有效但不够。'),
        experiment('recent', '换成相对位置编码。', '长文档准确率', 61.9, '%', '基本无效。'),
        experiment('recent', '把分隔符换成换行。', '长文档准确率', 62.4, '%', '略有回升，不是主因。'),
        experiment('recent', '温度降到 0.2。', '长文档准确率', 61.5, '%', '无效。'),
        experiment('recent', '截断到 4k 再回答。', '长文档准确率', 64, '%', '治标不治本。'),
        objective('找到长文档问答掉点的原因，并给出可以上线的修复。'),
        doneWhen('长文档准确率回到 72 以上。'),
        doneWhen('修复后短文档准确率下降不超过 0.5。'),
        why('合同审阅场景平均输入 9k token，现在的精度无法交付。'),
        notDoing('不重新训练基座模型。'),
      ],
      changes: [
        { op: 'add_module_item', module: 'experiments', list: 'Experiments · Recent', text: '消融 9 到 11 层的 6 个头：72.5（+11.2）。' },
        { op: 'edit_module_item', module: 'hypotheses', list: 'Hypotheses', text: 'H4 的最强证据改为 200 条样本试跑的结果。' },
        { op: 'add_module_item', module: 'hypotheses', list: 'Hypotheses', text: 'H7 检索片段的顺序影响掉点幅度。' },
      ],
    },
    {
      title: 'Marlow invoice migration', area: 'Company', priority: 'P0', template: 'build', idleDays: 4, updatedMinutesAgo: 4 * DAY, sessions: [],
      items: [
        sentence('Ledger export matches the processor’s totals; sandbox reconciliation is half done.'),
        now('Sandbox charges are being reconciled against last month’s ledger.'),
        next('Reconcile refunds in the sandbox.'), next('Port the late-fee rule.'), next('Dry-run last quarter’s invoices.'), next('Book the cutover weekend with finance.'),
        next('Draft the customer notice.'), next('Archive the old exporter.'), next('Check the tax rounding for two regions.'), next('Ask support which reports they still open.'),
        outcome('done', 'Ledger export matches processor totals', 'Totals agree to the cent for three months.'),
        outcome('done', 'Customer records mapped', 'Every active customer has one record in the new system.'),
        outcome('done', 'Tax rules ported', 'The six regional rules produce the old amounts.', [1]),
        outcome('doing', 'Sandbox charges reconcile', 'A month of sandbox charges matches the ledger.', [0, 2]),
        outcome('planned', 'Refunds reconcile', 'Refunds and partial refunds match the ledger.', [3]),
        outcome('planned', 'Dry run on last quarter passes', 'Last quarter re-billed with no difference.', [4]),
        outcome('planned', 'Cutover weekend rehearsed', 'The runbook was followed once end to end.', [5]),
        decision('Migrate customers in one weekend, not in waves.', 'Two billing systems at once would double the support load.', 12),
        decision('Keep invoice numbers unchanged.', 'Accounting exports key on them.', 16),
        objective('Move invoicing to the new processor without a customer noticing.'),
        doneWhen('A full month is billed from the new system with no manual correction.'),
        why('The old processor ends support in the spring.'),
      ],
      changes: [
        { op: 'complete_module_item', module: 'path', list: 'Path', text: 'Ledger export matches processor totals.' },
        { op: 'edit_module_item', module: 'status', list: 'Status', text: 'The one sentence was rewritten after the refund tests.' },
      ],
    },
    {
      title: 'Juniper help-center search', area: 'Company', priority: 'P0', template: 'build', idleDays: 0, updatedMinutesAgo: HOUR,
      remark: { template: 'research', reason: 'this week’s sessions tested three reranker ideas and no outcome moved.' },
      sessions: [
        { title: 'Reranker on missed queries', bucket: 'review', reason: 'finished', minutesAgo: 90 },
        { title: 'Synonym list cleanup', bucket: 'review', reason: 'finished', minutesAgo: 5 * HOUR },
        { title: 'Hit-rate evaluation', bucket: 'running', reason: null, minutesAgo: 20 },
      ],
      items: [
        sentence('The index rebuilds in under five minutes; hit rate sits at 81% on the query set.'),
        now('The reranker is being tuned on the 40 missed queries.'),
        next('Tune the reranker on the 40 missed queries.'), next('Try a cross-encoder on the top 20.'), next('Re-measure after the synonym cleanup.'),
        next('Ship the zero-result page copy.'), next('Log queries with no click.'), next('Compare against last month’s query set.'), next('Ask support for ten hard queries.'),
        next('Remove the old keyword boosts.'), next('Document the rebuild command.'),
        outcome('done', 'Index rebuilds under five minutes', 'A full rebuild finishes in five minutes on the build box.'),
        outcome('done', 'Synonyms cover product names', 'Every product name and its old name find the same articles.', [0]),
        outcome('done', 'Typos tolerate two edits', 'A query two edits away still finds the article.', [0]),
        outcome('done', 'Zero-result page suggests articles', 'No query ends on an empty page.', [1]),
        outcome('doing', 'Top-5 hit rate reaches 85%', 'The 400-query set scores 85% or more.', [1, 2]),
        decision('Measure on a fixed 400-query set.', 'Live click data shifts with every release.', 18),
        objective('People find the right help article in their first search.'),
        doneWhen('Top-5 hit rate is 85% on the query set.'), doneWhen('Search-related tickets drop by a third.'),
        why('A fifth of support tickets ask something an article already answers.'),
      ],
      changes: [
        { op: 'add_module_item', module: 'now_next', list: 'Now / Next · Now', text: 'The reranker is being tuned on the 40 missed queries.' },
        { op: 'edit_module_item', module: 'now_next', list: 'Now / Next · Next', text: '“Raise the hit rate” was split into three reranker experiments.' },
        { op: 'rank_module_items', module: 'now_next', list: 'Now / Next · Next', text: '“Ship the zero-result page copy” moved down.' },
      ],
    },
    {
      title: 'Choose a family health plan', area: 'Personal', priority: 'P1', template: 'decision', idleDays: 0, updatedMinutesAgo: 3 * HOUR,
      sessions: [{ title: 'Compare plan costs', bucket: 'running', reason: null, minutesAgo: 35 }],
      items: [
        sentence('Down to the employer plan and the high-deductible one; next year’s planned surgery decides it.'),
        now('Totalling both plans for a year with one surgery.'),
        next('Get the surgeon’s cost estimate.'), next('Check that the pediatrician is in both networks.'),
        option('Stay on the employer plan', ['No change of doctors.', 'Low deductible in a surgery year.'], ['Highest monthly premium.']),
        option('Switch to the high-deductible plan', ['Lowest premium.', 'Comes with a savings account.'], ['The deductible is hit in full next year.']),
        option('Join the spouse’s plan', ['One plan for the whole family.'], ['The pediatrician is out of network.', 'Enrolment closes a week earlier.']),
        option('Add supplemental dental', ['Covers the orthodontist.'], ['Two insurers to deal with.']),
        option('Private plan through a broker', ['Widest network.'], ['Costs about a third more.']),
        criterion('Total yearly cost in a year with one surgery.'), criterion('Whether the pediatrician stays in network.'), criterion('How much paperwork a claim takes.'),
        criterion('How easy it is to switch back next year.'),
        deadline(4),
        objective('Pick next year’s health plan before enrolment closes.'),
        doneWhen('The enrolment form is submitted.'),
        why('Enrolment closes once a year and the surgery is already scheduled.'),
      ],
      changes: [
        { op: 'add_module_item', module: 'options', list: 'Options', text: 'Private plan through a broker.' },
        { op: 'edit_module_item', module: 'options', list: 'Options', text: 'Join the spouse’s plan: added “Enrolment closes a week earlier.”' },
      ],
    },
    {
      title: '手工皂批发渠道', area: 'Side business', priority: 'P1', template: 'pipeline', idleDays: 0, updatedMinutesAgo: DAY,
      sessions: [{ title: '生成批发报价单', bucket: 'failed', reason: 'usage limit reached', minutesAgo: 20 * HOUR }],
      items: [
        sentence('本周新增 3 家民宿线索；两家寄样后一周没有回音。'),
        now('给新线索准备样品盒。'),
        next('给寄样超过一周的两家打电话。'), next('重新生成批发报价单。'),
        stage('线索', 5), stage('已联系', 4), stage('已寄样', 2), stage('报价中', 1), stage('成交', 3, true), stage('流失', 2, true),
        stuck('青苔民宿寄样后没有回音。', '已寄样', 9), stuck('山间茶舍还在等报价。', '报价中', 6), stuck('拾光书店要求改包装尺寸。', '已联系', 5),
        stuck('南巷花店没有回复第二封邮件。', '已联系', 4), stuck('云栖客栈换了采购负责人。', '线索', 3),
        objective('年底前谈下 10 家长期批发客户。'),
        doneWhen('10 家客户完成第二次下单。'),
        why('零售订单波动太大，批发能稳住月销量。'),
      ],
      changes: [
        { op: 'add_module_item', module: 'pipeline', list: 'Pipeline · Stages', text: '3 条新线索进入“线索”阶段。' },
        { op: 'complete_module_item', module: 'pipeline', list: 'Pipeline · Stuck', text: '溪畔咖啡成交，首单 60 块。' },
        { op: 'add_module_item', module: 'pipeline', list: 'Pipeline · Stuck', text: '青苔民宿在“已寄样”停了 9 天。' },
      ],
    },
    {
      title: '家用服务器与照片备份', area: 'Personal', priority: 'P1', template: 'operations', idleDays: 0, updatedMinutesAgo: 2 * HOUR,
      sessions: [{ title: '更换 3 号盘', bucket: 'needs_input', reason: 'question', minutesAgo: 2 * HOUR }],
      items: [
        sentence('异地备份昨晚失败一次，其余检查全部通过。'),
        now('等待确认 3 号盘的更换型号。'),
        next('更换报 SMART 警告的 3 号盘。'), next('重跑昨晚失败的异地备份。'),
        check('每晚本地快照成功', true, 7), check('异地备份在 24 小时内成功', false, 9), check('随机抽 20 张照片可以恢复', true, 26), check('阵列没有降级', true, 2),
        check('剩余空间高于 20%', true, 2), check('四块盘 SMART 无新增坏道', true, 2), check('手机相册自动上传正常', true, 5), check('断电后自动恢复服务', true, 20),
        check('证书在 30 天内不过期', true, 12), check('管理页只在内网可访问', true, 12),
        incident('异地备份失败：对象存储的访问密钥过期。', 1), incident('断电后阵列重建花了 11 个小时。', 19), incident('相册上传卡住两天没有告警。', 40),
        incident('路由器升级后端口转发失效。', 55),
        objective('全家的照片在任何一块盘坏掉时都不丢。'),
        doneWhen('每晚本地快照和异地备份都成功。'), doneWhen('每月一次恢复演练通过。'),
        why('去年一块盘坏掉时丢过三个月的照片。'),
      ],
      changes: [
        { op: 'edit_module_item', module: 'readiness', list: 'Readiness · Checks', text: '“异地备份在 24 小时内成功”改为未通过。' },
        { op: 'add_module_item', module: 'readiness', list: 'Readiness · Recent incidents', text: '异地备份失败：对象存储的访问密钥过期。' },
        { op: 'add_module_item', module: 'now_next', list: 'Now / Next · Next', text: '更换报 SMART 警告的 3 号盘。' },
      ],
    },
    {
      title: 'Friday revenue digest', area: 'Company', priority: 'P1', template: 'recurring', idleDays: 0, updatedMinutesAgo: 5 * HOUR,
      sessions: [{ title: 'Pull this week’s numbers', bucket: 'running', reason: null, minutesAgo: 50 }],
      items: [
        sentence('This week’s numbers are pulled; the churn section still lacks the cohort chart.'),
        now('Rebuilding the retention cohort chart.'),
        next('Draft the churn section.'), next('Send the digest to the leads for a read-through.'),
        schedule('Weekly, on Friday', 3), delivery(4, true),
        todo('Pull revenue by plan.'), todo('Rebuild the retention cohort chart.'), todo('Write the churn section.'), todo('List the three largest new accounts.'),
        todo('Note anything finance flagged.'), todo('Link last week’s open questions.'),
        objective('Every Friday the leads read one page on revenue and why it moved.'),
        doneWhen('The digest goes out before noon on Friday.'),
        why('Revenue questions used to take a day of ad-hoc queries each week.'),
      ],
      changes: [
        { op: 'complete_module_item', module: 'cadence', list: 'Cadence · This period', text: 'Last week’s digest sent, on time.' },
        { op: 'add_module_item', module: 'cadence', list: 'Cadence · This period', text: 'Rebuild the retention cohort chart.' },
      ],
    },
    {
      title: '季度个税与票据', area: 'Personal', priority: 'P1', template: 'recurring', idleDays: 0, updatedMinutesAgo: 2 * DAY,
      sessions: [{ title: '整理房租发票', bucket: 'review', reason: 'finished', minutesAgo: 2 * DAY }],
      items: [
        sentence('工资和利息凭证已齐，房租发票还缺两个月。'),
        next('向房东要 9 月和 10 月的发票。'),
        schedule('每季度', 14), delivery(80, false, '上季度晚交了四天。'),
        todo('向房东要 9 月和 10 月的发票。'), todo('导出三张卡的利息凭证。'), todo('核对专项附加扣除。'),
        objective('每个季度按时把个税资料交齐。'),
        doneWhen('资料在截止日前三天交给会计。'),
        why('上季度因为缺发票晚交，被要求补说明。'),
      ],
      changes: [
        { op: 'add_module_item', module: 'cadence', list: 'Cadence · This period', text: '向房东要 9 月和 10 月的发票。' },
        { op: 'edit_module_item', module: 'status', list: 'Status', text: '一句话改为“工资和利息凭证已齐，房租发票还缺两个月”。' },
      ],
    },
    {
      title: '预约小程序', area: 'Side business', priority: 'P1', template: 'build', idleDays: 9, updatedMinutesAgo: 9 * DAY, sessions: [],
      items: [
        sentence('时段页可以浏览，下单接口还没有接支付。'),
        next('接入支付沙箱。'), next('给店主做一个改时段的页面。'),
        outcome('done', '时段页可以浏览', '顾客能看到未来七天的空闲时段。'),
        outcome('doing', '顾客可以下单预约', '选时段并支付定金后收到确认。', [0]),
        outcome('planned', '店主可以改时段', '店主在手机上关闭或新增时段。', [0]),
        outcome('planned', '到店前一天自动提醒', '顾客在前一天收到提醒。', [1]),
        now('重新排版时段页。'), now('整理店主的反馈。'), now('补预约确认的文案。'), now('清理测试数据。'), now('换一个更清楚的图标。'),
        objective('顾客不用打电话就能约到时段。'),
        doneWhen('一周内有 20 单通过小程序预约。'),
      ],
    },
    {
      title: 'Osier thumbnail pipeline', area: 'Company', priority: 'P2', template: 'pipeline', idleDays: 0, updatedMinutesAgo: 6 * HOUR,
      sessions: [{ title: 'Re-encode stuck batch', bucket: 'running', reason: null, minutesAgo: 6 * HOUR }],
      items: [
        sentence('The backlog is draining; one batch of very large images keeps timing out.'), next('Raise the timeout for images above 40 MB.'),
        stage('Queued', 18), stage('Resizing', 9), stage('Uploading', 4), stage('Published', 240, true), stage('Rejected', 6, true),
        stuck('A batch of 12 panoramas times out in resizing.', 'Resizing', 4),
      ],
    },
    {
      title: '播客选题整理', area: 'Personal', priority: 'P2', template: 'recurring', idleDays: 3, updatedMinutesAgo: 3 * DAY, sessions: [],
      items: [sentence('下一期的三个选题已经列好，还没有定嘉宾。'), next('给两位候选嘉宾发邀请。'), schedule('每两周', 5), delivery(9, true), todo('定下一期的嘉宾。'), todo('写提纲。')],
    },
    {
      title: 'Corbel CLI rewrite', area: 'Company', priority: 'P2', template: 'build', idleDays: 0, updatedMinutesAgo: DAY,
      sessions: [{ title: 'Config loader', bucket: 'review', reason: 'finished', minutesAgo: DAY }],
      items: [
        sentence('Flags parse the new way; the config file still loads from three places.'), next('Load config from one file.'),
        outcome('done', 'Flags parse with one grammar', 'Every command accepts the same flag syntax.'),
        outcome('done', 'Help text is generated', 'Help is built from the command table.', [0]),
        outcome('doing', 'Config loads from one file', 'One file, one search path, documented.', [0]),
        outcome('planned', 'Old commands print a migration hint', 'Each removed command names its replacement.', [2]),
        outcome('planned', 'Shell completion ships', 'Completion works in the two supported shells.', [1]),
        outcome('planned', 'Release notes list every change', 'Nothing breaks without a line in the notes.', [3]),
      ],
    },
    {
      title: '网店月度对账', area: 'Side business', priority: 'P2', template: 'recurring', idleDays: 6, updatedMinutesAgo: 6 * DAY, sessions: [],
      items: [sentence('上月流水已导出，平台手续费还没有核对。'), next('核对平台手续费。'), schedule('每月', 4), delivery(27, true), todo('导出订单流水。'), todo('核对退款。')],
    },
    {
      title: 'Scholarship essay choice', area: 'Personal', priority: 'P2', template: 'decision', idleDays: 5, updatedMinutesAgo: 5 * DAY, sessions: [],
      items: [
        sentence('Two essay topics remain; the mentor has not answered yet.'), next('Ask the mentor which topic reads stronger.'),
        option('The repair-café year', ['Concrete and unusual.'], ['Little to say about academics.']),
        option('The failed robotics season', ['Shows persistence.'], ['A common topic.']),
        criterion('Which one only this applicant could write.'), deadline(19),
      ],
    },
    {
      title: 'Sedge log compaction', area: 'Company', priority: 'P2', template: 'research', idleDays: 0, updatedMinutesAgo: 2 * DAY,
      sessions: [{ title: 'Dictionary size sweep', bucket: 'failed', reason: 'out of disk space', minutesAgo: 2 * DAY }],
      items: [
        sentence('Shared dictionaries shrink the logs, but the sweep died on a full disk.'), next('Re-run the sweep on the larger volume.'),
        hypothesis('supported', 'Most log bytes repeat across services.', 'Share of bytes in repeated lines', '71% of bytes are in lines seen in another service.'),
        hypothesis('open', 'A shared dictionary beats per-file compression.', 'Disk used after a week'),
        experiment('baseline', 'Per-file compression at the default level.', 'Disk used after a week', 412, 'GB', 'The reference point.'),
        experiment('best', 'One 16 MB dictionary shared by all services.', 'Disk used after a week', 338, 'GB', 'Best so far; read latency unchanged.'),
        experiment('recent', 'Per-service dictionaries.', 'Disk used after a week', 351, 'GB', 'Close, with more to maintain.'),
      ],
    },
    {
      title: '售后常见问题库', area: 'Side business', priority: 'P2', template: 'operations', idleDays: 1, updatedMinutesAgo: DAY, sessions: [],
      items: [
        sentence('退换货的两条答案已经过期，其余都核对过。'), next('重写退换货的两条答案。'),
        check('每条答案在 90 天内核对过', false, 30), check('搜索前五条能命中常见问法', true, 30), check('答案里的链接都能打开', true, 26), check('新品有对应的条目', true, 50),
        check('客服回复引用了问题库', true, 26), check('退换货政策与店铺公告一致', false, 26), check('图片都能正常显示', true, 26), check('英文版与中文版同步', true, 70),
      ],
    },
    {
      title: 'Alder design tokens', area: 'Company', priority: 'P1', stage: 'parked', template: 'build', idleDays: 5, updatedMinutesAgo: 5 * DAY, sessions: [],
      items: [
        sentence('Parked until the brand refresh lands; colour and spacing tokens are done.'), next('Pick up the dark theme contrast pass.'),
        outcome('done', 'Colour tokens replace hex values', 'No component styles a colour directly.'),
        outcome('done', 'Spacing follows a four-point scale', 'Every margin is a token.', [0]),
        outcome('done', 'Type scale is tokenised', 'Six sizes cover every screen.', [0]),
        outcome('doing', 'Dark theme passes contrast', 'Every text pair meets the contrast target.', [0]),
      ],
    },
    {
      title: '搬家选小区', area: 'Personal', priority: 'P3', template: 'decision', idleDays: 11, updatedMinutesAgo: 11 * DAY, sessions: [],
      items: [
        sentence('看了三个小区，通勤时间差别最大。'), next('周末再去看一次河东的那个小区。'),
        option('河东花园', ['离地铁近。'], ['房龄二十年。']), option('枫林里', ['有学校。'], ['通勤要一个小时。']), option('青石巷', ['安静。'], ['没有电梯。']),
        criterion('两个人的通勤时间之和。'), deadline(60),
      ],
    },
    {
      title: 'Slate backup audit', area: 'Company', priority: 'P2', template: 'operations', idleDays: 0, updatedMinutesAgo: 5 * HOUR, sessions: [],
      items: [
        sentence('All fourteen checks pass; the restore drill was repeated this morning.'), next('Schedule next month’s restore drill.'),
        ...['Nightly snapshots complete', 'Snapshots copy to the second region', 'A restore of one table succeeds', 'A full restore fits the recovery window', 'Backups are encrypted',
          'Keys rotate every 90 days', 'Old snapshots expire', 'Alerts fire on a missed snapshot', 'The runbook is current', 'Access is limited to two roles', 'Restore drill ran this month',
          'Checksums verify', 'Costs stay within budget', 'The audit log is retained'].map((name) => check(name, true, 5)),
      ],
    },
    {
      title: 'Dory cost dashboard', area: 'Company', priority: 'P2', template: 'build', idleDays: 0, updatedMinutesAgo: 2 * HOUR,
      sessions: [{ title: 'Team attribution query', bucket: 'running', reason: null, minutesAgo: 2 * HOUR }],
      items: [
        sentence('Daily spend loads per service; attributing it to teams is underway.'), next('Map the untagged resources to teams.'),
        outcome('done', 'Daily spend loads per service', 'Yesterday’s bill appears by 9 am.'),
        outcome('done', 'Tags cover 90% of spend', 'Untagged spend is below 10%.', [0]),
        outcome('doing', 'Daily spend by team is correct', 'Team totals add up to the bill.', [1]),
        outcome('planned', 'A spike sends an alert', 'A 30% jump notifies the owning team.', [2]),
        outcome('planned', 'Forecast shows month end', 'The month-end estimate is within 5%.', [2]),
      ],
    },
    {
      title: '手绘作品集网站', area: 'Personal', priority: 'P3', template: 'build', idleDays: 14, updatedMinutesAgo: 14 * DAY, sessions: [],
      items: [
        sentence('首页做完了，图片还没有压缩。'), next('把首页图片压到两秒内加载。'),
        outcome('done', '首页排版完成', '手机和电脑上都不错位。'), outcome('doing', '首页两秒内加载', '4G 网络下两秒内看到首屏。', [0]), outcome('planned', '作品可以按年份浏览', '每一年一页。', [0]),
      ],
    },
    {
      title: '包材供应商比价', area: 'Side business', priority: 'P3', template: 'pipeline', idleDays: 8, updatedMinutesAgo: 8 * DAY, sessions: [],
      items: [
        sentence('七家供应商里有三家报了价，样品还没到。'), next('催两家还没寄样的供应商。'),
        stage('待询价', 2), stage('已报价', 3), stage('样品在路上', 2), stage('选定', 0, true), stage('放弃', 1, true), stuck('纸盒厂的样品寄出后没有物流更新。', '样品在路上', 12),
      ],
    },
    {
      title: '接口延迟探针', area: 'Company', priority: 'P3', template: 'research', idleDays: 6, updatedMinutesAgo: 6 * DAY, sessions: [],
      items: [
        sentence('连接复用把 p95 降了四十毫秒，原因已经确认。'), next('把连接复用的配置推到预发。'),
        hypothesis('supported', 'p95 的长尾来自重新建连。', 'p95 延迟', '开启连接复用后 p95 下降 41 毫秒。'),
        experiment('baseline', '每次请求新建连接。', 'p95 延迟', 187, 'ms', '现状。'), experiment('best', '开启连接复用。', 'p95 延迟', 146, 'ms', '长尾明显缩短。'),
      ],
    },
    {
      title: '孩子的钢琴练习计划', area: 'Personal', priority: 'P2', template: 'recurring', idleDays: 4, updatedMinutesAgo: 4 * DAY, sessions: [],
      items: [sentence('这周练了四天，新曲子的左手还不熟。'), next('把左手单独练三天。'), schedule('每周', 2), delivery(5, false, '上周只练了三天。'), todo('左手单独练。'), todo('录一遍给老师。')],
    },
    {
      title: 'Gorse price scraper', area: 'Side business', priority: 'P3', template: 'research', idleDays: 16, updatedMinutesAgo: 16 * DAY, sessions: [],
      items: [sentence('The first crawl was blocked after 200 pages; no result yet.'), next('Try the public price feed instead of crawling.'), hypothesis('open', 'Competitor prices follow ours within a day.', 'Lag in hours')],
    },
    {
      title: '家庭月度预算', area: 'Personal', priority: 'P2', template: 'recurring', idleDays: 0, updatedMinutesAgo: DAY,
      sessions: [{ title: '导入信用卡账单', bucket: 'needs_input', reason: 'permission', minutesAgo: DAY }],
      items: [sentence('这个月的账单导入到一半，等确认读取权限。'), next('确认读取账单文件的权限。'), schedule('每月', 0), delivery(31, true), todo('导入三张卡的账单。'), todo('对一下房贷和水电。')],
    },
    {
      title: 'Tern keyboard firmware', area: null, priority: null, template: 'build', idleDays: 13, updatedMinutesAgo: 13 * DAY, sessions: [],
      items: [
        sentence('Layers switch, but with a visible lag on the thumb cluster.'), next('Profile the matrix scan loop.'),
        outcome('done', 'Keys register on every row', 'No dead key on the test jig.'), outcome('doing', 'Layers switch without lag', 'A layer key responds within one scan.', [0]),
        outcome('planned', 'Lighting follows the active layer', 'Each layer has its own colour.', [1]), outcome('planned', 'Settings survive a reflash', 'The keymap is restored after an update.', [1]),
      ],
    },
  ];
}

/** Sessions linked to no project. */
export const UNLINKED_SESSIONS: SessionSeed[] = [
  { title: 'Rename the screenshots folder', bucket: 'needs_input', reason: 'permission', minutesAgo: 25 },
  { title: '查一下打印机驱动', bucket: 'review', reason: 'finished', minutesAgo: 4 * HOUR },
  { title: 'Explain this stack trace', bucket: 'review', reason: 'finished', minutesAgo: DAY },
  { title: 'Draft a reply to the landlord', bucket: 'running', reason: null, minutesAgo: 8 },
];
