# 第四章 智能体经典范式构建（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第四章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter4/第四章%20智能体经典范式构建.md)
> 本章代码：`code/`（npx tsx 直接运行）

一个现代智能体的核心能力，在于将大语言模型的**推理能力**与**外部世界**联通：自主理解用户意图、拆解复杂任务，并通过搜索引擎、代码执行器、API 等「工具」获取信息、执行操作，最终达成目标。

同时，智能体也面临三类典型挑战：

1. **幻觉**：模型会一本正经地编造事实；
2. **推理循环**：复杂任务中反复打转，无法收敛；
3. **工具误用**：用错工具、传错参数。

业界为此沉淀出多种经典架构范式。本章用 TypeScript 从零实现最具代表性的三种：

- **ReAct（Reasoning + Acting）**：边想边做，思考与行动交替进行；
- **Plan-and-Solve**：三思而后行，先规划再执行；
- **Reflection**：自我批判，反思后修订。

你可能会问：LangChain、LlamaIndex 都有 JS 版本，为什么还要重复造轮子？因为框架替我们处理了解析模型输出、工具调用重试、防止死循环等工程问题——**亲手处理这些问题，才能理解设计机制，从框架的「使用者」变成智能体应用的「创造者」**。

## 4.1 环境准备

### 4.1.1 安装依赖

```bash
npm install        # 仅开发依赖：typescript / tsx / vitest
```

本项目**零运行时依赖**：LLM 调用基于原生 `fetch`，任何 OpenAI 兼容服务（DeepSeek、Qwen、GLM、OpenAI）都能用。

### 4.1.2 配置 API 密钥

在项目根目录创建 `.env`（可复制 `.env.example`）：

```bash
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_API_KEY=sk-your-key-here
OPENAI_MODEL=deepseek-chat
```

> 换模型只改这三行。DeepSeek / Qwen / GLM / Kimi / OpenAI 任意 OpenAI 兼容服务均可。

### 4.1.3 基础 LLM 客户端

我们把与模型服务交互的细节封装在 `src/llm/client.ts` 的 `LlmClient` 中：

```typescript
import { LlmClient, configFromEnv, loadEnvFile } from "../../src/index.js";

loadEnvFile();                                  // 读取 .env
const llm = new LlmClient(configFromEnv());     // 从环境变量构建

// 流式调用（打字机效果）
let full = "";
await llm.chatStream(
  { messages: [{ role: "user", content: "写一个快速排序" }] },
  (delta) => { process.stdout.write(delta); full += delta; },
);
```

它封装了三件框架通常会替我们做的事：

| 能力 | 实现 |
|------|------|
| 失败重试 | 网络错误 / 429 / 5xx 指数退避重试（默认 2 次） |
| 超时控制 | `AbortSignal.timeout`（默认 60s） |
| 错误结构化 | 抛出带 HTTP 状态码的 `LlmError` |

还有两个常用方法：

- `chat()`：非流式补全，返回完整响应（含 `usage` 用量）；
- `chatJSON<T>()`：请求模型输出 JSON 并自动解析（自动剥除 ``` ```json ``` 标记），用于结构化输出场景。

## 4.2 ReAct

### 4.2.1 工作原理

ReAct 由 Shunyu Yao 等人于 2022 年提出，核心思想是模仿人类解决问题的过程，把**推理**与**行动**显式结合，形成「思考 → 行动 → 观察」循环：

- **Thought（思考）**：内心独白——分析现状、拆解任务、规划下一步、反思上一步；
- **Action（行动）**：调用一个外部工具，如 `Search["华为最新款手机"]`；
- **Observation（观察）**：工具返回的结果，追加到上下文中。

ReAct 之前的两种主流方案各有短板：

| 方案 | 优点 | 缺点 |
|------|------|------|
| 思维链（CoT） | 复杂逻辑推理强 | 无法与外部世界交互，容易幻觉 |
| 纯行动型 | 能操作外部环境 | 缺乏规划与纠错能力 |

ReAct 的洞察是：**思考指导行动，行动的结果反过来修正思考**——两者相辅相成。

### 4.2.2 工具的定义与实现

Agent 的「手和脚」就是工具。一个工具 = 名称 + 描述 + 执行函数。

```typescript
import type { Tool } from "../../../src/index.js";

export const searchTool: Tool<{ query: string }, string> = {
  name: "search",
  description: "网页搜索引擎。当需要回答关于时事、事实以及模型知识库中找不到的信息时使用。",
  parameters: {
    type: "object",
    properties: { query: { type: "string", description: "搜索关键词" } },
    required: ["query"],
  },
  async execute(args) {
    // 调用 SerpApi（见 code/search.ts），返回解析后的结果文本
  },
};
```

完整实现见 `code/search.ts`（SerpApi 网页搜索）。核心库还内置了 `calculatorTool`（`src/tools/calculator.ts`）——它演示了一个重要原则：**LLM 不擅长精确算术，把计算交给确定性代码**。

`ToolRegistry`（`src/tools/tool.ts`）负责工具的注册与分发：

```typescript
const registry = new ToolRegistry().registerAll([calculatorTool, searchTool]);
registry.definitions();                       // 转成模型可识别的 JSON Schema
await registry.call("calculator", '{"expression":"2+3"}');  // 执行并返回字符串
```

注意 `call()` 的返回值是**字符串**且**永不抛异常**：工具执行出错时返回 `Error: ...` 文本，让模型看到错误后可以自行纠正（换个参数重试）——这正是 Agent 系统的优雅之处。

### 4.2.3 两种实现：提示词式 vs 函数调用式

#### 方式一：提示词式 ReAct（原书移植，见 `code/react-prompt.ts`）

不依赖任何协议特性，完全用提示词模板引导模型输出固定格式文本，再用正则解析：

```typescript
const REACT_PROMPT_TEMPLATE = `
可用工具如下：
{tools}

请严格按照以下格式进行回应：

Thought: 你的思考过程...
Action: 你决定采取的行动，格式：
- \`{{tool_name}}[{{tool_input}}]\`：调用一个可用工具。
- \`Finish[最终答案]\`：当你认为已经获得最终答案时。

Question: {question}
History: {history}
`;

// 解析模型输出
const thoughtMatch = /Thought:\s*([\s\S]*?)(?=\nAction:|$)/.exec(text);
const actionMatch = /Action:\s*([\s\S]*?)$/.exec(text);
// Action 解析：ToolName[input]
const match = /^(\w+)\[([\s\S]*)\]$/.exec(actionText);
```

循环结构（`PromptReActAgent.run`）：

```
for step in 1..maxSteps:
  提示词 + 历史 → LLM → 解析 Thought/Action
  if Action 是 Finish → 返回最终答案
  否则执行工具 → 把 Action 和 Observation 追加到 history
```

**一定要先读懂这个循环**——它就是一切 Agent 框架的心脏。之后你会看到：LangChain 的 AgentExecutor、LlamaIndex 的 AgentRunner，甚至你自己写的框架，都只是这个循环的变体。

提示词式的缺点也很明显：正则解析脆弱（模型格式稍有偏差就崩）、无 JSON Schema 约束、占 token。所以现代实现普遍改用——

#### 方式二：函数调用式 ReAct（`code/react.ts` + `src/agents/react-agent.ts`）

利用 OpenAI 兼容协议的 **function calling**：把工具的 JSON Schema 发给模型，模型直接发起结构化的工具调用（`tool_calls`），不再需要正则解析：

```typescript
import { LlmClient, ReActAgent, ToolRegistry, calculatorTool, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { searchTool } from "./search.js";

loadEnvFile();
const llm = new LlmClient(configFromEnv());

const agent = new ReActAgent(llm, {
  systemPrompt: "你是乐于助人的智能助手，需要计算时调用 calculator，需要最新信息时调用 search。",
  tools: new ToolRegistry().registerAll([calculatorTool, searchTool]),
  maxSteps: 8,          // 最大迭代轮数，防止死循环
});

const result = await agent.run("2024 年巴黎奥运会的中国金牌数是多少？比东京奥运会多还是少？");
// result.answer   —— 最终答案
// result.steps    —— 每轮的思考与工具调用轨迹
// result.totalTokens —— 总 token 消耗
```

`ReActAgent` 内部循环（`src/agents/react-agent.ts`）：

```
for step in 1..maxSteps:
  llm.chat(messages + tools) → choice
  if choice 没有 tool_calls → 返回 choice.content 作为最终答案
  否则：把 tool_calls 追加为 assistant 消息
        逐个执行工具，把结果作为 tool 消息追加
```

运行示例：

```bash
npx tsx chapters/chapter04-classic-patterns/code/react-prompt.ts   # 提示词式
npx tsx chapters/chapter04-classic-patterns/code/react.ts          # 函数调用式
```

### 4.2.4 ReAct 的特点、局限与调试技巧

**优点**：动态调整策略；每一步有外部事实支撑，显著降低幻觉；轨迹（trace）可解释。

**局限**：
- **死循环**：模型可能反复调用同一工具。对策：`maxSteps` 上限 + 观察重复调用时主动干预；
- **上下文膨胀**：轨迹越长越烧 token，也越容易遗忘早期信息；
- **低温依赖**：工具调用格式对温度敏感，建议 `temperature: 0`；
- **分步依赖**：ReAct 是「走一步看一步」，对需要全局规划的长任务效率不高——这正是 4.3 节 Plan-and-Solve 的用武之地。

**调试技巧**：打印执行轨迹（`result.steps`）——每一轮的思考与工具调用一目了然，是排错的第一现场。

## 4.3 Plan-and-Solve

### 4.3.1 工作原理

P&S 把任务分成两个阶段：

1. **Planner（规划器）**：把任务分解为 2-6 个编号子步骤；
2. **Solver（执行器）**：逐个执行子步骤（可带工具），记录每步结果，最后汇总为最终答案。

它解决了 ReAct 的「只见树木不见森林」：先有全局计划，再逐步执行，适合步骤明确的长任务。

### 4.3.2 实现

`src/agents/plan-solve.ts` 的 `PlanSolveAgent`：

```typescript
const agent = new PlanSolveAgent(llm, {
  systemPrompt: "你是严谨的任务执行助手。按计划逐步执行，需要精确计算时使用 calculator。",
  tools: new ToolRegistry().register(calculatorTool),
});

const result = await agent.run("小明的妈妈买了 3 箱苹果，每箱 24 个。小明每天吃 2 个，爸爸每天吃 1 个。这些苹果够他们吃多少天？还剩几个？");
// result.plan   —— ["计算苹果总数", "计算每天消耗", ...]
// result.steps  —— 每步的执行结果
// result.answer —— 最终汇总答案
```

规划阶段用 `chatJSON` 做**结构化输出**——让模型直接输出 `{"steps": [...]}`，而不是从自由文本中抠数字：

```typescript
const res = await this.llm.chatJSON<{ steps: string[] }>({
  messages: [
    { role: "system", content: '你是任务规划器。把任务分解为 2-6 个子步骤，只输出 JSON：{"steps": [...]}' },
    { role: "user", content: userInput },
  ],
});
```

执行阶段每个子步骤都是一个「迷你 ReAct 循环」（允许工具调用，`maxStepsPerTask` 上限）。

**适用场景**：数学应用题、多条件查询、有明确流程的办公任务。
**局限**：计划一旦定死，中途难以调整；对需要临场应变的任务不如 ReAct 灵活。

运行示例：

```bash
npx tsx chapters/chapter04-classic-patterns/code/plan-solve.ts
```

## 4.4 Reflection

### 4.4.1 工作原理

Reflection 给智能体装上「自我批评」的能力，三个角色：

1. **Actor（行动者）**：根据任务生成初版答案；
2. **Reflector（反思者）**：以严格评审专家的身份审视初版，指出错误与不足；
3. **Reviser（修订者）**：结合反思意见给出修订版答案。

### 4.4.2 实现

`src/agents/reflection.ts` 的 `ReflectionAgent`：

```typescript
const agent = new ReflectionAgent(llm, {
  systemPrompt: "你是资深产品经理，负责撰写清晰、有说服力的产品介绍文案。",
  reflectRounds: 2,     // 反思 2 轮（上限 3 轮）
});

const result = await agent.run("为一款面向程序员的 AI 代码审查助手写一段 100 字左右的产品介绍。");
// result.rounds  —— [{ draft, critique }, ...] 每一轮的初稿与评审
// result.answer  —— 最终修订版
```

关键设计：**三个角色用不同的系统提示词**（同一份消息历史）：

| 角色 | 系统提示词要点 | 温度 |
|------|----------------|------|
| Actor | 任务要求 | 0.3（创作需要一点随机性） |
| Reflector | 「严格评审专家，只输出评审意见，不要重写」 | 0.2 |
| Reviser | 任务要求 + 「结合评审意见修订」 | 0.3 |

**适用场景**：写作、代码生成、方案设计等「质量优先」的任务。
**局限**：每轮反思 = 2 次额外 LLM 调用，成本 ×3；反思质量取决于 Reflector 的提示词。

运行示例：

```bash
npx tsx chapters/chapter04-classic-patterns/code/reflection.ts
```

## 4.5 三种范式对比

| 维度 | ReAct | Plan-and-Solve | Reflection |
|------|-------|----------------|------------|
| 核心思想 | 边想边做 | 先规划后执行 | 自我批评与修订 |
| 循环结构 | Thought→Action→Observation | 规划→逐步执行→汇总 | 答题→反思→修订 |
| 优势 | 灵活应变、事实支撑 | 全局规划、长任务稳 | 质量提升明显 |
| 代价 | 可能死循环、token 消耗大 | 计划僵化 | 成本 ×(1+2n) |
| 适用 | 开放式问答、信息检索 | 数学题、流程化任务 | 写作、代码、方案 |

这些范式不是互斥的——真实系统常常组合使用（如 ReAct + Reflection），在第 13 章的旅行助手案例中你会看到综合运用。

## 4.6 本章小结

- 工具 = 名称 + 描述 + JSON Schema + 执行函数；错误以字符串回传模型，Agent 可自纠错；
- ReAct 是 Agent 的心脏：思考→行动→观察循环；提示词式与函数调用式是同一循环的两种协议；
- Plan-and-Solve 先规划再执行，适合步骤明确的长任务；
- Reflection 用自我批评提升答案质量，适合质量优先场景；
- 工程挑战（解析、重试、防死循环）是框架价值的来源，也是我们亲手实现的意义。

**下一章预告**：第五章介绍 Coze/Dify 等低代码平台（无需写代码）；第六章实践 LangChain.js 等成熟框架；第七章我们将**从零构建一个自己的 Agent 框架**，把本章沉淀的核心库再亲手拆解一遍。
