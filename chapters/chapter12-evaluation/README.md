# 第十二章 智能体性能评估（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第十二章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter12/第十二章%20智能体性能评估.md)
> 本章代码：`code/`（npx tsx 直接运行，无需 API key 即可实跑 mock 模式）

在前面的章节中，我们构建了 LLM 客户端、工具系统和多种智能体范式。现在必须回答一个核心问题：**如何客观地评估智能体的性能？** 具体来说：

1. 智能体是否具备预期的能力？
2. 在不同任务上的表现如何？
3. 与其他智能体相比处于什么水平？

当我们优化提示词或更换 LLM 模型后，如何知道是否真的有改进？部署到生产环境前，如何保证智能体的可靠性？这些问题只能通过**系统化的评估**来回答——用具体的数字指标量化智能体的表现，客观比较不同设计方案的优劣，及时发现智能体在特定场景下的弱点。

本章将实现一套完整的评估体系：评测框架（评测集 + 指标计算）、BFCL/GAIA 两大基准介绍、LLM-as-Judge 评估法、评测数据生成。

## 12.1 智能体评估基础

### 12.1.1 为什么要评估：正确性、效率与稳定性

智能体评估的核心价值，是把「感觉变好了」变成「数字变好了」。与传统软件测试不同，智能体评估面临三大独特挑战：

| 挑战 | 说明 |
|------|------|
| **输出不确定** | 同一问题可能有多个正确答案（「21」与「二十一」），很难用简单的字符串对错判断 |
| **标准多样** | 不同任务需要不同评估方法：工具调用要检查函数签名，问答要评估语义相似度 |
| **成本高昂** | 每次评估都需要大量 API 调用，成本可能达到数百元 |

因此我们从三个维度衡量一个智能体：

- **正确性（Correctness）**：答案对不对。核心指标是**任务成功率**（success rate）——答对样本数 / 总样本数；
- **效率（Efficiency）**：代价高不高。包括**执行时间**（单任务平均耗时）与**推理轮数**（Agent 循环了多少轮才收敛，间接反映是否存在死循环或反复打转）；
- **稳定性（Robustness）**：换一批数据、换一种问法，表现是否一致。通过分组统计（按类别/难度）观察能力边界。

此外还有**成本指标**：**token 消耗**直接对应 API 账单，优化提示词后正确率不变但 token 减半，同样是有意义的改进。

### 12.1.2 主流评估基准概览

学术界和工业界提出了多个标准化基准（Benchmark），提供统一的数据集、评估指标和评分方法：

**（1）工具调用能力评估**

- **BFCL（Berkeley Function Calling Leaderboard）**：UC Berkeley 推出，包含 simple / multiple / parallel / irrelevance 四个类别，使用 AST 匹配算法评估函数调用是否与标准答案语义等价；
- **ToolBench**：清华大学推出，16000+ 真实 API 调用场景；
- **API-Bank**：Microsoft Research 推出，53 个常用 API，评估对 API 文档的理解和调用能力。

**（2）通用能力评估**

- **GAIA（General AI Assistants）**：Meta AI 与 Hugging Face 联合推出，466 个真实世界问题，Level 1/2/3 三个难度级别，评估多步推理、工具使用、文件处理、网页浏览等能力，使用准精确匹配（Quasi Exact Match）算法；
- **AgentBench**：清华大学推出，8 个领域任务；
- **WebArena**：CMU 推出，评估真实网页环境中的任务完成能力。

**（3）常用评估指标**

- 准确性指标：Accuracy、Exact Match、F1 Score——衡量答案正确性；
- 效率指标：Response Time、Token Usage——衡量执行效率；
- 鲁棒性指标：Error Rate、Failure Recovery——衡量容错能力。

> **TS 版说明**：BFCL 与 GAIA 是真实评测集（BFCL 在 GitHub 开源、GAIA 是 HuggingFace 受限数据集），原书依赖 Python 的 `bfcl-eval` 官方包与 HuggingFace 数据下载。TS 版教程完整介绍两个基准的**数据集结构、匹配算法与评估指标**（见 12.3/12.4 节），代码则用**自定义小评测集**演示同一套评估流程——算法思想（AST 匹配、准精确匹配）都已在 `code/eval-harness.ts` 中实现并可注入。

## 12.2 环境准备

```bash
npm install        # 仅开发依赖：typescript / tsx / vitest
```

本项目**零运行时依赖**。三种运行方式：

```bash
# mock 模式（无需 API key，本地可实跑，本章全部示例默认）
npx tsx chapters/chapter12-evaluation/code/eval-harness.ts
npx tsx chapters/chapter12-evaluation/code/llm-judge.ts
npx tsx chapters/chapter12-evaluation/code/data-generation.ts

# 真实 LLM 模式（在项目根目录配置 .env，参考 .env.example）
npx tsx chapters/chapter12-evaluation/code/eval-harness.ts --real     # 用真实 LlmClient 跑核心库 ReActAgent
npx tsx chapters/chapter12-evaluation/code/llm-judge.ts --llm         # 用真实模型做评委
npx tsx chapters/chapter12-evaluation/code/data-generation.ts --llm   # 用真实模型生成评测数据

# 测试
npx vitest run chapters/chapter12-evaluation
```

## 12.3 评测框架实现（`code/eval-harness.ts`）

评测闭环的四要素：

1. **评测集**——`EvalItem[]`：问题 + 参考答案 + 可选分类标签；
2. **被测对象**——`AgentUnderTest`：统一抽象，任何 Agent 都能接入；
3. **评分器**——归一化匹配 / 自定义 scorer；
4. **指标与报告**——成功率 / 平均轮数 / token / 耗时 + 终端表格 + JSON 导出。

### 12.3.1 评测集定义与被测对象抽象

```typescript
import { EvalHarness, buildHalfRightMockAgent, type EvalDataset } from "./eval-harness.js";

const dataset: EvalDataset = [
  { id: "q1", question: "3 乘以 7 等于多少？", expectedAnswer: "21", category: "算术" },
  { id: "q2", question: "中国的首都是哪座城市？", expectedAnswer: "北京", category: "常识" },
];

const harness = new EvalHarness({ datasetName: "chapter12-demo" });
const result = await harness.run(dataset, buildHalfRightMockAgent(dataset));
// result.metrics.successRate —— 任务成功率
// result.records —— 每条样本的判定明细
```

`AgentUnderTest` 是「被测 Agent」的最小接口——**任何能回答问题的对象都可以被评测**：

```typescript
export interface AgentUnderTest {
  name: string;
  run(question: string): Promise<{ answer: string; rounds: number; totalTokens: number; durationMs: number }>;
}
```

真实 Agent 通过适配器接入核心库（`adaptReActAgent` / `adaptSimpleAgent` 已经实现：轮数 = `steps.length`，耗时 = 实际计时，token = Agent 返回值累计）：

```typescript
import { LlmClient, ReActAgent, ToolRegistry, calculatorTool, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { EvalHarness, adaptReActAgent } from "./eval-harness.js";

loadEnvFile();
const llm = new LlmClient(configFromEnv());
const agent = new ReActAgent(llm, {
  systemPrompt: "你是严谨的答题助手。需要精确计算时调用 calculator 工具。",
  tools: new ToolRegistry().register(calculatorTool),
  maxSteps: 4,
});
const result = await harness.run(dataset, adaptReActAgent("ReActAgent-真实模型", agent));
```

### 12.3.2 评分器：归一化匹配（GAIA 风格）与函数调用匹配（BFCL 思想）

**准精确匹配**：先归一化再精确比较（GAIA 官方评估算法的核心思想）：

```typescript
import { normalizeAnswer, quasiExactMatch } from "./eval-harness.js";

normalizeAnswer("$1,234.56");          // "1234.56"（去货币符号、千分位逗号）
normalizeAnswer("The United States."); // "united states"（去冠词、转小写、去标点）
normalizeAnswer("Paris, London, Berlin"); // "berlin,london,paris"（列表逐项归一化+排序）
quasiExactMatch("1234", "1,234");      // true —— 归一化后相等
```

**简化版 AST 匹配**：函数名精确匹配 + 参数键值集合等价（键序无关）+ 参数值语义等价（`2+3 ≡ 5`）。这正是 BFCL 比字符串匹配更聪明的关键——它把函数调用解析为语法结构再比较：

```typescript
import { matchFunctionCall } from "./eval-harness.js";

matchFunctionCall('get_weather(city="Beijing", unit="celsius")',
                  'get_weather(unit="celsius", city="Beijing")'); // ✅ 参数顺序不同也匹配
matchFunctionCall("calculate(x=2+3)", "calculate(x=5)");          // ✅ 等价表达式匹配
matchFunctionCall('get_temperature(city="Beijing")',
                  'get_weather(city="Beijing")');                 // ❌ 函数名错误
```

### 12.3.3 指标计算

```typescript
export function computeMetrics(records: EvalRecord[]): EvalMetrics
// → { total, successCount, successRate, avgRounds, avgTokens, avgDurationMs, byCategory }
```

- **successRate（任务成功率）**：答对样本比例，最核心的正确性指标；
- **avgRounds（平均轮数）**：Agent 平均迭代多少轮收敛，轮数异常偏高提示存在反复打转；
- **avgTokens / avgDurationMs**：成本与效率指标，优化提示词前后对比的关键；
- **byCategory**：按分类/难度分组统计，观察能力边界（对应 BFCL 的分类准确率、GAIA 的分级准确率思想）。

### 12.3.4 mock 模式完整演示（无需 API key）

`buildHalfRightMockAgent` 构造一个**答对一半**的确定性 mock（偶数下标答对、奇数下标答错），演示完整评估流程。运行：

```bash
npx tsx chapters/chapter12-evaluation/code/eval-harness.ts
```

实际输出（节选）：

```
======================================================================
智能体评测报告：MockAgent-答对一半（评测集：chapter12-demo）
======================================================================

【核心指标】
+--------------+-----------------------------+
| 指标         | 数值                        |
+--------------+-----------------------------+
| 样本数       | 6                           |
| 答对数       | 3/6                         |
| 任务成功率   | 50.0%  ██████████░░░░░░░░░░  |
| 平均轮数     | 1.50                        |
| 平均 token   | 242.5                       |
| 平均耗时(ms)  | 12.5                        |
+--------------+-----------------------------+

【分组统计】
+------+--------+--------+--------+
| 分类  | 样本数  | 答对数  | 成功率  |
+------+--------+--------+--------+
| 算术  | 2      | 1      | 50.0%  |
| 常识  | 3      | 1      | 33.3%  |
| 几何  | 1      | 1      | 100.0%  |
+------+--------+--------+--------+

【样本明细】
+----+--------------------+----------+------------+------+-------+------+------+
| ID  | 题目               | 参考答案  | Agent 回答  | 轮数  | token  | 耗时  | 结果  |
+----+--------------------+----------+------------+------+-------+------+------+
| q1  | 3 乘以 7 等于多少…  | 21       | 21         | 1    | 155   | 5    | ✅    |
| q2  | 中国的首都是哪座…  | 北京     | 抱歉，这…  | 2    | 190   | 8    | ❌    |
| q3  | 三角形的底是 10、…  | 20       | 20         | 1    | 225   | 11   | ✅    |
| q4  | 一年有多少个月？   | 12       | 抱歉，这…  | 2    | 260   | 14   | ❌    |
| q5  | 太阳从哪个方向升…  | 东方     | 东方       | 1    | 295   | 17   | ✅    |
| q6  | 1000 加 234 等于…  | 1,234    | 抱歉，这…  | 2    | 330   | 20   | ❌    |
+----+--------------------+----------+------------+------+-------+------+------+
```

同时会运行 `MockAgent-全部答对` 作为对照，其中 q6 的参考答案是 `1,234`、mock 回答 `1234`——格式不同，但**归一化后判对**（✅）。这就是为什么评估不能做裸字符串比较。

报告同时以 JSON 形式写入 `code/eval-results.json`（可用于 CI 归档）。

## 12.4 BFCL：工具调用能力评估

### 12.4.1 基准介绍

BFCL（Berkeley Function Calling Leaderboard）评估智能体的**函数调用**能力。智能体需要完成四件事：理解任务需求 → 选择合适工具 → 构造函数调用（函数名 + 参数）→ 处理多函数/并行调用等复杂场景。四个评估类别难度递增：

| 类别 | 场景 |
|------|------|
| simple | 单函数调用 |
| multiple | 需要依次调用多个函数 |
| parallel | 需要并行调用多个函数 |
| irrelevance | 判断**是否需要**调用函数（无关问题不应调用） |

### 12.4.2 数据集结构与 AST 匹配

每个样本包含 `question`（自然语言请求）、`function`（可用函数签名）、`ground_truth`（标准函数调用）：

```json
{
  "id": "simple_001",
  "question": "What's the weather like in Beijing today?",
  "function": [{ "name": "get_weather", "parameters": { "properties": { "location": { "type": "string" } } } }],
  "ground_truth": [{ "name": "get_weather", "arguments": { "location": "Beijing" } }]
}
```

BFCL 的核心评估算法是 **AST 匹配**：把预测与标准答案的调用解析为语法树比较，要求函数名精确一致、参数键值集合相等（忽略顺序）、参数值语义等价（`2+3 ≡ 5`、`"hello" ≡ 'hello'`），多调用场景还要求调用数量相同且每个调用都能匹配（集合匹配，顺序无关）。

TS 版把该思想实现为 `matchFunctionCall`（见 12.3.2），BFCL 的准确率公式即：

$$\text{Accuracy} = \frac{1}{N} \sum_{i=1}^{N} \text{AST\_Match}(P_i, G_i)$$

在 `EvalHarness` 中注入 `scorer: matchFunctionCall` 即可对函数调用类评测集打分（测试中有完整示例）。

### 12.4.3 获取 BFCL 真实数据集

BFCL 数据集随官方仓库开源，可克隆后取 `berkeley-function-call-leaderboard/bfcl_eval/data/` 下的 JSON 文件（ground truth 在同目录 `possible_answer/`）。加载后用 TS 写一个 `EvalDataset` 转换函数即可接入本章框架：

```typescript
import { readFileSync } from "node:fs";
import type { EvalDataset } from "./eval-harness.js";

function loadBfcl(path: string): EvalDataset {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Array<{
    id: string; question: string; ground_truth: unknown[];
  }>;
  return raw.map((item) => ({
    id: item.id,
    question: item.question,
    // ground_truth 数组中的函数调用对象序列化为字符串，交给 matchFunctionCall 打分
    expectedAnswer: JSON.stringify(item.ground_truth[0]),
    category: "bfcl-simple",
  }));
}
```

> **与原书的差异**：原书调用 `bfcl-eval` 官方 CLI 生成与排行榜一致的结果。TS 版不引入该 Python 工具，改为 `matchFunctionCall` 自研打分 + `scorer` 注入，评估流程（加载数据集 → 运行 Agent → 提取调用 → 匹配 → 汇总指标）与原书一致。

## 12.5 GAIA：通用 AI 助手能力评估

### 12.5.1 基准介绍

GAIA（General AI Assistants）评估 AI 助手的**综合能力**：多步推理、知识运用、多模态理解、网页浏览、文件操作。466 个真实世界问题按复杂度分为 Level 1/2/3 三个难度级别。样本结构：

```json
{
  "task_id": "gaia_001",
  "Question": "What is the total population of the top 3 most populous cities in California?",
  "Level": 2,
  "Final answer": "12847521",
  "Annotator Metadata": { "Steps": ["Search...", "Get population...", "Sum..."], "Tools": ["web_search", "calculator"] }
}
```

### 12.5.2 准精确匹配与 GAIA 官方提示词

GAIA 使用**准精确匹配（Quasi Exact Match）**：先归一化、再精确匹配。归一化规则按答案类型区分——数字去逗号与单位符号（`"$1,234.56" → "1234.56"`）、字符串转小写去冠词（`"The United States" → "united states"`）、列表逐项归一化后排序（`"Paris, London, Berlin" → "berlin,london,paris"`）。TS 版实现在 `normalizeAnswer`（见 12.3.2），它同时是评测框架的默认评分器。

GAIA 要求模型使用官方系统提示词，保证答案格式可解析：

```
You are a general AI assistant. I will ask you a question. Report your thoughts,
and finish your answer with the following template: FINAL ANSWER: [YOUR FINAL ANSWER].
YOUR FINAL ANSWER should be a number OR as few words as possible OR a comma separated
list of numbers and/or strings. ...
```

评估时先从回答中提取 `FINAL ANSWER:` 后的内容，再归一化匹配。GAIA 的核心指标：**精确匹配率**、**分级准确率**（每个 Level 单独统计，对应框架的 `byCategory`）、**难度递进下降率**（`Drop Rate = (Acc_ℓ − Acc_ℓ₊₁) / Acc_ℓ`，衡量难度增加时的性能衰减）。

> **获取方式**：GAIA 是 HuggingFace 受限数据集，需在 [gaia-benchmark/GAIA](https://huggingface.co/datasets/gaia-benchmark/GAIA) 申请访问权限后用 `HF_TOKEN` 下载。TS 版演示使用自定义小评测集（`category` 字段对应 Level），流程与指标计算完全一致。

## 12.6 LLM-as-Judge（`code/llm-judge.ts`）

### 12.6.1 设计动机

传统规则匹配只能判断「对不对」，无法衡量「好不好」——「北京，位于华北平原」和「北京」都正确，但质量不同；部分正确的回答（列表题只列出一半）规则匹配直接判错，丢失了信息。**LLM-as-Judge 用大语言模型当评委**：对（题目, 参考答案, 智能体回答）三元组从多个维度打 1-5 分并给出理由，能处理语义等价、部分正确等规则难以覆盖的情况。

### 12.6.2 Judge Prompt 的精心设计

`LlmJudge` 的系统提示词包含四个设计要点（代码中完整可见）：

1. **角色锚定**：只做评审，不补充回答；
2. **量表锚点**：每个维度给出 5/3/1 分的确切含义（如「正确性 4 = 核心正确，仅有格式或精度等轻微瑕疵」），显著减少评分方差；
3. **防偏置**：显式禁止长度偏置（不得因回答更长加分）、风格偏置（不得因更礼貌加分）、格式偏置（不得因措辞顺序不同扣分），并要求「不确定时给中间分并说明原因」；
4. **强制 JSON 输出**：`{"correctness": 5, "completeness": 4, "clarity": 4, "comments": "..."}`，配合 `LlmClient.chatJSON` 自动解析。

三个评分维度：**正确性**（核心事实/数值是否与参考答案一致）、**完整性**（是否覆盖全部要点，如多元素列表）、**清晰度**（是否简洁无冗余）。汇总指标沿用原书：**平均分**、**及格率**（平均分 ≥ 3.5）、**优秀率**（≥ 4.5）。

### 12.6.3 两种实现

```typescript
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { LlmJudge } from "./llm-judge.js";

// 真实 LLM 评委（需要 .env）
loadEnvFile();
const judge = new LlmJudge(new LlmClient(configFromEnv()));
const scores = await judge.judge({ question: "3 乘以 7 等于多少？", referenceAnswer: "21", agentAnswer: "21" });
// scores → { correctness: 5, completeness: 5, clarity: 5, average: 5, comments: "..." }

// 规则版评委（确定性启发式，本地可实跑，无需 API key）
import { RuleBasedJudge } from "./llm-judge.js";
const ruleJudge = new RuleBasedJudge();
const aggregate = await ruleJudge.judgeBatch([...]); // 批量评估 + 聚合指标
```

`RuleBasedJudge` 用确定性规则模拟评委行为：归一化精确相等 → 5 分；回答包含参考答案 → 4 分；数值/关键词沾边 → 2 分；否则 1 分。完整性按列表元素覆盖率打分，清晰度用长度启发式。它让**完整评估流程在本地即可实跑**（真实 `LlmJudge` 需 API key，两者接口可互换）。

运行演示：

```bash
npx tsx chapters/chapter12-evaluation/code/llm-judge.ts
```

实际输出（节选）：

```
======================================================================
LLM-as-Judge（RuleBasedJudge 规则版） 评估报告
======================================================================

【总体指标】
| 评估样本数   | 5                           |
| 平均分       | 3.13 / 5                    |
| 及格率(≥3.5)  | 40.0%  ████████░░░░░░░░░░░░  |
| 优秀率(≥4.5)  | 20.0%  ████░░░░░░░░░░░░░░░░  |

【维度平均分】
| 正确性  | 完整性  | 清晰度  |
| 2.80   | 3.00   | 3.60   |

【样本明细】
| 3 乘以 7 等于多少…  | 21         | 21         | 5    | 5    | 5    | 5.00  | 与参考答案归一化后完全… |
| 中国的首都是哪…    | 北京       | 中国的首…   | 4    | 4    | 5    | 4.33  | 回答包含参考答案的核心… |
| 太阳从哪个方向…    | 东方       | 西方       | 2    | 2    | 2    | 2.00  | 仅与参考答案沾边，核心… |
| 请列出太阳系中…    | 水星,金星…  | 水星、金星  | 2    | 3    | 5    | 3.33  | 仅与参考答案沾边，核心… |
| 一年有多少个月？    | 12         |            | 1    | 1    | 1    | 1.00  | 回答为空，完全无效；…  |
```

### 12.6.4 Win Rate：成对对比胜率

LLM Judge 给出绝对分，Win Rate 给出**相对**比较：让评委逐对判断「生成答案 vs 基准答案」哪个更好，统计胜率/败率/平局率。理想情况下生成答案胜率接近 **50%**（与基准质量相当）。`ruleBasedWinRate` 实现规则版（两个候选分别打分，分差 ≥ 0.5 判胜），演示输出：

```
【胜率统计】
| 候选 A 胜出  | 1    | 20.0%  |
| 候选 B 胜出  | 3    | 60.0%  |
| 平局        | 1    | 20.0%  |

⚠️ 生成答案质量低于基准（胜率显著低于 50%），需要改进。
```

## 12.7 评测数据生成（`code/data-generation.ts`）

### 12.7.1 评测数据的三要素

一条评测数据 = **题目 + 参考答案 + 评判方式**。高质量训练/测试数据是系统性能的基础，但人工构造题目成本高，业界普遍用 LLM 批量生成 + 自动评估 + 人工抽检的流水线。原书以 AIME（美国数学邀请赛）风格数学题为例——它的答案规范（0-999 整数）让自动判分变得简单。

### 12.7.2 两种生成器

**LLM 生成器**（`LlmDataGenerator`，需要 API key）：移植原书 `GENERATION_PROMPT`——给模型参考样例、AIME 题目特征（答案 0-999 整数、多步推理、中等偏难），要求输出 `{"problem", "answer", "solution", "topic"}` JSON。关键工程点：**答案校验 + 自动重试**（不合格最多重试 3 次）与**最小调用间隔**（避免触发 API 速率限制，对应原书的 `delay_seconds`）：

```typescript
loadEnvFile();
const generator = new LlmDataGenerator(new LlmClient(configFromEnv()), { delayMs: 1000 });
const items = await generator.generateBatch(30);   // 批量生成 30 道 AIME 风格题
```

**本地模板生成器**（`TemplateDataGenerator`，无需 API key、可实跑）：六类数学模板（代数/算术/几何/组合/数论/概率）按种子随机取参数、用确定性代码算出参考答案与解答步骤。设计要点：

- **可复现**：mulberry32 种子随机数，同一 seed 生成完全相同的题目（回归测试友好）；
- **答案合法**：所有模板保证答案是 0-999 整数（与 AIME 规范一致，便于自动判分）；
- **主题均衡**：轮流使用六类模板。

### 12.7.3 生成 → 评测的完整链路

生成的数据通过 `toEvalDataset` 一步转成评测集，直接交给 `EvalHarness`——**生成的数据立即接受自己框架的评测**，形成闭环：

```typescript
import { TemplateDataGenerator, toEvalDataset } from "./data-generation.js";
import { EvalHarness, buildPerfectMockAgent, printReport } from "./eval-harness.js";

const items = new TemplateDataGenerator({ seed: 42 }).generateBatch(6);
const dataset = toEvalDataset(items);   // 题目→question，答案→expectedAnswer，主题→category
const harness = new EvalHarness({ datasetName: "生成数据自检" });
printReport(await harness.run(dataset, buildPerfectMockAgent(dataset, "参考答案回放")));
```

运行演示：

```bash
npx tsx chapters/chapter12-evaluation/code/data-generation.ts
```

实际输出（节选）：

```
======================================================================
评测数据生成结果（本地模板模式，共 6 条）
======================================================================

【生成的数据】
+--------+------+----------------------------+----------+----------------------+
| ID     | 主题  | 题目                       | 参考答案  | 解答                 |
+--------+------+----------------------------+----------+----------------------+
| gen-01  | 代数  | 解方程：3x + 23 = 206，求…  | 61       | 移项得 3x = 206 - 2…  |
| gen-02  | 算术  | 等差数列的首项为 9，公差…  | 60       | 求和公式 S_n = n(2a…  |
| gen-03  | 几何  | 一个长方形的长为 21 厘米…  | 210      | 长方形面积 = 长 × …  |
| gen-04  | 组合  | 29 个人参加聚会，每两个人…  | 406      | 两两组合数 C(29, 2)…  |
| gen-05  | 数论  | 一个数除以 18，商是 22，…  | 401      | 被除数 = 除数 × 商 …  |
| gen-06  | 概率  | 同时掷两枚均匀的六面骰子…  | 33       | 枚举所有 6×6=36 种…  |
+--------+------+----------------------------+----------+----------------------+

【流水线演示】toEvalDataset 转成评测集后，直接交给 EvalHarness 评测：
   任务成功率  100.0%（分组统计：代数/算术/几何/组合/数论/概率各 1/1）
```

> **与原书的差异**：原书的数据生成质量评估还包含基于 Gradio 的**人工验证 Web 界面**与 HuggingFace AIME 真题下载对比。TS 版省略 Gradio UI（Python 专属生态），人工验证的评分维度已在 RuleBasedJudge 中复用；真题对比的 Win Rate 思想保留为 `ruleBasedWinRate`。原书处理 LaTeX 反斜杠导致 JSON 解析失败的修复逻辑，TS 版由 `chatJSON` 的容错 + 答案校验重试兜底。

## 12.8 代码文件清单

| 文件 | 说明 |
|------|------|
| `code/eval-harness.ts` | 评测框架：评测集定义、Agent 抽象与适配器、mock Agent、归一化/函数调用评分器、指标计算、报告打印；`--real` 模式跑真实 ReActAgent |
| `code/llm-judge.ts` | LLM-as-Judge：精心设计的 Judge Prompt + `LlmJudge`（需 API key）、`RuleBasedJudge`（可实跑）、`ruleBasedWinRate`（成对对比胜率） |
| `code/data-generation.ts` | 评测数据生成：`LlmDataGenerator`（AIME 风格，需 API key）、`TemplateDataGenerator`（本地模板，可实跑）、`toEvalDataset` 转换 |
| `code/report.ts` | 报告输出工具：CJK 对齐终端表格、进度条、JSON 导出 |
| `code/eval.test.ts` | vitest 测试（27 个用例）：指标计算、mock 流程、归一化、函数调用匹配、规则版 Judge/Win Rate、模板生成器、mock fetch 注入 LlmJudge 与 ReActAgent 适配 |

运行演示生成的 JSON 报告（`eval-results.json`、`judge-results.json`、`generated-data.json`）写入 `code/` 目录，可用于 CI 归档。

## 12.9 原书差异说明

| 原书（Python） | TS 版 | 原因 |
|----------------|-------|------|
| `hello_agents` 框架的 BFCL/GAIA Dataset/Evaluator/Metrics/Tool 四层组件 | 统一的 `EvalHarness`（scorer 可注入）+ `matchFunctionCall`/`normalizeAnswer` | 教学项目聚焦核心算法思想，避免过度工程 |
| `bfcl-eval` 官方 CLI（依赖 numpy 版本冲突需单独安装） | 自研 `matchFunctionCall` 简化版 AST 匹配 | 零运行时依赖硬约束；思想一致（名称精确 + 参数集合等价 + 值语义等价） |
| HuggingFace `datasets` / `snapshot_download` 下载 BFCL/GAIA/AIME 数据集 | 教程介绍获取方式，演示用自定义小评测集；12.4.3 给出真实数据接入示例 | GAIA 为受限数据集；自定义小评测集保证本地可实跑 |
| Gradio 人工验证 Web 界面 | 省略；人工验证维度并入 RuleBasedJudge | Gradio 是 Python 专属生态 |
| LaTeX 反斜杠 JSON 转义修复（正则替换） | `chatJSON` 容错 + 答案校验重试 | 协议层差异 |
| Win Rate 用 LLM 成对比较 | `ruleBasedWinRate` 规则版（LLM 版思路相同，替换 judge 即可） | 保证无 API key 可实跑 |

## 12.10 本章小结

- 评估把「感觉变好了」变成「数字变好了」：**任务成功率**衡量正确性，**执行时间/推理轮数**衡量效率，**token 消耗**衡量成本，分组统计观察稳定性；
- 评测闭环四要素：评测集（问题+参考答案）→ 被测 Agent 抽象（mock/真实均可接入）→ 评分器（归一化匹配 / 函数调用匹配，可注入）→ 指标与报告（终端表格 + JSON）；
- BFCL 用 AST 匹配评估工具调用（函数名精确 + 参数集合等价 + 值语义等价），GAIA 用准精确匹配评估通用能力（数字去逗号单位、字符串去冠词标点、列表排序）；
- LLM-as-Judge 用模型当评委：提示词设计的四个要点是角色锚定、量表锚点、防偏置、强制 JSON；规则版 Judge 让流程本地可实跑；
- 评测数据生成 = 题目构造 + 参考答案 + 评判方式；模板生成器保证可复现与答案合法性，生成的数据可直接转评测集形成自检闭环；
- 评估不是一次性工作：先小样本快速测试，再逐步扩大规模；把评估接入 CI/CD，防止性能退化。

**下一章预告**：第十三章将把前面学到的 Agent 范式与工具系统综合运用到旅行助手实战项目中，评估体系将用来验证它的表现。

## 习题

1. 对比 BFCL 与 GAIA：它们分别评估智能体的哪些核心能力？为什么 BFCL 用 AST 匹配而 GAIA 用准精确匹配？（提示：函数调用是结构化对象，答案是自由文本）
2. 在 `EvalHarness` 中注入 `scorer: matchFunctionCall`，仿照测试中的 `toolDataset` 构造一个 5 条样本的函数调用评测集并跑通 mock 流程。
3. `normalizeAnswer` 目前对「四十二」与「42」判为不匹配。扩展归一化规则（中文数字转阿拉伯数字），并补充测试用例。
4. 为 `RuleBasedJudge` 增加「评审团」模式：多个不同规则的评委打分取平均，观察评分方差的变化。
5. 给 `TemplateDataGenerator` 增加第 7 类模板（如行程问题），要求答案仍为 0-999 整数，并保证同一 seed 可复现。
6. 设计一个「分层评估策略」：日常开发用什么规模的评测集？版本发布前呢？（提示：成本与质量的权衡）

## 参考链接

- 原书代码：[hello-agents/code/chapter12](https://github.com/datawhalechina/hello-agents/tree/main/code/chapter12)
- BFCL：[Berkeley Function Calling Leaderboard](https://github.com/ShishirPatil/gorilla/tree/main/berkeley-function-call-leaderboard)
- GAIA：[gaia-benchmark/GAIA（HuggingFace 受限数据集）](https://huggingface.co/datasets/gaia-benchmark/GAIA)
