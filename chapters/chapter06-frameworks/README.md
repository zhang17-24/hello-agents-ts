# 第六章 框架开发实践（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第六章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter6/第六章%20框架开发实践.md)
> 本章代码：`code/`（框架示例，需自行安装依赖，见 6.1.3）

在第四章中，我们用原生 TypeScript 实现了 ReAct、Plan-and-Solve 和 Reflection 三种智能体工作流，理解了智能体的内在执行逻辑。本章的目标是探讨如何利用业界主流的**智能体框架**，高效、规范地构建可靠的智能体应用：先概览主流框架，再通过实战案例体验框架驱动的开发模式。

一个框架的本质，是提供一套经过验证的「规范」：把主循环、状态管理、工具调用、日志记录等重复性工作抽象封装，让我们专注于业务逻辑而非底层实现。

## 6.1 从手动实现到框架开发

### 6.1.1 为何需要智能体框架

1. **提升代码复用与开发效率**：框架提供通用的 Agent 基类/执行器，封装智能体运行核心循环（Agent Loop）。第四章手写的 ReAct 循环，在框架里就是开箱即用的组件。
2. **核心组件解耦与可扩展性**：框架强制分离关注点——**模型层**（可替换 OpenAI/Anthropic/本地模型）、**工具层**（标准化定义、注册、执行）、**记忆层**（滑动窗口、摘要记忆等策略可切换）。
3. **标准化复杂状态管理**：真实长时运行应用要处理上下文窗口限制、历史持久化、多轮状态跟踪，框架提供通用机制，无需每次重造轮子。
4. **简化可观测性与调试**：通过事件回调（如 `on_llm_start`、`on_tool_end`、`on_agent_finish`）自动记录运行轨迹，远比手动 `console.log` 系统化。

### 6.1.2 主流框架的选型与对比

原书介绍了四个代表性框架：**AutoGen、AgentScope、CAMEL、LangGraph**，它们都是 Python 生态。本教程是 TypeScript 移植，因此按「JS/TS 生态对应物」改写：

| 原书框架 | 设计哲学 | TS 生态对应 | 说明 |
|----------|----------|-------------|------|
| AutoGen | 对话驱动协作（群聊） | **AutoGen.js**（`@microsoft/autogen`） | 官方 JS SDK（详见 6.2.1 的发布状态说明） |
| AgentScope | 工程化多智能体平台（消息驱动 + 分布式） | **LlamaIndex.TS**（`llamaindex` 生态） | 无官方 TS 移植，用其事件驱动 workflow 引擎替代（6.3） |
| CAMEL | 角色扮演 + 引导性提示（轻架构重提示） | **LangChain.js**（`langchain` 生态） | 无官方 TS 移植，用 LangChain.js 复刻其 RolePlaying 机制（6.4） |
| LangGraph | 图编排（状态机 + 有向图） | **LangGraph.js**（`@langchain/langgraph`） | 官方 JS 移植，API 与 Python 版一一对应（6.5） |

四种设计哲学的对比：

| 维度 | AutoGen | AgentScope | CAMEL | LangGraph |
|------|---------|------------|-------|-----------|
| 协作模式 | 多角色群聊对话 | 消息中心（MsgHub）路由 | 双智能体角色扮演 | 显式图节点与边 |
| 控制方式 | 涌现式（对话自然推进） | 消息驱动 + 生命周期管理 | 提示词约束（引导性提示） | 显式控制（状态机） |
| 工程化程度 | 中 | 高（分布式/容错/可观测） | 低（轻量） | 中高（可审计、Human-in-the-loop） |
| 循环/迭代 | 依赖对话轮次 | 依赖消息模式 | 依赖完成标志 | 原生支持循环（条件边） |
| 适用场景 | 模拟团队协作、软件开发流程 | 大规模生产级多智能体系统 | 深度双人协作、内容创作 | 流程可审计的可靠工作流 |

### 6.1.3 环境准备（本章特殊说明）

**本章是全书唯一允许引入第三方运行时依赖的章节**——框架本身就是依赖。为避免污染仓库根 `node_modules`，示例代码放在 `code/` 目录，带独立的 `package.json` 声明依赖，但**不在仓库中安装**。读者自行安装运行：

```bash
cd chapters/chapter06-frameworks/code
npm install                      # 安装 langchain / llamaindex / zod 等（约几分钟）
cp .env.example .env             # 填入 API Key
```

`.env` 配置（任意 OpenAI 兼容服务均可，DeepSeek / Qwen / GLM / Kimi / OpenAI）：

```bash
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=sk-your-key-here
LLM_MODEL_ID=deepseek-chat
TAVILY_API_KEY=tvly-your-key-here   # 仅 6.5 节需要，可留空（自动降级模拟搜索）
```

运行示例：

```bash
npx tsx langchain-chain-tool.ts        # 6.4.2 LangChain 核心概念
npx tsx langchain-camel-roleplay.ts    # 6.4.3 CAMEL 角色扮演
npx tsx llamaindex-werewolf-game.ts    # 6.3 AgentScope 替代案例
npx tsx autogen-software-team.ts       # 6.2 AutoGen 软件开发团队
npx tsx langgraph-search-assistant.ts  # 6.5 LangGraph 三步问答助手
```

**关于 `code/types.d.ts`**：仓库根 `npx tsc --noEmit` 会检查 `chapters/` 下全部代码，而本章依赖的包并未安装。`types.d.ts` 为这些包声明了最小类型桩（按真实 API 签名编写），使全仓库 typecheck 保持 0 错误；当你 `npm install` 后，真实包类型优先生效，桩自动让位。

## 6.2 框架一：AutoGen（多智能体对话）

AutoGen 的设计哲学是**以对话驱动协作**：把复杂任务映射为不同角色智能体之间的一系列自动化对话。原书以 Python 0.7.4 版为例（分层设计：`autogen-core` 底层 + `autogen-agentchat` 对话层，异步优先）。

### 6.2.1 核心机制与 JS 版发布状态

**⚠️ 如实说明**：截至 2026 年 8 月，AutoGen 官方 JS SDK（npm 包 `@microsoft/autogen`）**尚未发布**（原书 Python 0.7.4 的 JS 对应版仍在开发中，本书已核实 npm registry 与官方仓库）。因此 6.2 的示例按官方 JS 版设计 API 编写（类名/方法与 Python 0.7.4 对齐，`code/autogen-software-team.ts`），**当前无法安装运行**；SDK 发布后执行 `npm i @microsoft/autogen` 即可。在此之前，可用 Python 原版体验，或参考 6.5 节用 LangGraph.js 复刻「轮询群聊」机制。

核心组件（Python 0.7.4 ↔ JS 版对应关系）：

- **AssistantAgent（助理智能体）**：任务主要解决者，封装 LLM。通过系统消息赋予不同「专家」角色，负责「思考」。
- **UserProxyAgent（用户代理）**：双重角色——既是人类用户的代言人（发起任务），又是执行器（执行代码/调用工具、验收结果），负责「行动」，最后发出 `TERMINATE` 结束协作。
- **RoundRobinGroupChat（轮询群聊）**：参与者按预定义顺序依次发言，直到终止条件或 `max_turns` 安全阀。适合流程固定的任务：需求 → 编码 → 审查 → 测试。

### 6.2.2 实战案例：软件开发团队

目标：开发一个**实时显示比特币价格的 Web 应用**（原书用 Streamlit，TS 版改为 React + Vite）。四个角色：

- **ProductManager**：把模糊需求转化为可执行开发计划，完成后说「请工程师开始实现」；
- **Engineer**：依据计划编写代码（TS 版系统消息改为 TypeScript/React 技术栈），完成后说「请代码审查员检查」；
- **CodeReviewer**：审查代码质量与安全性，完成后说「代码审查完成，请用户代理测试」；
- **UserProxy**：发起初始任务、验收最终交付，完成后回复 `TERMINATE`。

核心代码（`code/autogen-software-team.ts`）：

```typescript
import {
  AssistantAgent, OpenAIChatCompletionClient,
  RoundRobinGroupChat, TextMentionTermination, UserProxyAgent,
} from "@microsoft/autogen";

// 1. 模型客户端（OpenAI 兼容服务均可）
const modelClient = new OpenAIChatCompletionClient({
  model: process.env["LLM_MODEL_ID"] ?? "gpt-4o",
  apiKey: process.env["LLM_API_KEY"],
  baseURL: process.env["LLM_BASE_URL"] ?? "https://api.openai.com/v1",
});

// 2. 智能体角色 = 系统消息（提示工程是多智能体应用的核心）
const productManager = new AssistantAgent("ProductManager", modelClient, {
  systemMessage: "你是一位经验丰富的产品经理……完成后说“请工程师开始实现”。",
});
const engineer = new AssistantAgent("Engineer", modelClient, {
  systemMessage: "你是一位资深的软件工程师，擅长 TypeScript 开发和 Web 应用构建……",
});
const codeReviewer = new AssistantAgent("CodeReviewer", modelClient, {
  systemMessage: "你是一位经验丰富的代码审查专家……",
});
const userProxy = new UserProxyAgent("UserProxy", {
  description: "用户代理……完成测试后请回复 TERMINATE。",
});

// 3. 轮询群聊：参与者顺序 = 发言顺序；TERMINATE 触发终止；max_turns 是安全阀
const team = new RoundRobinGroupChat(
  [productManager, engineer, codeReviewer, userProxy],
  { terminationCondition: new TextMentionTermination("TERMINATE"), maxTurns: 20 },
);

// 4. 启动：task 作为初始消息交给第一个参与者，协作自动推进
for await (const message of team.runStream(TASK)) {
  console.log(`---------- ${message.source} ----------`);
  console.log(message.content);
}
```

### 6.2.3 AutoGen 的优势与局限

**优势**：无需设计状态机，把开发流程自然映射为对话，贴近人类团队协作模式；通过系统消息赋予角色高度专业化，智能体可跨项目复用；`UserProxyAgent` 提供「人类在环」天然接口。

**局限**：基于 LLM 的对话本质不确定，可能偏离预期甚至循环；调试困难——得到的是长对话历史而非错误堆栈（「对话式调试」难题）。

## 6.3 框架二：AgentScope 的 TS 替代（LlamaIndex.TS）

AgentScope 是阿里巴巴达摩院开发的多智能体平台，核心特点是**消息驱动架构**与**工业级工程实践**：`MsgHub` 消息中心负责路由与持久化，`Pipeline` 编排工作流，原生支持分布式部署与容错恢复。

**⚠️ 如实说明**：AgentScope 没有官方 TS 移植。TS 生态中「工程化多智能体平台」的对应选择是 **LlamaIndex.TS**（`llamaindex` 系列包）——它同样强调分层架构（core / agent / workflow 引擎）与事件驱动设计。我们用其 `@llamaindex/workflow-core` 事件驱动工作流引擎复刻原书案例的核心教学点。

### 6.3.1 事件驱动：从 MsgHub 到 Workflow 引擎

AgentScope 把一切交互抽象为**消息**的发送与接收（而非函数调用），带来异步解耦、位置透明、可观测、可持久化四个优势。LlamaIndex.TS 的 workflow 引擎采用同源的**事件驱动**思想：

- **事件（Event）**：`workflowEvent<Data>()` 定义带载荷的事件类型，如夜晚事件、白天事件；
- **处理器（Handler）**：`workflow.handle([事件], handler)` 注册「该事件触发时做什么」，处理器的返回值是下一个事件——游戏阶段切换被表达为事件流转，而非中心化状态机；
- **结构化输出**：用 zod schema 约束智能体行为，把游戏规则变成代码层面的自动校验。

### 6.3.2 实战案例：三国狼人杀（简化版）

原书案例是完整的三国狼人杀（刘备、曹操等角色 + 预言家/女巫/狼人 + 多轮游戏）。TS 版示例（`code/llamaindex-werewolf-game.ts`）做如下简化：**4 名玩家（孙权/周瑜为狼人、曹操为预言家、张飞为村民）、1 轮游戏、无女巫**，狼人协商简化为各自决策取先手。保留四个核心教学点：

**（1）结构化输出约束游戏规则**

```typescript
import { z } from "zod";

const KillDecisionSchema = z.object({ target: z.string(), reason: z.string() });
const SeerCheckSchema = z.object({ target: z.string() });
const VoteSchema = z.object({ target: z.string() });

// 容错：解析失败返回默认值，单个智能体异常不中断游戏
function parseJson<T>(text: string, schema: ZodType<T>, fallback: T): T {
  try {
    const result = schema.safeParse(JSON.parse(text) as unknown);
    return result.success ? result.data : fallback;
  } catch { return fallback; }
}
```

**（2）角色建模的双重挑战**：提示词同时注入「游戏功能角色」（狼人/预言家/村民）与「文化人格」（孙权/曹操……）。不同人格扮演相同游戏角色会呈现截然不同的策略风格——扮演狼人的「曹操」更狡诈，扮演狼人的「张飞」更直接。

**（3）事件驱动代替状态机**（对应原书 MsgHub 的频道切换）：

```typescript
import { createWorkflow, workflowEvent } from "@llamaindex/workflow-core";

const startEvent = workflowEvent<{ task: string }>();
const nightEvent = workflowEvent<{ alive: Player[] }>();
const dayEvent = workflowEvent<{ alive: Player[]; killTarget: string; seerResult: string }>();
const gameOverEvent = workflowEvent<{ winner: string }>();

const workflow = createWorkflow();

workflow.handle([startEvent], async (_ctx, ev) => nightEvent.with({ alive: players }));
workflow.handle([nightEvent], async (_ctx, ev) => {
  // 狼人击杀（结构化决策）+ 预言家查验……
  return dayEvent.with({ alive, killTarget, seerResult });
});
workflow.handle([dayEvent], async (_ctx, ev) => {
  // 白天发言 + 投票 + 结算……
  return gameOverEvent.with({ winner });
});

// 运行：注册终止事件监听 → 从 startEvent 开始驱动
const context = workflow.createContext();
context.stream.on(gameOverEvent, (ev) => console.log(`🏆 ${ev.data.winner}获胜！`));
context.sendEvent(startEvent.with({ task: "开始三国狼人杀" }));
```

夜晚阶段（狼人决策 → 预言家查验）、白天阶段（发言 → 投票 → 结算）各是一个处理器，游戏流程被表达为「事件 → 处理器 → 下一事件」。

### 6.3.3 优势与局限

**优势**：消息/事件驱动带来异步解耦与原生并发（投票可并行收集）；结构化输出把游戏规则变成代码约束；容错机制保证单点故障不中断流程。

**局限**：事件驱动架构对开发者要求较高（需理解异步与事件流）；对简单对话场景存在「过度工程化」风险。AgentScope 适合大规模、高可靠生产级系统；快速原型可选更轻量方案。

## 6.4 框架三：CAMEL 的 TS 复刻（LangChain.js）

CAMEL 的核心目标：在最少人类干预下，让两个智能体通过**角色扮演**自主协作。其两大支柱是**角色扮演（Role-Playing）**与**引导性提示（Inception Prompting）**。

**⚠️ 如实说明**：CAMEL 没有官方 TS 移植。本示例用 **LangChain.js**（`@langchain/openai` + `@langchain/core`）复刻其 RolePlaying 机制——CAMEL 的「轻架构、重提示」哲学与 LangChain 的消息/提示词原语天然契合。同时借 LangChain 生态补上本章原书未展开的**chain / tool / agent** 三大核心概念。

### 6.4.1 角色扮演与引导性提示

一个任务由两个互补角色协作完成：**AI 用户（AI User）**提出需求、下达指令、构思步骤；**AI 助理（AI Assistant）**执行操作、提供方案。例如「开发股票交易策略分析工具」：交易员（懂市场不懂编程）× 程序员（懂编程不懂市场），任何一方都无法独立完成。

引导性提示是在对话开始前注入双方系统消息的结构化指令，包含四要素：

1. **明确自身角色**：「你是一位资深的股票交易员……」
2. **告知协作者角色**：「你正在与一位优秀的 Python 程序员合作……」
3. **定义共同目标**：「你们的共同目标是开发一个股票交易策略分析工具。」
4. **设定行为约束与沟通协议**（最关键）：一次只提一个具体步骤、完成上一步前不要追问、用 `<CAMEL_TASK_DONE>` 标志任务完成。

### 6.4.2 LangChain.js 核心概念：Chain / Tool / Agent

在动手复刻 CAMEL 之前，先看 LangChain.js 的三个核心抽象（`code/langchain-chain-tool.ts`）。

**Chain（链）**：用 LCEL（LangChain Expression Language）的 `pipe()` 把步骤串成管道：

```typescript
import { PromptTemplate } from "@langchain/core/prompts";

const prompt = PromptTemplate.fromTemplate("用一句话介绍{topic}，并列出它的三个关键特点。");
const chain = prompt.pipe(llm);           // PromptTemplate → LLM
const result = await chain.invoke({ topic: "大语言模型" });
```

**Tool（工具）**：工具 = 函数 + 名称/描述 + zod Schema。LLM 不擅长精确算术，把计算交给确定性代码：

```typescript
import { tool } from "@langchain/core/tools";
import { z } from "zod";

const calculatorTool = tool(
  async ({ expression }: { expression: string }) => { /* 安全求值，返回字符串 */ },
  { name: "calculator", description: "四则运算计算器……", schema: z.object({ expression: z.string() }) },
);
```

**Agent（智能体）**：框架的智能体本质就是第四章的 ReAct 循环。`bindTools` 把工具 Schema 交给模型，模型发起 `tool_calls`，执行后以 `ToolMessage` 回填，循环直到模型给出最终回答：

```typescript
const modelWithTools = llm.bindTools([calculatorTool]);   // 绑定工具
const messages: BaseMessage[] = [new SystemMessage("……"), new HumanMessage(question)];

for (let step = 0; step < maxSteps; step++) {
  const response = await modelWithTools.invoke(messages);
  const toolCalls = response.tool_calls ?? [];
  if (toolCalls.length === 0) return response.content;   // 模型直接回答 → 结束
  messages.push(response);
  for (const call of toolCalls) {
    const result = await calculatorTool.invoke(call.args); // 执行工具
    messages.push(new ToolMessage({ content: result, tool_call_id: call.id }));
  }
}
```

> LangChain 生态的开箱即用版：0.3 的 `AgentExecutor`、1.x 的 `createAgent`、以及 6.5 节 LangGraph 的 `createReactAgent` 都封装了这个循环。

### 6.4.3 实战案例：AI 科普电子书

案例：**AI 心理学家 × AI 作家**共创《拖延症心理学》短篇电子书（原书 `CAMEL/DigitalBookWriting.py` 的移植）。作家是对话推动者（user 角色），心理学家是内容提供方（assistant 角色）。

核心代码（`code/langchain-camel-roleplay.ts`）：

```typescript
// 1. 引导性提示模板（Inception Prompting）
const INCEPTION_USER_TEMPLATE = PromptTemplate.fromTemplate(
  `你是{user_role}。你正在与一位{assistant_role}合作，共同完成任务：
"{task}"
行为约束：
1. 你是对话的推动者：一次只提出一个清晰、具体的指令（Instruction）
2. 不要替对方完成工作，只提出需求
3. 当任务全部完成时，只回复 <CAMEL_TASK_DONE>……`);

// 2. RolePlaying 会话：initChat 自动开场，step 驱动一轮完整交互
const session = new CamelRolePlay(llm, { userSystem, assistantSystem, chatTurnLimit: 30 });
let inputMsg = await session.initChat();          // AI 用户自动生成开场指令
while (turn < session.turnLimit) {
  const { assistantReply, userReply } = await session.step(inputMsg);
  if (userReply.includes("<CAMEL_TASK_DONE>") || assistantReply.includes("<CAMEL_TASK_DONE>")) break;
  inputMsg = assistantReply;                      // 助理回复成为下一轮输入，环环相扣
}
```

协作过程自然分为四个阶段：**框架搭建与目标对齐**（1-5 轮）→ **核心内容生成与知识转译**（心理学家提供「硬核」知识，作家转译成生活化比喻）→ **迭代优化与质量保证**（作家审视可读性，心理学家做事实核查）→ **总结与升华**。

### 6.4.4 优势与局限

**优势**：「轻架构、重提示」，用精心设计的初始提示实现高质量协作，涌现式协作往往比硬编码工作流更灵活高效。CAMEL 已发展为多模态、多模型、与主流框架互操作的综合框架。

**局限**：高度依赖提示工程——设计门槛高、效果不佳时难定位（角色定义？任务描述？交互规则？）、不同 LLM 对相同提示理解有差异；双智能体对话缺乏复杂路由与冲突仲裁机制；需要精确流程控制时 LangGraph 更合适。

## 6.5 框架四：LangGraph（图编排）

LangGraph 是 LangChain 生态的扩展，把智能体执行流程建模为**状态机**与**有向图**。LangGraph.js（`@langchain/langgraph`）是官方 JS 移植，API 与 Python 版一一对应。三个基本要素：

1. **状态（State）**：全局共享状态对象，所有节点读写它；
2. **节点（Nodes）**：接收状态、返回部分更新的函数（调用 LLM、执行工具）；
3. **边（Edges）**：常规边固定流向；**条件边**按状态动态路由——这是实现循环（反思、修正）的关键。

```typescript
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

// 状态：Annotation.Root 定义 schema 与合并规则（reducer）
const SearchState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({ reducer: (l, r) => l.concat(r), default: () => [] }),
  userQuery: Annotation<string>({ default: () => "" }),
  searchQuery: Annotation<string>({ default: () => "" }),
  searchResults: Annotation<string>({ default: () => "" }),
  finalAnswer: Annotation<string>({ default: () => "" }),
  step: Annotation<string>({ default: () => "init" }),
});

// 图 = 节点 + 边
const workflow = new StateGraph(SearchState)
  .addNode("understand", understandQueryNode)
  .addNode("search", searchNode)
  .addNode("answer", generateAnswerNode)
  .addEdge(START, "understand")
  .addEdge("understand", "search")
  .addEdge("search", "answer")
  .addEdge("answer", END);
const app = workflow.compile();

await app.invoke({ messages: [new HumanMessage("明天我要去北京，天气怎么样？")] });
```

### 6.5.1 实战案例：三步问答助手

案例（`code/langgraph-search-assistant.ts`）：一个可交互的问答助手，固定三步流程：

1. **理解（understand）**：LLM 总结用户意图，并生成适合搜索引擎的精炼关键词（原书用 `state["messages"][-1].content` 取最新消息，TS 版用 `state.messages.at(-1)`）；
2. **搜索（search）**：原书用 Python Tavily 客户端；TS 版用**原生 fetch 直连 Tavily REST API**（少装一个依赖）。未配置 `TAVILY_API_KEY` 时自动降级为模拟搜索结果，保证无搜索 Key 也能演示完整图流程。搜索失败时置 `step: "search_failed"`；
3. **回答（answer）**：**根据 `state.step` 条件分支**——搜索成功则基于结果作答；搜索失败则回退到 LLM 自身知识并如实告知用户。

这个「节点内读状态做条件分支」的模式，正是条件边（`addConditionalEdges`）的简化版。原书习题 5-2 要求添加「反思」节点（答案质量低则重新搜索），用条件边即可实现：`answer` 节点后接 `should_regenerate` 判断函数，路由回 `search` 或走向 `END`——这正是 LangGraph 相对前三个框架的核心优势：**循环原生支持**。

### 6.5.2 LangGraph 的优势与局限

**优势**：高度可控与可预测——每一步行为都可精确规划，适合高可靠性、可审计的生产应用；循环原生支持，轻松构建「反思-修正」工作流；节点是独立函数，模块化程度高，插入人工审核节点即可实现 Human-in-the-loop。

**局限**：前期样板代码多（定义状态、节点、边）；行为可预测的同时缺少对话式智能体的「涌现」交互；调试需要全局理解图运行机制（节点逻辑、状态变异、路由条件都可能是问题源）。

## 6.6 框架选型建议与本章小结

四个框架（及其 TS 对应物）各有实现智能体构建的思路：

- **AutoGen** 把协作抽象为多角色自动进行的「群聊」——以对话驱动协作；
- **AgentScope（→LlamaIndex.TS 替代）** 着眼工业级健壮性与可扩展性——消息/事件驱动 + 工程化；
- **CAMEL（→LangChain.js 复刻）** 用最少的代码激发双专家深度协作——角色扮演 + 引导性提示；
- **LangGraph** 回归底层状态机模型，用显式图结构精确控制流程——原生循环，可靠可审计。

设计的核心权衡是**「涌现式协作」与「显式控制」**：AutoGen/CAMEL 定义角色与目标，让协作从对话规则中涌现（灵活、贴近人类，但难预测难调试）；LangGraph 显式定义每步与跳转条件（牺牲惊喜，换来可靠可控）。AgentScope 揭示了第二个维度：**工程化**——从「能运行」到「能稳定服务」的跨越（并发、容错、分布式）。

**选型速查**（对应原书习题 6）：

| 应用场景 | 推荐 | 理由 |
|----------|------|------|
| 高并发智能客服（1000+ QPS、7×24） | AgentScope 类工程化平台 / 自研 | 分布式、容错、可观测是刚需 |
| 科研论文辅助写作（双专家深度协作） | CAMEL 式角色扮演 | 多轮深度讨论、自主推进 |
| 金融风控审批（严格流程、可审计） | LangGraph | 显式状态机、条件分支、轨迹可追溯 |
| 软件开发团队模拟 | AutoGen | 对话天然映射需求→编码→审查→验收 |
| 快速原型 / 简单任务 | 不借助框架（用第 4/7 章的核心库） | 框架有学习成本与样板代码 |

智能体并非只有一种构建方式。理解框架设计哲学，能让我们从「工具使用者」变成理解优劣权衡的「框架设计者」——这正是下一章的目标。

## 习题

1. 从「协作模式」「控制方式」「适用场景」三个维度，深入对比 AutoGen 与 LangGraph（参考 6.1.2 的表）。
2. 6.2 的软件开发团队使用轮询群聊。若需求变更、工程师代码需返回产品经理复审，如何设计「动态回退」机制？为团队新增「测试工程师（QA）」角色，编写其系统消息。
3. 6.3 的狼人杀示例中，设计一个新游戏角色「猎人」的结构化输出模型（字段 + 校验规则），并说明事件驱动相比状态机的优势。
4. 6.4 的电子书协作中，若两位智能体对「是否完成」意见分歧，如何设计冲突解决机制？（提示：多数/仲裁者/额外一轮确认）
5. 6.5 的问答助手是线性流程。用 `addConditionalEdges` 添加「反思」节点：答案过短或缺乏细节时重新搜索。画出完整图结构，标注条件边逻辑。
6. 假设你是 AI 公司技术架构师，为下列应用选型并说明理由：A. 智能客服（1000+ 并发、<2s 响应、水平扩展）；B. 论文辅助写作（研究员 × 写作智能体深度协作）；C. 金融风控审批（严格流程、分支逻辑、可追溯可审计）。

## 参考文献

[1] Wu Q, Bansal G, Zhang J, et al. Autogen: Enabling next-gen LLM applications via multi-agent conversations[C]//First Conference on Language Modeling. 2024.

[2] Gao D, Li Z, Pan X, et al. Agentscope: A flexible yet robust multi-agent platform[J]. arXiv preprint arXiv:2402.14034, 2024.

[3] Li G, Hammoud H, Itani H, et al. Camel: Communicative agents for "mind" exploration of large language model society[J]. Advances in Neural Information Processing Systems, 2023, 36: 51991-52008.

[4] LangChain. LangGraph [EB/OL]. (2024). https://github.com/langchain-ai/langgraph.

[5] LangChain.js 文档. https://js.langchain.com/

[6] LlamaIndex.TS 文档. https://ts.llamaindex.ai/

[7] Microsoft. AutoGen - UserProxyAgent [EB/OL]. (2024). https://microsoft.github.io/autogen/stable/reference/python/autogen_agentchat.agents.html#autogen_agentchat.agents.UserProxyAgent.
