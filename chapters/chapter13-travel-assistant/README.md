# 第十三章 智能旅行助手（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第十三章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter13/第十三章%20智能旅行助手.md)
> 本章代码：`code/`（npx tsx 直接运行，支持零 API key 的 mock 模式）

前面十二章，我们学会了 LLM 客户端、工具系统、ReAct / Plan-and-Solve / Reflection 范式、记忆机制、协议通信。从本章开始，进入全书最后一个阶段：**把所学知识融会贯通，构建完整的实用应用**。

还记得第一章的第一个智能体吗？那是一个演示 `Thought-Action-Observation` 循环的迷你旅行助手。本章的智能旅行助手是一个完整项目，覆盖四个核心需求：

1. **智能行程规划**：输入目的地、日期、偏好、预算，自动生成含景点、餐饮、酒店的完整行程；
2. **景点推荐**：结合用户偏好（历史文化/自然风光/美食…）搜索并筛选景点；
3. **预算管理**：自动汇总门票、酒店、餐饮、交通费用，给出预算明细；
4. **多轮交互**：生成后可以继续提要求调整行程，支持编辑（移动/删除景点）。

## 13.1 项目概述与架构设计

### 13.1.1 为什么需要智能旅行助手

规划一次旅行，要在多个网站间切换：景点在旅游网站、天气在天气网站、酒店在预订网站。传统方式的痛点：

- **信息分散**：需要手动整合多个来源的信息；
- **缺少个性化**：通用攻略不考虑个人偏好、预算限制、出行时间；
- **难以调整**：景点顺序、时间安排、预算相互关联，改一处牵动全局。

AI 智能体的价值正在于此：用户只需说「我想去北京玩 3 天，喜欢历史文化，预算中等」，Agent 自主完成搜索、查询、计算与整合，并且可以反复调整。

### 13.1.2 原书架构：前后端分离 Web 应用

原书采用经典的前后端分离架构，分为四层：

```
┌─────────────┐   HTTP    ┌──────────────┐
│ 前端层      │ ────────→ │ 后端层       │
│ Vue3 + TS   │ ←──────── │ FastAPI      │
│ 表单/地图   │   JSON    │ 路由/校验    │
└─────────────┘           └──────┬───────┘
                                 │
                        ┌────────▼───────┐   MCP/HTTP   ┌──────────────┐
                        │ 智能体层       │ ───────────→ │ 外部服务层   │
                        │ HelloAgents    │ ←─────────── │ 高德/Unsplash │
                        │ 4 个 Agent     │              │ LLM API      │
                        └────────────────┘              └──────────────┘
```

### 13.1.3 TypeScript 版架构：CLI + 同一套分层思想

TS 版把「前端层」替换为交互式命令行（`node:readline`），其余分层思想完全保留——**架构分层的意义在于职责边界，而不是具体载体**：

| 层次 | 原书 | TS 版 | 职责 |
|------|------|-------|------|
| 应用层 | Vue3 前端 + FastAPI 后端 | `main.ts` CLI（表单收集/渲染/多轮交互） | 与用户交互、数据校验、结果展示 |
| Agent 层 | 4 个 SimpleAgent 串行协作 | `agent.ts` PlanSolveAgent（Planner + 带工具 Solver） | 任务分解、工具调用、结果整合 |
| 工具层 | 高德 MCP 服务器（16 工具） | `tools.ts` weather/search_attractions + 核心库 calculator | 连接外部世界，提供确定性能力 |
| LLM 层 | HelloAgentsLLM | 核心库 `LlmClient`（OpenAI 兼容，原生 fetch） | 推理与生成 |

数据流转：CLI 收集需求 → `validateTripRequest` 校验 → `PlanSolveAgent` 规划并逐步执行（查天气 → 搜景点 → 算预算 → 汇总 JSON）→ `parseTripPlan` 在边界处把 LLM 输出解析为结构化 `TripPlan` → CLI 渲染行程与预算。

## 13.2 数据模型设计

### 13.2.1 从「随便传」到「类型安全」

原书用一章的篇幅讲数据模型（Pydantic），因为这是真实项目的第一个分水岭：原型阶段的字典/对象字面量**字段名不统一**（外部 API 有的叫 `lng` 有的叫 `lon`）、**类型不安全**（门票 `"60"` 字符串混入计算才发现）、**难维护**（加字段要改多处）。

TS 版天然拥有编译期类型检查（`interface`），但**LLM 输出在编译期之外**——模型返回的 JSON 完全不可信。所以 TS 版的数据模型由两部分组成（`code/types.ts`）：

1. **`interface`（编译期）**：`TripRequest` / `TripPlan` / `DayPlan` / `Attraction` / `Meal` / `Hotel` / `WeatherInfo` / `Budget`，提供 IDE 补全与类型检查；
2. **运行时校验函数（Pydantic 的替代品）**：在「LLM 输出」这条不信任边界上逐字段把关。

```typescript
// 命名约定：TripRequest 用 camelCase（应用内部）；
// TripPlan 等用 snake_case，与 LLM 输出的 JSON 字段保持一致（原书 PLANNER_AGENT_PROMPT 的格式）。
export interface Attraction {
  name: string;
  address: string;
  location: Location;        // { longitude, latitude }
  visit_duration: number;    // 建议游览时间（分钟）
  description: string;
  ticket_price: number;      // 门票（元）
}
```

原书 Pydantic 的 `field_validator`（把高德返回的 `"16°C"` 转成数字）移植为纯函数：

```typescript
export function parseTemperature(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return 0;
  const cleaned = value.replace(/°C/gi, "").replace(/℃/g, "").replace(/°/g, "").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;   // 容错：解析失败返回 0
}
```

### 13.2.2 自底向上的模型设计

与 Pydantic 版同构，从最基础的 `Location` 出发，逐层组合：`Attraction`/`Meal`/`Hotel`（含 `Location`）→ `DayPlan`（含景点列表、三餐、酒店）→ `TripPlan`（城市、日期、每日行程、天气、总体建议、预算）。

### 13.2.3 LLM 输出的边界校验：`parseTripPlan`

对应原书 `_parse_response`：先剥 ```json 代码块（或直接找裸 `{...}`），再 `JSON.parse`，最后 `normalizeTripPlan` 逐字段规范化——温度字符串转数字、`ticket_price: "60"` 转数字、非法条目丢弃。**任何一层失败返回 `null`，由调用方走兜底计划**（见 13.6.1）。

## 13.3 Agent 设计

### 13.3.1 原书方案：4 个 Agent 串行协作

原书按「旅行社分工」的思路设计了 4 个专职 Agent：

- **AttractionSearchAgent（景点搜索专家）**：理解偏好 → 调 POI 搜索；
- **WeatherQueryAgent（天气查询专家）**：查城市天气；
- **HotelAgent（酒店推荐专家）**：按住宿偏好搜酒店；
- **PlannerAgent（行程规划专家）**：整合前三个 Agent 的输出 + 用户需求 → 生成完整行程 JSON。

流程顺序执行五步：搜景点 → 查天气 → 搜酒店 → 整合规划 → 解析 JSON。每个 Agent 用 `[TOOL_CALL:tool:args]` 标记语法调工具。

### 13.3.2 TS 版方案：Plan-and-Solve 骨架 + ReAct 执行

TS 版没有照搬 4 个 Agent，而是把核心库第 4 章的 **PlanSolveAgent** 作为统一骨架（`code/agent.ts`）：

```
Planner 阶段（chatJSON 结构化输出）
  「规划一次北京 3 日游」→ 分解为 4 个子步骤
Solver 阶段（每步一个迷你 ReAct 循环，可调工具）
  第 1 步 查询天气        → weather(北京)
  第 2 步 搜索景点        → search_attractions(北京, 历史文化)
  第 3 步 计算预算        → calculator(表达式)
  第 4 步 汇总            → 无工具，直接产出小结
最终汇总
  基于各步结果 → 输出完整行程 JSON
```

为什么这样改？原书 4 Agent 方案的本质是**把复杂任务分解为带工具的串行子任务**——这正是 Plan-and-Solve 范式要解决的问题。4 个 Agent 意味着 4 段提示词 + 4 段输出要手动拼接传递；而 PlanSolveAgent 的 Planner 让 LLM 自己分解，Solver 的迷你 ReAct 循环负责每步的工具调用，**用一套机制替代了 4 套手工编排**。这也是全书反复强调的观点：设计模式（分解任务、工具调用、结果整合）比具体的 Agent 个数更重要。

> 原书 4 Agent 方案的提示词设计（每个 Agent 的职责、输入输出、工具约束）在 13.3 节有完整展示，读原书时对照本节，能清楚看到「多 Agent 协作」与「计划-执行」两种思路的异同。

### 13.3.3 工具选择

三个工具各司其职（`agent.ts` 的 `buildTools()`）：

| 工具 | 来源 | 解决什么 |
|------|------|----------|
| `weather` | 本章新建（wttr.in 免费 API，零 key） | 天气不可凭空捏造，行程依赖天气 |
| `search_attractions` | 本章新建（SerpApi / 内置离线数据） | 景点信息必须来自搜索，防幻觉 |
| `calculator` | 复用核心库 | LLM 不擅长精确算术，预算求和交给确定性代码 |

### 13.3.4 系统提示词设计

系统提示词是 Agent 质量的命门（`agent.ts` 的 `TRAVEL_PLANNER_SYSTEM_PROMPT`），移植并扩展了原书 `PLANNER_AGENT_PROMPT`，四个要点：

1. **角色**：资深旅行规划师——角色决定口吻与专业度；
2. **工作方式**：必须按计划执行、必须用工具、不要编造（对应原书「必须使用工具搜索，不要编造信息」）；
3. **输出格式**：最终答案**只能是一个 JSON** 行程，字段结构即数据契约（原书同款约束）；
4. **规划要求**：每天 2-3 个景点、早中晚三餐、酒店、纯数字温度、预算五项明细。

## 13.4 工具集成详解

### 13.4.1 为什么不直接在代码里调 API

原书 13.4 的答案对 TS 版同样成立：直接调 API 意味着 **Agent 失去自主决策能力**（变成普通函数调用）、**参数传递复杂**（API 参数十几个）、**响应解析困难**、**工具管理混乱**。把 API 封装成标准 `Tool`（名称 + 描述 + JSON Schema + 执行函数）后，LLM 自主决定何时调用、传什么参数，解析与错误处理统一收口。

原书通过 MCP 协议接入高德地图 MCP 服务器（`auto_expand` 一次展开 16 个工具）。TS 版遵守「零运行时依赖、零 key 可实跑」的约束，改用原生 `fetch` 直连免费/自带服务：

### 13.4.2 天气工具：wttr.in（零 key 实跑）

```typescript
// code/tools.ts
export const weatherTool: Tool<WeatherArgs, string> = {
  name: "weather",
  description: "查询指定城市的实时天气与未来 3 天天气预报（wttr.in 免费服务，无需 API key）…",
  parameters: { /* city: string */ },
  async execute(args) {
    if (!args.city) throw new ToolError("weather", "缺少 city 参数");
    return fetchWeatherReport(args.city.trim());
  },
};
```

`fetchWeatherReport` 请求 `https://wttr.in/{city}?format=j1`，解析 `current_condition` 与 `weather` 数组，整理成 Agent 可读的中文摘要。wttr.in 的天气描述是英文，`translateWeather` 做关键词映射（`Patchy rain nearby` → 局部阵雨）——与原书「温度字符串解析」是同一类**边界数据清洗**问题。

### 13.4.3 景点搜索工具：SerpApi + 内置离线数据回退

`search_attractions` 双路径：

- 配置 `SERPAPI_API_KEY`：走 SerpApi 真实网页搜索（复用第 4 章 `search.ts` 的解析思路）；
- 未配置：回退到内置离线数据（北京/上海/西安/杭州/成都 5 城共 20+ 景点，带门票、游览时长、偏好标签），按用户偏好过滤——保证**零 key 也能完整演示**。

```typescript
if (process.env.SERPAPI_API_KEY) return searchViaSerpApi(query, city);
return formatAttractions(city, query, searchBuiltInAttractions(city, query));
```

### 13.4.4 预算计算：复用 calculatorTool

预算汇总的算术直接复用核心库 `calculatorTool`（第 4 章介绍过：精确算术交给确定性代码）。此外 `types.ts` 还提供 `computeBudget(plan)`——按解析后的行程**重新计算一遍**预算，作为对 LLM 估算的交叉验证。

## 13.5 CLI 与多轮交互

原书前端（Vue3 表单 → 进度条 → 结果页 → 地图 → 编辑 → 导出）在 TS 版中由 `main.ts` 的交互式命令行承担：

```bash
# mock 模式：零 API key，完整走通 规划→执行→输出（天气工具仍真实请求 wttr.in）
npx tsx chapters/chapter13-travel-assistant/code/main.ts --mock

# 真实 LLM：在项目根目录配置 .env（OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL）
npx tsx chapters/chapter13-travel-assistant/code/main.ts
```

**多轮交互**：规划完成后进入对话循环，用户提出「第三天轻松一点」「把预算控制在 1000 元内」等新要求时，`TravelPlannerAgent.planTrip(request, history)` 把历史对话一并注入查询重新规划（`buildPlannerQuery` 的「对话历史」段落）。核心库的 Agent 是无状态的，**会话状态由应用层管理**——这是工程上的关键取舍，见 13.6.2。

输入 `edit` 进入行程编辑演示（原书 13.6.3 前端编辑按钮的 CLI 版）：`up/down/del <第几天> <第几个景点>` 移动/删除景点，`save` 保存、`cancel` 放弃。

**Mock 模式**（`code/mock-llm.ts`）：`MockLlmClient` 实现与 `LlmClient` 相同的公开接口（`chat`/`chatJSON`），按对话状态返回脚本化响应——Planner 返回预设 4 步计划，Solver 的 1/2/3 步分别发起 weather / search_attractions / calculator 工具调用（**工具真实执行**），最终返回一份动态生成的行程 JSON。只有 LLM「大脑」被脚本替代，流程与工具链路与真实模式完全一致，适合无 key 教学演示与自动化测试。

## 13.6 工程化要点

### 13.6.1 错误处理：三层防线

| 层 | 机制 | 行为 |
|----|------|------|
| 工具层 | `ToolRegistry.call` 永不抛异常 | 错误格式化为 `Error: ...` 字符串回传模型，模型可换参数重试（第 4 章的自纠错机制） |
| Agent 层 | `parseTripPlan` 返回 `null` | 解析失败 → `createFallbackPlan` 生成兜底计划（原书 `_create_fallback_plan` 的移植），应用不崩溃 |
| 应用层 | `LlmError` / 输入校验 | LLM 调用失败给出可读提示并建议 `--mock`；`validateTripRequest` 在入口拦截非法输入（原书 Pydantic 的 `ge/le` 约束） |

### 13.6.2 状态管理

- **Agent 无状态**：核心库 Agent 每次 `run` 都从零开始，天然可重试、可并发；
- **会话状态外置**：多轮历史由 `main.ts` 维护（`history: ChatTurn[]`），每次注入查询——状态和计算分离，是 Agent 应用的标准做法；
- **编辑先拷贝**：`cloneTripPlan` 深拷贝（`structuredClone`），编辑副本、`save` 才写回，`cancel` 丢弃——对应原书前端 `JSON.parse(JSON.stringify(...))` 的深拷贝思路（JS 对象是引用类型，直接赋值会让两个变量指向同一对象）；
- **确定性预算**：`computeBudget` 不依赖 LLM，同一份行程永远算出同一个数字，可测试。

## 13.7 运行与验证

```bash
# 类型检查（仓库根）
npx tsc --noEmit

# mock 模式完整流程（零 key，天气工具真实联网）
npx tsx chapters/chapter13-travel-assistant/code/main.ts --mock
# 或用参数跳过交互式提问
npx tsx chapters/chapter13-travel-assistant/code/main.ts --mock --city 北京 --days 3 --start 2026-10-01 --preferences 历史文化

# 真实 LLM（需 .env：OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL）
npx tsx chapters/chapter13-travel-assistant/code/main.ts

# 测试（mock 全流程 + 工具纯逻辑，21 个用例）
npx vitest run chapters/chapter13-travel-assistant
```

天气工具独立体验（真实联网，零 key）：

```bash
npx tsx -e "import { fetchWeatherReport } from './chapters/chapter13-travel-assistant/code/tools.ts'; fetchWeatherReport('北京').then(console.log)"
```

## 13.8 本章小结

- **数据模型是真实项目的分水岭**：TS 的 `interface` 管编译期，运行时校验函数管 LLM 这条「不信任边界」，两者合起来就是 Pydantic 在 TS 生态的等价物；
- **范式组合**：Plan-and-Solve 做骨架（全局规划、步骤明确的长任务）、ReAct 做执行（每步的迷你思考-行动循环）、确定性代码做计算（预算）——第 4 章的三个范式在本章首次组合成完整应用；
- **工具决定 Agent 能力上限**：天气/景点/计算三个工具分别解决「信息新鲜度」「防幻觉」「精确算术」三类 LLM 固有短板；
- **工程化**：三层错误防线、Agent 无状态 + 会话外置、编辑前深拷贝，都是把「能跑」变成「能用」的关键。

### 与原书的主要差异

| 原书 | TS 版 | 原因 |
|------|-------|------|
| Vue3 + FastAPI 前后端分离 | 交互式 CLI（readline） | 本项目为教学 CLI 形态，架构分层在 README 对照讲解 |
| Pydantic 数据模型 | interface + 手写运行时校验 | TS 无 Pydantic 等价库（零运行时依赖），且手写校验本身就是教学点 |
| 高德地图 MCP（16 工具，需 AMAP_API_KEY） | wttr.in 天气 + SerpApi/内置数据景点 | 零 key 可实跑；MCP 原理已在第 10 章讲解 |
| 4 个 SimpleAgent 串行协作 | PlanSolveAgent 骨架 + 迷你 ReAct 执行 | 用核心库已实现的范式替代 4 套手工编排，突出「模式重于个数」 |
| Unsplash 景点图片、地图可视化、PDF 导出 | 不移植（CLI 展示文本行程） | 前端专属能力，超出 CLI 形态范围 |
| 前端进度条（模拟） | CLI 逐步打印 Planner 计划与每步执行轨迹 | 天然的进度展示：`result.plan` + `result.steps` |
| 前端行程编辑（按钮） | `edit` 命令 + `moveAttraction`/`deleteAttraction` 纯函数 | 底层状态管理逻辑一致，交互载体不同 |

**下一章预告**：第十四章将构建自动化深度研究智能体——聚焦知识密集型应用，用多智能体完成信息发散、事实核查与带引用来源的可信报告。
