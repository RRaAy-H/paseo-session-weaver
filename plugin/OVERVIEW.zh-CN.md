# Session Weaver

**将分散的 Agent 会话，编织为清晰的项目看板。**

你的 Agent 同时在多个工作区、模型服务商和主机上并行推进，上下文却散落在彼此割裂的对话记录里——每次都要翻聊天才能回忆哪里有进展、卡在哪里、做过什么决定。Session Weaver 是一款 Paseo 插件，把这些会话自动编织为持续更新的项目主页和可跳转的 Session Map。

## 核心能力

- **Home 与 Areas 一屏总览。** 将进行中的项目分为 **Focus**（P0/P1）与 **Later**（P2/P3 与暂缓项目），支持按自定义 **Areas**、项目模板与主机筛选，直观呈现健康度、一句话现状、下一步行动与实时 Paseo 会话状态标记。
- **模块化项目页**，适配六大项目模板（**Build**、**Research**、**Decision**、**Pipeline**、**Operations**、**Recurring**）——涵盖状态、关联会话、Now / Next、专属进展模块、关键决策、目标与历史变更，附带可点击证据引用、字段锁定与一键撤销。
- **实时 Session Map 与 Outline。** 点击任意 Agent 输入框上方的 **Map**，在对话旁打开自动跟随的 Explorer **Session Map**——顶部是 Overview 摘要，下方固定展示 **Outline** 章节主题标签、LLM 提炼的回合标题、一键 **Re-weave** 与直达原对话的锚点。
- **可控的上下文编织。** 在 **Settings → Projects** 中随时切换 **Auto 自动** / **On-demand 按需** / **Paused 暂停** 编织模式，并指定 **Map language**（`Auto` / `中文` / `English`）。
- **Weekly Review 与 Ask Steward。** 每周复盘 Focus 项目改动并支持一键撤销；通过 **Ask Steward** 跨项目提问并附带可点击来源链接，还可查看 Paseo 主机/Agent 状态并协调 Agent（当 Steward 运行在 **Claude** 上时，禁用 Shell 与文件编辑工具，且每次排队发消息或创建默认模式 Agent 均需你明确确认；其他 Steward Provider 沿用各自在 Paseo 中的权限模式）。
- **工作区 Project Brief** 在每个代码工作区内直接展示关联到当前仓库的进行中项目。
- **多机 Host Mode 与 Client Mode。** 在 **Settings → System** 通过一键 `sw-pair://` 配对码将辅助主机接入同一 **Remote center** 主中心，共享看板与 Session Map 并自动推送本机会话（通过 Bearer 认证的 HTTP/SSE），零重复数据库、零重复 Token 消耗。
- **支持任意模型服务商。** 在 **Settings → Models** 启用 **Paseo**（继承本机已就绪的 Claude、Codex、OpenCode、Antigravity 等模型）、**Anthropic**、**OpenAI**、**Gemini**、**OpenRouter** 或任意 OpenAI 兼容的 **Custom endpoint**，并可直接针对每个已选模型发起合成工具调用测试。

后台采集全程被动运行，不会主动向你的 Agent 发送提示词或唤醒休眠会话。

## 环境要求

运行 Paseo 的主机需要 Paseo 0.17 及以上版本与 Node.js 26+。从侧栏打开 **Session Weaver**，内置 **Setup** 向导会在两分钟内带你完成 **General**、**Sources**、**Projects**、**Models** 与 **System** 配置。

本地中心默认仅监听 `127.0.0.1` 且全部接口需管理员认证（跨不可信网络通过 `http://` 配对 Client Mode 主机时请使用 Tailscale 等加密组网）。[查看数据读写与权限说明](https://github.com/yiju-zhao/paseo-session-weaver/blob/main/docs/data-access.md)。

## 数据访问与权限边界

- **采集与存储**：读取你在 **Sources** 中勾选的本机或已配对 Paseo 主机会话并写入本地 SQLite 中心（已关闭与已归档会话默认仅同步元数据，按需开启历史导入）。在 **Remote center**（Client Mode）模式下，本机不启动 SQLite 或模型分析，而是通过 Bearer 认证的 HTTP/SSE 将请求转发至主中心并自动推送本机会话。
- **Ask Steward**：仅在你主动调用时运行，并通过只读工具查询项目看板。其工具限制与确认机制取决于所选的 Steward Provider：选择 **Claude** 时，Session Weaver 通过 `disallowedTools` 禁用 Shell、文件编辑与子 Agent 工具，并通过 `PreToolUse` 钩子与 `permissions.ask` 强制要求每次向 Agent 排队发消息（`send_agent_prompt`）或创建默认模式 Agent（`create_agent`）前均由用户明确确认；其他 Steward Provider 不包含上述 Claude 专属钩子与禁用清单，而是沿用各自在 Paseo 中的权限模式（**Codex** 以 `auto` 模式配合 `sandbox_mode: 'read-only'` 只读沙箱并关闭联网搜索，**OpenCode** 以 `plan` 模式拒绝 `edit`、`bash`、`webfetch` 与 `task`，**Antigravity** 及其他 Provider 沿用各自默认 Paseo 权限并辅以系统提示词约束）。
