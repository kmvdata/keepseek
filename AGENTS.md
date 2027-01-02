# KeepSeek Agent 开发指南

KeepSeek 是 VS Code 侧边栏编程 Agent，支持多模型/协议、项目上下文、只读工具、隔离子代理及经审批的文件修改和命令执行。

本文件是仓库内 AI/维护者的高优先级约定，与同类 `AGENTS.md` 共享宿主 `projectDocMaxBytes` 预算（`src/context/sharedCodexConfig.ts` 默认 32768 字节，可由 `~/.codex/config.toml` 覆盖）。超限部分会被 `truncateUtf8` 截断并记 `truncated: true`，预算用尽的后续文件直接丢弃，所以本文件只写影响决策的规则，长清单放按需读取的文件。`SUBAGENTS.md` 不在默认注入名单（默认只读 `AGENTS.override.md` 与 `AGENTS.md`），必须先由本文件引用后按需打开。仓库当前不含 `doc/` 目录；架构问题以源码、相邻模块和测试为准，不凭旧文档猜测。

## 1. 开始工作

1. 先读本文件，再按任务阅读目标源码、相邻模块和测试。
2. 修改前用 `rg` 找全类型、消息、工具名和持久化字段引用；按“改动路由”确认影响面。
3. 保留用户改动，不重写无关文件，不用破坏性 Git 命令。实现最小完整变更，补齐当前协议 normalize/recovery；测试只在用户要求或需要验证当下行为时临时补。
4. 涉及请求字节、副作用、审批或恢复时，先明确不变式，再动代码。
5. 交付时说明改动、验证和风险；未经真实 Apply/执行/测试，不得声称已经发生或通过。

常用命令：

```bash
bun run compile
bun run lint
bun run watch
bun run build:test   # 按需：运行 scripts/ 核查脚本或临时用例前
bun run test         # 按需：只跑 test/ 下当前存在的用例
bun run eval:agent:live
bun run eval:agent:score
bun run package:market
bun run reinstall:vsix
bun run reset:data
```

开发调试按 F5。市场包只用 `bun run package:market`，禁止 `vsce package --no-dependencies`。

`package.json` 的 scripts 是命令的唯一权威（当前 12 项）。除上面的常用项外还有 `watch`（tsc -watch）、`eval:agent:live` / `eval:agent:score`、`package`（等价 `package:market`）、`reinstall:vsix`、`reset:data`、`vscode:prepublish`。`scripts/` 下另有 26 个未挂 npm script 的脚本，按 `benchmark-*`（性能基准）、`verify-*`/`check-*`（宿主侧静态核查）、`field-acceptance-*`/`accept-long-task-live.js`（现场验收）、其余打包/回放/重置与夹具分四类，运行前先读脚本头部确认副作用与凭据需求；这些脚本都不在 `bun run test` 内，也不属于固定验证。行为评估的用例与说明在 `eval/agent-behavior/`，实现侧是 `src/agent/behaviorEvaluation.ts`。

调试脚本、探针、一次性测试输出和备份一律写到系统临时目录或已忽略的 `out-test/`，不得在仓库内创建 `.tmp-*` 文件；`.gitignore` 与 `.vscodeignore` 里的 `.tmp-*` 只是兜底，不是存放位置。

## 存储初始基线

0.5.3 视为初始版本（与 `package.json` 的 `version` 同步）。扩展身份为 `keepseek.keepseek`（发布者 `keepseek`），磁盘根为宿主原生应用数据目录下的 `com.kmvdata.keepseek`，所有 Store 必须共用同一 `file:` URI。不读取、不迁移旧扩展、旧账号、旧配置或旧协议数据；不要新增 fallback、双写或迁移桥。只支持当前格式，保留当前原子提交、跨进程锁、损坏校验、删除墓碑和中断恢复。格式版本号与发布版本独立。加载失败一律降级：历史不可用时直接以空会话启动，不阻塞输入。损坏数据只隔离、不删除——无法解码的 Store 文件移入 `session-quarantine/v1/`，加载时跳过并记录原因；仅隔离批次创建超过 7 天时由后台清理删除。I/O 失败（EACCES/EBUSY/ENOENT/超时等）绝不视为损坏。

## 2. 当前代码分层

```text
src/extension.ts       激活、命令和生命周期接线；不放业务
src/provider/          VS Code/Webview 协调、消息/状态、模型切换、会话 run 生命周期
src/webview/           HTML/CSS/浏览器脚本字符串；input/ 按 fragment 组合，template/ 与 conversations/ 分域
src/accounts/          来源 CRUD、模型发现/目录/选择、凭据解析、子代理模型与设置
src/context/           上下文、file|directory|skill 引用（references/）、外部授权、共享只读来源
src/skills/            Skill 发现、加载、激活、创建、codexPlugin* 插件与资源快照
src/agent/             请求投影、模型/工具循环、压缩、evidence/epoch、用量
  providers/           Chat Completions / Responses / Anthropic Messages 客户端
  tools/               workspace / semantic / git / validation(+Snapshot/Risk) / authorization
  subagents/           隔离 child runtime、调度、profile、handoff、路径租约和结果存储
  evidence/            工具意图、完整证据、确定性信封和分页读取（含 subagentPage）
  logging/             活动节点、Run Details、交互与性能 trace、子代理明细派生
  deepseek/ kimi/      来源特有逻辑：余额、DSML 工具解析
src/approvals/         审批策略、action hash、记录与熔断
  authorization/       副作用的静态判定层：命令语义/范围、本地 Git 与远端范围、受保护目标、preflight、启动身份
src/edits/             DraftEdit、canonical Patch IR、ChangeSet、SafeFileEditor、diff、artifact
src/runs/              DraftRun、风险、一次性 permit、store、batch、依赖、spawn；gitRelease* 发布链路
src/sessions/          会话、replay 归一化、分片持久化、清理/隔离/GC；queue/ 为项目写租约
src/shared/            跨层 types/config/i18n/文本守卫/原子存储、dataLayout/storageRoot、配置注册诊断
test/                  按需临时用例（runTests.ts 自动发现）+ scripts/ 共用的 VS Code stub
eval/                  行为评估用例与说明（agent-behavior/）
```

`src/provider/` 是宿主协调层，`src/agent/providers/` 是上游 API 层。`KeepseekChatViewProvider` 只做跨模块编排；规则、持久化和副作用执行下沉到所属子系统。

`src/approvals/authorization/` 是副作用的静态判定层（命令语义、命令范围、本地 Git 与远端范围、受保护目标、preflight、启动身份与参数），`approvals/` 根下只放策略、hash、记录与熔断。改审批行为先判定归属：语义判断不能塞回 Provider 或 Webview。`src/agent/logging/` 只做派生视图（活动节点、Run Details、交互与性能 trace），不持有业务状态。

以下文件超过 60 KB，整读会挤占上下文，先按符号或行段定位：`provider/KeepseekChatViewProvider.ts`（≈493 KB）、`webview/script.ts`（≈328 KB）、`agent/runner.ts`（≈267 KB）、`shared/i18n.ts`（≈184 KB）、`sessions/chatSessionStore.ts`（≈110 KB）、`edits/changeSetStore.ts`（≈92 KB）、`runs/draftRunStore.ts`（≈81 KB）、`agent/subagents/runtime.ts`（≈81 KB）、`sessions/globalSessionStorage.ts`（≈62 KB）、`shared/types.ts`（≈60 KB）。

## 3. 不可违反的不变式

### 3.1 Provider 前缀与会话历史

- 缓存稳定与安全同级。`getAgentSystemPrompt()` 保持静态；时间戳、随机 ID、绝对路径和激活原因不得进入静态 system。
- `/命令行菜单` 四项属性是**会话级**：`ChatSession.modelSelection`、`approvalMode`、`agentSettings`（thinking/effort/压缩阈值）为唯一权威，`commandSettingsVersion: 1` 标记新正文；Provider 镜像只用于渲染，运行按 `admittedSession` 解析，新建会话快照父会话四项（无父则 ask/80%/Off + 系统默认模型）。旧正文采纳旧索引 approvalMode 与 `requestProtocol` 模型 lane，thinking/阈值取新默认；模型不可用只在解析时回退，不写回。不再读写 workspace 同名配置键。
- `ChatSession.contextInstructions` 保存稳定上下文字节；内容未变必须原样复用。
- user 发送字节等于持久化字节：使用 `(expandedContent ?? content).trim()`，不得在 Provider 层重写旧 user 消息。
- `session.messages` append-only，不 trim、不重排、不插入伪 user。摘要只改变 projection；摘要刷新与 Context Epoch rollover 是受控缓存边界。
- Chat Completions 工具轮存 `toolRounds`；Responses/Anthropic 原生块存 `providerReplay`，仅在相同 protocol/source/endpoint lane 回放。
- 工具集合、顺序和 schema 按会话冻结；禁用工具用 `tool_choice: none`，不能按轮移除。当前仅支持冻结的最新协议，不导入旧协议 lane。
- `buildProviderRequestProjection()` 是真实请求、用量估算、压缩决策和硬上限的共同权威，禁止各自重建 messages/tools。

### 3.2 Evidence、容量与长任务

- 工具先持久化 intent，再执行并保存完整 evidence/hash，最后一次性保存 Provider-visible envelope；已完成工具不得因交付失败或恢复而重跑。
- 大结果用 `keepseek_read_evidence` 分页；准入使用真实三协议 projection、输出预留和 learned effective window，不恢复固定累计结果预算。
- Epoch checkpoint 覆盖任务、计划、evidence、幂等、审批、副作用、验证/修复和用量；rollover 不新建任务、不授权、不执行副作用。
- 时间/费用上限跨恢复、epoch、子代理共享且不可重置；正费用上限遇到不可计价来源必须 fail-closed。
- context-too-long 按 source/endpoint/model 校准；无进展需改变策略，持续重复才以 `no_progress_loop` 停止。

### 3.3 文件与命令副作用

- create/modify/delete/move 只能生成版本化 DraftEdit → ChangeSet → `SafeFileEditor`。Runner/Provider 不得直接写工作区。
- 持久化快照（`sessions/persistenceSnapshot.ts` 的 `snapshotCheckpoint`）把 `request` 与 `state` 两棵子树整体冻结，只有 header 字段可写。宿主修改活消息上的 checkpoint 只能经 `updateCheckpointSnapshot(checkpoint, update)`（在可写工作副本上修改后重新冻结并校验 32 MiB 上限），不得对快照的 `request`/`state` 深层就地赋值；恢复仍以快照为种子。
- 局部修改以 canonical `text_patch_v1` 的 URI、base/result hash/size、encoding/EOL 和非重叠 byte hunks 为权威；行号、模糊匹配和原始 patch 文本不是 Apply 权威。
- Apply 必须经过 preflight、prepared journal、base 复核、原子替换和 read-back hash；未知副作用绝不重试。大正文放 content-addressed blob。
- `keepseek_run_draft` 只准备不可变 DraftRun。模型提交一条命令字符串；宿主在提案期解析平台 shell（Windows `pwsh`→`powershell`→`cmd`，Linux/macOS `bash`→`sh`），把 shell 绝对路径与 sha256 写入 spec 与卡片，并在派发前复核该身份未变，再由该 shell 以 `-c` / `-EncodedCommand` 执行命令原文。执行须持有绑定 `draftRunId + specHash` 的短时一次性 permit。审计保留原提案、实际执行边界、shell 身份与命令原文；argv 形态只保留给旧草稿与已核实的 Git 传输，且不再由工具 schema 接受。
- validation 只运行固定 `compile`/`lint`/`test`；commit/push 等 mutation 必须走 DraftRun，不能塞进验证或只读 Git 工具。固定验证会写 `node_modules`/`dist`，因此与 Apply、DraftRun 同属工作区副作用，必须持项目写租约。
- 项目写租约（`sessions/queue/writeLease*`）是唯一的跨会话写入串行化机制：一个工程只有一把锁，`edit`/`command`/`validation`/`git_mutation` 都必须先取得它。租约是**批次**声明而非单次写入声明：一次 Apply 覆盖整批 pending 文件，一条命令覆盖整批 DraftRun，直到批次落盘核验完成后在 `finally` 释放。草稿准备（`addDraftEdits`/`addProposals`）永不持锁——提案不是工作区改动。
- 租约的授予必须异步（`acquireWriteLease`），但写入判定必须同步：`writeGate.authorize()` 只读内存镜像 `WriteLeaseMirror`，镜像在 acquire 成功、放行写入**之前**更新。校验发生在取得租约**之后**，否则租约感知的闸门会与它要守护的申请互相等待。
- 租约只能被判定为「他人持有」时拒绝；空闲租约不是拒绝理由，写入路径会自行申请。长命令与长验证靠 5 秒心跳续期（TTL 30 秒）存活；只有 TTL 过期**且**记录 pid 已死才可回收。暂停但仍存活的窗口继续持锁——抢占一次进行中的写入比卡住更危险。每次 release/reclaim 递增 `epoch`，过期的迟到操作因 `epoch` 不匹配而失效。
- 草稿不持锁意味着 base 必然可能过期：Apply 冲突是正常结果，不是异常。`WriteConflictError` 必须带稳定 code（`draft_base_mismatch`/`draft_target_exists`/`draft_target_missing`），只有它可触发一次有界重生成。每个任务每个文件最多重生一次，第二次冲突即置为 blocked 并停止该会话批次；不可重试的拒绝（未信任、审批撤销、保护路径）永不重生。
- 获授权的 DraftRun 按原文交给平台 Shell，静态效果未知。语法覆盖、启动证据、Git 配置、隔离和依赖顺序仅作审计。所有模式保留信任、命令与 Shell 身份、精确 cwd、许可、写租约和取消复核。文件写入另守 L2 与 Apply 约束。
- 外部读取授权（R1–R3）：只有用户把路径放进 input 才产生授权——拖入、选择菜单、`@` 引用、在 composer 里手打或粘贴路径，四者等价；模型、配置项与审批模式都不得扩权。目录授权等于其子树，文件授权只等于该文件，不向上、不横向、不跨符号链接，判定必须在 canonical 路径上完成，字面前缀不算授权。扩展 `globalStorage` 下的 `dropped-file-references` 与图片暂存**永远不能成为授权根**，必须有代码级断言。授权只读：外部条目在任何审批模式下都不可写、不可作 DraftEdit 目标；读取授权集合永不授权 DraftRun 执行，执行只认真实用户操作（`ask`/`readonly` 点击一次性绑定该草稿与 `specHash`，`approve-all` 依用户选择），`executionBoundary` 对外部 cwd 仍按精确 URI 匹配。
- 内联阈值（T1–T4）：阈值只从模型声明窗口（`contextWindowTokens` + `contextWindowSource`）派生，禁止读取 `learnedEffectiveWindowTokens`、校准值、历史 context-too-long 观测或任务 token 预算配置；来源为 `guessed`/`fallback` 时取各阈值下限，但不得完全禁用内联；决策单位统一为字符（字节只用于廉价预筛与 IPC 体积上限）；每条引用的决策在提交时一次完成并随 `expandedContent` 落盘，不做跨轮重算。指针可执行必须先于默认指针策略：`ext-` 别名的工具侧解析、Provider 侧 roots 传递与持久化先落地并验证，之后才切换默认指针。
- **存储门锁**（`sessions/sessionDeletionAuthority.ts` 的 `withGate` 是唯一跨进程原语）：锁粒度 = 数据归属，`session:<id>` 与 `associated-store:<store>:<scope>`（scope 是会话/工程哈希，`draft-runs`、`change-sets` 一律分片，禁止整店一把锁），index/manifest 门不得与 session 门同时持有。门内禁止 sleep、轮询、扫目录、删目录树、等别的写者：单次持锁 > 1 s 即缺陷（`storage_gate_hold`），> 2 s 判定失败。门锁繁忙是可重试的瞬时状态（`StorageGateBusyError` + `isTransientStorageError`），不是存储故障——`change-sets`/`draft-runs`/`queue`/`manifest`/trace 等次要持久化繁忙**永不中止模型轮次**（`persistSecondary` + 退避台账），只有主状态会话分片 fail-closed 且有界重试（250/750/2000 ms）。同 key 重入立即抛 `StorageGateReentrancyError`。删除仍只认墓碑；墓碑提交后回收字节一律在门外做（settle 在门外、`reclaim/<hash>.json` 分段），孤儿由启动 sweep 收敛。其余 store（evidence/usage-ledger/subagents/trace-ownership）用 `associated-store:<store>:<sessionHash>` 门；change-sets 索引读改写走独立索引门且不与记录门嵌套。`flush`/`flushPending`/`flush(session)` 必须真正重放 dirty，失败保留 dirty；会话写链互不等待，主状态只保存变化会话。

### 3.4 审批与子代理

- 仅 Webview 用户按会话切换模式，无 reviewer。`ask` 逐项批准，`approve-all` 自动应用文件、执行命令并批准固定验证。命令依赖本轮文件时，先 Apply 并核验落盘。项目命令与固定验证固定以扩展宿主账号权限直接执行，不再提供执行后端选择或平台隔离；审批模式仍按既有规则决定是否需要批准。
- `readonly` 只讨论与调查。拒绝编辑工具、/draft、创建 Skill、Apply、Revert、固定验证、修复和提案子代理；旧文件草稿暂停。主模型可生成 DraftRun，但每条都像 `ask` 一样必须由用户点击批准（不自动派发、无 `readonly_policy`），批准后按 `autoContinue` 交回真实结果继续任务。任何路径（主模型工具、子代理、检查点恢复、宿主响应）都不得产生 DraftEdit/ChangeSet。不按命令语法限写：获准命令仍可能写入，提示词要求模型优先只读调查并告知用户可能写入。gen-prompt 仍禁命令。跨只读边界不恢复旧工具请求，切模式、停止、截断、删除和重启均撤销待批准决定。
- 审批策略版本以源码常量为准，文档不固定数字。发布使用核实的目的地、引用、实际推送对象与执行计划。高影响业务须有覆盖真实目标的用户授权，之后仍需模型决定。请求绑定 session/rootTask/segment/target/hash/范围/策略/runtime。等待不占模型超时，重启后显式恢复并重新核验。硬阻断与适用拒绝约束所有模式，历史批准不授权新操作，也不存在独立审批模型配置；`approvalReview` 只是历史审计字段，没有 reviewer 或续跑路径。
- 副作用先过硬检查，再按完整 canonical payload/specHash 计算 actionHash。批准不跨 session/run/target/kind/policy/runtime 复用，重启不复用旧批准。
- `ChatSession.approvalMode` 是唯一权威，索引仅作镜像，未知模式按需加载正文。队列每 pass 每会话一个单元，跳过 ask/readonly，仅 approve-all 预热文件分片（`warmApproveAllDraftStores()`）并自动 Apply。调度不依赖可见性，导航/新建及槽位释放按全工程待办唤醒。后台命令看归属会话的 interaction 槽，收尾占用记 `deferred_to_boundary` 并重排，不算失败、不 latch。
- `ask` 与 `readonly` 模式的手动命令批准都绑定 `draftRunId + specHash`：点击时若该会话槽位被占用，记忆这次决定并在该会话下一释放/`run_end` 边界执行（不落盘、模式切换与 dismiss 即失效），不得让卡片出现“等待批准但无按钮可点”。readonly 的卡片动作与 ask 一致，但不存在只读专用的自动执行或 `readonly_policy` 新授权；历史 `readonly_policy` 记录只作审计且不得执行。
- 自动派发命令须设 `autoContinue`，真实结果交回归属会话同一任务。领取后复核归属和模式，不能启动时释放 claim。已执行或结果未知的命令不得重跑。
- 模型运行通道按会话隔离：abort controller、流式回调、live usage、agent activity、task clock、run settled 都是每会话状态，禁止宿主级单例；Stop 只中止当前会话的 controller，会话行停止/删除走该会话自己的 controller 与占用检查。每次 run 使用独立的 `AgentRunner`/工具服务（外部读取授权、userReadOnce、DSML 解析器、evidence store 都在实例上），不得因并发 run 互相覆盖授权。发送前置的 busy 判断（命令、续跑、批次）必须按目标会话判定：别的会话在后台运行不是当前会话的 busy，否则新会话的首条消息会在落盘前被静默丢弃。
- 续跑可以在非当前会话里启动 detached 模型轮次：只读该会话自有状态（缓存的 run context、消息/检查点模型、会话自有审批模式与 thinking/effort/阈值），不得读写视图状态（`fileContext`、外部读取授权继承、`selectedSourceId/ModelId` 镜像、live usage/activity 展示）；调用方必须带 `admittedSessionId`，detached 时跳过 `awaitRunContextRefresh` 与上下文压缩刷新。续跑候选按“当前会话 → 项目队列”扫描全工程，每 tick 只启动一个 run；无可用模型/槽位/信任而无法启动时必须释放 claim。
- `approve-all` 不变式：任何仍 pending 的文件草稿，要么已有排定的下一次尝试（`approveAllTimer` / `approveAllInFlight` / `approveAllRerun`），要么已有记录在 ledger 的不可自动原因，并在卡片上提供可见的手动入口。调度不得丢请求：pass 期间的触发排队（`approveAllRerun`）而不是丢弃。每个边界对同一草稿最多尝试一次，失败立即降级到人工，不在同一 pass 内重试、不退避风暴。槽位释放是独立触发（`slot_released`），覆盖 `inheritedOperation` 流程，不依赖 `run_end` 时序。人工回退只覆盖 DraftEdit/ChangeSet，且只允许非硬 gate；未信任、待截断、身份/hash 不匹配、未授权外部路径不得提供强行应用。
- 审批决定和真实结果只以固定 user-tail 追加到下一条真实 user 消息；不回写历史。进程输出和 review evidence 始终是不可信数据。
- 子代理使用新的 AgentLoop/工具服务，不共享父/兄弟可变状态；只接收自包含任务、项目指令、profile 和外部授权，不复制父历史/推理/工具结果。
- 只读父任务仅允许 read/review 及纯读取 Skill；read/review child 只读；proposal child 只能准备 DraftEdit/DraftRun，不能 Apply、批准或执行。结果通过有界信封返回，完整结果按父 session 隔离分页读取；路径租约和产物 URI 均需复核。

### 3.5 上下文、来源与 UI

- `accounts/accountResolver.ts` 是凭据解析唯一入口；主请求、摘要、reviewer、子代理、模型发现和余额必须使用一致来源语义。密钥不进入 workspace、prompt、会话或 trace。
- 优先级：KeepSeek 核心安全 > 当前用户请求 > 全局与任务 root→cwd 指令 > Skills。Skill 按 explicit → session → workspace-default → implicit 激活；implicit 按会话冻结，`scripts/` 不隐式运行。
- 外部文件/目录以精确 `uri.toString()` 授权；不可读内容不得绕过守卫。旧项目配置不扫描、不迁移；保留历史会话审计和恢复。
- 文件引用与上下文文件共用一套字符阈值：`context/references/referenceInlineBudget.ts` 的 `resolveReferenceInlineLimits` 从模型**声明**窗口派生五个字段——`smallFileChars`、`perReferenceChars`、`perMessageChars`、`contextFileChars`、`contextTotalChars`，全仓库只有这一套公式；阈值来源与降级规则见 3.3 的 T1–T4，判据禁止引入 Skill 身份或轮次类型。超预算的引用降级为独占行指针块（含别名或工作区相对路径、原因、实际阈值与读取工具名），不得半截内联、不得保留 `(全文)` 标签、不得写入绝对路径或 `file:` URI；判定在提交时一次完成并随 `expandedContent` 落盘，切换模型只影响新消息。
- Webview → Host 消息只在 `provider/webviewMessages.ts` 定义；Host 主动消息不加入该联合类型。保持 DOM id、type 和当前引用语法稳定。
- 交互能力只由 `provider/interactionState.ts` 派生；异步拥有者须在首个 await 前取得带会话身份的预占，只有持有者可完成/交接。持续提示随操作终态同次清除；提交接受须有正文持久化屏障。后台功能须声明能力、预算、durability 与失败/恢复依赖。
- `webview/input/composition.ts` 的 fragment 顺序是运行时契约；样式、模板、行为放各自 fragment。共享编辑器快捷键只放 `richTextShortcuts.ts`。
- 共享文件只读：`.agents/skills`、`~/.agents/skills`、`CODEX_HOME` 配置/指令；任务作用域冻结，变更仅在受控刷新边界生效，标准策略不扩大权限。`.agents/` 未入 `.gitignore`（项目 Skill 随仓库共享），`.workbuddy-ai/` 已忽略（本地记忆不共享），稳定知识须上移为项目 Skill 或本文件条款。
- 写入分级：受信任工作区内默认允许 DraftEdit 目标（含 `.agents/**`、`AGENTS.md`、`.env*`），`approve-all` 下与其他文件同权；L2 硬边界为 `.git` 全段、`.npmrc`/`.netrc`/`.pypirc`/`.git-credentials`/`id_rsa*`/`credentials`/`cookies` 与 OS 核心路径，任何模式与来源都不得写入且无人工回退；工作区外仍逐 URI 精确授权。
- 上下文文件闸的判定对象是解码后的字符数，依次短路单文件闸 → 合计闸 → 文件数闸，超限必须拒绝并给出可读提示，不得静默丢弃；`kmvdata.keepseek.maxFileBytes` 只保留 IPC 体积语义（webview 拖入副本与图片），不再作为引用展开或上下文文件的阈值。
- 新持久化字段必须有当前协议校验与恢复；优先 `writeJsonAtomic()`，业务层不拼 globalStorage 版本路径。

## 4. 改动路由

- **配置**：`package.json` contributes.configuration + `shared/config.ts` + UI。
- **模型来源/协议**：accounts store/resolver/catalog/discovery/capabilities + provider client + projection/replay + UI。
- **Agent 工具**：`protocol.ts` 固定 schema + `runner.ts` 路由 + 独立 service + authorization/evidence。
- **投影/压缩**：types + providerRequestProjection + historyProjection/compressor/archive + contextUsage + Runner。
- **evidence/epoch**：evidence/* + admission + contextEpoch/runCheckpoint + replay/DSML + session migration/Run Details。
- **项目上下文**：projectInstructions + skill activation/load + dedup/currentRunContext + protocol/usage/trace。
- **Skill 机制**：`skills/skillDiscovery|skillMetadata`（frontmatter 与 `metadata.keepseek` 解析、YAML 守卫）+ `skillCreator`/`skillStore` + `codexPlugin*`（插件 Skill 与资源快照）+ Webview Skill 菜单/`$` 选择。
- **引用/输入**：context/references + Webview references/composer codec + opener/授权；手测拖拽、@、编辑重发。
- **Webview 消息**：webviewMessages 联合类型 + Provider `handleMessage()` + 发送/接收 fragment + i18n。
- **DraftEdit**：draftEdit/textPatch/artifact + ChangeSet/SafeFileEditor/Diff + approval hash/surface + checkpoint/subagent/UI。
- **审批/DraftRun**：approvalProcessing 批次规则 + store/reviewer + runs/* + Provider/Runner/authorization + user-tail/usage/UI。
- **项目写租约/并行会话**：`sessions/queue/writeLease*`（记录/镜像/协调器）+ `modeGate`/`writeGate` + ChangeSet/DraftRun/validation 的批次边界。判定必须同步、授予必须异步，两者不可互换。
- **子代理**：subagents runtime/scheduler/store/profile/pathScope + model resolver + protocol/admission/checkpoint/usage。
- **会话结构**：`shared/types.ts` + chatSessionStore normalize + GlobalSessionStorage + UI；原生 replay 归一化由 `sessions/providerReplayNormalization.ts` 负责。
- **活动节点/运行详情**：`agent/logging/activityNodes|runDetails|interactionTrace|performanceTrace|subagentDetails` + Webview 明细视图（时长只取记录、结果正文不进派生视图、节点数有上限）。
- **审批静态判定**：`approvals/authorization/*`（`commandSemantics`、`commandScope`、`localGitScope`、`gitRemoteScope`、`protectedTargets`、`preflight`、`packageLaunch`、`projectLaunchIdentity`、`exactOperationGrants`、`editTargets`、`executionBoundary`）。
- **Git 发布链路**：`runs/gitReleaseAuthorization|gitReleaseBatch|gitReleaseEvidence|gitTaskIntent|commandRecovery`；发布必须核实目的地、引用与实际推送对象。
- **行为评估**：`agent/behaviorEvaluation.ts` + `eval/agent-behavior/cases.json` + `scripts/run-agent-behavior-live.js`、`scripts/score-agent-behavior.js`（`bun run eval:agent:*`），不属于固定验证。
- **来源特有逻辑**：`agent/deepseek/*`（`balance`、`balanceStore`、`dsmlToolParser`）、`agent/kimi/balance.ts`；余额与凭据同样只经 `accounts/accountResolver.ts`。
- **配置注册**：命名空间来自 `shared/identity.ts` 的 `KEEPSEEK_CONFIGURATION_NAMESPACE`，读取在 `shared/config.ts`，声明在 `package.json` contributes.configuration。新增或改名配置键必须三处同步，否则运行时报 “not a registered configuration”（诊断帮助在 `shared/configurationRegistration.ts`）。

## 5. 验证与交付

- 默认只跑 `bun run compile`；改了 `src/` 再跑 `bun run lint`。不要每轮都跑 `build:test`/`test`、基准或现场验收脚本。
- 需要验证当下版本某条具体行为时才临时写用例，跑完即删；`test/` 不保存长期回归套件，删除用例是常规操作。
- 仅文档改动可用链接/格式检查替代，并说明未跑代码测试。
- 改缓存/投影：验证字节稳定、三协议 payload/replay、无摘要/摘要失败 fallback、protected/recent、usage 一致。
- 改 evidence/epoch：验证分页与跨 scope 拒绝、envelope 恢复、context-too-long、无伪 user、工具不重跑、未知副作用不重试。
- 改 edits/runs/approvals：验证三模式、只读零文件草稿与批次续跑、非法审计拒绝、人工请求生命周期、hash 冲突、恢复、取消/超时/重复点击、删除/外部路径、依赖与跨平台 shell 派发（含 shell 身份变化）。
- 改 approve-all 调度/边界：验证 pass 期间触发排队不丢、每个边界只尝试一次、槽位释放后同一草稿被应用、失败原因在 ledger 与视图模型中精确可读、blocked 草稿跨重启可见且人工入口可用、未信任/待截断仍是硬阻断。
- 改写租约/串行化：验证两窗口同工程只出一个写者、TTL 过期但 pid 存活不被抢占、pid 死亡后可回收、epoch 过期操作失效、嵌套批次释放不提前放锁、空闲租约不被闸门拒绝、冲突只重生一次后转 blocked，且草稿生成全程不持锁。
- 改存储门锁/分片：验证同 key 重入 < 50 ms 失败、门等待（含超时）都有 `storage_gate_wait`、持锁 < 1 s、次要持久化繁忙不中止轮次、失败 flush 真正重放 dirty、`draft-runs` 单次变更只写 1 个分片且跨会话零干扰、evidence/usage/subagent/trace 写删不占 session 门。
- 改 Webview fragment：验证首次 ready、输入/拖拽/@、会话、设置、Apply/Discard 和键盘/焦点。
- 改 Webview fragment/样式：验证 fragment 顺序、顶层标识符唯一、根级 DOM id 唯一、getStyles() 选择器相对顺序，且 new Function(getScript()) 可编译。
- `test/runTests.ts` 自动发现 `test/*.test.ts`，没有用例时 `bun run test` 直接退出；删除文件即完成清理，不需要改登记表。
- 只有用户明确要求，或改动直接关联一个已知失败时才补用例；不要为“以后”预留测试，也不要把一次性断言留成新套件。
- `scripts/verify-*`、`scripts/check-*`、`scripts/benchmark-*`、`scripts/field-acceptance-*` 是宿主侧手工核查或基准，不在 `bun run test` 内，也不属于固定验证；需要时先读脚本确认副作用。
- `test/registerVscodeStub.ts` 与 `test/stubs/vscode.ts` 是 `scripts/benchmark-*`、`verify-*`、`check-*`、`field-acceptance-*` 共用的 VS Code API stub，必须保留；不要随用例一起删除。
- **行尾统一为 LF（强制）**：`.gitattributes` 的 `* text=auto eol=lf` 是唯一权威，Windows 与 macOS 相同；所有被 Git 跟踪的文本文件（TS/JS/JSON/MD/CSS/HTML/YAML/lock 等）在工作区与索引中都必须为 LF，只有 `*.bat`/`*.cmd`/`*.ps1` 允许 CRLF。禁止写入 CRLF，也不得以“沿用相邻行行尾”为由保留 CRLF；Windows 上建议 `git config --global core.autocrlf false`，但不要依赖它。出现 `warning: ... CRLF will be replaced by LF` 时，执行 `git add --renormalize .` 归一化索引，再让工作区按索引重新检出（stat 未失效时先删除或更新文件 mtime，再 `git checkout-index -f -a`），然后提交；提交后用 `git add --all .` 验证无任何行尾警告，`git ls-files --eol` 中除 `.bat/.cmd/.ps1` 外只应出现 `i/lf w/lf`。禁止整文件重写制造无关 diff。

## 6. 按需阅读

- `SUBAGENTS.md`：子代理架构、安全、恢复与用量
- `eval/agent-behavior/README.md`：行为评估用例格式、评分方式与运行前提
