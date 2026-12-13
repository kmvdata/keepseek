# 执行文档：根治 `Storage gate is busy; retry cleanup later` 导致的 Agent 轮次中止

> **本文件用途**：整体交给一个全新 AI 会话执行。它自带已核实的代码事实、目标设计、实施顺序和验收标准，不需要任何对话上下文。
> **本文件是临时执行计划**：DoD 全部勾选后请删除它，稳定结论上移到 `AGENTS.md`。

---

## 0. 执行者须知

### 0.1 环境与基线

| 项 | 值 |
|---|---|
| 工作区 | `/Users/kermit/Projects/kmvdata/deepseek/keepseek`（macOS） |
| 分支 | `develop` |
| 核实基线 commit | `a73be6c7f9fbd53a8c223100c5f4f6deb3311541` |
| 行号可信度 | 本文所有行号都在上述 commit 上逐条核实过；动手前仍建议用 `rg -n '<符号>'` 重定位，**不要盲信行号** |
| 事故数据 | 在**另一台 Windows 机器**上：`C:\Users\kermit.mei\AppData\Local\com.kmvdata.keepseek`。本机读不到，**不要尝试访问**，只把它当作历史证据 |

### 0.2 每步的固定动作

1. 按 §1 证据表确认要改的位置（不要凭旧印象）。
2. 只改本 PR 范围内的文件；其他风格问题不顺手改。
3. `bun run compile`；改动 `src/` 时再跑 `bun run lint`。
4. 需要验证当下行为时写临时用例到 `test/*.test.ts`（`test/runTests.ts` 自动发现），**验完即删**；不要新增长期回归套件。
5. 汇报时区分：已改的文件与符号 / 已跑过的验证与真实输出 / **未验证**的部分。

### 0.3 禁止的“修复”方式

- ❌ 把 `30_000` 改大（只是把 30 s 卡顿变成更长的卡顿）。
- ❌ 给门锁加 TTL / 心跳 / 抢占活着的持有者（违反 `sessionDeletionAuthority.ts` 头部注释的明确约定：只有 `ESRCH` 可回收参与者）。
- ❌ 在跨进程门内做批量 I/O、`setTimeout` 轮询等待、或“等到超时再看”。
- ❌ 给“任何异常都重试”的全局兜底循环。
- ❌ 让 UI / 审批模式吞掉真实存储故障，或为了绕开锁关掉墓碑校验。
- ❌ 修改 `actionHash`、审批模式语义、项目写租约（`sessions/queue/writeLease*`）、L2 硬边界、`SafeFileEditor` 复核链。
- ❌ 引入旧格式 fallback / 双写 / 迁移桥（只允许 §5.1 描述的一次性导入）。

### 0.4 需要仓库主人先确认的三件事（不要自行决定）

1. **v1 → v2 一次性导入**是否允许“读旧文件 → 写 v2 → 把旧文件改名封存”。这是唯一被允许的旧格式接触面，`AGENTS.md` §3 明确“不做迁移桥”，所以必须显式获批。
2. **新增 trace 事件名** `storage_gate_wait` / `storage_gate_hold` / `storage_persist_deferred` 是否接受（会进入 Run Details 白名单）。
3. **`AGENTS.md` 增补条款**是否接受（§3.3 存储门锁规则 + §5 验收项）。

---

## 1. 已核实证据（基线 `a73be6c7`）

> 判定列：✅ = 与旧版方案描述一致；⚠️ = 存在但描述不准确，已按实际改；➕ = 旧版未记录的新事实；❓ = 本次未能核实。

### 1.1 门锁原语

| 位置 | 事实 | 判定 |
|---|---|---|
| `src/sessions/sessionDeletionAuthority.ts:314` | `if (Date.now() > deadline) throw new Error('Storage gate is busy; retry cleanup later');` —— 全仓库**唯一**抛出点。该字符串在 `src/` 内没有 i18n 依赖，也没有 UI 文案引用，可安全替换为类型化错误。 | ✅ |
| 同文件 `withGate` 私方法（约 `:256`–`:321`，文件共 322 行） | 跨进程 Lamport bakery：参与者是 `gates/<sha256(key)>/<token>.json`；`GATE_OBSERVE_ATTEMPTS = 20`、`GATE_OBSERVE_BACKOFF_MS = 5`；deadline 硬编码 `Date.now() + 30_000`；退避 10 ms → 200 ms。 | ✅ |
| 同文件 `:314` 上方 | 快照竞争（半写记录 / 半删参与者）会抛 `Storage gate ownership cannot be verified: ...`（`observe()` 20 次重试后）。这是**第二个**尚未被记录的 `storage_failure` 来源。 | ➕ |
| 同文件 `withSessionIdGate` / `withGate` | key 形如 `session:<id>` / `index:<workspaceKey>` / `manifest`；`withSessionIdGate` 的形参名叫 `sessionId`，实际被 `withAssociatedStoreGate` 当成**任意 key 通道**复用。 | ✅ |
| `src/sessions/sessionAssociatedPersistence.ts:8`–`:11` | `withAssociatedStoreGate(root, store, work)` → `new SessionDeletionAuthority(root).withSessionIdGate('associated-store:' + store, work)`。**所有 store 共用同一套 bakery，key 只按 store 名区分。** | ✅ |
| 同文件 `:8` | `root.scheme !== 'file'` 时退化为进程内 `withStorageCoordinator`，不存在 30 s 门问题。**本方案只针对 `file:` 存储。** | ➕ |
| `setGateWaitObserver`（`sessionDeletionAuthority.ts:63`，签名 `(sessionId: string, gateWaitMs: number) => void`）；接线在 `src/extension.ts:23` | 观测回调把**第一个参数当 sessionId**。`associated-store:*`、`index:*`、`manifest` 的等待因此会被记成**假 session**。 | ➕ |

传入 `withAssociatedStoreGate` 的全部 store 名（共 5 个，不是 2 个）：

| key | 调用点 |
|---|---|
| `associated-store:draft-runs` | `src/runs/draftRunStore.ts:1277`（删除会话）、`:1361`（每次 `persistNow`） |
| `associated-store:change-sets` | `src/edits/changeSetStore.ts:1428`（每次入队持久化）、`:1941`（reclaim） |
| `associated-store:queue` | `src/sessions/queue/queueStore.ts:112` |
| `associated-store:write-lease` | `src/sessions/queue/writeLeaseStore.ts:140` |
| `associated-store:history-cleanup:<operationId>` | `src/sessions/historyCleanup.ts:191`（文件为 `src/sessions/sessionHistoryCleanup.ts`） |

### 1.2 `draft-runs`

| 位置 | 事实 | 判定 |
|---|---|---|
| `src/runs/draftRunStore.ts:50` | `const MAX_DRAFT_RUN_HISTORY = 500;` | ✅ |
| `:113` | `this.storageUri = vscode.Uri.joinPath(globalStorageUri, 'draft-runs.json');` —— **单文件、`version: 1`、含 `draftRuns` + `batchDisplays`**。 | ✅ |
| `:683`–`:685` | `flush()` 直接 `await this.persistNow()`，**无脏检查、无条件全量写**。 | ✅ |
| `:1301`–`:1318` | `recordOutput()` 追加输出后调用 `schedulePersist()`。 | ✅ |
| `:1325`–`:1334` | `schedulePersist()` = 250 ms 去抖 → `void this.persistNow()`。因此**命令输出期间每 250 ms 触发一次全量重写**。 | ✅ |
| `:1336`–`:1384` | `persistNow()`：整文件 `readAssociatedJson` → 按 `updatedAt` 排序 → `retainDraftRun` 裁剪到 500 → 合并 stored 与内存 → `withAssociatedStoreGate(..., 'draft-runs')` **整段** → `writeJsonAtomic` 全量重写（`:1379`）。 | ✅ |
| `:1372`、`:1378` | 门内两次 `withoutDeletedSessions(...)`：按**每个不同 sessionId** 读一次墓碑（`readRecord` = `verifyLocalPath` + `stat` + `readFile`）。会话数越多，门内 I/O 越多。 | ➕ |
| `:1386`–`:1389` | `persistDispatchState()` 把任何错误包成 `DraftRunPersistenceError`（派发前的强语义，保留）。 | ✅ |
| 文件共 1804 行 | — | — |

### 1.3 `change-sets`

| 位置 | 事实 | 判定 |
|---|---|---|
| `src/edits/changeSetStore.ts:150`–`:157` | `flush()`：`do { pending = this.persistenceQueue; await pending; } while (pending !== this.persistenceQueue); if (this.persistenceError) throw this.persistenceError;` —— **等整个队列空，并把别的操作留下的错误抛给当前调用方**。 | ✅ |
| `:1277`–`:1284` | `schedulePersist()` → `enqueuePersistence(captureShardedSnapshot + writeShardedSnapshot)`。 | ✅ |
| `:1427`–`:1428` | `enqueuePersistence()` 把每个操作包进 `withAssociatedStoreGate(root, 'change-sets', operation)`。 | ✅ |
| `:1436` | `writeShardedSnapshot(input)` —— 重写**全部** runtime 分片、checkpoints、history 与 `index.json`。 | ✅ |
| `:1286`–`:1290` | `persistShardedNow()` = 立即入队同一次全量快照。 | ✅ |
| `:1940`、`:1941` | `deleteStoredChangeSetsForSession()` 整个函数体都在 `withAssociatedStoreGate(root, 'change-sets', ...)` 内。 | ✅ |
| `:2016` | `const SETTLE_WINDOW_MS = 30_000;`，`:2017` `SETTLE_PASS_MS = 100`。 | ✅ |
| `:2027`–`:2055` | `settleOwnedChangeSetsForDeletion()`：**在门内**扫描该会话所有 runtime 分片；只要有一片处于 `prepared`/`applying` 就 `sleep(100ms)` 重试，最多到 `SETTLE_WINDOW_MS`；随后把 pending 文件改成 `discarded` 并写盘。 | ⚠️ 结论强化：**存在把持 `associated-store:change-sets` 30 s 的确定性路径**（等满即等于门锁 deadline），期间任何其他窗口/会话的 `schedulePersist` 必然 30 s 超时。旧版写的“本次未触发，但必须一起修”低估了它：这不是概率问题。 |
| 同函数 | 门内还做：`assertManagedStoragePath`（逐段 `lstat`）、`collectOwnedChangeSets`（遍历 `runtime/` 与 `history/` 全目录逐个 `readJson`）、逐条 checkpoint 身份校验、写索引、逐条删除分片。 | ➕ |
| 当前**没有** reclaim 标记文件；逻辑删除的判定全靠门内一次性完成。 | ➕ |
| 文件共 2064 行 | — | — |

### 1.4 失败放大链

| 位置 | 事实 | 判定 |
|---|---|---|
| `src/provider/KeepseekChatViewProvider.ts:8880` | `private async saveAgentCheckpoint(session, message, checkpoint)`。 | ✅ |
| `:8958` | `if (draftEdits.length) await this.changeSets.flush();` | ✅ |
| `:8967` | `if (draftRuns.length) await this.draftRuns.flush();` | ✅ |
| `:8969` | `await this.sessionStore.persist('agent_checkpoint');` —— 主状态，必须 fail-closed。 | ✅ |
| `:9131`–`:9132`、`:10152`–`:10154` | 两处 `onCheckpoint` 回调调用 `saveAgentCheckpoint`。 | ✅ |
| `src/agent/runner.ts:499` | `await callbacks.onCheckpoint?.(snapshot);`（位于 `persist` 闭包内）。 | ✅ |
| `:503` | `catch (error) { cp.status = 'blocked'; cp.stopReason = String(error).includes('resource limit') ? 'resource_limit' : 'storage_failure'; cp.error = String(error); controller.abort(error); throw error; }` —— **无重试、直接 abort**。 | ✅ |
| `:592`–`:594` | `storage_failure` 把检查点置 `blocked`，且**不再 persist**。 | ✅ |
| `:2251`、`:2253` | 工具循环遇到 `storage_failure` 直接 `throw`（不会退化为工具失败结果）。 | ✅ |
| `:873`–`:874` | 停止/清理路径：`await this.changeSets.flush(); await this.draftRuns.flush();` | ✅ |
| `:9441`–`:9446`、`:9479`–`:9480` | 历史截断路径的同类 flush。 | ✅ |
| `src/shared/i18n.ts` | `runStorageFailed` 存在中英双语（旧方案称 `:356` / `:2639`）。**本次未核实**：该文件约 184 KB，超出工作区搜索的候选大小上限，被跳过。执行时用 `rg -n 'runStorageFailed' src/shared/i18n.ts` 自行定位。 | ❓ |

### 1.5 已确认的独立缺陷

`src/agent/logging/performanceTrace.ts:45` 与 `:49`（原文逐字符如下）：

```ts
const gateCommit = owner.root.scheme === 'file' && !ownedRuns.has("${owner.sessionId}:${runId}");
if (gateCommit) {
  await authority.withSessionIdGate(owner.sessionId, async () => {
    await commitOwnership();
    ownedRuns.add("${owner.sessionId}:${runId}");
  });
}
```

双引号而非模板反引号 → key 恒为字面量 `"${owner.sessionId}:${runId}"`。后果：**整个进程只有第一次 trace 会提交 owner 记录**（此后 `ownedRuns.has(...)` 恒为 true），其余 run 不再写 `.owner.json`，删除回收时成为 unverified source。判定：**缺陷真实存在，未被修好**。

### 1.6 事故时间线（历史参考，来自那台 Windows 机器上的 trace）

追溯文件 `interaction-logs/2026-12-12/run-2026-12-12T18-47-54-366+08-00-….jsonl`（同名 `.perf-*.jsonl` 为性能事件）：

| 时刻（本地） | 事件 | 含义 |
|---|---|---|
| 18:48:18.349 | `run_phase: creating_draft_edit` | 模型调用 `keepseek_create_draft_edit` |
| 18:48:18.744 | `tool_result {"ok":true,...}` | 草案已在内存生成，工具本身成功 |
| 18:48:18.7 → 18:48:48.7 | 无任何 `upstream_attempt_start` | 卡在“工具返回后的检查点落盘”，**正好 30.0 s** |
| 18:48:48.829 | `run_error`，`stopReason: storage_failure` | 堆栈 `withGate` ← `withSessionIdGate` |

关键反证（同一份 trace 内成立）：

- 这 30 s 内**同一会话自己的 session 门一直在正常工作**：`storage_session_gate` 24 次、最大 67 ms；`checkpoint_store` / `checkpoint_session_commit` 60+ 次全部成功。
- 所以卡住的不是 `session:<id>` 门，而是 `associated-store:*` 或 `plan-handoff:*` 这一类 key。
- 该会话没有删除墓碑（`session-deletions/v1/deleted` 为空），**不是** reclaim 触发的——与本机核实的 `:2027` 路径不冲突：那是另一条独立的必然超时路径。
- 事故机器规模：`draft-runs.json` 1,321,101 字节（1.26 MB）；`change-sets/v4/` runtime 106 + checkpoints 280 + history 2，`index.json` 35,645 字节；`gates/` 90 个 key 目录；至少两个 VS Code 窗口共用同一 `globalStorage`。

---

## 2. 根因

### R1 持锁工作量过大（主因）

- `draft-runs`：每次 `persistNow()` 在门内「读全文件 → 解析 → 按会话读墓碑 → 合并 → 序列化 → 原子重写 1.26 MB」；被 250 ms 去抖（含输出流式期间）与每次 `saveAgentCheckpoint` 的 `flush()` 反复触发，且 `flush()` 无脏检查。
- `change-sets`：`schedulePersist()` → `writeShardedSnapshot()` 重写**全部** runtime 分片、checkpoint、history 与索引；本机实测 390 个小 JSON 的「临时文件 + rename」≈ 1.2 s，Windows + 杀软显著更慢。
- 两者都在**跨进程互斥门内**完成整段工作。

### R2 门内还夹着非写操作

`withoutDeletedSessions` 的墓碑读取、`assertManagedStoragePath` 的逐段 `lstat`、`collectOwnedChangeSets` 的全目录扫描都在门内，放大持锁时间。

### R3 reclaim 在门内 sleep 轮询，窗口等于门锁 deadline（确定性缺陷）

`settleOwnedChangeSetsForDeletion`（`:2027`）在持有 `associated-store:change-sets` 的情况下最多轮询 `SETTLE_WINDOW_MS = 30_000`，而门锁 deadline 也是 30 s。于是「结算窗口 = 门锁超时」：只要回收路径走到结算，任何并发写者**必然**超时。这不是概率问题，必须单独修。

### R4 失败语义过重且归属错误

- `ChangeSetStore.flush()`（`:150`）会把**别的操作**留下的 `persistenceError` 抛给当前调用方。
- `DraftRunStore.flush()`（`:683`）直接全量写。
- 两者都是**次要持久化**（草案 / 命令历史日志），却统一被 `runner.ts:503` 归为 `storage_failure` 并 `abort()`，UI 显示「检查点保存失败，已停止后续调度」。
- 顺带：`observe()` 在快照竞争 20 次后抛 `Storage gate ownership cannot be verified`，同样被归为 `storage_failure`，这是第二条未被记录的放大路径。

### R5 观测不可用

`setGateWaitObserver` 只上报 `(sessionId, gateWaitMs)`，且只观测 `withSessionIdGate` 的**成功**等待；`associated-store:*` 的等待被记成假 sessionId，失败与耗时完全不落地。因此事故当时无法定位持锁者。

---

## 3. 目标设计与不变式

**核心思路**：跨进程互斥只保护「共享可变文档」的**短临界区**；记录级写入靠「唯一命名 + 原子替换 + 墓碑复核」而非靠锁；门锁超时是**可重试的类型化错误**，只有**主状态**失败才允许中止轮次。

| # | 必须保持的不变式 |
|---|---|
| I1 | 只支持当前格式；不做双写、不做 fallback 桥。唯一例外是 §5.1 的一次性导入（需 §0.4 第 1 条获批）。 |
| I2 | 所有落盘仍是「同目录临时文件 + rename」的原子提交；损坏数据只隔离不删除；I/O 失败不当作损坏。 |
| I3 | 删除墓碑仍是唯一逻辑删除权威；写分片前复核墓碑；物理回收前按记录状态结算。**门锁不是墓碑的替代品。** |
| I4 | 活着的进程永不被抢占（无 TTL、无心跳判死）；只有 `ESRCH` 可回收参与者。 |
| I5 | 任何单次跨进程持锁 **> 2 s 视为缺陷**，必须能被遥测抓到。 |
| I6 | 次要持久化（change-sets / draft-runs / queue / history-cleanup）的“忙”不得中止模型轮次；只有主会话检查点写不进去才 fail-closed。 |
| I7 | 对外契约不变：审批模式、`actionHash`、写入复核、项目写租约、evidence/replay 语义都不动。 |
| I8 | **门内禁止** `sleep` / 轮询重试 / 等待其他写者；需要等待的流程必须拆成「短门 → 门外等待 → 短门复核」。 |
| I9 | 同一进程不得在同一 key 内再次进入同一 key（bakery 非重入，内层会等自己直到 30 s 超时）。新增调用点必须自查。 |

---

## 4. 目标布局

### 4.1 `draft-runs` v2（消除 1.26 MB 全量重写）

```
globalStorage/draft-runs/v2/
  index.json        # { version: 2, runs: {id → {sessionId, agentRunId, status, updatedAt, batchId, hasOutput}}, batches: {id → 摘要} }
  runs/<id>.json    # 单条 DraftRun，去掉 outputHead/outputTail
  outputs/<id>.log  # 命令输出，只 append，按既有 max transcript 字节截断（head+tail）
```

- 一次状态变更只写 **1 个 run 分片 + 1 个 output 文件（如需）+ index**。
- 输出增量只 append，**不参与 index 写入**。
- `index.json` 是唯一共享文档：读改写时短暂持 `associated-store:draft-runs`；其余写入**不持门**。
- 跨窗口合并从「读全文件合并」变成「各写各的 id」：run id 是 UUID，天然不冲突；同 id 冲突按 `updatedAt` 后写者胜（与今天行为一致）。
- 输出截断语义（head/tail、`outputBytes`、`omittedOutputBytes`）必须原样保留——这是 UI 与审批卡片的数据契约。
- 墓碑复核下沉到**分片级**：写单条分片前只查该条所属 session，不再整库遍历。

### 4.2 `change-sets` 增量 + reclaim 移出门

- 保留 `index.json / runtime / history / checkpoints` 布局不变。
- `schedulePersist()` → `markDirty(kind, id)` + `flushDirty()`：只写脏分片与索引一次。
- `writeShardedSnapshot()` 只留给「启动期 / 显式修复 / 索引重建」，且不在 UI 就绪后的稳态路径调用。
- 单次 draft 变更产生的写入必须 **≤ 3 个文件**。
- `deleteStoredChangeSetsForSession` 拆三段（消除 §R3）：

```
1) 短门（associated-store:change-sets:reclaim:<sessionHash>）：
     读索引 → 写 reclaim 标记（含 operationId）→ 退出。不删任何记录。
2) 门外：settleOwnedChangeSetsForDeletion（保留 30 s 上限，但此时不持门）
3) 短门：复核标记仍属本次 operationId → 复核墓碑 → 提交索引 → 删分片 → 删标记
```

- 断言：`SETTLE_WINDOW_MS + 单次写耗时 < gateDeadline`，且 settle 阶段不持门。

### 4.3 门锁 API（`src/sessions/sessionDeletionAuthority.ts`）

```ts
export type GateKeyKind = 'session' | 'associated-store' | 'index' | 'manifest' | 'other';
export interface GateKey { readonly kind: GateKeyKind; readonly name: string } // name 只用于日志，不得含路径或密钥

export class StorageGateBusyError extends Error {
  constructor(readonly key: GateKey, readonly waitedMs: number,
              readonly participants: ReadonlyArray<{ pid: number; ticket: number; ageMs: number }>) {
    super(`Storage gate is busy; retry cleanup later (${key.kind}:${key.name}, waited ${Math.round(waitedMs)}ms)`);
    this.name = 'StorageGateBusyError';
  }
}

public async withGate<T>(key: GateKey, work: () => Promise<T>,
                         options: { deadlineMs?: number } = {}): Promise<T>
```

改动要点：

1. **进程内前置串行化**：`withGate` 先过 `withStorageCoordinator('storage-gate:' + hash(key), () => bakery(key, work))`。同进程永远只有一个参与者，顺带消除 I9 的自锁风险；bakery 只负责跨进程。
2. **hold 遥测**：`work` 前后打点，`holdMs > 1000` 记 `storage_gate_hold`（带 key kind）；dev 构建 `console.warn`。
3. **wait 遥测**：`withGate` 统一发 `storage_gate_wait`（kind、name、waitedMs、outcome = acquired | timeout、参与者数量、是否有同 pid 竞争者），**成功与超时都发**。`setGateWaitObserver` 改为接收结构化 observation，同步改 `src/extension.ts:23`（不要再把 store 名塞进 `sessionId` 字段）。
4. **超时错误带 kind 与等待时长**，保留前缀 `Storage gate is busy; retry cleanup later`（本次已核实 `src/` 内无 i18n / UI 依赖，仅便于检索），细节只追加在括号内。
5. **`Storage gate ownership cannot be verified` 也类型化为 `StorageGateUnverifiableError`**，与 busy 区分开（§1.1 的第二个来源）。
6. **不变**：无 TTL、无抢占、只有 `ESRCH` 回收；参与者仍是 owner 命名的原子文件。

---

## 5. 实施清单（按顺序，每步独立可编译、可回滚）

### P0 — 修 `performanceTrace` 的 owner 字面量缺陷（30 分钟，独立收益）

**改**：`src/agent/logging/performanceTrace.ts:45`、`:49`

- 双引号 → 模板反引号；key 改为 `<root>:<sessionId>:<runId>`（避免不同 root 下同 sessionId/runId 互相误判为已提交）。
- 加一行断言或类型：`const ownershipKey = (owner: ..., runId: string) => \`${owner.root.toString()}:${owner.sessionId}:${runId}\``，两处都走它，杜绝再次写字面量。

**验收**：同一进程连续记录 3 个 run 的 trace，`interaction-logs/<date>/` 下应出现 3 份 `.owner.json`；`bun run compile` + `bun run lint` 通过。

### P1 — 门锁原语与遥测（先落地观测，不改持锁行为）

**改**：`src/sessions/sessionDeletionAuthority.ts`（`withGate` / `withSessionIdGate` / `withIndexGate` / `withManifestGate`，以及 `GateKey` 类型、`StorageGateBusyError`、`StorageGateUnverifiableError`）、`src/sessions/sessionAssociatedPersistence.ts`（传 `GateKey`）、`src/extension.ts:23`、`src/agent/logging/performanceTrace.ts`（新增事件名与字段白名单）。

**验收**：
- 同进程 8 个任务抢同一 key，能读到 8 条 `storage_gate_wait`（`outcome: acquired`）与 FIFO 顺序；
- 构造一个 hold 3 s 的 `work`，能读到 `storage_gate_hold`（`holdMs ≥ 3000`）；
- 超时消息含 kind 与 ms，且 `StorageGateBusyError` 的 `instanceof` 成立；
- **持锁行为零变化**（P1 不改任何调用点的临界区范围）。

### P2 — `draft-runs` v2

**改**：`src/runs/draftRunStore.ts`

- 新布局（§4.1）；读取时 v2 索引优先；仅当 v2 不存在且 `draft-runs.json` 存在时执行**一次性导入**（读 → 写 v2 分片 → 旧文件改名 `draft-runs.v1.replaced`，此后永不读写）。此步需 §0.4 第 1 条获批。
- `persistNow()` → `persistDirty()`：只写脏 run 分片 / 输出 / 索引；索引提交短暂持门；索引 ≤ 100 KB。
- `recordOutput()` 只 append 输出并标脏，不再每 250 ms 重写索引。
- `flush()`：无脏数据时**直接返回**（今天无条件全量写）。
- `deleteSession()` / `clearSession()` / `retainDraftRun()` 语义保留，改为按 id 删/改分片；`persistDispatchState()`（`:1386`）的强语义（派发前必须落盘，否则不派发）必须保留。
- 输出截断语义（head/tail、字节计数）原样保留。

**验收**（临时用例）：500 条 run × 各 64 KB 输出夹具 → 单次状态变更落盘 ≤ 3 个文件、P95 < 300 ms；输出流式 100 次后索引写入 ≤ 2 次；`flush()` 无脏数据时 0 次写入；v1 导入后字段逐一相等；截断语义不变。

### P3 — `change-sets` 增量 + reclaim 移出门

**改**：`src/edits/changeSetStore.ts`

- `schedulePersist()`（`:1277`）/ `persistShardedNow()`（`:1286`）→ 脏集合增量写；`writeShardedSnapshot()`（`:1436`）仅启动期/显式修复使用。
- `flush()`（`:150`）→ `flushPending()`：只等**调用时刻之前**入队的操作（记下当时的队列尾 promise），**不抛别人的错误**。保留一个内部 `flushAll()` 供启动/关闭路径使用。
- `deleteStoredChangeSetsForSession()`（`:1940`）按 §4.2 三段拆分；marker 走 `change-sets/v4/reclaim/<sessionHash>.json`。
- 加断言：`SETTLE_WINDOW_MS + 单次写耗时 < gateDeadline`（`:2016`）。

**验收**：一次 draft 变更写文件数 ≤ 3；`flushPending()` 不被其他会话/窗口的慢操作拖住（用一个故意慢 3 s 的无关操作验证）；reclaim 与并发写同时进行时**写者零超时、零孤儿分片**；kill 掉持锁窗口后另一窗口 ≤ 5 s 取得门。

### P4 — 失败语义分级（直接消除“已停止后续调度”）

**改**：`src/provider/KeepseekChatViewProvider.ts`、`src/agent/runner.ts`、`src/shared/i18n.ts`

- 新增 `src/shared/storageErrors.ts`：`isStorageGateBusy(error): error is StorageGateBusyError`（按 `name` + `instanceof` 双判，避免跨 bundle 时丢原型）。
- `saveAgentCheckpoint()`（`:8880`）：

```ts
const secondary = async (label: string, run: () => Promise<void>) => {
  try { await run(); }
  catch (error) {
    if (!isStorageGateBusy(error)) throw error;        // 真故障照旧抛出
    this.noteDeferredPersist(session.id, label, error); // 留草案 + 排一次退避重试 + 只记一条 trace
  }
};
await secondary('change-set', () => this.changeSets.flushPending());
await secondary('draft-run', () => this.draftRuns.flush());
await this.sessionStore.persist('agent_checkpoint');   // 主状态：仍然 fail-closed
```

- `runner.ts` 的 `persist` 闭包（`:499`–`:503`）：`StorageGateBusyError` 先做**一次** 500 ms 退避重试，仍失败才转 `storage_failure`；`StorageGateUnverifiableError` 同样只重试一次。
- 文案：门锁类失败走新的可恢复文案（如「存储暂时繁忙，草案已保留，正在重试」+ 现有「重试」按钮），真实 I/O 故障仍用 `runStorageFailed`；中英双语同步（`src/shared/i18n.ts`，用 `rg -n 'runStorageFailed'` 定位）。
- Stop / 删除 / 历史截断路径同样分级：`:873`–`:874`、`:9441`–`:9446`、`:9479`–`:9480`。次要 store 的“忙”只记告警，不弹红。

**验收**（临时用例，注入伪门锁错误）：
- 注入到 `changeSets.flushPending()`：轮次继续、草案仍在卡片、有一次自动重试、trace 有 `storage_persist_deferred`；
- 注入到 `draftRuns.flush()`：同上；
- 注入到 `sessionStore.persist()`：仍中止，且显示真实错误文案（不是“繁忙”）。

### P5 — 契约文档

1. `AGENTS.md` §3.3 增加「存储门锁规则」：不得在跨进程门内做批量 I/O 或等待循环；记录级写入不持全店锁；超时必须是类型化错误并由调用方决定重试；次要持久化失败不得中止轮次；门内禁止 sleep（I8）；bakery 非重入（I9）。§5 增加本方案验收项。
2. `SETTLE_WINDOW_MS`（`:2016`）与门锁 deadline 的关系显式化为常量并加断言（P3 已含）。
3. 删除本文件。

---

## 6. 兼容、风险与回滚

| 项 | 处理 |
|---|---|
| 新旧窗口并存（升级瞬间） | v2 读路径优先；旧窗口继续写 `draft-runs.json`，新窗口**不再读**它（导入只在 v2 不存在时发生一次）。损失的只是升级窗口期的命令历史，不会损坏数据。 |
| 导入失败 | 不删除旧文件；v2 不落地，按“当前格式损坏”降级为空历史并记录原因（遵守“损坏只隔离不删除”）。 |
| 回滚 | 代码回滚即可；v2 目录保留，v1 已改名仍可人工恢复。**禁止**新代码删 v1。 |
| 两窗口同 id 写入 | last-writer-wins（与今天一致）；不得引入跨窗口仲裁协议。 |
| 顺序依赖 | P4 依赖 P1 的错误类型与 P3 的 `flushPending()`；P2/P3 都不依赖 P4，可并行但建议串行以便归因。 |
| 性能回归 | 每 PR 用 §7.2 的夹具跑一次度量，数值写进 PR 描述。 |

---

## 7. 验证

### 7.1 临时用例（`test/*.test.ts`，验完即删）

1. **门锁**：同进程 8 任务抢同一 key（FIFO、无泄漏、参与者目录清空）；两进程并发；`kill -9` 持锁进程后另一进程 ≤ 5 s 取得；超时错误含 kind/waitedMs；同 key 嵌套不自锁（P1 的进程内串行化后应排队而不是超时）。
2. **perfTrace**：连续 3 个 run 产出 3 份 `.owner.json`。
3. **draft-runs**：见 P2 验收。
4. **change-sets**：300 runtime + 500 history + 1000 checkpoints 夹具；单次 draft 变更 ≤ 3 文件；`flushPending()` 只等自己那批；reclaim 并发不超时、无孤儿。
5. **失败语义**：见 P4 验收。

### 7.2 本机真实数据度量（只读，先复制到系统临时目录）

本机数据根：`~/Library/Application Support/com.kmvdata.keepseek`。

- 复制 `draft-runs.json`、`change-sets/v4/` 到 `$TMPDIR` 下的夹具目录；
- 用一次性脚本（放 `out-test/`，不入库）驱动新实现，记录：单次变更耗时、写入文件数、总字节、`storage_gate_hold` 最大值；
- 基线参考（Windows 事故机）：`draft-runs.json` 1.26 MB；390 个小 JSON 的「写临时文件 + rename」≈ 1.2 s。

### 7.3 端到端复现（必须在 Windows 上由用户执行，本机无法完成）

两个 VS Code 窗口指向同一 `globalStorage`：

- 窗口 A：跑长命令（持续输出），期间反复产生草案；
- 窗口 B：同时发起一次总结式修改（触发检查点）；
- 断言：30 分钟内 `storage_gate_wait` 的 `outcome: timeout` = 0、`storage_failure` = 0、两窗口 checkpoint P95 < 500 ms；
- 人为把某个 store 的写改成 `sleep 40s`（仅测试构建）：断言轮次**不中止**、卡片保留、自动重试后成功。
- 额外专项：在窗口 B 删除一个含 `applying` 分片的会话，观察窗口 A 的写入**零超时**（验证 P3 的 reclaim 移出门）。

---

## 8. Definition of Done

- [ ] `performanceTrace` 的 owner key 不再是字面量；连续 3 个 run 产出 3 份 `.owner.json`。
- [ ] `storage_gate_wait` / `storage_gate_hold` / `storage_persist_deferred` 可读，超时消息带 gate kind 与毫秒数；`associated-store:*` 不再被记成假 session。
- [ ] `draft-runs` 不再整库重写；单次状态变更写入 ≤ 3 个文件；输出流式不写索引。
- [ ] `change-sets` 稳态路径不再调用 `writeShardedSnapshot`；一次 draft 变更写入 ≤ 3 个文件。
- [ ] reclaim 的 settle 阶段不持跨进程门；`SETTLE_WINDOW_MS` 与门锁 deadline 的关系有断言。
- [ ] 任何跨进程持锁 > 2 s 在测试中判定失败（除显式修复/迁移路径）。
- [ ] 次要持久化的门锁超时不再中止轮次；主检查点失败仍有清晰 fail-closed 与真实错误文案。
- [ ] 两窗口并发 30 分钟零超时、零孤儿、零数据丢失（含 kill 掉一个窗口）。
- [ ] `AGENTS.md` 已补存储门锁契约；本文件已删除。
- [ ] `bun run compile`、`bun run lint` 通过；临时用例已删除。

---

## 9. 关键位置索引（基线 `a73be6c7`）

| 关注点 | 位置 |
|---|---|
| bakery 门、30 s deadline、超时文案 | `src/sessions/sessionDeletionAuthority.ts`：`withGate` ≈ `:256`–`:321`，deadline/throw 在 `:314` 附近 |
| 门等待观测回调与接线 | `src/sessions/sessionDeletionAuthority.ts:63`、`src/extension.ts:23` |
| associated-store 门（唯一 store 复用通道） | `src/sessions/sessionAssociatedPersistence.ts:8`–`:11` |
| store key 调用点 | `src/runs/draftRunStore.ts:1277`、`:1361`；`src/edits/changeSetStore.ts:1428`、`:1941`；`src/sessions/queue/queueStore.ts:112`；`src/sessions/queue/writeLeaseStore.ts:140`；`src/sessions/sessionHistoryCleanup.ts:191` |
| ChangeSet 队列 / flush / 全量快照 | `src/edits/changeSetStore.ts:150`、`:1277`、`:1286`、`:1427`、`:1436` |
| reclaim 持锁结算 | `src/edits/changeSetStore.ts:1940`、`:2016`、`:2027` |
| DraftRun 全量重写 / 去抖 / flush | `src/runs/draftRunStore.ts:1301`、`:1325`、`:1336`、`:1361`、`:683` |
| 检查点保存与失败分级点 | `src/provider/KeepseekChatViewProvider.ts:8880`、`:8958`、`:8967`、`:8969`、`:9131`、`:10152` |
| `storage_failure` 判定与 abort | `src/agent/runner.ts:499`、`:503`、`:592`–`:594` |
| Stop / 删除 / 截断路径的 flush | `src/provider/KeepseekChatViewProvider.ts:873`–`:874`、`:9441`–`:9446`、`:9479`–`:9480` |
| trace owner 字面量缺陷 | `src/agent/logging/performanceTrace.ts:45`、`:49`、`:57` |
| 用户文案 | `src/shared/i18n.ts` 的 `runStorageFailed`（位置用 `rg` 确认，勿信行号） |

---

## 10. 汇报模板（每个 PR 结束用）

```
PR：P<n> <标题>
改动：<文件:符号> …（只列实际改的）
核实前：<引用的证据行号/原文>
验证：<跑了什么命令 / 用例，真实输出或指标数值>
未验证：<例如“Windows 双窗口 E2E 未做，需用户执行”>
风险：<回滚方式 / 遗留问题>
```