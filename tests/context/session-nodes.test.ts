import { describe, expect, it } from 'vitest';

import { extractActiveGoalFromItems, extractTurnNodes, needlesFromText, summarizeMessage } from '../../src/context/session-nodes.ts';

describe('session-nodes item-level roadmap extractor', () => {
  it('extracts user prompts, final model output, high-signal tools, subagents, and questions while filtering exploratory noise', () => {
    const items = [
      { turn: 8, index: 1, kind: 'user', text: '帮我继续优化两个点 1. session map 2. settings https://github.com/example/repo', refused: false, tool: null },
      { turn: 8, index: 2, kind: 'tool', text: '', refused: false, tool: { name: 'read_file', input: 'plugin/client/index.tsx', output: '', error: 'file does not exist', status: 'failed', exit_code: null } },
      { turn: 8, index: 3, kind: 'tool', text: '', refused: false, tool: { name: 'run_command', input: 'ls -la /tmp/missing', output: '', error: 'No such file', status: 'failed', exit_code: 1 } },
      { turn: 8, index: 4, kind: 'tool', text: '', refused: false, tool: { name: 'invoke_subagent', input: JSON.stringify({ Prompt: 'Optimize sidebar UX', Role: 'Session Map UX Optimizer' }), output: '', error: '', status: 'completed', exit_code: 0 } },
      { turn: 8, index: 5, kind: 'assistant', text: '已并行派出两个 subagent，等待汇报中。', refused: false, tool: null },
      { turn: 8, index: 6, kind: 'tool', text: '', refused: false, tool: { name: 'run_command', input: 'npm run typecheck && npm test', output: '', error: 'TS2322', status: 'failed', exit_code: 1 } },
      { turn: 8, index: 7, kind: 'tool', text: '', refused: false, tool: { name: 'run_command', input: 'npm run typecheck && npm test', output: '282 passed', error: '', status: 'completed', exit_code: 0 } },
      { turn: 8, index: 8, kind: 'tool', text: '', refused: false, tool: { name: 'run_command', input: 'npm run preview:db', output: 'Command was terminated by signal or canceled.', error: '', status: 'failed', exit_code: 143 } },
      { turn: 8, index: 9, kind: 'tool', text: '', refused: false, tool: { name: 'run_command', input: 'git commit -m "Redesign Session Map sidebar"', output: '', error: '', status: 'completed', exit_code: 0 } },
      { turn: 8, index: 10, kind: 'tool', text: '', refused: false, tool: { name: 'ask_question', input: JSON.stringify({ questions: [{ question: 'Level 2 路线图节点你更倾向哪种方案？' }] }), output: '', error: '', status: 'completed', exit_code: 0 } },
      { turn: 8, index: 11, kind: 'assistant', text: '两项前端体验优化已完成并重载到线上 Paseo 插件。\n\n### 详情\n- 全部测试通过', refused: false, tool: null },
    ];

    const nodes = extractTurnNodes('s:ab12', 5, 8, items);
    expect(nodes.map((n) => [n.kind, n.status ?? null, n.address, n.text])).toEqual([
      ['user', null, 's:ab12#8.1', '帮我继续优化两个点 1. session map 2. settings https://github.com/example/repo'],
      ['subagent', 'ok', 's:ab12#8.4', 'Subagent · Session Map UX Optimizer'],
      ['tool', 'failed', 's:ab12#8.6', 'Failed: npm run typecheck'],
      ['tool', 'ok', 's:ab12#8.7', 'Passed: npm run typecheck'],
      ['tool', 'ok', 's:ab12#8.9', 'Commit: Redesign Session Map sidebar'],
      ['question', null, 's:ab12#8.10', 'Level 2 路线图节点你更倾向哪种方案？'],
      ['output', null, 's:ab12#8.11', '两项前端体验优化已完成并重载到线上 Paseo 插件。'],
    ]);

    // Bare URLs are stripped from match needles; final output matches item #11 directly, not item #1.
    expect(nodes[0]!.match_texts[0]).toBe('帮我继续优化两个点 1. session map 2. settings');
    expect(nodes[nodes.length - 1]!.match_texts[0]).toContain('两项前端体验优化已完成并重载到线上');
  });

  it('skips automated watcher/heartbeat user prompts and boilerplate headers', () => {
    const items = [
      { turn: 40, index: 1, kind: 'user', text: '[repo-watch event 9ca3e1f1d07643a68bb4af2c1c5d2e57]\nstatus check', refused: false, tool: null },
      { turn: 40, index: 2, kind: 'assistant', text: 'mxpilot 已收官，正式 A 已发布 READY。', refused: false, tool: null },
    ];
    const nodes = extractTurnNodes('s:ab12', 2, 40, items);
    expect(nodes.map((n) => n.kind)).toEqual(['output']);
    expect(nodes[0]!.address).toBe('s:ab12#40.2');

    expect(summarizeMessage('Answers to your questions:\n选方案 A 推荐的')).toBe('选方案 A 推荐的');
    expect(needlesFromText('推送')).toEqual(['推送']);
  });

  it('detects active /goal slash commands only at message start and clears them when stopped', () => {
    const item = (turn: number, text: string) => ({ turn, index: 1, kind: 'user', text, refused: false, tool: null });

    // Casual mention of /goal mid-sentence does NOT activate Goal display.
    expect(extractActiveGoalFromItems(new Map([[1, [item(1, '如果有 /goal 激活才显示')]]]), 'Session overview')).toBeNull();

    // Real /goal invocation sets active_goal.
    expect(extractActiveGoalFromItems(new Map([[1, [item(1, '/goal 继续推进不到目标不要停')]]]), 'Session overview')).toBe('继续推进不到目标不要停');

    // Bare /goal falls back to overview text.
    expect(extractActiveGoalFromItems(new Map([[1, [item(1, '/goal')]]]), 'Ship v2 cleanly')).toBe('Ship v2 cleanly');

    // Stopping /goal clears it.
    expect(extractActiveGoalFromItems(new Map([
      [1, [item(1, '/goal Finish migration')]],
      [2, [item(2, '/goal stop')]],
    ]))).toBeNull();
  });
});
