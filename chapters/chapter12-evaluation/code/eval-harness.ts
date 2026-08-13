/**
 * 第十二章：智能体评测框架（eval-harness）
 *
 * 评测闭环的四要素：
 *   1. 评测集  —— EvalItem[]（问题 + 参考答案 + 可选分类/难度标签）
 *   2. 被测对象 —— AgentUnderTest（mock、SimpleAgent、ReActAgent 均可通过适配器接入）
 *   3. 评分器  —— normalizeAnswer（准精确匹配）/ 自定义 scorer（如函数调用匹配）
 *   4. 指标报告 —— computeMetrics + 终端表格 + 可选 JSON 导出
 *
 * 无需 API key 即可实跑（mock 模式）：
 *   npx tsx chapters/chapter12-evaluation/code/eval-harness.ts
 * 使用真实 LlmClient 跑核心库 ReActAgent（需要 .env）：
 *   npx tsx chapters/chapter12-evaluation/code/eval-harness.ts --real
 */
import { fileURLToPath } from "node:url";
import {
  LlmClient,
  ReActAgent,
  ToolRegistry,
  calculatorTool,
  configFromEnv,
  loadEnvFile,
} from "../../../src/index.js";
import type { SimpleAgent } from "../../../src/index.js";
import { formatPercent, formatTable, isDirectRun, renderBar, timestamp, truncate, writeJsonReport } from "./report.js";

// ---------------------------------------------------------------- 评测集定义

/** 评测集条目：问题 + 参考答案 */
export interface EvalItem {
  id: string;
  question: string;
  expectedAnswer: string;
  /** 分类/难度标签，用于分组统计（对应 BFCL 的类别、GAIA 的 level） */
  category?: string;
}

export type EvalDataset = EvalItem[];

// ---------------------------------------------------------------- 被测对象抽象

/** 被测 Agent 一次运行的产出 */
export interface AgentRunOutput {
  answer: string;
  /** 推理轮数（SimpleAgent 为 1，ReAct 为 steps.length） */
  rounds: number;
  /** 总消耗 token */
  totalTokens: number;
  /** 耗时（毫秒） */
  durationMs: number;
}

/** 被测 Agent 统一抽象：任何能回答问题的 Agent 都可以接入评测 */
export interface AgentUnderTest {
  name: string;
  run(question: string): Promise<AgentRunOutput>;
}

/** 把核心库 ReActAgent 适配为被测对象（记录轮数 / token / 耗时） */
export function adaptReActAgent(name: string, agent: ReActAgent): AgentUnderTest {
  return {
    name,
    async run(question) {
      const start = Date.now();
      const result = await agent.run(question);
      return {
        answer: result.answer,
        rounds: result.steps.length,
        totalTokens: result.totalTokens,
        durationMs: Date.now() - start,
      };
    },
  };
}

/** 把核心库 SimpleAgent 适配为被测对象（单轮对话） */
export function adaptSimpleAgent(name: string, agent: SimpleAgent): AgentUnderTest {
  return {
    name,
    async run(question) {
      const start = Date.now();
      const result = await agent.run(question);
      return {
        answer: result.answer,
        rounds: 1,
        totalTokens: result.totalTokens,
        durationMs: Date.now() - start,
      };
    },
  };
}

/** 构造「答对一半」的确定性 mock：偶数下标答对、奇数下标答错 */
export function buildHalfRightMockAgent(
  dataset: EvalDataset,
  name = "MockAgent-答对一半",
): AgentUnderTest {
  return {
    name,
    async run(question) {
      const index = dataset.findIndex((item) => item.question === question);
      const item = index >= 0 ? dataset[index] : undefined;
      const correct = index >= 0 && index % 2 === 0;
      return {
        answer: correct && item ? item.expectedAnswer : "抱歉，这道题我不会。",
        rounds: index >= 0 ? 1 + (index % 2) : 1, // 奇数题多「挣扎」一轮
        totalTokens: index >= 0 ? 120 + (index + 1) * 35 : 120,
        durationMs: index >= 0 ? 5 + index * 3 : 5,
      };
    },
  };
}

/** 构造全部答对的确定性 mock（格式故意不整齐，靠归一化判定正确） */
export function buildPerfectMockAgent(
  dataset: EvalDataset,
  name = "MockAgent-全部答对",
): AgentUnderTest {
  return {
    name,
    async run(question) {
      const index = dataset.findIndex((item) => item.question === question);
      const item = index >= 0 ? dataset[index] : undefined;
      return {
        // 故意去掉数字千分位逗号："1,234" -> "1234"，演示归一化匹配
        answer: item ? item.expectedAnswer.replace(/(\d),(\d)/g, "$1$2") : "",
        rounds: 1,
        totalTokens: 90,
        durationMs: 2,
      };
    },
  };
}

// ---------------------------------------------------------------- 评分器

/**
 * 答案归一化（GAIA 准精确匹配的归一化思想）：
 * - 数字：移除千分位逗号与货币/百分号（"$1,234.56" -> "1234.56"，"50%" -> "50"）
 * - 字符串：转小写、去首部冠词、合并空格、去末尾标点
 * - 列表：逗号分隔后逐项归一化并按字典序排序（"Paris, London, Berlin" -> "berlin,london,paris"）
 */
export function normalizeAnswer(answer: string): string {
  let s = answer.trim().toLowerCase();
  // 数字千分位：1,234 -> 1234（先于列表处理，避免被误判为列表）
  s = s.replace(/(\d),(\d)/g, "$1$2");
  const isList = s.includes(",");
  const parts = (isList ? s.split(",") : [s]).map((p) => {
    let t = p.trim();
    t = t.replace(/^(the|a|an)\s+/, "");
    t = t.replace(/[$€£%]/g, "");
    t = t.replace(/\s+/g, " ");
    t = t.replace(/[.,;:!?，。；：！？]+$/, "");
    return t.trim();
  }).filter((t) => t !== "");
  if (isList) parts.sort();
  return parts.join(",");
}

/** 准精确匹配：归一化后相等即判对 */
export function quasiExactMatch(predicted: string, expected: string): boolean {
  return normalizeAnswer(predicted) === normalizeAnswer(expected);
}

/**
 * 简化版「AST 匹配」（BFCL 函数调用匹配思想的规则实现）：
 * - 函数名精确匹配
 * - 参数键值集合相等（忽略参数顺序）
 * - 参数值语义等价：2+3 ≡ 5、"hello" ≡ 'hello'
 */
export function matchFunctionCall(predicted: string, expected: string): boolean {
  const pred = parseFunctionCall(predicted);
  const truth = parseFunctionCall(expected);
  if (!pred || !truth) return false;
  if (pred.name !== truth.name) return false;
  if (pred.args.size !== truth.args.size) return false;
  for (const [key, value] of pred.args) {
    const other = truth.args.get(key);
    if (other === undefined) return false;
    if (normalizeArgValue(value) !== normalizeArgValue(other)) return false;
  }
  return true;
}

/** 解析形如 func(k=v, ...) 的调用文本，返回函数名与参数表（键序无关） */
export function parseFunctionCall(text: string): { name: string; args: Map<string, string> } | null {
  const trimmed = text.trim();
  const match = /^([A-Za-z_][\w]*)\s*\(([\s\S]*)\)$/.exec(trimmed);
  if (!match) return null;
  const name = match[1] ?? "";
  const argsText = match[2] ?? "";
  const args = new Map<string, string>();
  if (argsText.trim() !== "") {
    for (const part of splitTopLevel(argsText, ",")) {
      const eq = part.indexOf("=");
      if (eq === -1) return null;
      args.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
  }
  return { name, args };
}

/** 按顶层分隔符切分：忽略引号与括号内的分隔符 */
function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  let current = "";
  for (const ch of text) {
    if (inQuote) {
      current += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === sep && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

/** 参数值归一化：字符串去引号转小写；纯算术表达式求值（2+3 -> n:5） */
function normalizeArgValue(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return `s:${v.slice(1, -1).toLowerCase()}`;
  }
  const n = Number(v);
  if (!Number.isNaN(n)) return `n:${n}`;
  if (/^[\d\s+\-*/().%^]+$/.test(v)) {
    try {
      // 与 src/tools/calculator.ts 相同的白名单求值策略，杜绝任意代码执行
      const normalized = v.replace(/\^/g, "**").replace(/\s+/g, "");
      const fn = new Function(`"use strict"; return (${normalized});`) as () => number;
      const value = fn();
      if (typeof value === "number" && Number.isFinite(value)) return `n:${value}`;
    } catch {
      // 求值失败则按普通字符串处理
    }
  }
  return `s:${v.toLowerCase()}`;
}

// ---------------------------------------------------------------- 结果与指标

/** 单条评测记录 = 运行产出 + 判定结果 */
export interface EvalRecord extends AgentRunOutput {
  itemId: string;
  question: string;
  expectedAnswer: string;
  category?: string;
  /** 是否判对（由 scorer 决定） */
  success: boolean;
}

export interface CategoryStat {
  category: string;
  total: number;
  successCount: number;
  successRate: number;
}

export interface EvalMetrics {
  total: number;
  successCount: number;
  /** 任务成功率（核心指标） */
  successRate: number;
  /** 平均推理轮数（效率） */
  avgRounds: number;
  /** 平均 token 消耗（成本） */
  avgTokens: number;
  /** 平均执行时间（毫秒，效率） */
  avgDurationMs: number;
  /** 分组统计（按 category） */
  byCategory: CategoryStat[];
}

/** 指标计算：正确性看成功率，效率看轮数/token/耗时 */
export function computeMetrics(records: EvalRecord[]): EvalMetrics {
  const total = records.length;
  const successCount = records.filter((r) => r.success).length;
  const avg = (sum: number) => (total === 0 ? 0 : sum / total);
  const groups = new Map<string, { total: number; successCount: number }>();
  for (const r of records) {
    const key = r.category ?? "未分类";
    const stat = groups.get(key) ?? { total: 0, successCount: 0 };
    stat.total += 1;
    if (r.success) stat.successCount += 1;
    groups.set(key, stat);
  }
  return {
    total,
    successCount,
    successRate: total === 0 ? 0 : successCount / total,
    avgRounds: avg(records.reduce((s, r) => s + r.rounds, 0)),
    avgTokens: avg(records.reduce((s, r) => s + r.totalTokens, 0)),
    avgDurationMs: avg(records.reduce((s, r) => s + r.durationMs, 0)),
    byCategory: [...groups.entries()].map(([category, stat]) => ({
      category,
      total: stat.total,
      successCount: stat.successCount,
      successRate: stat.total === 0 ? 0 : stat.successCount / stat.total,
    })),
  };
}

// ---------------------------------------------------------------- 评测执行器

export type Scorer = (predicted: string, expected: string) => boolean;

export interface EvalHarnessOptions {
  /** 评分器：默认准精确匹配；可注入 matchFunctionCall 等自定义规则 */
  scorer?: Scorer;
  datasetName?: string;
}

export interface EvalResult {
  agentName: string;
  datasetName: string;
  timestamp: string;
  records: EvalRecord[];
  metrics: EvalMetrics;
}

export class EvalHarness {
  private readonly scorer: Scorer;
  private readonly datasetName: string;

  constructor(options: EvalHarnessOptions = {}) {
    this.scorer = options.scorer ?? quasiExactMatch;
    this.datasetName = options.datasetName ?? "default";
  }

  /** 对评测集逐条运行被测 Agent，记录结果并计算指标 */
  async run(dataset: EvalDataset, agent: AgentUnderTest): Promise<EvalResult> {
    const records: EvalRecord[] = [];
    for (const item of dataset) {
      const output = await agent.run(item.question);
      records.push({
        ...output,
        itemId: item.id,
        question: item.question,
        expectedAnswer: item.expectedAnswer,
        category: item.category,
        success: this.scorer(output.answer, item.expectedAnswer),
      });
    }
    return {
      agentName: agent.name,
      datasetName: this.datasetName,
      timestamp: timestamp(),
      records,
      metrics: computeMetrics(records),
    };
  }
}

/** 在终端打印评测报告（表格 + 指标） */
export function printReport(result: EvalResult): void {
  const m = result.metrics;
  const lines: string[] = [
    "=".repeat(70),
    `智能体评测报告：${result.agentName}（评测集：${result.datasetName}）`,
    `生成时间：${result.timestamp}`,
    "=".repeat(70),
    "",
    "【核心指标】",
    formatTable(
      ["指标", "数值"],
      [
        ["样本数", String(m.total)],
        ["答对数", `${m.successCount}/${m.total}`],
        ["任务成功率", formatPercent(m.successRate) + "  " + renderBar(m.successRate)],
        ["平均轮数", m.avgRounds.toFixed(2)],
        ["平均 token", m.avgTokens.toFixed(1)],
        ["平均耗时(ms)", m.avgDurationMs.toFixed(1)],
      ],
    ),
  ];
  if (m.byCategory.length > 0) {
    lines.push(
      "",
      "【分组统计】",
      formatTable(
        ["分类", "样本数", "答对数", "成功率"],
        m.byCategory.map((c) => [
          c.category,
          String(c.total),
          String(c.successCount),
          formatPercent(c.successRate),
        ]),
      ),
    );
  }
  lines.push(
    "",
    "【样本明细】",
    formatTable(
      ["ID", "题目", "参考答案", "Agent 回答", "轮数", "token", "耗时", "结果"],
      result.records.map((r) => [
        r.itemId,
        truncate(r.question, 18),
        truncate(r.expectedAnswer, 10),
        truncate(r.answer, 10),
        String(r.rounds),
        String(r.totalTokens),
        String(r.durationMs),
        r.success ? "✅" : "❌",
      ]),
    ),
    "",
  );
  console.log(lines.join("\n"));
}

// ---------------------------------------------------------------- 演示

/** 演示用小评测集：覆盖算术 / 常识 / 几何三类 */
const DEMO_DATASET: EvalDataset = [
  { id: "q1", question: "3 乘以 7 等于多少？", expectedAnswer: "21", category: "算术" },
  { id: "q2", question: "中国的首都是哪座城市？", expectedAnswer: "北京", category: "常识" },
  { id: "q3", question: "三角形的底是 10、高是 4，面积是多少？", expectedAnswer: "20", category: "几何" },
  { id: "q4", question: "一年有多少个月？", expectedAnswer: "12", category: "常识" },
  { id: "q5", question: "太阳从哪个方向升起？", expectedAnswer: "东方", category: "常识" },
  { id: "q6", question: "1000 加 234 等于多少？", expectedAnswer: "1,234", category: "算术" },
];

async function main() {
  const useReal = process.argv.includes("--real");
  const harness = new EvalHarness({ datasetName: "chapter12-demo" });
  const results: EvalResult[] = [];

  if (useReal) {
    // 真实模式：加载 .env，用核心库 ReActAgent + calculator 工具回答问题
    loadEnvFile();
    const llm = new LlmClient(configFromEnv());
    const agent = new ReActAgent(llm, {
      systemPrompt:
        "你是严谨的答题助手。需要精确计算时调用 calculator 工具。回答尽量简短，只给出最终答案。",
      tools: new ToolRegistry().register(calculatorTool),
      maxSteps: 4,
    });
    results.push(await harness.run(DEMO_DATASET, adaptReActAgent("ReActAgent-真实模型", agent)));
  } else {
    // mock 模式（无需 API key）：两个对照 Agent
    results.push(await harness.run(DEMO_DATASET, buildHalfRightMockAgent(DEMO_DATASET)));
    results.push(await harness.run(DEMO_DATASET, buildPerfectMockAgent(DEMO_DATASET)));
  }

  for (const result of results) printReport(result);

  const reportPath = await writeJsonReport(
    results,
    fileURLToPath(new URL("./eval-results.json", import.meta.url)),
  );
  console.log(`JSON 报告已写入：${reportPath}`);
}

// 仅当直接运行本文件时执行演示；被其他模块 import 时不触发
if (isDirectRun(import.meta.url)) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
