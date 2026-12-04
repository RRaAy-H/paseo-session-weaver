# task-manager

插件在中心所在机器的 Paseo daemon 中运行采集、入库、摘要调度、网页和 MCP。远端机器通过本机 daemon 已登记的一跳连接读取。

## 配置和安装

插件从 daemon 的运行记录取得本机地址和 serverId。中心配置位于 `$XDG_CONFIG_HOME/paseo-task-manager/<serverId>/config.json`，未指定配置根目录时使用 `~/.config`。首次使用时自动生成权限为 600 的配置，端口为 7718，只监听本机；显式配置可用 listen 指定监听地址，省略 listen 时沿用全网卡监听。令牌在配置文件内。默认数据库位于状态目录下的 task-manager.db，独立的 database.json 记录它的身份。库不见时可在设置中重试或确认重建；身份不符时请移走异库或改用其他路径。插件「模型」设置可为三个角色选择模型和调用账号，修改从下一次调用起生效。OAuth token 与 API key 保存在配置文件同级的 `secrets/`，权限为 600；设置页只返回末四位。采集器的身份、锁与 outbox 按来源保存在该 daemon 的状态目录里。

使用 Paseo 0.17 以上和 Node 26 以上。从仓库根目录运行以下命令。服务端包从本检出的根依赖加载 Claude Agent SDK 及其可执行文件，运行期间须保留检出和依赖。

```sh
npm ci
npm run build:web
(cd plugin && npm ci && npm run build)
paseo plugin install "$PWD/plugin"
```

修改本地代码后重新构建并执行 `paseo plugin reload task-manager`。旧安装使用原有运行 ID 时，执行 `paseo plugin reload paseo-task-manager`。安装看门狗时将 plist 内的 `$HOME` 替换为运行账户的实际 home，并确认 launchd 的 PATH 能找到 node 与 paseo。

## Context 整理与模型

打开 **Models**。左侧 **Providers** 每个来源一行，点一行展开它的接入方式和 key，右侧开关不变：

- **Paseo**：继承当前主机 Paseo 中所有就绪的 provider（Claude、Codex、OpenCode、Antigravity 及自定义 provider）启动后台分析 agent，每个任务新建、结束后自动归档 agent 及其临时 `analysis` workspace；这类 agent 从插件和独立 Paseo 采集器中排除。
- **Anthropic**：接入方式三选一。**Claude Code login** 用本机 Claude Code 登录，走 coding plan 或订阅；**Setup token** 填 `claude setup-token` 生成的 token；**API key** 按 token 计费。
- **OpenAI**、**Gemini**、**OpenRouter**：各填自己的 API key。
- **Custom endpoint**：任意 OpenAI 兼容端点，填 base URL 和 key，例如别家的 coding plan。

打开且凭据齐全的 provider 会自动加载模型列表。右侧 **Analysis models** 为会话摘要、项目整理、阶段复核各选一个模型，可以按子 provider 筛选、搜索，也可以直接填列表里没有的模型 ID；选了哪家的模型，就用哪家的凭据直接调用，带工具调用和结构化输出。Steward 是 Paseo agent，可在 Paseo 中任选一个就绪 provider 的模型。角色默认：会话摘要 Haiku 5.5、项目整理 Sonnet 5.5、阶段复核沿用项目整理模型。展开后每个 provider 的 **Test** 用它的一个模型做一次合成工具调用并校验结果，会使用该 provider 的额度。Key 只写在本机配置目录的 `secrets` 文件里（权限 0600），界面只显示末四位。改动从下一次调用起生效。

## 设置与数据

从看板右上角齿轮进入 **Sources**；也可以从 **设置 → 当前中心主机 → Plugins → task-manager** 进入。初始没有选中任何主机。可以逐台勾选或全选，公开 SDK 的 `hosts.client(serverId)` 只走一跳。插件读取目录、会话状态和时间线；消息与工具输入输出遵循原采集器的 64 Ki / 16 Ki 字符单元上限，保留截断信息。采集范围内包括个人事务会话和工具输出，数据在插件进程内入库。插件不给 agent 发消息，不启动对话轮次。中心后续如何调用模型取决于中心配置。

**Import past conversations** 默认关闭，关闭时仅采这类会话的元数据。开启后设置页显示完成数、总数和导入进度，进度跨插件重载保存。0.17.3 上读取可能把 closed 会话恢复到 idle。未归档 Codex 可启动常驻进程；已归档的 Claude/Codex 保留归档标记，实测读取归档历史后未留下常驻 provider 进程。每页与订阅前复查状态，复查与实际读取之间仍有并发关闭的窗口。

![隔离环境中的历史读取开关及已完成的导入进度](assets/history-import.png)

远端仓库描述从目标 host 读取。分支、工作树根及相对 origin 的领先/落后数来自公开接口。只有精确未提交文件数需要可选的 `@getpaseo/client/internal/daemon-client` 与 `internal/hosts`，经同一登记短时打开一跳通道读取 uncommitted diff，只保留文件数。公开描述轮询缓存为 120 秒。首次读取或 `isDirty`、`diffStat.additions/deletions` 变化才重新核对计数，已知干净直接记 0。聚合值相同的不同变更可能复用同一计数及其原检查时间。

SDK 缺少内部导出、握手或 RPC 失败、整份 diff 过大时，公开 SDK 上的会话采集和目录扫描继续工作。该目录从失败结束起退避 30 分钟，向要求精确计数的中心沿用上次成功快照和原时间，从未成功则留空。新读取的分支、origin 计数和 isDirty 可在插件 `history.progress.unknownFileCounts` 查看。

## 重载和恢复

手动重载前查看中心的 `/status`，确认 `understanding.running` 为空。Paseo 0.17.3 的插件重载和 daemon 重启会在约 4 秒后强行结束仍在进行的模型调用；收到 SIGTERM 的进程也可能更早退出。中心清理会等待在途调用，宿主决定进程的最长退出时间。被中断且尚未写入的摘要窗口在下次启动时仍可处理。

## 交接和协议

上线时按仓库计划 8 的切换步骤先停独立中心，交接各来源的租约和检查点。插件直接复用根目录 `src/shared/` 的协议以及 HTTP 入库使用的事务函数。插件只监控已登记并选中采集的 Paseo 主机。

采集器源自 agent-pm 的 `feat/paseo-collector-plugin@82bfb29`。根目录和 `plugin/` 各用自己的 `npm run typecheck`、`npm test` 做验证。
