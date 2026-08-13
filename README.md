# hello-agents-ts

**《从零开始构建智能体》TypeScript 版** —— 用 TypeScript 从零构建 LLM Agent。

零运行时依赖、OpenAI 兼容 API（DeepSeek / Qwen / GLM / OpenAI 全部可用），16 章教程 + 可运行代码，从「第一个 Agent」到「多智能体小镇」。

> 📖 本项目灵感来源于 Datawhale 开源教程 [hello-agents（《从零开始构建智能体》）](https://github.com/datawhalechina/hello-agents)，将其 Python 实现用 TypeScript 重新实现并适配现代前端 / Node 技术栈。

## 为什么是 TypeScript 版？

原书用 Python（PyTorch / LangChain / FastAPI 等）。本书用 TypeScript 重写：

| 原书 | 本仓库 |
|------|--------|
| openai SDK | 原生 `fetch`（零运行时依赖） |
| PyTorch 实现 Transformer | 纯 TS 数组实现（第 3 章） |
| LangChain / LlamaIndex / AutoGen / LangGraph | LangChain.js / LlamaIndex.TS / AutoGen.js / LangGraph.js（第 6 章） |
| hello_agents 框架 | 自建核心库 `src/`（第 7 章） |
| FastAPI + 前端 | CLI + mock 模式（第 13/14 章） |
| Godot 游戏前端（赛博小镇） | 终端文本模拟（第 15 章） |
| PyTorch GRPO 训练 | 概念教程 + 纯 TS 策略梯度（第 11 章） |

## 快速开始

```bash
# 1. 安装依赖（仅开发依赖：TypeScript / tsx / vitest）
npm install

# 2. 配置 API（OpenAI 兼容，国内模型可用）
cp .env.example .env
# 编辑 .env 填入你的 API Key

# 3. 运行第一个 Agent
npm run example:first-agent

# 4. 运行测试与类型检查
npm test
npm run typecheck
```

没有 API Key？大部分章节提供了 **mock 模式**（内置脚本化回复），无 key 也能完整跑通 Agent 流程。

## 章节导航

| 章节 | 主题 | 教程 | 代码 |
|------|------|------|------|
| 第 1 章 | 初识智能体 | [教程](./chapters/chapter01-first-agent/README.md) | [代码](./chapters/chapter01-first-agent/code) |
| 第 2 章 | 智能体发展史 | [教程](./chapters/chapter02-history/README.md) | [代码](./chapters/chapter02-history/code) |
| 第 3 章 | 大语言模型基础 | [教程](./chapters/chapter03-llm-basics/README.md) | [代码](./chapters/chapter03-llm-basics/code) |
| 第 4 章 | 智能体经典范式构建 | [教程](./chapters/chapter04-classic-patterns/README.md) | [代码](./chapters/chapter04-classic-patterns/code) |
| 第 5 章 | 基于低代码平台的智能体搭建 | [教程](./chapters/chapter05-lowcode-platforms/README.md) | — |
| 第 6 章 | 框架开发实践 | [教程](./chapters/chapter06-frameworks/README.md) | [代码](./chapters/chapter06-frameworks/code) |
| 第 7 章 | 构建你的 Agent 框架 | [教程](./chapters/chapter07-your-own-framework/README.md) | [代码](./chapters/chapter07-your-own-framework/code) |
| 第 8 章 | 记忆与检索 | [教程](./chapters/chapter08-memory-retrieval/README.md) | [代码](./chapters/chapter08-memory-retrieval/code) |
| 第 9 章 | 上下文工程 | [教程](./chapters/chapter09-context-engineering/README.md) | [代码](./chapters/chapter09-context-engineering/code) |
| 第 10 章 | 智能体通信协议 | [教程](./chapters/chapter10-agent-protocols/README.md) | [代码](./chapters/chapter10-agent-protocols/code) |
| 第 11 章 | Agentic-RL | [教程](./chapters/chapter11-agentic-rl/README.md) | [代码](./chapters/chapter11-agentic-rl/code) |
| 第 12 章 | 智能体性能评估 | [教程](./chapters/chapter12-evaluation/README.md) | [代码](./chapters/chapter12-evaluation/code) |
| 第 13 章 | 智能旅行助手 | [教程](./chapters/chapter13-travel-assistant/README.md) | [代码](./chapters/chapter13-travel-assistant/code) |
| 第 14 章 | 自动化深度研究智能体 | [教程](./chapters/chapter14-deep-research/README.md) | [代码](./chapters/chapter14-deep-research/code) |
| 第 15 章 | 构建赛博小镇 | [教程](./chapters/chapter15-cyber-town/README.md) | [代码](./chapters/chapter15-cyber-town/code) |
| 第 16 章 | 毕业设计 | [教程](./chapters/chapter16-capstone/README.md) | [代码](./chapters/chapter16-capstone/code) |

## 学习路径建议

- **只想快速上手**：第 1 章 → 第 4 章 → 第 13 章
- **想理解底层原理**：第 3 章（LLM 内部）→ 第 7 章（自建框架）→ 第 15 章（多智能体）
- **想做工程实践**：第 4 章 → 第 8 章（记忆/RAG）→ 第 12 章（评估）→ 第 14 章（深度研究）

## 核心库 API 速览

`src/` 是全书沉淀出的核心库，零运行时依赖，TypeScript strict：

```typescript
import {
  LlmClient,        // OpenAI 兼容客户端：chat / chatStream / chatJSON / 自动重试
  ToolRegistry,     // 工具注册与分发（错误以字符串回传，Agent 可自纠错）
  calculatorTool,   // 内置计算器工具
  SimpleAgent,      // 一轮对话
  ReActAgent,       // 思考→行动→观察循环（函数调用式）
  PlanSolveAgent,   // 先规划后执行
  ReflectionAgent,  // 答题→反思→修订
  configFromEnv,    // 从 .env 构建配置
} from "./src/index.js";

const llm = new LlmClient(configFromEnv());
const agent = new ReActAgent(llm, {
  systemPrompt: "你是乐于助人的助手",
  tools: new ToolRegistry().register(calculatorTool),
});
const result = await agent.run("计算 2^10");
console.log(result.answer);   // 最终答案
console.log(result.steps);    // 每轮思考与工具调用轨迹
```

分层设计：`llm`（协议层）→ `tools`（能力层）→ `agents`（编排层）。换模型只改 `.env`。

## 项目结构

```
hello-agents-ts/
├── src/                    # 核心库（第 3/4/7 章的沉淀）
│   ├── llm/                # OpenAI 兼容客户端（原生 fetch）
│   ├── tools/              # 工具接口、注册表、计算器
│   └── agents/             # Simple / ReAct / PlanSolve / Reflection
├── chapters/               # 16 章教程 + 代码
│   └── chapterNN-主题/
│       ├── README.md       # 本章教程（中文）
│       └── code/           # 可运行示例（npx tsx 直接跑）
├── tests/                  # 核心库单元测试（vitest + mock fetch）
└── .env.example            # API 配置模板
```

## 致谢与许可说明

本项目灵感来源于 [Datawhale hello-agents《从零开始构建智能体》](https://github.com/datawhalechina/hello-agents)，感谢 Datawhale 社区的开源贡献。

**许可合规说明**：
- 原书采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh)（署名-非商业性使用-相同方式共享）协议；
- 本项目为**非商业**开源学习项目，符合原协议的非商业要求；
- 本仓库所有 **TypeScript 代码为全新实现**（未翻译或复制原书代码行），采用 MIT 协议；
- 各章**教程文档**的章节主题与教学结构参考原书编写，文字内容为全新撰写；若你觉得某章内容与原文过于接近，欢迎提 issue 指出，我们会调整；
- 原书读者群与反馈渠道见原仓库 [README](https://github.com/datawhalechina/hello-agents)。

## License

本项目代码：[MIT](./LICENSE)

原书《从零开始构建智能体》：[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh)（见[原仓库](https://github.com/datawhalechina/hello-agents/blob/main/LICENSE.txt)）
