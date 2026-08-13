# hello-agents-ts

**《从零开始构建智能体》TypeScript 版** —— 用 TypeScript 从零构建 LLM Agent。

零运行时依赖、OpenAI 兼容 API（DeepSeek / Qwen / GLM / OpenAI 全部可用），每一章都有可运行代码 + 教程文档。

> 📖 本项目灵感来源于 Datawhale 开源教程 [hello-agents（《从零开始构建智能体》）](https://github.com/datawhalechina/hello-agents)，将其中 Python 实现用 TypeScript 重新实现并适配现代前端/Node 技术栈。

## 快速开始

```bash
# 1. 安装依赖（仅开发依赖：TypeScript / tsx / vitest）
npm install

# 2. 配置 API（OpenAI 兼容，国内模型可用）
cp .env.example .env
# 编辑 .env 填入你的 API Key

# 3. 运行第一个 Agent
npm run example:first-agent
```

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

## 核心设计

- **零运行时依赖**：LLM 调用全部基于原生 `fetch`，OpenAI 兼容协议
- **TypeScript strict 模式**：完整类型标注，无 `any`
- **分层清晰**：`llm`（模型层）→ `tools`（工具层）→ `agents`（智能体层）
- **换模型只改 `.env`**：`OPENAI_BASE_URL` + `OPENAI_API_KEY` + `OPENAI_MODEL`

## 致谢

本项目是 [Datawhale hello-agents《从零开始构建智能体》](https://github.com/datawhalechina/hello-agents) 的 TypeScript 重写版，代码为全新实现（MIT），教程内容参考原书结构编写。感谢 Datawhale 的开源贡献。

## License

[MIT](./LICENSE)
