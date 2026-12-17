> **English: [README.en.md](./README.en.md) | 中文：本文档**

<p align="center">
  <img src="resources/keepseek.png" alt="KeepSeek Logo" width="160">
</p>

# KeepSeek

## 一、什么是 KeepSeek？

KeepSeek 是一个开源的 VS Code 侧边栏编程 Agent：模型由你选择，上下文由你掌控，修改与命令由你决定是否执行。

<div align="center">

| | |
| --- | --- |
| **任选模型** | 一个入口接入 DeepSeek、Kimi、GLM、Qwen、OpenAI / Anthropic 兼容服务与本地 Ollama，官方与第三方端点自由切换 |
| **项目上下文** | 选区、文件、目录、终端输出、调试日志与行号引用，随对话按需展开 |
| **Agent Skills** | 用 `SKILL.md` 教会 Agent 可复用的工作流；兼容 Codex 共享目录，输入 `$` 即用 |
| **受限子代理** | 并行调查、审查与提案，中间过程隔离，只把精炼结果交回主会话 |
| **批准边界** | 修改先看 Diff，命令先看完整提案；请求批准、帮我审批、只读模式与工作区信任逐层把关 |
| **可回滚改动** | 每次 Apply 都有 ChangeSet 记录，可随时 Revert 回到修改前 |
| **路径级引用与授权** | 行段引用 `<path#L10-L20>` 精确喂上下文，工作区外文件需明确授权 |
| **预算与成本可见** | 上下文用量、缓存命中、token 与费用按账号、模型、来源清晰拆分 |

</div>

> 成熟度：多模型、Skills、子代理、审批边界与变更回滚为完整支持；MCP 运行时、插件事件钩子、`/undo` 对话回滚与终端 / 移动端形态不在当前范围。

## 二、把你选择的模型，变成真正能干活的编程 Agent

**KeepSeek 是一个开源的 VS Code 侧边栏编程 Agent：模型由你选择，上下文由你掌控，修改与命令由你决定是否执行。**

它把多家 AI 服务、项目上下文、代码探索、文件修改和命令执行放进同一套工作流。你不必在浏览器、终端和编辑器之间来回复制，也不必为了换模型重新适应一套工具。

KeepSeek 最实用的地方，可以归结为五件事：

- **不绑定模型服务**：DeepSeek、Kimi、GLM、QwenCloud、OpenAI、Anthropic 兼容服务和本地 Ollama 可以同时接入，按任务自由切换；
- **理解你正在写的项目**：选区、文件、目录、终端输出和调试日志都能直接成为对话上下文，Agent 也能按需搜索和重读代码；
- **能动手，但不越权**：修改先给你看 Diff，命令先展示完整内容；是否应用或执行，由当前审批模式决定；
- **适合长任务**：会话按项目保存，支持 Skills、子代理协作、上下文压缩和用量统计，让复杂任务更容易持续推进。
- **启动快、成本低**：冷启动立即可用，常用设置启动即就绪；用量估算带缓存、提示缓存命中率高，长对话更省 token、更省钱；

如果你想保留自己的 API、模型和成本选择权，又希望在 VS Code 里获得一套完整的 Agent 工作流，KeepSeek 就是为此而做。

**开源软件 · MIT License · [GitHub](https://github.com/kmvdata/keepseek)**

---

## 三、从接入模型到完成任务

### 1. 一个入口管理所有模型

KeepSeek 以“账号”管理模型连接。个人账号、团队网关、第三方兼容服务和本地模型可以分开配置；一个账号也可以管理多个模型。切换模型时，对话入口、上下文引用和安全确认方式都不变。

![KeepSeek 支持的模型服务](images/support_services.png)

目前支持官方 DeepSeek、Kimi、GLM、QwenCloud，OpenAI Chat Completions / Responses 兼容服务、Anthropic Messages 兼容服务，以及本地 Ollama。各协议独立处理流式响应、工具调用和推理内容；兼容端点没有模型列表时，也可以手动添加模型。

API Key 只保存在扩展宿主的专用数据目录中，不写入工作区或 Git。

配合账号体系，KeepSeek 还提供一系列省心的模型管理细节：

- **全局默认模型**：可将任一可用模型“设为默认”，未显式选择时自动采用，且跨工作区保持一致；默认模型不可用时自动清除，不会静默卡住任务；
- **模型别名**：为常用账号或模型自定义别名，切换时一眼认出；
- **按模型调参**：每个模型可单独设置上下文窗口与最大输出（支持 K/M tokens 紧凑表达），并可控制其在模型列表中的可见性；
- **生成期间可切换**：等待回复时即可排队切换模型，连续选择只生效最后一次；后台任务保持启动时的模型，不会中途换路。

### 2. 把真正相关的上下文交给 AI

KeepSeek 常驻 Secondary Sidebar。打开 `KeepSeek: Open Chat`、选择账号和模型后，就可以直接围绕当前项目提问：

- 在编辑器中选中代码，通过右键或 `Cmd+L` / `Ctrl+Shift+L` 加入对话；首次启动会自动补齐缺失的这两组快捷键（写入用户级 keybindings.json），无需手动配置；
- 从 Explorer 添加文件或目录，也可以直接拖入输入框；
- 引用终端、Output 面板或 Debug Console 中的运行信息；
- 用 `<path#L10-L20>` 只提供需要的行段；
- 让 Agent 使用只读工具搜索文本、查看目录、查找声明与引用，并读取 Git 状态和 Diff。

模型需要细节时会重新读取当前文件，避免长期依赖几轮之前的旧代码。工作区外的文件必须先获得授权，二进制、媒体、归档和超限内容不会被当作文本上下文读取。

KeepSeek 与 Codex 共享项目 `.agents/skills/<name>/SKILL.md`、可选 `agents/openai.yaml`，以及全局/任务目录链中的 `AGENTS.md`、`AGENTS.override.md`。个人 Skill 放在 `~/.agents/skills`；`CODEX_HOME`（默认 `~/.codex`）用于配置和全局指令，不改变个人 Skill 目录。

通过命令菜单浏览 Skills，或键入 `$` 按名称和来源选择。多根或子目录任务先用 **KeepSeek: Select Task Directory / 选择任务目录**；单根默认工作区目录。标准 YAML 的隐式资格默认开启；会话选择不能绕过共享配置禁用。创建操作将标准 Markdown 和策略 YAML 放入同一待确认 ChangeSet。

共享范围以本机实现为准：KeepSeek 只读取上述文件与文档化的配置子集，保留自己的审批与执行边界，不提供 Codex MCP 运行时。不再扫描旧 Skill 目录或自动读取/迁移 Legacy Memory。MCP、Codex 账号和私有工具不在共享范围内。

Shared configuration: use the same standard Skill and scoped instruction files in both hosts. Choose a task directory for multi-root/subdirectory work. KeepSeek reads the documented configuration subset, preserves its own approval and execution boundaries, and does not provide a Codex MCP runtime. The shared-file scope and parsing boundaries are documented in [SUBAGENTS.md](SUBAGENTS.md) and the Skill entries in `AGENTS.md`.

### 3. 让 Agent 修改和验证，但保留清晰边界

KeepSeek 把“提出改动”和“真正执行”分开：

- 文件创建、修改和删除先生成待确认改动，你可以查看 Diff，再选择 Apply、Discard 或 Revert；
- 任意命令先生成完整的运行提案，明确展示程序、参数、工作目录、环境与风险；
- 删除、文件冲突、未保存编辑器和未信任工作区都有额外保护；
- 内置验证只运行固定的 `compile`、`lint` 和 `test`，失败后可以继续准备修复并再次审核。

因此，Agent 可以完成真实工程任务，但不会在你看不到的地方静默改写文件或执行命令。

任务量更大的场景同样可控：

- **批量命令执行**：一轮内提出的多条待确认命令可合并为一批，一次授权按序执行、逐条显示进度，并支持随时停止；授权随会话、审批模式或工作区信任变化而自动失效；
- **预算耗尽自动续跑**：前台任务达到工具轮次或次数上限后，仅在确有新进展时自动开启新一轮继续完成工作（默认最多 8 轮，可配置）；修改与命令仍按所选审批模式处理；
- **大文件也能精确改动**：超大文件用行段续读与精确的增量编辑处理，每处改动仍逐项可见、可审阅。

### 4. 用命令菜单控制当前任务

点击输入框下方的 **`/` 按钮**，即可打开命令菜单。你可以在这里调用 Skills、切换主模型和子代理模型、调整审批模式与自动压缩阈值，以及控制 Thinking 强度。

<p align="center">
  <img src="images/cmd_menu_zh.png" alt="KeepSeek 命令菜单" width="760">
</p>

上述菜单截图为历史界面，当前审批入口以以下说明为准。

审批模式有三档：

- **只读模式**（`readonly`）：只讨论与调查，不生成任何文件草稿或 ChangeSet。调查类命令仍会先给出草案，需要你逐条批准后才会运行；
- **请求批准**（默认，`ask`）：文件写入和命令执行由你逐项或批量确认，每次验证运行也需要单独确认；
- **全部批准**（`approve-all`）：宿主在可执行的草稿或命令创建后立即应用或派发，没有确认提示，也没有审批模型。

<p align="center">
  <img src="images/approval-card_zh.png" alt="KeepSeek 审批模式选择" width="420">
</p>

审批模式是会话级设置，按项目保存，在该项目中新建或切换会话时继续使用，且只能由你在聊天中切换。选择“全部批准”后，整个项目中仍有待审核草稿的会话都会被推进；不在前台的会话也会被处理，而命令只在其所属会话打开时派发。

三档模式都保留同样的硬检查：工作区信任、精确的外部范围授权、草稿身份与哈希、文件冲突、脏编辑器、受保护路径与一次性执行许可。每次写入或启动前都会重新检查。

“全部批准”不会在同一轮内重试；仍待处理的草稿要么有排定的下一次尝试，要么在卡片上给出可见原因。无法自动应用的文件草稿会转为等待人工审批，并使用相同检查；工作区未信任或身份无法确认等硬检查不会提供强行应用。

任务运行中可以随时停止，或切回“请求批准”撤销后续自动操作。项目命令与固定验证默认在平台隔离中运行；只有在用户级 `kmvdata.keepseek.projectExecution=host` 下，才会以扩展宿主账号权限运行，且没有操作系统沙箱。

### 5. 让长任务持续推进，也看得清成本

会话按项目保存，支持收藏、重命名、筛选和复制。复杂任务可以交给多个受限子代理并行调查、审查或准备修改提案；子代理的中间过程保持隔离，只把精炼结果交回主会话，最终改动仍沿用相同的审核边界。详细机制见 [SUBAGENTS.md](SUBAGENTS.md)。

长会话会在保留关键目标、决策、错误和待办的同时压缩过期上下文，并尽量维持提示缓存命中。你可以选择提前清理、均衡或缓存优先，不需要手动计算上下文还能容纳多少内容。

将鼠标悬停在输入区底部的用量指示器上，可以快速查看上下文占用、会话 token、缓存命中率、费用、轮次与余额：

<p align="center">
  <img src="images/stat_zh.png" alt="KeepSeek 用量统计概览" width="304">
</p>

点击指示器可打开“用量详情”，继续查看上下文窗口、压缩位置、会话指标，以及按账号、模型、请求来源或类型拆分的用量：

<p align="center">
  <img src="images/stat_detail_zh.png" alt="KeepSeek 用量统计详情" width="480">
</p>

服务商能够可靠返回价格、余额或缓存数据时，KeepSeek 会如实展示；数据不可用时会明确标注，不估算成看似精确的结果。

性能也从打开 VS Code 的第一秒开始：冷启动立即可用空会话，主模型、子代理模型与审批模式等设置启动即就绪；稳定的输入直接复用上下文用量估算缓存，显示更快、计算更省；并发的多个窗口写入互不影响；配合按会话固定的协议与工具 schema，多轮对话保持更高的提示缓存命中率，长任务的实际成本更低。

### 6. 为什么 KeepSeek 不提供 Goal 模式

所谓 Goal 模式，通常是指：用户给出目标与验收条件，Agent 持续执行，直到交付经宿主验证的结果，或指出需要用户采取什么行动才能继续。它真正新增的产品承诺不是“多跑几轮”，而是**用户不必持续盯守，系统也能给出可信且可处置的终态**。

这个承诺只有同时满足以下条件才成立：任务确实需要跨轮自主推进；完成标准能够被宿主可靠验证；执行可以在明确的权限与资源上限内安全恢复；而且这些能力不能被常规模式或更具体的工作流等价替代。缺少任何一项，通用 Goal 模式要么不可靠，要么没有必要。

一般程序是否满足任意自然语言目标，不存在通用、完备的自动判定方法；测试通过、编译成功等检查只能验证事先约定的局部标准。轮次耗尽或无进展熔断虽然能安全停止资源消耗，却没有完成任务，也未必能给出用户可以直接解除的阻塞，因此不能兑现上述终态承诺。

可以把这个边界拆成下图的两个维度：横轴表示任务是否复杂到需要跨轮自主推进，纵轴表示验收结果能否由宿主可靠验证。四个象限分别对应四种不同的处理方式：

```mermaid
quadrantChart
    title 通用 Goal 模式的适用性
    x-axis 任务简单 --> 任务复杂
    y-axis 验收不可由宿主验证 --> 验收可由宿主验证
    quadrant-1 专用、受控、可审计工作流
    quadrant-2 常规模式 + 审批
    quadrant-3 保留用户判断与交互
    quadrant-4 无法可靠验收
```

图中左侧的简单任务不需要额外的跨轮调度：验收明确时使用常规模式和当前审批方式即可，验收主观时则应保留用户判断。右下的复杂但不可验证任务无法可靠区分“完成”与“模型认为完成”，不适合承诺无人盯守。只有右上的复杂且可验证任务适合持续自动推进，但它更适合由测试、编译、检查和受控后台修复等专用工作流承载，而不是抽象成覆盖任意目标的通用模式。

因此，四个象限中没有一个必须依赖通用 Goal 模式。KeepSeek 不提供这一模式，也不承诺“无人盯守直到任意目标完成”。长任务继续由上下文续跑、子代理和帮我审批等现有机制推进；能够机械验收的闭环则以明确、受限、可审计的专用工作流提供。这样可以保留长任务能力，同时避免引入无法普遍兑现的完成承诺、额外费用和新的跨轮状态复杂度。

---

## 四、开发、打包与项目资料

开发约束见 [AGENTS.md](AGENTS.md)，子代理专题见 [SUBAGENTS.md](SUBAGENTS.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。

### 本地开发

项目要求 VS Code `^1.106.0`，KeepSeek 默认位于右侧 Secondary Side Bar。常用开发命令统一通过 Bun 运行：

```bash
bun install
bun run compile
```

用 VS Code 打开仓库后按 `F5`，即可启动 Extension Development Host 调试扩展。修改源码后，可执行以下检查：
```bash
bun run lint
```

需要验证当下版本某个具体行为时，临时写 `test/<name>.test.ts`，用 `bun run build:test && bun run test` 跑完即删：`test/` 不保存长期回归套件。```

核心代码按职责拆分：`src/agent/` 负责任务编排与模型协议，`src/context/` 负责引用展开，`src/edits/` 与 `src/runs/` 负责待确认修改和命令，`src/sessions/` 负责会话持久化，`src/webview/` 负责侧边栏界面。维护前请先阅读 [AGENTS.md](AGENTS.md)，其中记录了缓存、安全和改动影响面的项目约定。

### 打包与本机验证

生成普通 VSIX：

```bash
bun run package
```

生成市场发布包：

```bash
bun run package:market
```

`package:market` 会清理旧产物、重新编译、带上运行时依赖，并检查 VSIX 的依赖和入口。请勿使用 `npx vsce package --no-dependencies`，否则发布包可能缺少运行时依赖。

在本机一键重新打包、卸载旧版并安装新版：

```bash
bun run reinstall:vsix
```

打包脚本自动解析 `vsce` 与 `tsc`，不依赖 `node_modules/.bin` 的具体形式。Windows 上请避免在网络共享（UNC 路径，如 `\\server\share\repo`）里构建：`cmd.exe` 无法以 UNC 路径作为工作目录，会回退到 `C:\Windows` 执行，导致找不到 `package.json` 和 `node_modules/.bin`。若依赖目录是用其他平台的工具安装的（`.bin` 下只有 POSIX 符号链接、缺少 `*.cmd`/`*.exe` 启动器），请在本机重新执行 `bun install` 或 `npm ci` 以生成 Windows 启动器。

### 维护资料

- [Agent 开发约定与改动路由](./AGENTS.md)
- [子代理架构、安全与用量](./SUBAGENTS.md)
- [变更记录](./CHANGELOG.md)

### 致谢

KeepSeek 早期的上下文与缓存设计曾受到 **Reasonix** 启发，在此致谢。

项目以 [MIT License](./LICENSE) 开源。如果 KeepSeek 帮到了你，欢迎 Star、点赞或把它分享给需要的朋友；任何 Issue 与改进建议都同样欢迎。
