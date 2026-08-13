# 第九章 上下文工程（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第九章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter9/第九章%20上下文工程.md)
> 本章代码：`code/`（npx tsx 直接运行，其中 context-agent.ts 与 codebase-maintainer.ts 需要 .env 配置）

前几章我们为智能体装上了记忆（第八章）与工具调用（第四章），但要让智能体在真实复杂场景中稳定地"思考"与"行动"，还缺一套**工程化方法**：在每一次模型调用前，持续、系统地为模型构造恰当的"上下文"。这就是本章的主题——**上下文工程（Context Engineering）**。

> 上下文是智能体的"工作台"。工作台整理得越好，智能体干活越稳；工作台上堆满杂物（无关历史、过期信息、冗余工具输出），再强的模型也会"走神"。

本章用 TypeScript 实现原书 HelloAgents 框架新增的三个组件：

- **ContextBuilder**（`code/context-builder.ts`）：上下文构建器，GSSC（Gather-Select-Structure-Compress）流水线，把系统提示词、用户查询、工具描述、历史消息、记忆组装成结构化的消息列表；
- **NoteTool**（`code/note-tool.ts`）：结构化笔记工具，工作过程中的信息沉淀——长时程任务的"外部记忆"；
- **TerminalTool**（`code/terminal-tool.ts`）：终端命令执行工具，让 Agent 按需探索文件系统（JIT 上下文）；
- **综合示例**：`code/context-agent.ts`（ContextBuilder 与 Agent 集成）、`code/codebase-maintainer.ts`（多天工作流：代码库维护助手）。

## 9.1 什么是上下文工程

提示工程（Prompt Engineering）关注"如何写好指令"；上下文工程回答一个更宏观的问题：**什么样的上下文配置，最有可能让模型产出我们期望的行为？**

所谓"上下文"，就是 LLM 采样时看到的那组 tokens。一个循环运行的智能体会不断产生下一轮推理可能相关的数据——工具输出、对话历史、检索结果……这些信息必须被**周期性地提炼**。上下文工程的"艺与术"，在于从持续扩张的"候选信息宇宙"中，**甄别哪些内容应当进入有限的上下文窗口**。

### 为什么重要：上下文腐蚀（context rot）

"大海捞针"（needle-in-a-haystack）基准揭示了一个现象：随着上下文窗口中的 tokens 增加，模型准确回忆信息的能力反而下降。Transformer 让每个 token 与所有 token 建立两两注意力关系（n² 级别），上下文越长，模型对这些关系的建模能力越被"拉薄"。

因此：**上下文必须被视作一种有限资源，且具有边际收益递减**。像人类有有限的工作记忆容量一样，LLM 也有一笔"注意力预算"——每新增一个 token，都消耗预算的一部分。

### 有效上下文的"解剖学"

在有限注意力预算约束下，目标是：**用尽可能少、但高信号密度的 tokens，最大化获得期望结果的概率**。围绕以下组件展开：

| 组件 | 要点 | 常见误区 |
|------|------|----------|
| 系统提示 | 分区组织（角色/任务/工具/输出），"最小必要信息集" | 过度硬编码 if-else 逻辑；过于空泛缺少具体信号 |
| 工具 | 职责单一、错误鲁棒、入参描述无歧义；"最小可行工具集" | 臃肿工具集：人类都说不准用哪个，别指望智能体 |
| 示例 | 精挑细选一组多样且典型的示例 | 把"所有边界条件"一股脑塞进提示 |
| 检索 | JIT 按需检索，只带"轻量化引用"（路径/URL） | 一次性预加载全部相关数据 |

### 面向长时程任务的三板斧

1. **压缩整合（Compaction）**：对话接近上限时高保真总结，用摘要重启新窗口；
2. **结构化笔记（Structured note-taking）**：关键信息写入上下文外的持久化存储，按需拉回（9.4 节 NoteTool）；
3. **子代理架构（Sub-agent）**：主代理负责规划综合，子代理在干净上下文中深挖，只回传凝练摘要。

## 9.2 环境准备

```bash
npm install        # 仅开发依赖：typescript / tsx / vitest
```

零运行时依赖：本章三个核心组件（ContextBuilder / NoteTool / TerminalTool）**不需要 API key**，直接运行：

```bash
npx tsx chapters/chapter09-context-engineering/code/context-builder.ts
npx tsx chapters/chapter09-context-engineering/code/note-tool.ts
npx tsx chapters/chapter09-context-engineering/code/terminal-tool.ts
```

两个综合示例需要配置 `.env`（与第 4 章相同）：

```bash
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_API_KEY=sk-your-key-here
OPENAI_MODEL=deepseek-chat
```

## 9.3 ContextBuilder：GSSC 上下文构建器

ContextBuilder 的设计目标是：**统一入口、稳定形态、预算守护、最小规则**。它把上下文构建拆成四个阶段：

```
Gather（汇集）→ Select（选择）→ Structure（结构化）→ Compress（压缩）
```

### 9.3.1 核心数据结构

```typescript
/** 候选信息包：信息的基本单元 */
export interface ContextPacket {
  content: string;            // 信息内容
  timestamp: Date;            // 时间戳（新近性评分用）
  tokenCount: number;         // token 数量（估算）
  relevanceScore: number;     // 相关性分数 0-1；0.5 = 默认值，Select 时按 Jaccard 重算
  metadata: Record<string, string>;  // type 决定 Structure 阶段的分区归属
}

export interface ContextConfig {
  maxTokens: number;          // token 预算（默认 3000）
  reserveRatio: number;       // 为系统指令预留的比例（默认 0.2）
  minRelevance: number;       // 最低相关性阈值（默认 0.1）
  enableCompression: boolean; // 是否启用兜底压缩
  recencyWeight: number;      // 新近性权重（默认 0.3）
  relevanceWeight: number;    // 相关性权重（默认 0.7，两者之和必须为 1）
}
```

### 9.3.2 Gather：多源信息汇集

所有信息源被统一封装为 `ContextPacket`。关键设计是**容错与优先级**：

```typescript
// code/context-builder.ts（节选）
gather(input: BuildInput): ContextPacket[] {
  // 1. 系统指令：最高优先级，不参与评分（始终保留）
  // 2. 工具描述：进入 [Tools] 分区，同样始终保留
  // 3. 长期记忆（原书 MemoryTool 检索结果 → 这里抽象为 memories 数组）
  // 4. 外部证据（原书 RAGTool 检索结果 → evidence 数组）
  // 5. 对话历史：只保留最近 5 条，避免上下文窗口被历史占据
  const recentHistory = (input.conversationHistory ?? []).slice(-5);
  // 6. 自定义信息包（NoteTool 检索出的笔记等）
}
```

### 9.3.3 Select：智能信息选择

评分机制只依赖两个维度——**相关性 + 新近性**，权重可配置：

```typescript
// 相关性：Jaccard 词重叠（生产环境可替换为向量相似度）
const intersection = contentWords ∩ queryWords;
relevance = intersection / union;

// 新近性：指数衰减，24 小时内保持高分
recency = exp(-0.1 × ageHours / 24);   // 钳制在 [0.1, 1.0]

// 综合分数
combined = relevanceWeight × relevance + recencyWeight × recency;
```

低于 `minRelevance` 的信息被过滤，剩下的按综合分数**降序贪心填充** token 预算——确保在有限预算内选择最有价值的信息。

### 9.3.4 Structure：结构化输出

选中的信息包按 `metadata.type` 归入固定分区。清晰的分区让人类和模型都更容易理解结构，也便于调试与 A/B 测试：

```
[Role & Policies]    系统指令（角色定位与行为准则）
[Task]               当前任务
[Tools]              工具描述
[Evidence]           外部检索证据
[Context]            对话历史、记忆、笔记
[Output]             期望的输出格式
```

### 9.3.5 Compress：兜底压缩

超预算时按**分区**整体保留/截断，保持结构完整性，截断处打上标记（生产环境可将截断替换为 LLM 摘要）：

```
[ContextBuilder] 上下文超限（533 > 150），执行压缩
[ContextBuilder] 压缩完成：533 -> 153 tokens
...
[Evidence]
非常长的证据内容。非常长的证据内容。……非常长的证据
[... 内容已压缩 ...]
```

### 9.3.6 完整使用示例

```typescript
import { ContextBuilder } from "./context-builder.js";

const builder = new ContextBuilder({ maxTokens: 3000 });
const result = builder.build({
  userQuery: "如何优化 Pandas 的内存占用？",
  conversationHistory: [...],        // 最近 5 条自动保留
  memories: [{ content: "用户使用 Python 和 Pandas", importance: 0.8 }],
  evidence: ["分块读取大文件可以降低内存峰值。"],
  toolDescriptions: ["- calculator：执行精确计算"],
  systemInstructions: "你是一位资深的 Python 数据工程顾问。",
});

// result.text     —— 结构化上下文字符串（可作 systemPrompt）
// result.messages —— 组装好的消息列表，直接传给 LlmClient.chat()
// result.stats    —— { gathered, selected, tokensUsed, compressed }
```

实际运行输出（节选）：

```
[ContextBuilder] 汇集了 11 个候选信息包
[ContextBuilder] 选择了 11 个信息包，共 325 tokens

[Role & Policies]
你是一位资深的 Python 数据工程顾问。你的回答需要：1) 提供具体可行的建议 ...

[Task]
如何优化 Pandas 的内存占用？

[Tools]
- calculator：执行精确的数学表达式计算，如 "2+3*4"
- search：网页搜索引擎，当需要回答关于时事、事实...

[Evidence]
Pandas 内存优化的核心策略包括：1. 使用合适的数据类型（如 category 代替 object）...

[Context]
记忆：用户正在开发数据分析工具，使用 Python 和 Pandas
user: 我正在开发一个数据分析工具
assistant: 很好！数据分析工具通常需要处理大量数据...

[Output]
请基于以上信息，提供准确、有据的回答。
```

## 9.4 NoteTool：结构化笔记

NoteTool 是"长时程任务"的结构化外部记忆：每个笔记是一个独立的 `.md` 文件，头部是 YAML 前置元数据，正文是 Markdown，另维护 `notes_index.json` 索引用于快速检索。**人类可读 + 版本控制友好 + 易于回注上下文**。

### 9.4.1 为什么需要 NoteTool

MemoryTool（第八章）关注**对话式记忆**；对于需要长期追踪、结构化管理的**项目式任务**，需要一种更轻量、更人类友好的记录方式。典型类型：

| 类型 | 用途 |
|------|------|
| `task_state` | 阶段性进展和状态 |
| `conclusion` | 重要结论和发现 |
| `blocker` | 阻塞问题（优先级最高，检索时优先注入） |
| `action` | 下一步行动计划 |
| `reference` | 重要参考资料 |

### 9.4.2 存储格式

```markdown
---
id: "note_20260813_035917_0"
title: "重构项目 - 第一阶段"
type: "task_state"
tags: [refactoring, phase1]
created_at: "2026-08-13T03:59:17.000Z"
updated_at: "2026-08-13T03:59:17.000Z"
---

# 重构项目 - 第一阶段

## 完成情况
已完成数据模型层的重构，测试覆盖率达到 85%。
```

> **与原书的差异**：Python 版用 PyYAML 读写前置元数据；本项目零运行时依赖，内置了一个极简的前置元数据序列化/解析器（`buildFrontMatter` / `parseFrontMatter`，只处理字符串与字符串数组两种值）。

### 9.4.3 七个核心操作

```typescript
const notes = await NoteTool.open("./project_notes");   // 工厂方法：创建目录并加载索引

await notes.create({ title, content, noteType: "blocker", tags: ["urgent"] }); // → NoteMeta
await notes.read(noteId);                               // → { metadata, content }
await notes.update(noteId, { content: "..." });         // 自动刷新 updated_at
await notes.search({ query: "依赖", limit: 5 });        // 标题+正文子串匹配
await notes.list({ noteType: "blocker" });              // 类型/标签过滤
await notes.summary();                                  // 总数 + 类型分布 + 最近 5 条
await notes.delete(noteId);
```

跨会话持久化的本质：**笔记目录就是状态**。第二天的新进程重新 `NoteTool.open` 同一目录，索引从磁盘恢复，进度完整延续。

### 9.4.4 与 ContextBuilder 的集成

每轮对话前检索相关笔记，转为 `ContextPacket` 注入（`context-agent.ts` 的 `retrieveNotePackets`）：

```typescript
const relevanceMap = { blocker: 0.9, action: 0.8, task_state: 0.75, conclusion: 0.7 };
// blocker 优先 + 关键词搜索 → 合并去重 → ContextPacket（type: "note"）→ customPackets
```

笔记按类型获得不同相关性分数——阻塞项永远是上下文里的"贵宾"。

## 9.5 TerminalTool：即时文件系统访问

很多场景中智能体需要**即时访问和探索文件系统**——查看日志、分析代码库结构、检索配置。这就是 9.1 节"JIT 上下文"理念的落地：不预先加载所有文件，而是**按需探索**，其认知模式更贴近人类（用文件系统当外部索引，而不是死记硬背）。

### 9.5.1 四层安全机制

```typescript
const terminal = new TerminalTool({
  workspace: "./project",     // 沙箱工作目录
  timeoutMs: 30_000,          // 第三层：超时控制
  maxOutputBytes: 64 * 1024,  // 第四层：输出大小限制
});
```

| 层 | 机制 | 示例 |
|----|------|------|
| 1 | 命令白名单（只读命令） | `rm -rf /` → `❌ 不允许的命令：rm` |
| 2 | 工作目录沙箱 | `cat /etc/passwd` → `❌ 已拦截：命令中包含绝对路径` |
| 2+ | 路径逃逸拦截 | `cd ../../../etc` → `❌ 不允许访问工作目录外的路径` |
| 2+ | 命令串联/重定向拦截 | `ls && rm -rf .` → `❌ 已拦截：...串联符号` |
| 3 | 超时控制 | 超时 → `❌ 命令执行超时` |
| 4 | 输出截断 | 超限 → `⚠️ 输出被截断` |

TS 版比原书更严：管道命令（`|`）**逐段校验白名单**（引号内的管道符如 `grep 'a\|b'` 不会被误切），并额外拦截 `;`、`&&`、`||`、反引号、`$()`、`>` 重定向。

### 9.5.2 典型使用模式

```typescript
await terminal.run("ls -la");                                  // 探索式导航
await terminal.run("cd src");                                  // 沙箱内导航（cd 状态化）
await terminal.run("grep -rn 'TODO' .");                       // 代码库分析
await terminal.run("head -n 5 data/sales_2024.csv");           // 数据文件预览
await terminal.run("grep ERROR logs/app.log | tail -n 3");     // 日志分析（管道组合）
await terminal.run("tail -n +2 data/sales_2024.csv | cut -d',' -f2 | sort | uniq -c");
```

实际运行输出（节选）：

```
场景3：日志文件分析
2. 统计错误类型分布：
   2 DatabaseConnectionError:
   1 TimeoutError:

安全机制演示（四层防护）
1. 尝试执行危险命令 rm：
❌ 不允许的命令：rm
允许的命令：awk, cat, cut, df, dir, du, echo, egrep, fgrep, file, find, grep, ...

4. 尝试命令串联：
❌ 已拦截：命令中包含 ; 或 && / || 串联符号，一次只能执行一条命令（管道 | 除外）
```

**与其他工具协同**：TerminalTool 发现的信息 → 记入 NoteTool（blocker 笔记）或转为 `ContextPacket`（type: `code_structure`/`code_analysis`）注入上下文——这正是 9.6 节 CodebaseMaintainer 的做法。

## 9.6 长程智能体实战：多天工作流

把三大组件整合起来，就是原书的**代码库维护助手**（TS 版 `code/codebase-maintainer.ts`，需要 API key）：

```
用户输入 → 按模式预处理（TerminalTool 即时探索）
        → 检索相关笔记（NoteTool，blocker 优先）
        → ContextBuilder 构建优化上下文
        → ReActAgent 带工具执行（terminal + note_tool）
        → 后处理（按关键词自动创建 blocker/action 笔记）
        → 更新对话历史（保留最近 10 轮）
```

四种工作模式（与原书一致）：`explore`（find 探索结构）、`analyze`（wc -l 统计 + grep TODO）、`plan`（回顾 task_state 笔记）、`auto`（自主决策）。

**三天工作流**（`npx tsx .../codebase-maintainer.ts`）：

```
第一天：探索代码库（Agent 自主探索，记录架构笔记）
第二天：分析代码质量（grep TODO / 行数统计，自动创建 blocker 笔记）
第三天：规划重构任务（回顾前两天的笔记，制定 task_state 计划）
一周后：新会话打开同一笔记目录 → 跨会话状态延续，回顾进度并生成报告
```

**跨会话延续的关键**：笔记目录是持久化状态；每次新会话用 `CodebaseMaintainer.create({ notesDir })` 指向同一目录即可"断点续传"。

> 原书 `codebase/` 子目录是一个演示用 Python 代码库（约 350 行：models/api_client/data_processor/utils），供维护助手探索。其思想是"给 Agent 一个真实的小代码库当靶子"——TS 版不照搬整个目录，演示时用临时目录生成等价的小型 TS 项目（`src/data_processor.ts`、`src/api_client.ts`，含 TODO 注释），教学效果相同且零仓库污染。

## 9.7 运行与测试

```bash
# 纯本地示例（无需 API key）
npx tsx chapters/chapter09-context-engineering/code/context-builder.ts
npx tsx chapters/chapter09-context-engineering/code/note-tool.ts
npx tsx chapters/chapter09-context-engineering/code/terminal-tool.ts

# 综合示例（需要 .env）
npx tsx chapters/chapter09-context-engineering/code/context-agent.ts
npx tsx chapters/chapter09-context-engineering/code/codebase-maintainer.ts

# 测试
npx vitest run chapters/chapter09-context-engineering
```

测试覆盖（18 个用例）：ContextBuilder 的消息列表组装 / Select 相关性过滤 / 系统指令恒保留 / Compress 截断标记 / Jaccard 与新近性衰减 / 配置校验；NoteTool 全生命周期（创建/读取/更新/搜索/列出/摘要/删除）与跨实例持久化；TerminalTool 白名单、路径逃逸、命令串联、输出截断与引号内管道符。

## 9.8 与原书的差异

| 原书（Python） | 本 TS 版 |
|----------------|----------|
| `pip install hello-agents` | 本章组件在 `code/` 内自包含实现 |
| `subprocess.run` 执行命令 | `node:child_process` 的 `exec`（cwd + timeout） |
| PyYAML 读写前置元数据 | 内置极简前置元数据序列化/解析器 |
| 可选挂载 MemoryTool / RAGTool | 抽象为 `memories` / `evidence` 输入数组，由调用方喂入 |
| 嵌入模型配置（TF-IDF / sentence-transformers / dashscope） | 整段省略（语义记忆不在本章范围） |
| 白名单只检查基础命令 | 管道逐段校验 + 拦截 `;` `&&` `$()` `>` 等 |
| 原书 codebase 子目录（演示用 Python 代码库） | 临时目录生成等价 TS 演示项目，思想一致 |

## 9.9 本章小结

- **上下文是稀缺资源**：注意力预算有限，上下文腐蚀真实存在——工程化的筛选比无限堆信息更重要；
- **GSSC 流水线**：Gather（多源汇集、容错）→ Select（相关性×新近性评分 + 贪心预算填充）→ Structure（分区模板）→ Compress（分区级兜底截断）；
- **NoteTool**：Markdown + 前置元数据的持久化笔记，blocker 优先注入上下文，笔记目录就是跨会话状态；
- **TerminalTool**：四层安全机制下的 JIT 文件系统探索，让 Agent 像人类开发者一样按需查看而不是全量加载；
- **多天工作流** = 即时访问（TerminalTool）+ 持久笔记（NoteTool）+ 智能筛选（ContextBuilder）+ 带工具执行（ReActAgent）；
- 工程实践从"推理前一次性检索"走向"**及时（JIT）上下文**"：维护轻量化引用，运行时按需加载。

**下一章预告**：第十章介绍智能体通信协议（A2A / MCP 等），学习如何让智能体与外部世界进行更广泛的交互。
