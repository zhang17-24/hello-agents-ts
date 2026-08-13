# 第七章 构建你的 Agent 框架（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第七章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter7/第七章%20构建你的Agent框架.md)
> 本章代码：`code/`（npx tsx 直接运行，测试用 vitest）

上一章我们使用了 LangChain 等成熟框架（本书第六章），本章我们要**自己动手构建一个 Agent 框架**。

为什么要自己造轮子？三个理由：

1. **理解机制**：框架的高度抽象掩盖了底层机制，亲手实现才能看清「模型输出解析」「工具调用循环」到底怎么运转；
2. **能力边界**：理解框架的取舍，才能知道什么时候该换框架、什么时候该自己写；
3. **创造者思维**：从框架的「使用者」变为智能体应用的「创造者」。

## 7.1 框架的总体架构

一个 Agent 框架的最小可用架构是**三层**：

```
┌─────────────────────────────────────┐
│  Agent 层（编排）                    │  ← 循环、提示词、历史管理
│  SimpleAgent / ReActAgent / ...     │
├─────────────────────────────────────┤
│  Tool 层（能力）                     │  ← 工具接口、注册表、执行分发
│  Tool / ToolRegistry                │
├─────────────────────────────────────┤
│  LLM 层（协议）                      │  ← OpenAI 兼容协议、流式、重试
│  LlmClient / types                  │
└─────────────────────────────────────┘
```

- **LLM 层**只关心「怎么和模型对话」：协议、流式、超时、重试；
- **Tool 层**只关心「给 Agent 什么能力」：工具定义、参数 Schema、执行与错误回传；
- **Agent 层**只关心「怎么编排」：循环结构、提示词、对话历史。

**分层的第一原则：每层只做一件事，层与层之间通过类型明确的接口通信。** 这也是本项目核心库 `src/` 的设计——它就是你即将构建的框架。本章代码 `code/` 演示如何在这个框架上做三件典型的事：**扩展**（自定义 Provider）、**组装**（自定义 Agent）、**测试**。

## 7.2 LLM 层：扩展自定义 Provider

核心库的 `LlmClient` 接受任意 OpenAI 兼容的 `baseUrl`，所以「接入新服务商」通常只是配置问题。但如果你想让某个服务商「开箱即用」，可以继承封装（`code/my-llm.ts`）：

```typescript
import { LlmClient } from "../../../src/index.js";
import type { LlmConfig } from "../../../src/index.js";

export class ModelScopeLlm extends LlmClient {
  constructor(overrides: Partial<LlmConfig> = {}) {
    const apiKey = process.env.MODELSCOPE_API_KEY;
    if (!apiKey) {
      throw new Error("请设置 MODELSCOPE_API_KEY 环境变量");
    }
    super({
      baseUrl: "https://api-inference.modelscope.cn/v1/",
      apiKey,
      model: "Qwen/Qwen2.5-72B-Instruct",
      ...overrides,
    });
  }
}
```

业务代码从此只需要 `new ModelScopeLlm()`——默认配置被封装，特殊需求用 `overrides` 覆盖。

## 7.3 Tool 层：从零写一个安全工具

工具是 Agent 的「手和脚」。核心约束：**模型输出的参数是不可信输入，工具必须自我保护**。

原书用 Python 的 `ast` 模块做安全表达式求值。TS 版用同样的思想：**白名单 + 受控求值环境**（`code/my-calculator-tool.ts`）：

```typescript
const ALLOWED_PATTERN = /^[\d+\-*/().,%a-z\s]+$/i;   // 只允许这些字符
const MATH_SCOPE = { sqrt: Math.sqrt, abs: Math.abs, /* ... */ };
const MATH_CONSTANTS = { pi: Math.PI, e: Math.E };

function evaluate(expression: string): number {
  if (!ALLOWED_PATTERN.test(expression)) {
    throw new ToolError("my_calculator", "表达式包含非法字符");
  }
  const normalized = expression.replace(/\^/g, "**");   // 数学幂符号 → JS 幂运算
  const fn = new Function(...Object.keys(MATH_SCOPE), `"use strict"; return (${normalized});`);
  const result = fn(...Object.values(MATH_SCOPE));
  if (typeof result !== "number" || !Number.isFinite(result)) throw new ToolError(...);
  return result;
}
```

关键点：

1. **白名单正则**：`process.exit()`、引号、分号等一律进不来；
2. **受控作用域**：`new Function` 只能访问传入的参数，拿不到 `process`/`require`（配合 `"use strict"` 连全局对象都访问不到）；
3. **结果校验**：非数字（NaN/Infinity）也拒绝。

> 安全提示：`new Function` 本质是 `eval` 的变体。白名单必须先行校验，且永远不要把用户原始输入直接拼进函数体。

再写一个复杂些的工具——**多源智能搜索**（`code/my-advanced-search.ts`）。设计模式：多个搜索源按优先级尝试，任一成功即返回：

```typescript
const SOURCES: SearchSource[] = [
  { name: "tavily",  envKey: "TAVILY_API_KEY",  search: /* Tavily AI 搜索 */ },
  { name: "serpapi", envKey: "SERPAPI_API_KEY", search: /* Google 搜索 */ },
];

async execute(args) {
  const sources = SOURCES.filter((s) => process.env[s.envKey]);   // 探测可用源
  if (sources.length === 0) return "没有可用的搜索源，请配置……";   // 明确指引
  for (const source of sources) {
    try {
      const result = await source.search(args.query, ...);
      if (result.trim()) return `[${source.name}] ${result}`;
    } catch (err) { /* 换下一个源 */ }
  }
  return "所有搜索源均失败";
}
```

注意工具返回的是**字符串**，出错时返回**错误说明文本**而不是抛异常——模型读到错误说明后可以自行调整策略（比如告诉用户去配置密钥）。

## 7.4 Agent 层：组装自定义 Agent

有了 LLM 层和 Tool 层，Agent 层就是**编排逻辑**。本章组装一个带两个特性的自定义 Agent（`code/my-simple-agent.ts`）：

### 7.4.1 多轮对话记忆

```typescript
private readonly history: ChatMessage[] = [];

async run(inputText: string): Promise<string> {
  const messages = [
    { role: "system", content: this.buildSystemPrompt() },
    ...this.history,                                    // ← 注入历史
    { role: "user", content: inputText },
  ];
  const response = /* ... */;
  this.history.push({ role: "user", content: inputText });       // ← 记录本轮
  this.history.push({ role: "assistant", content: response });
  return response;
}
```

记忆的本质就是这么朴素：**把历史消息拼进下一次请求**。第 8 章会看到这个方案的局限（上下文窗口、遗忘）以及向量检索等进阶方案。

### 7.4.2 自定义工具调用协议

不依赖 function calling，自己设计一套「工具调用语法」——`[TOOL_CALL:工具名:参数]`：

```typescript
private buildSystemPrompt(): string {
  const toolsDesc = this.tools.list().map((t) => `- ${t.name}: ${t.description}`).join("\n");
  return `${this.systemPrompt}\n\n## 可用工具\n${toolsDesc}\n\n## 工具调用格式
当需要使用工具时，请使用以下格式：
\`[TOOL_CALL:工具名:参数]\`
例如：\`[TOOL_CALL:my_calculator:2+3]\``;
}

private parseToolCalls(response: string): ParsedToolCall[] {
  const pattern = /\[TOOL_CALL:([^:\]]+):([^\]]*)\]/g;
  // 提取所有工具调用
}
```

循环结构：

```
for iteration in 1..maxToolIterations:
  response = llm.chat(messages)
  toolCalls = parseToolCalls(response)
  if toolCalls 为空 → return response
  否则：执行每个工具
        messages 追加 assistant 消息 + 「工具结果」user 消息
        回到循环（模型基于结果继续回答）
```

**这正是框架构建的核心思想：协议是可以由你设计的。** function calling 只是 OpenAI 帮你把「协议」标准化了（JSON Schema + tool_calls 字段），本质和 `[TOOL_CALL:...]` 语法没有区别——都是「模型表达意图 → 你解析意图 → 执行 → 结果回传」。

### 7.4.3 运行综合演示

```bash
npx tsx chapters/chapter07-your-own-framework/code/my-main.ts
```

演示流程：第一轮触发计算工具 → 第二轮验证多轮记忆 → 第三轮触发搜索工具（未配密钥时看 Agent 如何转述工具的错误指引）。

## 7.5 测试：框架质量的底线

原书为每个组件写了测试。TS 版用 vitest + mock fetch（`code/my-agent.test.ts`）——**不花一分钱 API 费用**就能验证循环逻辑：

```typescript
// mock LLM 的两轮响应：第一轮发起工具调用，第二轮给出最终答案
const fetchMock = vi.fn()
  .mockResolvedValueOnce(mockResponse("让我计算一下。[TOOL_CALL:my_calculator:2+3]"))
  .mockResolvedValueOnce(mockResponse("计算结果为 5。"));
vi.stubGlobal("fetch", fetchMock);

const agent = new MySimpleAgent(new LlmClient(config), { name: "test", tools });
const answer = await agent.run("2+3 等于几？");
expect(answer).toBe("计算结果为 5。");

// 还能检查第二轮请求里是否真的注入了工具执行结果
const body = JSON.parse(fetchMock.mock.calls[1][1].body);
expect(body.messages.find((m) => m.content.includes("工具调用结果")).content).toContain("5");
```

测试清单（对应原书 test_*.py）：

| 原书测试 | 本仓库测试 | 验证点 |
|----------|-----------|--------|
| test_my_calculator.py | myCalculatorTool 组 | 求值正确性、防注入、空表达式 |
| test_simple_agent.py | MySimpleAgent 组 | 工具调用循环、多轮记忆、禁用工具模式 |
| test_react_agent.py | 核心库 tests/agents.test.ts | ReAct 循环（第 4 章已覆盖） |

运行：

```bash
npx vitest run chapters/chapter07-your-own-framework
```

## 7.6 与成熟框架的对比

现在回头看 LangChain 等框架，它们的核心组件不过是：

| 框架概念 | 对应本章实现 |
|----------|-------------|
| `ChatModel` / `BaseChatModel` | `LlmClient`（LLM 层） |
| `Tool` / `StructuredTool` | `Tool` 接口 + `ToolRegistry` |
| `AgentExecutor` | `ReActAgent` 的循环（src/agents/react-agent.ts） |
| `Memory` / `ChatMessageHistory` | `MySimpleAgent.history` |
| `OutputParser` | `parseToolCalls` / `chatJSON` |

差别只在于：框架把这些组件做成通用抽象 + 大量边界处理（解析重试、流式中断恢复、异步工具、并发调用……）。**理解了这个对照，你读任何框架源码都会豁然开朗。**

## 7.7 本章小结

- 框架三层架构：LLM 层（协议）→ Tool 层（能力）→ Agent 层（编排），层间通过类型明确的接口通信；
- 扩展 Provider：继承 `LlmClient` 封装默认配置；
- 安全工具：白名单 + 受控作用域 + 结果校验；错误以字符串回传而非抛异常；
- 自定义 Agent：历史记忆 + 自定义工具调用协议（`[TOOL_CALL:...]`），协议可以自己设计；
- 测试：mock fetch 零成本验证循环逻辑，是框架质量的底线。

**下一章预告**：第八章「记忆与检索」——多轮对话的记忆会随历史增长而膨胀、遗忘，我们将学习短期记忆、长期记忆与向量检索，让 Agent 记住真正重要的信息。
