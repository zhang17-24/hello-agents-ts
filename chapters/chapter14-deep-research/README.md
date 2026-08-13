# 第十四章 自动化深度研究智能体（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第十四章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter14/第十四章%20自动化深度研究智能体.md)
> 原书代码：[helloagents-deepresearch/backend](https://github.com/datawhalechina/hello-agents/tree/main/code/chapter14/helloagents-deepresearch/backend)（FastAPI 后端）
> 本章代码：`code/`（npx tsx 直接运行，`--mock` 模式无需 API Key 完整实跑）

在第十三章的旅行助手中，我们体验了如何把多智能体系统落地为一个产品。本章继续向前，聚焦「知识密集型应用」：**构建一个能够自动化执行深度研究任务的智能体助手**。

相比旅行规划，深度研究的难点在于信息的不断发散、事实的快速更新以及用户对引用来源的高要求。为了交付可信的研究报告，智能体需要三个核心能力：

1. **问题剖析**：将用户的开放主题拆解为可检索的查询语句；
2. **多轮信息采集**：结合不同搜索 API 持续挖掘资料，并去重整合；
3. **反思与总结**：依据阶段结果识别知识空白，并生成结构化总结。

## 14.1 什么是深度研究智能体

### 14.1.1 与普通问答的区别

普通的 LLM 问答是一次性的：用户提问 → 模型凭参数记忆回答。这种方式有两个致命问题：

- **知识截止**：模型不知道训练数据之后发生的事；
- **无法溯源**：回答里没有出处，无法验证真假。

深度研究智能体把「回答问题」升级为「做研究」：

```
普通问答：  提问 ──────────────→ 模型直接回答（无来源，可能幻觉）
深度研究：  主题 → 拆解子问题 → 多源检索 → 交叉验证 → 结构化报告（带引用）
```

| 维度 | 普通问答 | 深度研究智能体 |
|------|---------|----------------|
| 信息来源 | 模型参数记忆 | 实时多源检索 |
| 过程 | 单次调用 | 规划 → 检索 → 综合 多阶段 |
| 输出 | 一段回答 | 结构化报告 + 参考文献 |
| 可信度 | 无法溯源 | 逐条可追溯、交叉验证 |
| 耗时 | 秒级 | 分钟级 |

原书给出了深度研究助手的四个核心价值：**节省时间**（1-2 小时的研究压缩到 5-10 分钟）、**提高质量**（系统化流程避免遗漏）、**可追溯**（记录所有来源）、**可扩展**（轻松添加新引擎和数据源）。

### 14.1.2 与 RAG 的区别

RAG（检索增强生成）和深度研究都做「检索 + 生成」，很容易混淆。它们的本质区别在于**检索的主动性**：

| 维度 | RAG | 深度研究智能体 |
|------|-----|----------------|
| 检索次数 | 一次（通常） | 多轮、多查询 |
| 查询构造 | 用户原句或向量相似度 | Agent 主动拆解、改写、补查 |
| 阅读方式 | 直接拼接上下文 | 逐条阅读、总结、去重、交叉验证 |
| 输出 | 回答 | 结构化报告（引用 + 参考文献） |
| 典型形态 | 单 Agent 管线 | 多 Agent 协作 |

可以把 RAG 看作深度研究系统的「检索腿」：本章的 Searcher 本质上就是在做检索增强，但检索**不是由向量数据库命中决定的，而是由 Planner 规划、Searcher 自主执行的**。

## 14.2 工作流程设计

原书提出了 **TODO 驱动的研究范式**：把「研究」这个复杂任务转化为「规划 → 执行 → 整合」的流程。核心思想是把研究主题分解为 3-5 个子任务（TODO），逐个执行并整合结果——太少覆盖不全，太多会冗余。

以「Datawhale 是一个什么样的组织？」为例：

```
用户输入：Datawhale 是一个什么样的组织？
  ├─ TODO 1：基本概念与背景（组织定位、成立时间）
  ├─ TODO 2：代表性实践与项目（开源教程）
  ├─ TODO 3：社区生态与运营（学习模式）
  └─ TODO 4：影响力与发展趋势（社会贡献）

每个 TODO：搜索资料 → 总结关键信息 → 记录来源引用
最终整合：结构化报告（概述 + 分任务分析 + 总结 + 参考文献）
```

TS 版在此基础上扩展为**五阶段流水线**（`code/orchestrator.ts` 的 `DeepResearchOrchestrator`）：

```
阶段 1 问题澄清   ClarifierAgent：宽泛主题 → 聚焦的研究问题 + 3-5 个澄清子问题
阶段 2 生成检索计划 PlannerAgent：输出 3-5 个 TODO（title / intent / query）
阶段 3 并行检索   SearcherAgent × N：每个 TODO 一个 ReAct 检索员，Promise.all 并行
阶段 4 综合去重   跨任务合并来源、按 URL 去重（交叉验证的数据基础）
阶段 5 写报告     WriterAgent 生成报告主体 + 编排器确定性追加参考文献
```

与原书三阶段（规划/执行/报告）的对应关系：原书「执行阶段」= 我们的阶段 3 + 4；阶段 1 是新增的——实践中用户主题经常太宽泛（「研究一下 RAG」），先澄清再规划能显著提升检索计划的质量。

## 14.3 多 Agent 协作

### 14.3.1 职责划分

三个（加一个）Agent 各司其职，每个都足够简单、易于单独调试——这是多 Agent 设计的核心收益：

| Agent | 原书对应 | 职责 | 实现方式 |
|-------|---------|------|---------|
| ClarifierAgent | （新增） | 把宽泛主题改写为聚焦问题 + 子问题 | `chatJSON` 结构化输出 |
| PlannerAgent | TODO Planner | 拆解 3-5 个 TODO，每个含标题/意图/检索词 | `chatJSON` 输出 `{"tasks": [...]}` |
| SearcherAgent | Task Summarizer | 用 `web_search` 工具检索并输出带 `[n]` 引用的总结 | 核心库 `ReActAgent` + 工具 |
| WriterAgent | Report Writer | 整合各任务总结，生成结构化报告 | `chat` + 模板提示词 |

Planner 的提示词（`code/agents.ts`）直接继承原书设计：要求任务互补、有明确意图、查询可执行、只输出 JSON。差别在于解析方式：

```typescript
// 原书：正则从自由文本里抠 JSON（_extract_tasks 的 re.search(r'\[.*\]', ...)）
// TS 版：结构化输出 + 运行时校验（见下）
const payload = await this.llm.chatJSON<{ tasks?: unknown }>({ ... });
const tasks = Array.isArray(payload.tasks)
  ? payload.tasks.map(toTask).filter((t): t is ResearchTask => t !== null)
  : [];
// 规划失败时退化为单个兜底任务（原书 create_fallback_task）
if (tasks.length === 0) return [{ title: "基础背景梳理", ... }];
```

注意：`chatJSON` 只保证输出是合法 JSON，**不保证字段齐全**。`toTask` 类型守卫做了防御性校验——结构化输出只是「大概率合法」，运行时校验永远不能省（对应原书「验证子任务格式」一节）。

### 14.3.2 与原书的一个关键取舍：搜索由谁来做

原书的 Task Summarizer **不带搜索工具**：搜索由 `SearchService` 中间层执行，结果格式化后作为纯文本喂给总结 Agent（书中原话：*「将 SearchTool 的执行结果通过中间层来返回给 Agent，这样会使得 Agent 更加专注处理得到的信息」*）。

TS 版把检索交给了 Searcher（`ReActAgent` + `web_search` 工具）：

```typescript
// code/agents.ts —— SearcherAgent
this.agent = new ReActAgent(llm, {
  systemPrompt: SEARCHER_SYSTEM_PROMPT,
  tools: new ToolRegistry().register(
    createWebSearchTool(searchService, (results) => {
      this.collected.push(...results);   // 工具回调收集本任务的来源
    }),
  ),
  maxSteps: 6,   // 防死循环
  temperature: 0,
});
```

两种设计各有利弊：中间层方案让总结 Agent 更专注、可控；ReAct 方案让检索有「边搜边想」的灵活性（发现知识空白可以自己补查，原书「反思与总结」能力的一部分）。TS 版选择后者，并用 `maxSteps: 6` 兜底。`SearchService` 仍然存在（`code/search-tools.ts`），负责去重、Token 截断与格式化——只是从「执行者」变成了「治理者」。

### 14.3.3 协作模式：顺序编排 + 阶段内并行

Agent 之间是**顺序协作**：每个阶段的输入来自上一阶段的输出（澄清 → 计划 → 总结 → 报告）。但阶段 3 内部是**并行的**——原书用 Python 线程池，TS 版用 `Promise.all` 分片：

```typescript
// code/orchestrator.ts —— mapWithConcurrency：带并发上限的 Promise.all
const summaries = await mapWithConcurrency(plan, concurrency, async (task) => {
  const searcher = new SearcherAgent(llm, searchService);
  return searcher.research(topic, task);
});
```

每个 Searcher 独立持有自己的 `collected` 来源数组（通过工具回调收集），并发执行互不干扰。

## 14.4 工具系统

对应原书 14.4 节。TS 版提供两个搜索引擎实现，通过统一的 `SearchProvider` 签名（`(query, maxResults) => Promise<SearchResult[]>`）互换：

| 引擎 | 实现 | 是否需要 Key | 说明 |
|------|------|-------------|------|
| SerpApi | `serpapiSearch` | 需要 `SERPAPI_API_KEY` | 复用第 4 章思路，返回结构化结果 |
| DuckDuckGo HTML | `duckduckgoSearch` | 免费 | 原生 `fetch` POST + 正则解析 `result__a` / `result__snippet`，零依赖 |

原书的 `deduplicate_sources` 与 `limit_source_tokens` 移植为纯函数（可单测）：

```typescript
// code/search-tools.ts
export function deduplicateSources(sources: SearchResult[]): SearchResult[] {
  const seen = new Set<string>();
  const unique: SearchResult[] = [];
  for (const source of sources) {
    if (!source.url || seen.has(source.url)) continue;  // 按 URL 去重、保留首次出现
    seen.add(source.url);
    unique.push(source);
  }
  return unique;
}

export function limitSourceTokens(sources: SearchResult[], maxTokensPerSource = 2000): SearchResult[] {
  // 1 token ≈ 4 字符（原书 CHARS_PER_TOKEN），超长截断 + "..."，总是返回新对象
  return sources.map((source) => ({
    ...source,
    snippet: source.snippet.length > maxTokensPerSource * 4
      ? `${source.snippet.slice(0, maxTokensPerSource * 4)}...`
      : source.snippet,
  }));
}
```

搜索结果格式化为带编号的文本，编号 `[n]` 就是后续引用标记：

```
[1] Datawhale - GitHub 组织主页
URL: https://github.com/datawhalechina
摘要: Datawhale 是一个专注于数据科学与 AI 领域的开源组织……
```

DuckDuckGo 的 HTML 接口面向浏览器，可能限流或返回反爬页面；解析失败时 `SearchService.search` 捕获异常并**降级为空结果**（对应原书的 notices 机制），研究流程不会中断——测试里专门覆盖了这一场景。

## 14.5 输出质量保障

深度研究报告的价值在于「可信」，本章用了四道防线：

### 14.5.1 引用来源：参考文献由代码生成，不由 LLM 生成

这是本章最重要的工程决策：报告主体的 `[n]` 引用由模型书写，但**参考文献章节由编排器确定性生成**（`buildReferencesSection`），按任务分组列出该任务去重后的真实来源。LLM 可能幻觉出引用，代码不会——编号与真实 URL 严格一致。

### 14.5.2 交叉验证

Searcher 的提示词明确要求：**多个来源说法不一致时，指出分歧并说明更可信的一方**。mock 数据里故意埋了一个冲突（GitHub 主页说 2018 年成立，第三方报道说 2019 年正式对外运营），mock 总结展示了如何处理：「总结优先采用官方渠道的说法」。

### 14.5.3 综合去重

同一来源常被多个子任务命中。阶段 4 把各任务来源合并、按 URL 全局去重，既压缩了喂给 Writer 的上下文，去重结果本身也是交叉验证的信号——被多个任务共同命中的来源通常更权威。

### 14.5.4 结构化输出 + 防御性校验

Planner/Clarifier 用 `chatJSON` 结构化输出，输出后仍有运行时字段校验（见 14.3.1）。

> 已知取舍：引用编号以「任务内」为单位（任务总结里的 `[n]` 指向该任务的来源列表）。跨任务的全局重编号需要对总结文本做正则改写，脆弱且易错，真实系统可在此基础上加一层后处理；mock 模式保证每个任务恰好一次检索，编号严格对齐。

## 14.6 运行

### 14.6.1 mock 模式（无需 API Key，完整实跑）

```bash
npx tsx chapters/chapter14-deep-research/code/main.ts --mock
```

内置 `MockLlmClient`（继承核心库 `LlmClient`，重写 `chat`/`chatJSON`，按提示词里的 `[ROLE:xxx]` 标记路由到预设回复）与 `mockSearchProvider`（预设搜索结果，按查询哈希取滑动窗口）。它走的是 **ReActAgent 的真实循环**：Searcher 第一轮返回 `tool_calls` 发起 `web_search`，拿到工具结果后第二轮输出带引用的总结。完整输出见 `code/mock-output-example.md`（五个阶段进度 + 最终报告，参考文献按任务分组）。

也支持自定义主题（报告标题与章节自适应，来源内容仍是预设）：

```bash
npx tsx chapters/chapter14-deep-research/code/main.ts --mock --topic "RAG 与长上下文的最新进展"
```

### 14.6.2 真实模式（需要 .env 配置）

```bash
# .env：OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL（任意 OpenAI 兼容服务）
npx tsx chapters/chapter14-deep-research/code/main.ts                 # DuckDuckGo，免费无需搜索 Key
npx tsx chapters/chapter14-deep-research/code/main.ts --engine serpapi  # 需 .env 中配置 SERPAPI_API_KEY
```

### 14.6.3 其他选项

```bash
--concurrency <N>   # 并行检索的最大并发数（默认全部并行，真实模式建议 2-3 防限流）
--save <路径>       # 报告落盘为 Markdown（对应原书 NoteTool 的 workspace 持久化）
```

### 14.6.4 与原书架构的差异说明

原书是 FastAPI + Vue3 的前后端应用：SSE 流式推送进度、全屏模态框 UI、`/research/stream` 端点。TS 版改为**纯 CLI**：进度走 `onProgress` 回调（换一个回调就能接 SSE 或 WebSocket，原书 14.6 节的 SSE 端点代码思路完全适用），报告输出到 stdout 或 `--save` 落盘。前端部分不是本章教学重点，未移植；原书的 NoteTool（笔记持久化、断点恢复）在 TS 版中简化为 `--save` 落盘 + 结构化中间产物（`ResearchOutcome`）。

## 14.7 测试

```bash
npx vitest run chapters/chapter14-deep-research
```

15 个用例分三组：

- **纯函数**：`deduplicateSources`（去重保序、跳过空 URL、不改入参）、`limitSourceTokens`（截断 + 返回新对象）、`mergeAndDeduplicateSources`（跨任务合并去重）、`formatSearchResults`；
- **防御性逻辑**：Planner 收到空任务列表时退化为兜底任务（对应原书 `create_fallback_task`）、过滤缺字段的任务、Clarifier 收到非法结构时回退；
- **编排器全流程**（mock 实跑）：断言澄清→4 个 TODO→每个子任务恰好一次搜索→总结带 `[n]` 引用→全局去重生效→报告含确定性参考文献；以及搜索失败时降级为空来源、流程不中断。

## 14.8 本章小结

- **深度研究 ≠ 普通问答**：多源检索 → 交叉验证 → 结构化报告，可追溯是核心价值；它与 RAG 的区别在于检索的主动性（多轮、自主拆解查询）；
- **TODO 驱动范式**：把研究转化为「规划 → 执行 → 整合」，每个 TODO 有明确的标题、意图与检索词；
- **多 Agent 协作**：Clarifier（澄清）/ Planner（规划）/ Searcher（ReAct 检索 + 总结）/ Writer（报告）各司其职，顺序编排 + 阶段内 `Promise.all` 并行；
- **工具系统**：SerpApi 与免费 DuckDuckGo 双引擎通过 `SearchProvider` 互换；去重与 Token 截断是纯函数，可单测；
- **质量保障四道防线**：代码生成的参考文献、交叉验证、综合去重、结构化输出 + 运行时校验；
- **mock 模式**：继承 `LlmClient` 重写 `chat`/`chatJSON`，走真实 ReAct 循环，无 Key 完整实跑全流程——这也是测试编排器的标准手段。

**下一章预告**：第十五章将构建一个与游戏引擎结合的多 Agent 系统——赛博小镇，探索 Agent 之间的复杂交互与协作模式。
