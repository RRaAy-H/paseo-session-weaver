# Session Weaver

从侧栏打开 **Session Weaver**，将多台 Paseo 主机上的 Agent 会话自动编织为结构化的项目工作区。

- **Home 与 Areas**：将进行中的项目整理为 **Focus**（P0/P1）和 **Later**（P2/P3 与暂缓项目），支持按自定义 **Areas** 与项目模板筛选，一屏展示健康度、当前进度、一句话现状、下一步行动以及实时 Paseo 会话状态标记。
- **模块化项目页**：按项目模板（**Build**、**Research**、**Decision**、**Pipeline**、**Operations**、**Recurring**）呈现结构化看板——包含状态、关联会话、Now / Next、专属进展模块（路径、假设与实验、方案对比、漏斗、就绪度或节奏）、关键决策、目标与变更历史——由会话自动更新，支持可点击证据引用、字段锁定与一键撤销。
- **Session Map 与记录查看器**：在每个 Agent 输入框上方添加 **Map** 按钮，在对话旁打开一个自动跟随当前标签页的 Explorer **Session Map**——顶部呈现 Overview 摘要，下方按章节与时间衰减展示 LLM 提炼的回合标题与要点锚点，点击即可直达对应对话位置。
- **Weekly Review 与 Ask Steward**：每周引导你复盘 Focus 项目、审计模型改动、撤销或调整优先级；并内置 **Ask Steward** 跨项目顾问，回答附带可点击来源引用，可查看 Paseo 主机与 Agent 状态并协调 Agent（排队发送消息或创建新 Agent）。当 Steward 运行在 **Claude** 上时，Session Weaver 会禁用 Shell 与文件编辑工具，并要求每次向 Agent 排队发消息或创建默认模式 Agent 前均经你明确确认；其他 Steward Provider 则沿用各自在 Paseo 中的权限模式。

Session Weaver 还会在每个工作区内提供 **Project Brief** 面板，展示关联到当前目录的进行中项目。

## 配置与设置项

需要 Paseo 0.17 及以上版本与 Node.js 26 及以上版本。全新安装后在 Home 会打开交互式 **Setup 配置向导**（之后随时可从 **Settings → General** 或命令面板「Session Weaver: Set up again」重新打开），**Settings** 分为五个原生标签页：

- **General**：启动或继续交互式 **Setup 配置向导**，在 **Host Mode（本地主中心）** 与 **Client Mode（远程中心伴侣）** 之间切换，检查 GitHub 新版本并查看离线更新记录。
- **Sources**：选择要采集的本机或已配对 Paseo 主机，按需导入已关闭/已归档会话的历史对话，并查看实时同步状态、摘要覆盖率与手动同步操作。
- **Projects**：控制 **Context weaving & maps** 编织模式（在 **Auto 自动**、**On-demand 按需** 与 **Paused 暂停** 间切换，在限流冷却时点击 **Resume now** 立即恢复，按需点击 **Weave now** 补齐剩余会话或 **Retry** 重试中止的 Map），并管理 Home 页筛选用的 **Areas**。
- **Models**：启用分析 provider（**Paseo**——直接继承本机 Paseo 已就绪的 Claude、Codex、OpenCode、Antigravity 等模型、**Anthropic**、**OpenAI**、**Gemini**、**OpenRouter** 或任意 OpenAI 兼容的 **Custom endpoint**），加载可搜索模型列表，为各分析角色与 **Steward** 分别指定模型，并可直接对选定模型发起合成工具调用测试连通性。
- **System**：为 **Remote center（Client Mode）** 辅助主机生成一键 `sw-pair://` 配对码（辅助主机通过带 Bearer Token 认证的 HTTP/SSE 转发看板读写并自动推送本机会话，无需启动本地数据库或消耗重复模型 Token）；同时提供数据库健康检查、恢复操作与工具详情存储上限控制。

在插件页中，Paseo 的 **Details** 卡片会展示包版本、源码修订、manifest ID、Paseo 与 Node.js 版本要求以及当前连接主机。在 **Local primary** 模式下，插件会在独立进程中运行中心、网页界面与 MCP 端点，即使关闭应用也会继续在后台采集。详见[安装与使用说明](README-zh.md)。

## 数据访问与权限边界

在 **Local primary** 模式下，采集器读取本机 daemon 及该 daemon 已配对主机上的会话，将会话元数据、对话文本与有上限限制的工具详情写入本地中心。首次生成的配置默认仅监听 `127.0.0.1`，除非你在 **System** 中主动开启 **Accept client hosts** 允许局域网/私网配对主机接入；中心所有 HTTP 读写接口均要求管理员认证（浏览器会话 Cookie 或中心生成的 Bearer `userToken`）。每个采集来源都会从中心最后确认的位置断点续传，并由你配置的模型 provider 提炼为 Session Map 与模块化项目更新。

在 **Remote center** 模式下，当前主机不会启动本地 SQLite 数据库或模型分析任务；只需粘贴主中心生成的 `sw-pair://` 一键配对码（或手填 URL 与以 `0600` 权限保存的 Bearer Token），插件即会将看板、Session Map 请求与 SSE 实时事件转发至主中心，并在主中心尚未直接采集本机时自动通过同一 Bearer 通道将本机 Paseo 会话推送到主中心（无需单独执行 daemon 配对）。由于多机直连采用 `http://`，在普通局域网上不经加密传输，跨不可信网络配对时请使用 Tailscale 等加密组网。

默认情况下，已关闭与已归档会话仅同步元数据。你可在 **Sources** 中按需开启历史对话导入并观察进度；Paseo 读取已保存会话时不会发送提示词或产生模型费用，且归档会话会保留原有归档标记。

本受信任插件使用 daemon 账户的文件系统与网络权限读取配置、写入本地锁/缓存与待确认批次、读取仓库状态（仅上报变更文件数量），并与本地或已配置的远程中心通信。后台采集全程被动运行，不会主动给 Agent 发送提示词。**Ask Steward** 仅在你主动调用时运行，并通过只读工具查询项目看板。其工具限制与逐次操作确认机制取决于所选的 Steward Provider：选择 **Claude** 时，Session Weaver 会通过 `disallowedTools` 禁用 Shell、文件编辑与子 Agent 类工具，并通过 `PreToolUse` 钩子与 `permissions.ask` 强制要求每次向 Agent 排队发送消息（`send_agent_prompt`）或创建默认模式 Agent（`create_agent`）前均由用户明确确认；其他 Steward Provider 不包含上述 Claude 专属钩子与禁用清单，而是沿用各自在 Paseo 中的权限模式（**Codex** 以 `auto` 模式配合 `sandbox_mode: 'read-only'` 只读沙箱并关闭联网搜索，**OpenCode** 以 `plan` 模式拒绝 `edit`、`bash`、`webfetch` 与 `task`，**Antigravity** 及其他 Provider 沿用各自默认 Paseo 权限并辅以系统提示词约束）。
