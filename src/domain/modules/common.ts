import { z } from 'zod';

import { line, Line } from './definition.ts';
import type { ModuleDefinition } from './definition.ts';

/** Health, position and the update time of Status are computed (see read.ts); only the sentence is stored. */
const status: ModuleDefinition = {
  id: 'status',
  label: 'Status',
  question: 'How is it going?',
  slots: [{ id: 'sentence', label: 'In one sentence', cap: 1, fields: Line, headline: 'text' }],
  guidance: {
    belongs: '用一句话说清项目此刻的状态：刚发生了什么关键变化，或者卡在哪里。状态变了就修改这一条，不要新增。',
    excludes: '不写健康度、进度数字和更新时间（这些由代码计算）；不写下一步（归 Now / Next）；不写"等你处理"的事（那只来自会话状态）。',
    example: { sentence: [{ text: '导入功能已合并，剩下大文件超时的问题在排查。' }] },
  },
};

const goal: ModuleDefinition = {
  id: 'goal',
  label: 'Goal',
  question: 'What are we doing, why, and when is it done?',
  slots: [
    { id: 'objective', label: 'Goal', cap: 1, fields: Line, headline: 'text' },
    { id: 'done_criteria', label: 'Done when', labelWhenOngoing: 'Healthy when', cap: 3, fields: Line, headline: 'text' },
    {
      id: 'why',
      label: 'Why',
      cap: 1,
      fields: z.strictObject({ text: line(400).describe('一到两句话') }),
      headline: 'text',
    },
    { id: 'non_goals', label: 'Not doing', cap: 3, fields: Line, headline: 'text' },
  ],
  guidance: {
    belongs: '目标一句；完成标准写成可以检验的结果（长期运行、没有终点的项目写"怎样算健康"）；原因一到两句；"不做"写明确排除在外的范围。只在用户改了方向时才修改。',
    excludes: '不写任务和步骤（归 Now / Next 或进度模块）；不写已经做完的事；不把同一件事在完成标准和"不做"里各写一遍。',
    example: {
      objective: [{ text: '让团队用一条命令把旧表格导入新系统。' }],
      done_criteria: [{ text: '十万行的表格在两分钟内导入完成且没有丢行。' }],
      why: [{ text: '现在每次导入都要手工清洗半天，出错后无法追溯。' }],
      non_goals: [{ text: '不支持从其他厂商的导出格式导入。' }],
    },
  },
};

const nowNext: ModuleDefinition = {
  id: 'now_next',
  label: 'Now / Next',
  question: 'What is in progress, and what comes after?',
  slots: [
    { id: 'now', label: 'Now', cap: 3, fields: Line, headline: 'text' },
    { id: 'next', label: 'Next', cap: 5, fields: Line, headline: 'text' },
  ],
  guidance: {
    belongs: 'Now 写正在进行的事，Next 写接下来要做的事，每条一句，最要紧的排在最前。做完的条目标为完成，不要改写成别的事。',
    excludes: '不写成果和里程碑（归 Path）；不写愿望清单和"以后也许"；不写等用户回答或批准的事；不写 git push、提交某个 commit、重新登录账号（如 claude auth login）、重启服务或清理临时文件这类琐碎杂务（Next 只放推进项目目标的实质工作）；不重复已有的条目。',
    example: {
      now: [{ text: '排查大文件导入超时。' }],
      next: [{ text: '给导入结果加一份可下载的错误报告。' }],
    },
  },
};

/** Holds no items: the list is the project's sessions in Paseo's own state buckets. */
const sessions: ModuleDefinition = {
  id: 'sessions',
  label: 'Sessions',
  question: 'Which sessions are waiting for me, and which are running?',
  slots: [],
  guidance: { belongs: '这个模块不由模型填写，内容来自会话在 Paseo 里的客观状态。', excludes: '不要往这里写任何条目。', example: {} },
};

export const COMMON_MODULES = [status, goal, nowNext, sessions];
