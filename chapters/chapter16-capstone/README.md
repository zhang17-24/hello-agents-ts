# 第十六章 毕业设计：构建属于你的智能体应用（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第十六章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter16/第十六章%20毕业设计.md)
> 本章代码：`code/`（npx tsx 直接运行，Mock 模式无需 API key）

恭喜你走到本书的最后一章！前 15 章里，我们从第一章的「第一个 Agent」出发，亲手实现了 LLM 客户端、工具系统、三种经典范式（ReAct / Plan-and-Solve / Reflection）、记忆检索、上下文工程、通信协议，并在旅行助手等实战项目中综合运用。

现在，轮到你**独立设计并实现一个完整的智能体应用**了。本章有三件事：

1. **知识盘点**：用一张「全书知识地图」把第 1-15 章串起来，并给出「选题 → 章节」的映射，让你知道自己会用到哪些积木；
2. **动手示范**：一个最小但完整的毕业设计示例——个人学习助理，综合运用 ReAct + 工具 + 长期记忆 + 多轮对话，**Mock 模式无需 API key 即可实跑完整演示**；
3. **收尾指南**：设计方法论、答辩 checklist、从 demo 到产品的进阶路线，以及原书的开源共创路径（TS 版）。

## 16.1 毕业设计的意义与形式

学习技术最好的方式不是看教程，而是动手实践。毕业设计的核心价值是**培养综合应用能力**：把前面学到的智能体范式、工具系统、记忆机制、上下文工程等知识，选择性地整合到一个完整项目中，并处理真实项目必然遇到的边界情况和异常。

原书要求以「Jupyter Notebook + requirements.txt + README」的形式提交到共创仓库。**TS 版对应形式**：

| 原书要求 | TS 版对应 |
|----------|-----------|
| `main.ipynb`（可运行 Notebook） | 一个可直接运行的 `.ts` 文件（`npx tsx <file>.ts`），结构按「配置 → 工具 → Agent → 演示」分段 |
| `requirements.txt`（依赖列表） | `package.json`（本项目零运行时依赖，仅声明 devDependencies） |
| README.md | 同原书模板（见 16.9 节 TS 化模板） |
| 可选：演示视频、截图 | 可选：Mock 模式输出、真实模型运行截图 |
| PR 提交到 Co-creation-projects | 同原书流程（16.9 节），PR 标题 `[毕业设计] 项目名 - 描述` |

## 16.2 选题指南

### 16.2.1 选题三原则

1. **实用性**：解决真实问题，而不是为技术而技术；
2. **可完成性**：在有限时间和资源内可以交付；
3. **可展示性**：能清晰展示你的技术能力（有轨迹、有对比、有输出）。

### 16.2.2 五大选题方向（原书浓缩）

| 方向 | 典型项目 |
|------|----------|
| 生产力工具 | 智能代码审查助手、文档生成器、会议助手、邮件助手 |
| 学习辅助 | 学习伙伴、论文助手、编程导师、语言学习助手 |
| 创意娱乐 | 故事生成器、游戏 NPC、音乐推荐、菜谱助手 |
| 数据分析 | 数据分析师、股票分析、舆情监控、竞品分析 |
| 生活服务 | 健康助手、理财助手、购物助手、智能家居控制 |

原书的选题示例「智能代码审查助手（CodeReviewAgent）」做了完整示范：**问题分析 → 核心功能 → 预期成果**三步走（原书 16.2.3）。做你自己的选题时也按这个套路来——先写清「解决什么问题」，再列「核心功能」，最后定义「预期成果」。

## 16.3 全书知识地图（第 1-15 章）

这是收官章最有价值的一张表：**把 15 章的知识点与本书的 TS 代码位置一一对应**。毕业设计时，需要什么能力就回到对应位置取积木。

| 章 | 核心概念 | 对应 TS 代码位置 |
|----|----------|------------------|
| 1 初识智能体 | 什么是 Agent、第一个 SimpleAgent、多轮对话、Agent 循环 | `src/agents/simple-agent.ts`；`chapters/chapter01-first-agent/code/first-agent.ts`、`agent-loop-mock.ts`（无 key 的循环演示） |
| 2 智能体发展史 | 从符号 AI 到 LLM Agent 的演进脉络 | `chapters/chapter02-history/README.md`（纯教程） |
| 3 大语言模型基础 | n-gram、BPE 分词、词嵌入、Transformer、LLM 推理 | `chapters/chapter03-llm-basics/code/{n-gram,bpe,word-embedding,transformer,qwen}.ts` |
| 4 智能体经典范式 | ReAct / Plan-and-Solve / Reflection 三种范式 + 工具系统 | `src/agents/{react-agent,plan-solve,reflection}.ts`、`src/tools/{tool,calculator}.ts`；`chapters/chapter04-classic-patterns/code/{react-prompt,react,plan-solve,reflection,search}.ts` |
| 5 低代码平台 | Coze/Dify 等平台搭建 Agent（无需写代码） | `chapters/chapter05-lowcode-platforms/README.md`（纯教程） |
| 6 框架开发实践 | LangChain.js / LlamaIndex / LangGraph / AutoGen / Camel 框架用法 | `chapters/chapter06-frameworks/code/{langchain-chain-tool,langchain-camel-roleplay,langgraph-search-assistant,llamaindex-werewolf-game,autogen-software-team}.ts` |
| 7 构建你的智能体框架 | 手写 LLM 客户端、工具、Agent 循环——核心库的拆解版 | `chapters/chapter07-your-own-framework/code/{my-llm,my-calculator-tool,my-advanced-search,my-simple-agent,my-main}.ts` + vitest 测试 |
| 8 记忆与检索 | 工作记忆（容量/TTL/优先级淘汰）、向量检索、嵌入 | `chapters/chapter08-memory-retrieval/code/{working-memory,vector-search,text-utils}.ts` |
| 9 上下文工程 | Gather-Select-Structure-Compress 流水线、上下文组装 | `chapters/chapter09-context-engineering/code/{context-builder,note-tool,terminal-tool}.ts` |
| 10 智能体通信协议 | MCP 客户端/服务端、A2A（Agent-to-Agent） | `chapters/chapter10-agent-protocols/code/{mcp-core,mcp-server,mcp-client,a2a-agent}.ts` |
| 11 Agentic-RL | 强化学习核心循环：采样→奖励→策略更新（纯 TS 策略梯度） | `chapters/chapter11-agentic-rl/code/{bandit,reward-functions}.ts` |
| 12 智能体性能评估 | 评估指标、评估 harness、基准测试 | `chapters/chapter12-evaluation/`（与核心库并行开发中） |
| 13 智能旅行助手 | 综合案例：多工具 + 多范式组合的真实应用 | `chapters/chapter13-travel-assistant/`（并行开发中；仓库根 `npm run example:travel`） |
| 14 自动化深度研究 | 深度研究 Agent：规划-检索-综合的长任务流水线 | `chapters/chapter14-deep-research/`（并行开发中） |
| 15 构建赛博小镇 | 多智能体模拟：多个 Agent 消息通信、角色扮演 | `chapters/chapter15-cyber-town/`（并行开发中） |

> 注：第 12/14/15 章与其他章节并行开发中，目录路径以项目计划（`.superpowers/sdd/hello-agents-ts-plan/progress.md`）为准。核心库 `src/` 已全部完成，是毕业设计最可靠的积木来源。

**读图方法**：毕业设计 = 选一个「编排层」范式（第 4 章）+ 若干「能力层」工具（第 4/7 章）+ 按需加入「记忆」（第 8 章）、「上下文组装」（第 9 章）、「通信」（第 10 章，多智能体时），最后用「评估」（第 12 章）证明它有效。

## 16.4 选题与本书代码的映射

三个最常见的毕业设计选题方向，各自需要的章节积木：

### 想做「个人助理」→ 最小组合：第 1 + 4 章（+ 8/9 章进阶）

- 多轮对话：第 1 章 SimpleAgent / 本章 `PersonalAssistant` 的历史管理；
- 编排：第 4 章 ReActAgent + 工具；
- 记忆：第 8 章——本章示例的 `MemoryStore`（JSON 长期记忆）就是它的最小实现；
- 上下文：第 9 章——本章示例的 `composeUserMessage`（记忆 + 历史 + 当前问题三段组装）。

**本章 16.5 节的示例就是这个方向的最小完整实现。**

### 想做「RAG 知识库问答」→ 第 3 + 4 + 8 + 9 章

- 文本处理：第 3 章 BPE/词嵌入（理解检索原理）；
- 检索：第 8 章 `vector-search.ts`（LocalHashEmbedder 零依赖教学版 / RemoteEmbedder 真实嵌入）；
- 生成：第 4 章 ReActAgent，把检索做成一个 `search` 工具（工具返回检索到的文档片段，模型基于事实作答）；
- 上下文：第 9 章 GSSC 流水线决定「注入哪些证据、注入多少」。

### 想做「多智能体协作」→ 第 4 + 10 章（+ 15 章参考）

- 单个 Agent：第 4 章三种范式各司其职（规划者用 PlanSolveAgent、执行者用 ReActAgent、评审者用 ReflectionAgent）；
- 通信：第 10 章 A2A（点对点任务消息）或 MCP（工具/资源协议）；
- 参考实现：第 15 章赛博小镇（多智能体模拟的完整案例）。

## 16.5 最小毕业设计示例：个人学习助理

`code/personal-assistant.ts` 是本章的完整示例——一个**最小但五脏俱全**的毕业设计，把全书技术串成一条链路：

```
用户输入
   │
   ▼
PersonalAssistant ── composeUserMessage：长期记忆 + 近期对话 + 当前问题（第 9 章）
   │
   ▼
ReActAgent（核心库，第 4 章）── 思考 → 工具调用 → 观察 循环
   │
   ├─ calculator（核心库内置）
   ├─ manage_notes（会话笔记，本章实现）
   ├─ search（内置知识库检索，本章实现）
   └─ save_memory ──► MemoryStore ──► data/memory.json（第 8 章长期记忆）
```

### 16.5.1 运行

Mock 模式（**无需 API key**，脚本化 LLM 实跑完整演示）：

```bash
npx tsx chapters/chapter16-capstone/code/personal-assistant.ts   # 先试这个！
```

以上命令不加环境变量时读取 `.env` 调用真实 LLM；加 `MOCK_LLM=1` 走 Mock：

```bash
MOCK_LLM=1 npx tsx chapters/chapter16-capstone/code/personal-assistant.ts
```

真实模式（需要 `.env`，配置方法见第 4 章 4.1.2）：模型自主决策何时调用工具、何时写入记忆——你会发现行为与 Mock 剧本惊人地相似，这正是 Mock 的价值：**先用确定性剧本验证架构，再换成真实模型**。

### 16.5.2 四个组成部分

**（1）长期记忆 `MemoryStore`（第 8 章的最小实现）**——「关于用户的持久信息」沉淀到 JSON 文件，跨会话有效：

```typescript
const memory = await MemoryStore.load("./data/memory.json"); // 文件不存在则从空记忆开始
await memory.set("name", "小明");       // 写入即持久化
memory.get("name");                      // "小明"
memory.toPromptText();                   // "- name：小明"（注入提示词用）
```

它与「笔记」的分工是教学重点：**笔记是用户要求记录的内容（会话内），记忆是 Agent 主动沉淀的信息（跨会话）**。

**（2）三个工具 + 核心库计算器**——`manage_notes`（add/list）、`search`（内置知识库检索，换真实搜索 API 只需替换 `execute`）、`save_memory`（记忆沉淀的入口），加上核心库的 `calculatorTool`。每个工具 = 名称 + 描述 + JSON Schema + 执行函数（第 4 章）。

**（3）精心设计的系统提示词 `SYSTEM_PROMPT`**——角色（「小知」）、三条职责（答疑/记录/陪伴，每条对应一类工具）、四条行为准则（自然运用注入的记忆、工具报错重试一次、口语化、个人信息以记忆为准）。**提示词是毕业设计最值得打磨的手艺**：职责写不清，模型就不知道何时该调用工具。

**（4）`PersonalAssistant`：多轮对话 + 上下文组装**——`ReActAgent` 每次 `run` 都从零构建消息，所以「记忆」和「历史」由外层注入（第 9 章上下文工程的核心手法）：

```typescript
// 组装：长期记忆 → 近期对话（最多 6 轮）→ 当前问题
const result = await this.agent.run(this.composeUserMessage(userInput));
```

**（5）`MockLlm`：脚本化 LLM**——继承 `LlmClient` 并覆盖 `chat()`，按剧本模拟「思考 → 工具调用 → 回答」，因此可以原样传给 `ReActAgent`，**Mock 换真实只改一行代码**（见 `main()`）。它同时演示了两个重要工程细节：

- **意图只看 `[当前问题]` 小节**：注入的历史里也有「我叫小明」，若对全文做意图识别，会把历史误判成新的自我介绍——真实模型的系统提示词里也要写明「不要复述注入的记忆标签」；
- **请求快照要深拷贝**：`ReActAgent` 复用同一个 `messages` 数组逐步追加，直接存引用会导致事后观察到的不是请求时刻的内容。

### 16.5.3 Mock 演示实跑输出

```text
$ MOCK_LLM=1 npx tsx chapters/chapter16-capstone/code/personal-assistant.ts

== Mock 模式（MOCK_LLM=1）：脚本化 LLM，无需 API key ==

========== 会话一：完整演示 ==========

用户：你好！我叫小明，从今天起请你当我的学习助理。
  [工具] save_memory({"key":"name","value":"小明"})
助手：好的，我已经记住了，下次见面也忘不了。

用户：帮我算一下：128 * 37 - 45 等于多少？
  [工具] calculator({"expression":"128 * 37 - 45"})
助手：算好了：结果是 4691。还有什么要算的吗？

用户：帮我记一条笔记：明天下午三点开组会，记得带周报。
  [工具] manage_notes({"action":"add","content":"明天下午三点开组会，记得带周报。"})
助手：已记下笔记：「明天下午三点开组会，记得带周报。」。

用户：搜索一下：什么是 ReAct？
  [工具] search({"query":"搜索一下：什么是 ReAct？"})
助手：查到啦！「ReAct」：ReAct（Reasoning + Acting）是 2022 年提出的智能体范式，让模型交替进行思考（Thought）与行动（Action），用工具的观察（Observation）修正推理，显著降低幻觉。

用户：我有哪些笔记？
  [工具] manage_notes({"action":"list"})
助手：你目前有 1 条笔记：
1. 明天下午三点开组会，记得带周报。

用户：我叫什么名字？
助手：当然记得！你叫小明。

========== 会话二：重启后（验证记忆持久化） ==========

用户：还记得我吗？
助手：当然记得！你叫小明。

========== 长期记忆文件（chapters/chapter16-capstone/code/data/memory.json）==========
{
  "entries": [
    { "key": "name", "value": "小明", "updatedAt": "..." }
  ]
}
```

这段演示串起了全书：**多轮对话**（第 1 章）、**工具调用**（第 4 章，三类工具各一次）、**记忆沉淀**（第 8 章，Agent 主动写 JSON）、**跨会话记忆**（会话二模拟重启后仍记得用户）、**上下文组装**（第 9 章，每轮注入记忆与历史）。

### 16.5.4 测试（Mock 全流程）

```bash
npx vitest run chapters/chapter16-capstone
```

`code/personal-assistant.test.ts` 用 MockLlm 覆盖完整链路（6 个用例，不联网）：自我介绍触发 save_memory 且写入 JSON 文件、算术走 calculator、笔记添加与列表、搜索返回知识库、历史与记忆被注入下一次请求、长期记忆跨会话持久化。**毕业设计提交前必须有自己的测试**——这是从「demo」走向「作品」的分水岭。

## 16.6 设计方法论：需求分析 → 技术选型 → 架构设计 → 迭代开发

原书 16.2/16.4 的流程可以提炼为四步方法论：

**1. 需求分析**：一句话说清「谁、什么问题、期望什么结果」。例如本章示例：「一名学生（谁）需要有人帮忙算题、记笔记、查概念（问题），期望一个能长期记住自己的助手（结果）」。需求直接决定工具集——要算题所以有 calculator，要长期陪伴所以有 save_memory。

**2. 技术选型**：从 16.3 的知识地图挑积木。原则：**先用最简单的能跑通，再替换**——先用 ReAct 一种范式（不够再叠加 Plan/Reflection），先用 JSON 文件记忆（不够再换向量库），先用内置知识库搜索（不够再接真实搜索 API）。每块积木都设计成可替换的接口。

**3. 架构设计**：画一张 16.5 节那样的链路图，标清「数据从哪来、经过谁、写到哪去」。重点想清楚三件事：上下文怎么组装（第 9 章）、状态存在哪（内存 / 文件 / 数据库）、错误怎么传导（工具错误以 `Error:` 字符串回传模型，第 4 章）。

**4. 迭代开发**：Mock 先行——用脚本化 LLM 验证架构与工具接线（本章 16.5 的做法），再换真实模型调提示词；每加一个功能补一个测试；每轮迭代保留运行输出作为「可展示的进展」。

## 16.7 毕业设计答辩 checklist

提交前逐项自检（前 9 项来自原书 16.4.4，后 4 项是 TS 版补充）：

- [ ] 代码能够正常运行，没有报错
- [ ] README 文档完整，说明清晰（含项目简介、核心功能、技术栈、快速开始）
- [ ] 依赖声明完整（TS 版：package.json 的 devDependencies；本项目零运行时依赖）
- [ ] 有清晰的使用示例（含输入与输出）
- [ ] 代码有适当的注释
- [ ] 输出结果符合预期
- [ ] 处理了常见的异常情况（工具报错、LLM 空回复、超时）
- [ ] 项目结构清晰，文件命名规范
- [ ] 大文件已妥善处理（外部链接 / 示例数据，见 16.9.4）
- [ ] `npx tsc --noEmit` 全绿（strict 模式，无 any）
- [ ] 有 vitest 测试且通过（Mock 模式至少覆盖一条完整链路）
- [ ] Mock 模式无需 key 即可复现演示（评审者一键跑通）
- [ ] 能讲清「为什么选这个范式/记忆方案」——答辩的核心问题

## 16.8 从 demo 到产品的进阶路线

毕业设计是起点，按这条路线逐级进阶：

| 阶段 | 动作 | 对应本书章节 |
|------|------|--------------|
| 1. 换真模型 | Mock 换 LlmClient，打磨系统提示词 | 第 4 章 |
| 2. 换真工具 | 内置知识库 → 真实搜索 API；JSON 记忆 → SQLite | 第 4/8 章 |
| 3. 上记忆与检索 | 工作记忆容量/TTL 淘汰 + 向量检索（嵌入 + topK） | 第 8 章 |
| 4. 上上下文流水线 | 用 GSSC 组装多源上下文，历史压缩防膨胀 | 第 9 章 |
| 5. 上评估 | 建测试集，跑准确率/轨迹评估，量化改进 | 第 12 章 |
| 6. 多智能体 | 拆出规划者/执行者/评审者，用 A2A/MCP 通信 | 第 10/15 章 |
| 7. 工程化 | 接入 Web 框架做成服务、日志与监控、部署上线 | 原书 16.7 展望 |

## 16.9 共创路径（原书 16.3 / 16.5 / 16.6 的 TS 版）

### 16.9.1 Git 与 GitHub 流程

原书流程原样适用：Fork 仓库 → 克隆 → 创建分支 → 开发 → PR。TS 版要点：

```bash
git clone git@github.com:你的用户名/hello-agents-ts.git
git remote add upstream https://github.com/你的上游/hello-agents-ts.git
git checkout -b feature/你的项目名称
# 开发完成后……
git add chapters/chapter16-capstone/你的项目/   # 只提交自己的目录
git commit -m "feat: 添加XXX毕业设计项目"
git push origin feature/你的项目名称
```

提交类型规范（原书 16.5.1）：`feat` 新增功能（毕业设计用这个）、`fix` 修 bug、`docs` 文档、`test` 测试、`chore` 其他。

### 16.9.2 项目目录结构（TS 版）

```
你的用户名-项目名称/
├── README.md              # 项目说明（模板见 16.9.3）
├── main.ts                # 可运行主程序（对应原书 main.ipynb）
├── main.test.ts           # vitest 测试（原书没有，TS 版强烈建议）
├── package.json           # 对应原书 requirements.txt
└── data/                  # 仅放示例数据（<1MB），见 16.9.4
```

### 16.9.3 README 模板要点

原书 16.4.1 的模板核心段落：项目简介（解决什么问题）、核心功能（checkbox 列表）、技术栈（**写明用了几种范式、哪些工具**）、快速开始（环境要求 → 安装 → 配置 → 运行）、使用示例（输入输出）、项目亮点、未来计划、贡献指南、许可证、作者、致谢。TS 版把「安装依赖」改成 `npm install`、「运行项目」改成 `npx tsx main.ts`（无 key 的 Mock 模式放最前面）。

### 16.9.4 大文件处理与 PR 规范

- **大文件**（原书 16.4.5）：主仓库项目总大小不超过 5MB；数据集/视频/模型用外部链接（百度网盘、Google Drive、HuggingFace）或独立资源仓库；主仓库只放示例数据。
- **PR 标题**统一格式：`[毕业设计] 项目名称 - 简短描述`。
- **PR 描述模板**：项目信息（名称/作者/类型）、项目简介、核心功能、技术亮点、演示效果、自检清单（见 16.7）。
- **响应 review**：及时修改并以 `fix: 根据review意见修改XXX` 提交，在 GitHub 上回复说明修改。

## 16.10 总结与展望

完成毕业设计，你就走完了「从零构建智能体」的完整旅程：从第一章的简单 Agent，到能够独立设计、实现、测试、提交一个完整的智能体应用。

毕业设计只是开始。往深处走：更多智能体范式与算法、提示工程与上下文工程、多智能体协作机制；往广处走：Web 开发、数据持久化、部署上线；往社区走：帮助其他学习者、参与框架开发、分享经验。

**记住：最好的学习方式就是动手实践。** 现在，开始构建属于你的智能体应用吧！

如果你觉得 hello-agents-ts 项目对你有帮助，欢迎给它一个 Star！
