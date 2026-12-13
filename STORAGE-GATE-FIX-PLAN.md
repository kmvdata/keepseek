# 执行文档：根治 `Storage gate is busy; retry cleanup later` 导致的 Agent 轮次中止（v2）

> **本文件用途**：整体交给一个全新 AI 会话执行。它自带已核实事实、目标设计、实施顺序与验收标准，不需要任何对话上下文。
> **本文件是临时执行计划**：DoD 全部勾选后删除它，稳定结论上移到 `AGENTS.md`（见 P6）。
> **版本**：v2（2026-12-13 重写）。旧版基于 commit `a73be6c7` 与 macOS 环境，有 10 处事实需要修正，见 §0.2。**旧版结论不要继续沿用。**

---

## 0. 执行者须知

### 0.1 环境与基线

| 项 | 值 |
|---|---|
| 工作区 | `D:\Projects\keepseek`（Windows） |
| 分支 | `develop` |
| 核实基线 | `b1e34b42d32d8cc9f8a946c637130991b3159910`（旧版基线 `a73be6c7` 之后 2 个 commit，只改了 webview 审批 UI，**未触及任何存储代码**） |
| 扩展版本 | `package.json` → `0.5.5` |
| 行号可信度 | 本文行号都在 `b1e34b4` 上逐条核实过；动手前用 `grep` 工具重定位，**不要盲信行号** |
| 真实数据 | **本机就是事故机**：`C:\Users\kermit.mei\AppData\Local\com.kmvdata.keepseek`（旧版以为读不到）。可**只读**测量；任何实验必须先复制到系统临时目录 |
| 工具约束 | 本机 `rg` 不在 PATH；在会话里用 grep 工具，在脚本里用 `node`/PowerShell 自带能力 |

### 0.2 旧版（v1）必须推翻/修正的 10 处

| # | 旧版说法 | 实际情况 |
|---|---|---|
| 1 | “卡住的不是 `session:<id>` 门，是 `associated-store:*`” | **无法证明**。门锁超时时**根本不发观测**（observer 在 `await` 成功后才调用），栈里只有 `withGate`←`withSessionIdGate`，而 `withSessionIdGate` 同时服务 `session:*`、`associated-store:*`、`plan-handoff:*`。三条路径都必须修。 |
| 2 | `change-sets` 稳态只有全量快照 | 已有三条增量写路径（`persistJournalIncremental` `:1322`、`persistRuntimeChangeSetIncremental` `:1364`、`persistTerminalHistoryIncremental` `:1398`）。真正的问题是 `schedulePersist`（`:1277`，十余处调用）仍走 `writeShardedSnapshot`，且全量快照里夹着**非写工作**。 |
| 3 | 门内非写工作只有墓碑读取/路径校验 | 漏了 **artifact GC 在门内执行**（`garbageCollectArtifacts`，`:1619`→`:1624`，扫描 checkpoints 目录 + 逐条读分片 + 删 blob）。 |
| 4 | 只有 store 级长持锁 | 漏了 **session 门内递归删除整个对象目录**（`SessionObjectStore.deleteObjects()` `:353`，被 `globalSessionStorage.ts:896` 在 `withSessionGate` 内调用）。本机 `chat-sessions` 有 **81,917 个文件 / 1.6 GB**。 |
| 5 | 只有检查点一条中止链 | 漏了 **第二条链**：evidence/usage/subagent/trace 写全部走 `session:<id>` 门，任一门超时都被包成 `ToolEvidencePersistenceError('storage_failure')`（`agent/evidence/store.ts:418`–`:432`、`:485`–`:488`）→ `runner.ts:2251`–`:2253` 直接 `throw` → 中止。 |
| 6 | 未涉及 approve-all | 漏了**同一故障的第二种后果**：`approve_all_gate: preflight_failed, reason: "Storage gate is busy; retry cleanup later"`（2026-12-12 23:07:32.853 与 23:08:03.436，相隔 31.6 s ≈ 一个门锁 deadline），且 `busy` 被并入 `preflight_failed` 成为**永久降级**（不再自动应用，也不弹重试）。 |
| 7 | `draft-runs` v2 = `index.json` + runs + outputs | 新方案否决：`index.json` 仍是**跨会话共享文档**，仍需一把全局门，跨会话耦合照旧。改为 **per-session 分片、无共享文档、无全店锁**（§4.1）。 |
| 8 | 事故数据在外地、不可访问 | 就在本机，可只读测量（§1.8）。 |
| 9 | `ChangeSetStore.flush()` 的问题只是“把别人的错误抛给当前调用方” | 还有更严重的：它 `do…while` **等整条共享 `persistenceQueue` 排空**，即别的会话（同进程）一个慢操作就能把本会话检查点拖住 30 s。 |
| 10 | P1 用“进程内前置串行化”解决自锁 | 单独加进程内队列会把**自锁变成永久挂起**，反而更糟。必须同时用 `AsyncLocalStorage` 做**重入检测并立即失败**（§4.4）。 |

### 0.3 每步的固定动作

1. 先按 §1 的证据表确认位置，再动手；行号可能漂移。
2. 只改本方案范围；不顺手改风格、不重构无关模块。
3. `bun run compile`；改了 `src/` 再 `bun run lint`。
4. 需要验证当下行为时写临时用例到 `test/*.test.ts`（`test/runTests.ts` 自动发现），**验完即删**；探针脚本放临时目录或已忽略的 `out-test/`，不得在仓库内留 `.tmp-*`。
5. 汇报用 §11 模板，必须区分“已改/已跑/未验证”。

### 0.4 禁止的“修复”方式

- ❌ 把 `30_000` 调大（`:308`/`:314`），或给门锁加 TTL / 心跳 / 抢占活着的持有者（违反 `sessionDeletionAuthority.ts:66`–`:69` 的约定：只有 `ESRCH` 可回收参与者）。
- ❌ 在跨进程门内 `sleep`、轮询、等别的写者、扫目录、删目录树。
- ❌ “任何异常都重试”的全局兜底；只有 §3.3 列出的**瞬时错误**可重试，且有次数上限。
- ❌ 让 UI / 审批模式吞掉真实 I/O 故障，或为了绕开锁关闭墓碑校验。
- ❌ 修改 `actionHash`、审批模式语义、项目写租约（`sessions/queue/writeLease*`）、L2 硬边界、`SafeFileEditor` 复核链、evidence/epoch 语义。
- ❌ 引入旧扩展/旧账号/旧协议的 fallback、双写、迁移桥（**本方案唯一例外**是 P4 里的同版本格式升级，需 §0.5 第 1 条获批）。
- ❌ 把主状态（session 分片）的失败降级为“稍后再说”。主状态失败必须 fail-closed，只允许**有界重试**。

### 0.5 动手前需要仓库主人确认的决定

> **P0–P3 不依赖这些确认，可以直接开工**（它们只改错误分类、观测与临界区范围，不动任何磁盘格式）。P4 的迁移与 P5 的索引语义需要第 1、5 条获批。

1. **`draft-runs` v1 → v2 一次性升级**：读旧 `draft-runs.json` → 写 v2 分片 → 旧文件改名 `draft-runs.v1.imported`，此后永不读写。`AGENTS.md` 写着“只支持当前格式、不做迁移桥”，所以这是**例外**，必须显式获批。若不批准，替代方案是“丢弃旧命令历史（仅 4 条 pending 会变成不可见）”，需接受该数据损失。
2. **新增 trace 事件名** `storage_gate_wait` / `storage_gate_hold` / `storage_persist_deferred`（字段已列入 `performanceTrace.ts` 白名单）是否接受。
3. **`AGENTS.md` 增补条款**（§3.3 存储门锁契约 + §5 验收项）是否接受。
4. **错误文案变更**：把 `Storage gate is busy; retry cleanup later` 换成带 gate 身份与毫秒数的类型化错误（`src/` 内无 i18n/UI 依赖，只有两个抛出点 + 注释）。
5. **`MAX_DRAFT_RUN_HISTORY=500` 语义微调**：由“全局硬上限”改为“每会话上限 500 + 启动期全局收敛到 500”（§4.1）。行为差异仅在“同一时刻超限”的瞬间。

---

## 1. 已核实证据（基线 `b1e34b4`）

> 判定列：✅ = 与旧版一致；⚠️ = 旧版存在但描述不准，已按实际改；➕ = 旧版未记录。

### 1.1 门锁原语（`src/sessions/sessionDeletionAuthority.ts`，共 321 行）

| 位置 | 事实 | 判定 |
|---|---|---|
| `:314` | `if (Date.now() > deadline) throw new Error('Storage gate is busy; retry cleanup later');` —— `src/` 内**唯一**抛出点，无 i18n / UI 依赖。 | ✅ |
| `:300` | `throw new Error('Storage gate ownership cannot be verified: ' + …)` —— 第二条未类型化的异常源（`observe()` 20 次重试后）。 | ✅ |
| `:256`–`:320` | `withGate(key: string, work)`：跨进程 Lamport bakery。`GATE_OBSERVE_ATTEMPTS=20`、`GATE_OBSERVE_BACKOFF_MS=5`、deadline 硬编码 `Date.now()+30_000`（`:308`）、退避 10→200 ms。**同进程不自串行**：两个同 key 调用在 bakery 里排队，嵌套即自锁至超时。 | ✅ |
| `:61`–`:63` | `type GateWaitObserver = (sessionId: string, gateWaitMs: number) => void`；`:84` 在 `await` **成功后**调用。因此：**超时不留任何观测**；`associated-store:*` / `index:*` / `manifest` 的等待被记成假 `sessionId`。 | ➕ |
| `:79`–`:90` | `withSessionIdGate(sessionId)` / `withIndexGate` / `withManifestGate` 全部落到 `withGate('<prefix>:<name>')`，key 只是字符串。 | ✅ |
| `:257` | `root.scheme !== 'file'` 时退化为进程内 `withStorageCoordinator`，不存在 30 s 门问题。**本方案只针对 `file:` 存储。** | ✅ |
| `:66`–`:69` | 头注释：无 TTL、无心跳、只有 `ESRCH` 回收；index/manifest 门不得与 session 门同时持有。 | ✅ |

### 1.2 全部 gate key 与调用点（不是 5 个，是 9 类）

| key | 调用点 | 门内做什么 | 风险 |
|---|---|---|---|
| `session:<id>` | `sessionObjectStore.ts:276`；`evidence/store.ts:240`、`:487`；`usageLedgerStore.ts:67`、`:200`；`subagents/store.ts:437`、`:462`；`interactionTrace.ts:269`；`performanceTrace.ts:47`；`sessionDeletionAuthority.ts:143`、`:181`、`:199` | 整会话重编码 + 对象写 + manifest 落盘；evidence/usage 每次工具调用；删除时**递归删对象目录** | ⚠️ 高频且工作量大；超时→evidence 写失败→轮次中止（链 B） |
| `associated-store:draft-runs` | `draftRunStore.ts:1277`、`:1361` | 读整个 `draft-runs.json` → 合并 → 两条 `withoutDeletedSessions` 墓碑扫描 → 序列化 → 全量重写（实测 1.26 MB） | ⚠️ 主因之一 |
| `associated-store:change-sets` | `changeSetStore.ts:1428`（所有入队持久化）、`:1941`（删会话整段） | 全量快照或增量写；**外加 artifact GC**；**外加 30 s settle 轮询**；删除时全目录扫描 + 逐条删除 | ⚠️ 主因之二 |
| `associated-store:queue` | `queueStore.ts:112`（`withOrderLock`） | 单文件 CAS；但 `queueService.ts:184` 会在**持队列锁时获取 session 门**（锁嵌套 queue→session） | ⚠️ 一个会话的慢门会拖住整个工作区的队列锁 |
| `associated-store:write-lease` | `writeLeaseStore.ts:140`（acquire/save/renew/release/force） | 单文件 CAS，**短**；心跳 5 s、TTL 30 s（`writeLease.ts:58`、`:60`）。`renew` 失败只丢心跳不丢锁（`writeLeaseRegistry.ts:322`–`:326`），且回收要求“TTL 过期 **且** pid 已死”（`writeLease.ts:95`–`:104`），所以门锁繁忙不会导致抢占 | ✅ 相对安全 |
| `associated-store:history-cleanup:<op>` | `sessionHistoryCleanup.ts:191` | 单操作 journal 原子写 | ✅ |
| `index:<workspaceKey>` | `globalSessionStorage.ts:586`（每次会话保存都写索引）、`:901` | 读索引 → 逐个墓碑过滤 → 重写整个工作区索引 | ⚠️ 每会话保存都触发；工作区会话越多越慢 |
| `manifest` | `globalSessionStorage.ts:604` | 读每个工作区索引后重写 manifest | ✅ 去抖 |
| `plan-handoff:<hash>` | `globalSessionStorage.ts:709` | 包裹整个 handoff 工作（时长未知） | ❓ 需在 P1 里补 hold 遥测 |
| `session:<id>`（trace 首次归属） | `performanceTrace.ts:47` | 写 owner index + sidecar | ✅ 见 §1.7 缺陷 |

### 1.3 ✱ `draft-runs`（`src/runs/draftRunStore.ts`，共 1803 行）

| 位置 | 事实 | 判定 |
|---|---|---|
| `:50` | `MAX_DRAFT_RUN_HISTORY = 500` | ✅ |
| `:113` | `storageUri = joinPath(globalStorageUri, 'draft-runs.json')` —— **单文件、`version:1`、含 `draftRuns` + `batchDisplays`** | ✅ |
| `:683` | `flush() { await this.persistNow(); }` —— **无脏检查、无条件全量写** | ✅ |
| `:1301`–`:1318` | `recordOutput()` 追加输出后 `schedulePersist()` | ✅ |
| `:1325`–`:1334` | `schedulePersist()` = 250 ms 去抖 → `void this.persistNow()`：**命令输出期间每 250 ms 一次全量读写** | ✅ |
| `:1336`–`:1384` | `persistNow()`：读全文件 → 排序 → `retainDraftRun` 裁剪 → 合并 → 门内两次 `withoutDeletedSessions`（`:1372`、`:1378`，按 sessionId 逐个读墓碑）→ `writeJsonAtomic` 全量重写（`:1379`）→ **整段在 `associated-store:draft-runs` 门内**（`:1361`） | ✅ |
| `:1386`–`:1389` | `persistDispatchState()` 把任意错误包成 `DraftRunPersistenceError`（派发前强语义，**必须保留**）。注意：包一层后**类型丢失**，判定瞬时错误必须走 `cause` 链。 | ➕ |
| `:342` | `loadSession()` 是空实现（stub）——per-session 分片改造可以直接复用这个钩子 | ➕ |

### 1.4 `change-sets`（`src/edits/changeSetStore.ts`，共 2063 行）

| 位置 | 事实 | 判定 |
|---|---|---|
| `:150`–`:157` | `flush()`：`do { pending = this.persistenceQueue; await pending } while (pending !== this.persistenceQueue); if (this.persistenceError) throw this.persistenceError;` —— **等整条共享队列排空 + 抛别人的错误** | ⚠️ 跨会话 in-process 耦合 |
| `:1277`–`:1284` | `schedulePersist()` → `enqueuePersistence(captureShardedSnapshot + writeShardedSnapshot)`；`:1286` `persistShardedNow()` 同理。调用点十余处（`:185`、`:205`、`:403`、`:427`、`:756`、`:776`、`:806`、`:873`、`:903`、`:913`、`:1244`、`:1605`） | ✅ 但见 §0.2 #2 |
| `:1436`–`:1489` | `writeShardedSnapshot()`：门内重写**全部** runtime/history/checkpoint 分片 + 索引 | ✅ |
| `:1427`–`:1434` | `enqueuePersistence()` 每操作都包 `withAssociatedStoreGate(root,'change-sets', …)`；失败写 `this.persistenceError` | ✅ |
| `:1619`–`:1624` | **artifact GC 也走 `enqueuePersistence` → 在门内**；`garbageCollectArtifacts()` `:1633`–`:1672` 扫描 checkpoints 目录、逐条读 runtime 分片、删 blob | ➕ |
| `:1940`–`:1989` | `deleteStoredChangeSetsForSession()` 整个函数体在门内：`assertManagedStoragePath`（逐段 lstat）→ settle → `collectOwnedChangeSets`（遍历 runtime/history 全目录）+ 逐条 checkpoint 身份校验 → 写索引 → 逐条删除分片 | ✅ |
| `:2016`、`:2017` | `SETTLE_WINDOW_MS = 30_000`、`SETTLE_PASS_MS = 100` | ✅ |
| `:2027`–`:2055` | `settleOwnedChangeSetsForDeletion()`：**在门内**每 100 ms 重扫该会话所有 runtime 分片，最多 30 s。**结算窗口 = 门锁 deadline，任何并发写者必然超时**（确定性缺陷） | ✅ 结论升级 |
| `:1512`–`:1556` | `reconcileShardedIndex()` 启动时扫描 runtime/history 目录补索引缺失项 → **索引事实上已是“目录为真、索引为缓存”** | ➕ 这是 P5 低风险的依据 |

### 1.5 ✱ 中止放大链（三条，都落到 `storage_failure`）

| 链 | 位置 | 事实 |
|---|---|---|
| **A. 检查点** | `provider/KeepseekChatViewProvider.ts:8880` `saveAgentCheckpoint`；`:8958` `if (draftEdits.length) await this.changeSets.flush()`；`:8967` `if (draftRuns.length) await this.draftRuns.flush()`；`:8969` `await this.sessionStore.persist('agent_checkpoint')` | 三次串行 await，任一抛错即整轮失败 |
| **A′** | `agent/runner.ts:484`–`:504` `persist()`；`:503` `catch { cp.status='blocked'; cp.stopReason = …'storage_failure'; cp.error=…; controller.abort(error); throw error }` | **无重试、直接 abort** |
| **A″** | `runner.ts:592`–`:594` `storage_failure` 置 blocked 且**不再 persist**；`:2251`–`:2253` 工具循环遇 `storage_failure` 直接 `throw` | — |
| **B. 证据** | `agent/evidence/store.ts:422`–`:431`：`writeJsonAtomic` 失败 → `ToolEvidencePersistenceError('storage_failure', …)`；`:485`–`:488` 一切 evidence 写都在 `withSessionIdGate` 内 | **任何工具调用**都可能因 session 门繁忙而中止轮次 |
| **C. 派发/审批** | `provider:3842`–`:3860` `applyChangeSetUnattended` 先 `acquireSessionUse`（`:3851`）——它内部持队列锁再取 session 门（`queueService.ts:184` → `chatSessionStore.ts:194` → `sessionObjectStore` 门）；门锁超时落到 `:3859` `refuse('busy', …)`；`:7732`–`:7743` 把 `busy` 归入 `preflight_failed` → `noteApproveAllStop` + `warnApproveAllBlocked`（**终态，不重试**） | 与 12-12 23:07/23:08 两条相隔 31.6 s 的 `preflight_failed` 完全吻合（两次 pass 各撞一次 30 s 门锁超时） |

### 1.6 停止/删除/截断路径上的裸 flush（同源风险）

`provider:873`–`:874`（Stop）、`:9441`–`:9446`、`:9479`–`:9480`（历史截断）直接 `await changeSets.flush(); await draftRuns.flush();`，无分级。删除会话：`draftRunStore.ts:1271`–`:1286`、`changeSetStore.ts:844`–`:851`。

### 1.7 已确认的独立缺陷：`performanceTrace` 的 owner key 字面量

`src/agent/logging/performanceTrace.ts:45`、`:49`（原文）：

```ts
const gateCommit = owner.root.scheme === 'file' && !ownedRuns.has("${owner.sessionId}:${runId}");
if (gateCommit) {
  await authority.withSessionIdGate(owner.sessionId, async () => {
    await commitOwnership();
    ownedRuns.add("${owner.sessionId}:${runId}");
  });
}
```

双引号而非反引号 → key 恒为字面量 `"${owner.sessionId}:${runId}"`。后果：同进程**只有第一次** trace 提交 owner 记录，其余 run 不写 `.owner.json`，删除回收时成为 unverified source。判定：**仍存在**。

### 1.8 实测数据（本机真实数据 + 历史 trace，2026-12-13 采集，只读）

存储根：`C:\Users\kermit.mei\AppData\Local\com.kmvdata.keepseek`

| 项 | 实测值 | 用途 |
|---|---|---|
| `draft-runs.json` | **1,325,140 B**；`draftRuns` **234** 条；`batchDisplays` 6；distinct sessionId **46**；`pending` 4 条；输出正文合计 **765,440 字符（≈58% 的文件体积）** | §4.1 的规模依据：46 个会话共用 1 个文件、每 250 ms 全量重写 |
| `change-sets/v4` | `index.json` 40 KB；`runtime` 117 个 / 1.63 MB；`checkpoints` 297 个 / 0.94 MB；`history` 2 个 = **419 个小 JSON** | 全量快照一次 ≈ 419 次写临时文件 + rename |
| `session-deletions/v1/gates` | **101** 个 key 目录 | 门 key 的基数 |
| `session-deletions/v1/deleted` | 不存在（无墓碑） | 事故与 reclaim 无关 |
| `chat-sessions` | 81,917 个文件 / 1.6 GB | §1.2 `deleteObjects()` 在 session 门内的代价 |
| `interaction-logs` | 1,104 个文件 / 1.2 GB | trace 规模 |
| 事故现场 | `2026-12-12T18:47:54` run：`18:48:18.349 creating_draft_edit` → `18:48:48.829 run_error`，**正好 30.0 s**，`stopReason: storage_failure`，栈 `withGate ← withSessionIdGate`（`keepseek.keepseek-0.5.5`） | 主症状 |
| 同类现场 | `2026-12-12 23:07:32.853` 与 `23:08:03.436`：`approve_all_gate: preflight_failed, reason:"Storage gate is busy; retry cleanup later"`（相隔 31.6 s） | 链 C 的实证 |
| 正常门等待 | 12-11～12-13 全部 trace 里 `storage_session_gate` **≥500 ms 共 10 次，最大 2,219 ms**；`associated-store:*` 从未出现在日志里（因为超时不上报、成功也被记成假 sessionId） | 门等待并非罕见；观测缺口 |
| 正常检查点成本 | 单个 run 内 50 次 `checkpoint_store`：p50 **72.6 ms**、max 118 ms；85 个 trace 文件里的最大值 **388 ms**（33 KB） | 主状态本身不慢 → 事故是**长持有者**造成的排队 |

---

## 2. 根因（重写）

| # | 根因 | 证据 |
|---|---|---|
| **R1** | **一个 store 一把跨会话锁**：`draft-runs` 46 个会话共用 1 把锁 + 1 个 1.26 MB 文件；`change-sets` 全部会话共用 1 把锁。任何会话/窗口的长写都让其他会话排队到超时。 | §1.2、§1.8 |
| **R2** | **门内工作量过大**：整库读-合并-墓碑扫描-序列化-全量重写；409 个小 JSON 的全量快照；整目录扫描；逐段 lstat。 | §1.3、§1.4 |
| **R3** | **门内做非写工作**：artifact GC（`:1619`）、settle 轮询最长 30 s（`:2027`）、session 门内递归删对象目录（`globalSessionStorage:896`）。**结算窗口 = 门锁 deadline**：这不是概率问题。 | §1.4、§1.2 |
| **R4** | **失败语义过重且归属错误**：门锁超时被当成 `storage_failure` 中止轮次；次要持久化（草案/命令历史索引）与主状态同罪；evidence 写失败（链 B）同样中止；`storage_failure` 在 `recoveryBlocker()`（`runCheckpoint.ts:435`）里是**不可恢复终态**，用户只能重发。 | §1.5 |
| **R5** | **跨会话 in-process 耦合**：`ChangeSetStore` 单实例共享队列，`flush()` 等整条队列且抛别人的错误；`approve-all` 的 busy 被永久降级。 | §1.4、§1.5 |
| **R6** | **不可观测**：超时不上报、key 不带身份、`associated-store` 记成假 sessionId；事故栈无法定位持锁者。 | §1.1、§1.8 |

**一句话**：锁的粒度跟“数据归属”不匹配，临界区包住了整个 store 的工作，而失败又被当成不可恢复的存储故障。三件事必须一起改。

---

## 3. 目标设计与不变式

### 3.1 不变式

| # | 不变式 |
|---|---|
| **I1** | 只支持当前格式；不做双写、不做 fallback 桥。唯一例外是 P4 的同版本格式升级（需 §0.5-1 获批）。 |
| **I2** | 所有落盘仍是「同目录临时文件 + rename」原子提交；损坏只隔离不删除；I/O 失败不当作损坏。 |
| **I3** | 删除墓碑仍是唯一逻辑删除权威；写记录前复核墓碑；物理回收前按记录状态结算。**门锁不是墓碑的替代品。** 允许“墓碑已提交后仍出现孤儿记录”，但必须由启动期 sweep 收敛，且孤儿永不可见。 |
| **I4** | 活着的进程永不被抢占（无 TTL、无心跳判死）；只有 `ESRCH` 可回收参与者。 |
| **I5** | **锁粒度 = 数据归属**：写互不相关的记录不得共用一把跨进程门。新调用点必须能说清“我在保护哪一份共享可变文档”。 |
| **I6** | **门内禁止** `sleep` / 轮询 / 扫描 / 删目录树 / 等别的写者。需要等待的流程必须拆成「短门 → 门外等待 → 短门复核」。任何单次持锁 **> 1 s 视为缺陷**，> 2 s 在测试中失败。 |
| **I7** | 门锁的“忙”是**可重试的瞬时状态**，不是存储故障。只有真实 I/O 故障（EACCES/ENOSPC/损坏/校验失败）才可 fail-closed。 |
| **I8** | **主状态会话分片**写入失败仍 fail-closed（允许有界重试，不允许无限延后），因为从滞后的检查点恢复会破坏“已完成工具不得重跑”。 |
| **I9** | **次要持久化**（change-sets / draft-runs / queue / history-cleanup / manifest / trace）的繁忙**永不中止模型轮次**；它只延后“可操作性”，不延后“轮次连续性”。 |
| **I10** | 对外契约不变：审批模式、`actionHash`、写入复核、项目写租约、evidence/replay 语义、`persistDispatchState` 的“派发前必须落盘”。 |
| **I11** | 同一进程不得在同一 key 内再次进入同一 key（bakery 非重入）。新增调用点必须自查；用重入检测**立即失败**，不得静默等到 30 s。 |
| **I12** | 可观测性：任何门等待（成功/超时）、任何 > 1 s 的持锁、任何延后持久化都必须留下结构化事件，且能回答“哪个 key、等了多久、谁在持有”。 |

### 3.2 三类持久化与其失败语义

| 类别 | 例子 | 能不能中止轮次 | 处理 |
|---|---|---|---|
| **主状态** | 会话分片 + 工作区索引（`sessionStore.persist`） | **能**（fail-closed） | 最多 3 次重试（退避 250/750/2000 ms，总等待 < 3 s）；仍失败 → `storage_failure`，文案区分“存储繁忙”与“存储故障”，草案保留在卡片 |
| **次要持久化** | `change-sets`、`draft-runs`、`queue`、`history-cleanup`、`manifest`、trace | **不能** | 瞬时错误 → 记入延后台账 + 退避重试（1/2/4/8/15/30 s，上限 8 次）；真实 I/O 错误 → 仍抛给调用方（因为磁盘坏了主状态也保不住） |
| **派发前审计** | `DraftRun` 派发前落盘、ChangeSet `prepared` journal | **不能立刻中止，但也不许执行** | 先把瞬时错误重试一次；仍忙 → 保持 `pending`、给出可重试原因（`storage_busy`）并安排下一次尝试，**不得**标记成永久人工原因 |

### 3.3 错误分类（唯一入口 `src/shared/storageErrors.ts`）

```ts
export class StorageGateBusyError extends Error {          // 可重试
  readonly name = 'StorageGateBusyError';
  constructor(readonly gate: GateKey, readonly waitedMs: number,
              readonly participants: readonly GateParticipant[]) { … }   // GateParticipant = { pid, ticket, ageMs }
}
export class StorageGateUnverifiableError extends Error {  // 可重试（快照竞争）
  readonly name = 'StorageGateUnverifiableError';
  constructor(readonly gate: GateKey, readonly detail: string) { … }
}
export function isStorageGateBusy(error: unknown): boolean;         // 走 cause 链，按 name + instanceof 双判
export function isStorageGateUnverifiable(error: unknown): boolean;
export function isTransientStorageError(error: unknown): boolean;   // busy | unverifiable
export function describeStorageError(error: unknown): string;       // 给 UI/审计的可读文案
```

**必须查 `cause` 链**：`DraftRunPersistenceError`（`draftRunStore.ts:57`）与 `ToolEvidencePersistenceError`（`evidence/store.ts:26`）都会包一层，直接 `instanceof` 会漏判。

---

## 4. 目标设计

### 4.1 `draft-runs` v2：per-session 分片（无共享文档、无全店锁）

```
globalStorage/draft-runs/v2/
  sessions/<sha256(sessionId)>.json    # 该会话的全部 DraftRun（含被截断的 head/tail 输出）+ batchDisplays
```

（原子提交仍由 `writeJsonAtomic` 在**同目录**写 `.keepseek-<uuid>.tmp` 再 rename；不要自己拼临时文件名。）

- **没有 index**、没有全局文件：跨会话零共享，写会话 A 绝不碰会话 B。
- 写入语义保持今天的“读-合并-裁剪-写”，但只在**该会话的分片**内：
  1. 取 `associated-store:draft-runs:<sessionHash>`（短门）；
  2. 门内复核墓碑（只查本会话）；
  3. 读本会话分片 → 按 `id` 合并内存记录（last-writer-wins，与今天一致）→ 裁剪 → `writeJsonAtomic`；
  4. 释放。
- **一次状态变更 = 1 个文件写**（单条记录 + 该会话的 batchDisplays）。按本机实测推算，单次写的典型体积从 1.26 MB 降到 ~27 KB（1.26 MB / 46 会话）。
- 输出流式（`recordOutput` → 250 ms 去抖）：仍然只写本会话分片。若某会话分片超过 **8 MiB**，按“最旧的终态 run 优先”裁剪后再写（`pending`/带 `dependency`/`running` 永不裁剪，沿用 `retainDraftRun` 的保留规则）。
- 上限语义：**每会话 500 条**（`MAX_DRAFT_RUN_HISTORY`）；启动期做一次全局收敛（超过 500 条时删最旧终态记录，只重写受影响的会话分片，best-effort）。见 §0.5-5。
- `initialize()` 加载**全部分片**（实测 46 个、合计约 1.26 MB，与今天读一个文件的数据量相同），从而保持 `toWebviewState` / `hasPendingForSession` / `get` 等同步 API 不变。`loadSession(sessionId)`（现在是 stub，`:342`）保持幂等空实现即可；**只有当分片数或总体积超过启动预算时**（例如 > 200 片或 > 32 MB）才改为按需加载，并复用 `provider:5297` 与 `warmApproveAllDraftStores()`（`provider:7650`）这两个现成的异步钩子。
- 删除：`deleteSession()` = 取本会话短门 → 复核墓碑 → 删分片文件；不再读-改-写整库。
- 迁移：见 P4 的「迁移步骤」。
- 必须同步修改的邻居：
  - `hasSessionHistory()`（`:1267`）：分片存在且含本会话记录即 true；
  - `sessions/sessionAssociatedDataCleanup.ts:58`：`['draft-runs.json']` → `['draft-runs']`；
  - `sessionHistoryCleanup.ts:627` 的 `SAFE_REASON_STORES` 无需改（按 store 名）。

### 4.2 `change-sets`：增量写 + 派生索引 + 三段 reclaim + GC 移出门

布局不变（`index.json / runtime / history / checkpoints`）。改三件事：

1. **稳态只写脏分片**：`schedulePersist()` → `flushDirty()`：按 `id` 收集脏集，只写脏的 runtime/history 分片与受影响 checkpoint（复用现有 `persistRuntimeChangeSetIncremental` / `persistTerminalHistoryIncremental` 的形状）。`writeShardedSnapshot()` 只留给启动期 / 显式修复 / 索引重建。
2. **索引是缓存，不是权威**：索引写不再持跨进程门（`reconcileShardedIndex()` `:1512` 已经在启动时用目录校正索引，`collectOwnedChangeSets()` `:1997` 也用目录扫描，删除正确性不依赖索引）。同一进程内仍由 `persistenceQueue` 串行；跨进程竞争按“后写者胜 + 下次加载校正”收敛。`hasStoredChangeSetsForSession()` 返回 false 时，额外做一次目录级复核（只在“即将删除历史”的低频路径上）。
3. **reclaim 拆三段**（消除 R3 的确定性超时）：

```
① 短门 associated-store:change-sets:<sessionHash>
     assertManagedStoragePath → 读索引 → 写 reclaim 标记 reclaim/<sessionHash>.json {operationId, startedAt}
     → 退出。不删任何记录。
② 门外：settleOwnedChangeSetsForDeletion（保留 30 s 上限，但此时不持任何门）
③ 短门：复核标记仍属本次 operationId → 复核墓碑 → 提交索引 → 删分片 → 删标记
```
   断言：`SETTLE_WINDOW_MS + 单次写耗时 < gateDeadline`，且 settle 阶段持门时间 = 0。

4. **artifact GC 移出门**：`garbageCollectArtifacts()` 不再包在 `enqueuePersistence` 里，改为“进程内独占 + 自己的短门只保护索引读取”，并保持 `activeEditOperations` 中止语义。

### 4.3 session 门的非写工作移出

| 现状 | 目标 |
|---|---|
| 删除会话时在 `withSessionGate` 内 `deleteFile(shard)` + `deleteObjects()`（递归删目录，本机单会话对象目录可含大量文件） | 门内只做：复核 → `commitDeletion`（墓碑）→ 删分片。**对象目录删除移到门外**，best-effort，由启动期 sweep 收敛（墓碑存在且分片缺失 → 删对象目录）。 |
| `updateDeletion()` 在门内删 use 目录（`:148`–`:149`） | use 目录删除移到门外（墓碑已存在，`inspectUse` 已校验）。 |

启动期 sweep（新增，放在会话初始化后、异步执行，带预算与幂等）：
- `draft-runs/v2/sessions/*.json` 中 session 已 tombstone 的分片删除；
- `chat-sessions/.../sessions/*.objects` 中文档已不存在且 session 已 tombstone 的目录删除；
- 结果只记一条 `console.warn`/trace，不阻塞启动。

### 4.4 门锁 API（`src/sessions/sessionDeletionAuthority.ts`）

```ts
export type GateKeyKind = 'session' | 'associated-store' | 'index' | 'manifest' | 'plan-handoff' | 'other';
export interface GateKey { readonly kind: GateKeyKind; readonly name: string }   // name 不得含绝对路径或密钥

public async withGate<T>(key: GateKey, work: () => Promise<T>, options?: { deadlineMs?: number }): Promise<T>
```

要点：

1. **重入检测**：用 `AsyncLocalStorage<Set<string>>` 记录当前异步上下文持有的 gate 标识；再次进入同 key 立即抛 `StorageGateReentrancyError`（内部错误，不重试）。这比“等 30 s 超时”更好定位。
2. **进程内串行化**：`withGate` 先过 `withStorageCoordinator('storage-gate:' + keyId, …)`，同进程同 key 只有一个 bakery 参与者（减少 readdir/lstat 风暴），且与外层重入检测互补。
3. **hold 遥测**：`work` 前后打点，`holdMs > 1000` 发 `storage_gate_hold`（含 kind/name/holdMs）。
4. **wait 遥测（成功与失败都发）**：`storage_gate_wait`（kind、name、waitedMs、outcome=acquired|timeout|unverifiable、participants 数量、是否有同 pid 竞争者）。`setGateWaitObserver` 改为接收结构化 observation，同步改 `src/extension.ts:23`。
5. **类型化错误**：busy / unverifiable 各一个类，消息里带 `kind:name` 与毫秒数；不再使用裸 `Error` 与旧文案。
6. **不变**：无 TTL、无抢占、只有 `ESRCH` 回收；参与者仍是 owner 命名的原子文件；bakery 算法不改。
7. `withSessionIdGate(sessionId, work)` 保留（服务 `session:*`）；把现有 `sessionAssociatedPersistence.ts:8` 的 `withAssociatedStoreGate(root, store, work)` 扩成 `withAssociatedStoreGate(root, store, scope, work)`，生成 `associated-store:<store>:<scope>`。**scope 必填**：`draft-runs:<sessionHash>`、`change-sets:<sessionHash>`；`queue` / `write-lease` 用 `workspace:<hash>`（它们本来就是单文档 CAS）。
8. **实现陷阱**：`withStorageCoordinator` 自身**非重入**（同 key 会永久排队）。所以进程内协调器只能加在 `withGate` 的 `file:` 分支的一次性入口上，且键必须与 `writeJsonAtomic` 用的 URI 键、非 file 分支用的 `${root}:${key}` 键都不同；不要把协调器套在会被同一个 `withGate` 递归经过的位置。

### 4.5 延后持久化台账（Provider 内）

```ts
private readonly deferredPersists = new Map<string /* sessionId:store */, {
  sessionId: string; store: 'change-set' | 'draft-run' | 'queue';
  attempts: number; timer?: NodeJS.Timeout; lastKind: string; lastMessage: string;
}>();

private async persistSecondary(sessionId: string, store: string, run: () => Promise<void>): Promise<void> {
  try { await run(); this.clearDeferred(sessionId, store); }
  catch (error) {
    if (!isTransientStorageError(error)) throw error;         // 真实故障照旧抛出
    this.noteDeferred(sessionId, store, error);               // 记一次 trace + 排一次退避重试
  }
}
```

规则：
- 退避 1/2/4/8/15/30 s（上限 30 s），最多 8 次；成功后清除并发一次 `postState()`。
- 每次**状态跃迁**只发一条 `storage_persist_deferred`（进入 / 成功 / 放弃），不是每次失败一条。
- 会话 Stop / 删除 / 视图 dispose 时取消定时器；`dispose` 前做一次 best-effort flush。
- 卡片：延后期间显示“保存暂缓，稍后自动重试”（非红色、不阻塞输入）；**派发/应用**在延后未清除前按 §3.2 第三类处理（保持 pending + 可重试原因）。

---

## 5. 实施清单（按顺序；每步独立可编译、可回滚）

> **P0–P2 是“止血”**：只改观测与错误分层，不动任何磁盘格式，可以在一天内落地，落地后“轮次被存储繁忙中止”基本消失。**P3 缩短持锁**是防复发。**P4/P5 是结构性根治**（跨会话解耦），需要 §0.5 的确认，可以分批交付。任何一步单独上线都不破坏现有数据。

### P0（约 30 分钟，独立收益）修 `performanceTrace` owner key 字面量

- 改 `src/agent/logging/performanceTrace.ts:45`、`:49`：抽出 `const ownershipKey = (owner: TraceOwnership, runId: string) => \`${owner.root.toString()}:${owner.sessionId}:${runId}\``，两处都走它。
- **验收**：同进程连续记录 3 个 run → `interaction-logs/<date>/` 下出现 3 份 `.owner.json`；`bun run compile`、`bun run lint` 通过。

### P1 门锁原语与遥测（先观测，不改任何临界区）

- 改 `src/sessions/sessionDeletionAuthority.ts`（`GateKey`、两个错误类、重入检测、进程内串行化、wait/hold 遥测、结构化 observer）、`src/sessions/sessionAssociatedPersistence.ts`（传 `(store, scope)`）、`src/extension.ts:23`、`src/agent/logging/performanceTrace.ts`（`KEYS` 增加 `gateKind`、`gateName`、`gateOutcome`、`participants`、`holdMs`、`store`、`attempt`）。
- 调用点先保持现状：`draft-runs` / `change-sets` 用 `scope = 'store'`（P4/P5 再改成 per-session）。
- **验收**（临时用例）：
  - 同进程 8 个任务抢同一 key → 8 条 `storage_gate_wait`（acquired）、FIFO、参与者目录清空；
  - 构造 3 s 的 `work` → 1 条 `storage_gate_hold`（`holdMs ≥ 3000`）；
  - 构造超时 → 抛 `StorageGateBusyError`，`gate.kind/name/waitedMs` 正确，**且留下一条 `storage_gate_wait`（outcome=timeout）**；
  - 同 key 嵌套 → 立即抛重入错误（< 50 ms），不是 30 s；
  - **持锁行为零变化**（临界区范围一行不动）。

### P2 ✱ 失败分级（本步直接消除“轮次中止”）

- 新增 `src/shared/storageErrors.ts`（§3.3）。
- `provider/saveAgentCheckpoint()`（`:8880`）：
  - 保持顺序：change-sets flush → draft-runs flush → 主状态 persist；
  - 前两步改走 `persistSecondary()`；
  - 主状态 `sessionStore.persist` 外包**有界重试**：`isTransientStorageError` → 最多 3 次（退避 250/750/2000 ms），仍失败才抛。
- `agent/runner.ts:484`–`:504`：`persist()` 内对 `isTransientStorageError` 做同样的 3 次有界重试；`ToolEvidencePersistenceError` 的 cause 是 transient 时同样先重试（这是链 B 的修复点）。
- `agent/evidence/store.ts:485`–`:488` 与 `:422`–`:431`：重试后仍失败才包 `storage_failure`；cause 保留。
- `provider` 的 Stop / 历史截断路径（`:873`–`:874`、`:9441`–`:9446`、`:9479`–`:9480`）：改 `persistSecondary`（Stop 永不因存储繁忙而失败）。
- 派发路径：`draftRunStore.persistDispatchState()` 的 `DraftRunPersistenceError` 若是 transient cause → 重试一次；仍失败 → `approvalHold.failureCode = 'storage_busy'`（新值，可重试）而不是 `audit_persistence_failed`（终态）。
- `applyChangeSetUnattended` 的 `refuse('busy', …)`（`:3842`–`:3860`）与 approve-all 的 `busy → preflight_failed`（`:7732`–`:7743`）：新增 `gate_busy` 分支 → 走 `deferred_to_boundary` + 定时重试（复用 `startApproveAllTimer`），**不写 `approveAllStops`、不 `warnApproveAllBlocked`**。注意区分“session 使用冲突”（`SessionUseConflictError`，已有 `slot_unavailable` 分支，保持不动）与“门锁繁忙”。
- 文案：新增 `storageBusyDeferred`（延后保存）与 `storageBusyRetry`（请重试）两条；中英各两处（`i18n.ts`：WEBVIEW `356`/`1531` 区、EXTENSION `2639`/`2818` 区）。真实故障继续用 `runStorageFailed`。
- **验收**（临时用例，注入伪门锁错误）：
  - 注入到 changeSets flush → **轮次继续**、草案仍在、1 次退避重试、1 条 `storage_persist_deferred`；
  - 注入到 draftRuns flush → 同上；
  - 注入到 evidence 写 → 工具结果仍落地、轮次继续；
  - 注入到 `sessionStore.persist` → 重试 3 次后中止，文案是“存储繁忙/存储故障”之一（不是“稍后重试”），按钮/状态可读；
  - approve-all：注入到 apply → 草稿保持 pending、ledger 记 `deferred_to_boundary`、**下一次定时 pass 会再试**。

### P3 缩短持锁：把非写工作移出门

- `src/edits/changeSetStore.ts`：
  - artifact GC 从 `enqueuePersistence` 移出（`:1619`–`:1624`）；
  - `deleteStoredChangeSetsForSession` 按 §4.2 三段拆分（marker 放 `change-sets/v4/reclaim/<sessionHash>.json`）；
  - 加断言：`SETTLE_WINDOW_MS + 单次写耗时 < gateDeadline`。
- `src/sessions/globalSessionStorage.ts:850`–`:899`：`deleteObjects()` 与索引更新移到 session 门之外（墓碑已提交之后）。
- `src/sessions/sessionDeletionAuthority.ts:142`–`:153`：use 目录删除移到门外。
- 新增启动期 sweep（§4.3），带预算与幂等。
- **验收**：settle 期间用另一个进程/窗口写同 store → **零超时**；删除会话时对象目录很大 → 门内 hold < 1 s（看 `storage_gate_hold`）；kill 掉持锁窗口后另一进程 ≤ 5 s 取得门。

### P4 ✱ `draft-runs` v2（per-session 分片）

- 按 §4.1 重写 `src/runs/draftRunStore.ts` 的存储层：`initialize` / `persistNow` / `flush` / `deleteSession` / `clearSession` / `retainDraftRun` / `hasSessionHistory` / `loadSession`；`persistDispatchState` 强语义保留。
- `retainDraftRun`（`:1416`）目前用一个**跨会话共享**的 `retainedIds` 集合裁剪；改成按会话计算（本会话内部按 `pending` 优先 + `updatedAt` 倒序）。保留规则（`pending`、带 `approvalHold`/`dependency` 的永不丢）不得变。
- 门 key：`associated-store:draft-runs:<sessionHash>`。
- `flush()`：无脏会话时**直接返回**（0 次写）。
- 同步改 `sessions/sessionAssociatedDataCleanup.ts:58`。
- **验收**（临时用例 + 真实数据）：
  - 用 §1.8 的真实 `draft-runs.json` 复制到临时目录做夹具：迁移后 234 条记录字段逐条相等、4 条 `pending` 仍在、`batchDisplays` 6 条相等；
  - 单次状态变更写 **1 个文件**、P95 < 60 ms（基线见 §7.2）；
  - 输出流式 100 次 → 只写本会话分片 100 次、**任何其他会话分片 mtime 不变**；
  - `flush()` 无脏数据 → 0 次写；
  - 截断语义（head/tail、`outputBytes`、`omittedOutputBytes`）与今天逐字节一致（可用 `scripts/replay-output-truncation.cjs` 作对照）；
  - 删除会话只删 1 个文件、不阻塞其他会话写。

**迁移步骤**（需 §0.5-1 获批；不获批就跳过读写旧文件，直接以空历史启动并在卡片上说明）：

```
1) 读 draft-runs.json；version !== 1 或结构不合法 → 不迁移，旧文件保持原样，
   以空历史启动并记录一条原因（"损坏只隔离不删除"）。
2) 校验每条记录：id/sessionId/status 必须存在；session 已 tombstone 的直接丢弃。
3) 按 sessionId 分组，每组写 draft-runs/v2/sessions/<sha256(sessionId)>.json
   （仍是 writeJsonAtomic；单会话超过 8 MiB 时按 §4.1 的裁剪规则先裁）。
4) 全部写成功并逐组回读校验（条数与 hashes 相等）后，把原文件 rename 为
   draft-runs.v1.imported。此后代码只读 v2。
5) 任一步失败：删除已写的 v2 目录（只删本次新建的），旧文件原样保留，
   以空历史降级启动并记录原因。
```

要点：迁移**只做一次**，不做双写、不做后台同步；`draft-runs.v1.imported` 永不读；不得由新代码删除它。

### P5 `change-sets` 增量 + 派生索引

- `schedulePersist()` / `persistShardedNow()` → 脏集增量写（`flushDirty`）；`writeShardedSnapshot` 仅启动/修复。
- 门 key：`associated-store:change-sets:<sessionHash>`；索引写改为进程内串行（不持跨进程门）。
- `flush()`（`:150`）→ `flushPending()`：只等**调用时刻之前**入队的操作（记录当时的队列尾与序号），**不抛别人的错误**；另留内部 `flushAll()` 给启动/关闭路径。
- `hasStoredChangeSetsForSession()`：索引为 false 时补一次目录复核。
- **验收**：一次 draft 变更写 ≤ 3 个文件；`flushPending()` 不被别的会话的慢操作拖住（构造一个故意慢 3 s 的无关操作）；两个窗口交替写不同会话 → 索引最终收敛（重启后 `reconcileShardedIndex` 补齐）；reclaim 与并发写同时进行 → 写者零超时、孤儿分片由启动 sweep 收掉。

### P3.5（可选，风险中等）解开 queue → session 锁嵌套

- `sessions/queue/queueService.ts:180`–`:190` 在持队列锁时获取 session 门。改法：先在门外 `acquireSessionUse`，再取队列锁复核 head，失败则释放并重试（有界 3 次）。
- **前提**：必须先跑通 handoff 相关验收（`promoteHandoff` / `atHandoffHead` / 队列 head 校验），否则不要动。可以延后到 P1–P5 稳定之后。

### P6 契约文档

1. `AGENTS.md` §3.3 增加「存储门锁规则」：锁粒度 = 数据归属（I5）；门内禁止 sleep/扫描/删目录（I6）；繁忙是瞬时状态（I7）；次要持久化不得中止轮次（I9）；重入立即失败（I11）；必须可观测（I12）。§5 增加验收项（会签 §8）。
2. 删除本文件。

---

## 6. 兼容、风险与回滚

| 项 | 处理 |
|---|---|
| 升级瞬间双窗口并存（draft-runs） | 新窗口只读 v2；旧窗口继续写 `draft-runs.json`。**升级窗口期产生的命令历史会丢**（与今天单文件合并语义的损失可比）。若 §0.5-1 不批准迁移，则直接丢弃旧文件（可先备份成 `.v1.imported`）。 |
| 迁移失败 | 不删旧文件；v2 不落地 → 按“当前格式损坏”降级为空历史并记原因（遵守“损坏只隔离不删除”）。 |
| 回滚 | 代码回滚即可；v2 目录保留，旧文件改名后仍可人工恢复。**禁止**新代码删除 v1 文件。 |
| 两窗口写同一会话分片 | 门内读-合并-写，语义与今天一致（同 `id` 后写者胜）。 |
| 索引（change-sets）跨进程竞争 | 允许丢条目；启动 `reconcileShardedIndex` 用目录补齐；删除路径不依赖索引。 |
| 孤儿记录 | 墓碑已提交后仍可能被迟到的写重建；读路径按墓碑过滤（不可见），启动 sweep 收敛。 |
| 顺序依赖 | P2 依赖 P1 的错误类型；P3 依赖 P2 的分级（否则移动工作后仍会中止）；P4/P5 互不依赖，但建议串行以便归因。 |
| 性能回归 | 每个 PR 用 §7.2 的夹具跑一次度量，数值写进 PR 描述。 |

---

## 7. 验证

### 7.1 临时用例（`test/*.test.ts`，验完即删；`test/stubs/vscode` 可复用）

1. **门锁**：同进程 8 任务 FIFO；两进程并发；`kill -9` 持锁进程后 ≤ 5 s 取得；超时错误带 kind/name/waitedMs 且**有 timeout 遥测**；同 key 嵌套立即失败；8 个不同 key 互不阻塞。
2. **perfTrace**：连续 3 个 run → 3 份 `.owner.json`。
3. **draft-runs v2**：迁移等价（真实数据夹具）；单写 1 文件；跨会话零干扰；截断语义不变；`flush()` 无脏 0 写。
4. **change-sets**：脏集增量（≤ 3 文件）；`flushPending()` 只等自己那批；reclaim 三段（settle 期间另一位写者零超时）；索引丢条目后重启自愈。
5. **失败分级**：P2 的 5 条验收；额外验证“真实 I/O 错误不被当成繁忙”（注入 EACCES → 立即失败，不进延后台账）。
6. **锁纪律**：所有 gate 调用点上跑一次代表性场景，断言 `storage_gate_hold` 里没有 `holdMs > 1000`（除显式修复/迁移路径）。

### 7.2 真实数据度量（只读；先复制到系统临时目录）

```powershell
$src = Join-Path $env:LOCALAPPDATA 'com.kmvdata.keepseek'
$dst = Join-Path $env:TEMP ('keepseek-gate-fixture-' + [guid]::NewGuid())
New-Item -ItemType Directory $dst | Out-Null
Copy-Item (Join-Path $src 'draft-runs.json') $dst
Copy-Item (Join-Path $src 'change-sets') $dst -Recurse
```

用一次性脚本（放 `out-test/` 或临时目录，不入库）驱动新实现，记录：单次变更耗时、写入文件数、总字节、`storage_gate_hold` 最大值、`storage_gate_wait` 分布。
基线（2026-12-13 实测）：`draft-runs.json` 1.26 MB / 234 条 / 46 会话；`change-sets` 419 个分片；会话 `checkpoint_store` p50 72.6 ms。

### 7.3 确定性复现 30 s 卡顿（开发期必做一次）

在临时夹具目录里起两个进程：A 用编译产物持有 `associated-store:draft-runs:<hash>` 40 s；B 触发一次 `saveAgentCheckpoint`。断言：B **在 30 s 内没有中止轮次**（P2 生效），并在 trace 里看到 `storage_gate_wait(outcome=timeout, kind=associated-store, name=draft-runs:<hash>)` 与 `storage_persist_deferred`。

### 7.4 双窗口端到端（由用户在本机执行）

两个 VS Code 窗口指向同一 `globalStorage`：

- 窗口 A：跑长命令（持续输出）并反复产生草案；
- 窗口 B：同时发起总结式修改（触发检查点）并删除一个含 `applying` 分片的会话；
- 断言：30 分钟内 `storage_gate_wait(outcome=timeout)` = 0、`storage_failure` = 0、两窗口 `checkpoint_store` P95 < 500 ms、`storage_gate_hold` 最大值 < 1 s；
- 额外：approve-all 下让 apply 撞一次人为 40 s 持锁（仅测试构建）→ 断言草稿保持 pending、ledger 记 `deferred_to_boundary`、定时 pass 自动重试成功。

---

## 8. Definition of Done

- [ ] `performanceTrace` 的 owner key 不再是字面量；连续 3 个 run 产出 3 份 `.owner.json`。
- [ ] `storage_gate_wait` / `storage_gate_hold` / `storage_persist_deferred` 可读；超时带 `kind:name` 与毫秒数；`associated-store:*` 不再被记成假 session。
- [ ] 同 key 重入立即失败（< 50 ms），不再等 30 s。
- [ ] 次要持久化的繁忙**不再中止轮次**（checkpoint / evidence / 派发前审计三条路径都有用例）；主状态仍有清晰 fail-closed 与真实文案。
- [ ] `draft-runs` 不再整库重写：单次状态变更 1 个文件，跨会话零干扰，输出流式不写其他会话。
- [ ] `change-sets` 稳态不再调用 `writeShardedSnapshot`；一次 draft 变更 ≤ 3 个文件；索引不再持跨进程门。
- [ ] reclaim 的 settle 阶段持门时间为 0；artifact GC 不在门内；session 门内不删对象目录；`SETTLE_WINDOW_MS` 与门锁 deadline 的关系有断言。
- [ ] 任何跨进程持锁 > 2 s 在测试中判定失败（除显式修复/迁移路径）。
- [ ] 双窗口并发 30 分钟零超时、零孤儿、零数据丢失（含 kill 掉一个窗口）。
- [ ] `AGENTS.md` 已补存储门锁契约；本文件已删除。
- [ ] `bun run compile`、`bun run lint` 通过；临时用例已删除。

---

## 9. 关键位置索引（基线 `b1e34b4`）

| 关注点 | 位置 |
|---|---|
| bakery 门、30 s deadline、两条未类型化抛错 | `src/sessions/sessionDeletionAuthority.ts:256`–`:320`（deadline `:308`、busy `:314`、unverifiable `:300`） |
| 门等待 observer 与接线 | `sessionDeletionAuthority.ts:61`–`:63`、`:84`；`src/extension.ts:23` |
| associated-store 门通道 | `src/sessions/sessionAssociatedPersistence.ts:8`–`:11`；`withoutDeletedSessions` `:40`–`:51` |
| store 门调用点 | `draftRunStore.ts:1277`、`:1361`；`changeSetStore.ts:1428`、`:1941`；`queueStore.ts:112`；`writeLeaseStore.ts:140`；`sessionHistoryCleanup.ts:191` |
| ChangeSet 队列/flush/全量/增量 | `changeSetStore.ts:150`、`:1277`、`:1286`、`:1427`、`:1436`、`:1322`、`:1364`、`:1398`、`:1512` |
| ChangeSet GC 在门内 | `changeSetStore.ts:1619`–`:1624`、`:1633`–`:1672` |
| reclaim 在门内 settle | `changeSetStore.ts:1940`–`:1989`、`:2016`、`:2027`–`:2055` |
| DraftRun 全量读写/去抖/flush/派发前落盘 | `draftRunStore.ts:683`、`:113`、`:1301`、`:1325`、`:1336`、`:1361`、`:1386`、`:342`、`:1267` |
| 检查点保存与三条 await | `provider/KeepseekChatViewProvider.ts:8880`、`:8958`、`:8967`、`:8969` |
| `storage_failure` 判定与 abort | `agent/runner.ts:484`–`:504`、`:592`–`:594`、`:2251`–`:2253` |
| evidence 写（链 B） | `agent/evidence/store.ts:418`–`:432`、`:485`–`:488`（错误类 `:26`） |
| 派发/审批 busy 降级 | `provider:3842`–`:3860`（`:3851` acquireSessionUse、`:3859` refuse busy）、`:7732`–`:7743`、`:7808`–`:7820` |
| Stop / 截断 / 删除路径 | `provider:873`–`:874`、`:9441`–`:9446`、`:9479`–`:9480`；`draftRunStore.ts:1271`；`changeSetStore.ts:844` |
| 会话删除在门内删对象目录 | `sessions/globalSessionStorage.ts:850`–`:899`（`:896` 删对象目录）；对应的 use 目录删除在 `sessionDeletionAuthority.ts:142`–`:153` |
| session 门的工作量 | `sessions/sessionObjectStore.ts:270`–`:282`、`:353`、`:376`–`:412` |
| 队列锁嵌套 session 门 | `sessions/queue/queueService.ts:180`–`:190`；`queueStore.ts:111`–`:123` |
| trace owner 字面量 | `agent/logging/performanceTrace.ts:45`、`:49`、`:57` |
| trace 字段白名单 | `agent/logging/performanceTrace.ts:65`–`:73` |
| 用户文案 | `shared/i18n.ts`：`runStorageFailed` `:356`、`:1531`、`:2639`、`:2818`；`runStopped_storage_failure` `:382`、`:1557`、`:2665`、`:2844` |
| 关联数据清理的 store 清单 | `sessions/sessionAssociatedDataCleanup.ts:44`–`:79`（`:58` 是 `draft-runs.json`） |

---

## 10. 下次再遇到同类症状时的排查顺序（写进 `AGENTS.md` 前先按此执行）

1. 打开该 run 的 `.perf-*.jsonl`，找 `storage_gate_wait` / `storage_gate_hold`：确认是哪个 `kind:name`、等了多久、几个人在抢。
2. 没有这两类事件 → 说明是 P1 之前的老版本，先确认版本；老版本只能靠 `run_error.stopReason` 与栈判断。
3. 有 `storage_gate_hold` 且 `holdMs > 1000` → 直接看那是哪个调用点（§9 表），按 I6 把工作移出门。
4. 没有 hold 事件、只有大量 wait → 说明是**参与者数量或磁盘慢**，先看 gates 目录的 key 数量（本机 101 个）与参与者文件残留。
5. 检查 `session-deletions/v1/deleted` 是否有墓碑：有墓碑时 delete/reclaim 路径是嫌疑人。
6. 检查 `draft-runs.json`（或 v2 分片）与 `change-sets/v4` 的分片数量/体积是否异常增长（> 1 MB / > 500 分片）。

---

## 11. 汇报模板（每个 PR 用）

```
PR：P<n> <标题>
改动：<文件:符号> …（只列实际改的）
核实前：<引用的证据行号/原文>
验证：<跑了什么命令 / 用例，真实输出或指标数值>
未验证：<例如“双窗口 E2E 未做，需用户执行”>
风险：<回滚方式 / 遗留问题>
```
