/**
 * 第十二章：LLM-as-Judge（用 LLM 给 Agent 答案打分）
 *
 * 三种评估能力：
 * - LlmJudge        —— 用核心库 LlmClient 做评委，1-5 分 + 评分理由（需要 API key）
 * - RuleBasedJudge  —— 确定性规则评委，本地即可实跑，演示完整评估流程
 * - ruleBasedWinRate —— 成对对比胜率（原书 Win Rate 评估思想的规则版）
 *
 * 运行（无需 API key，规则版评委 + 胜率演示）：
 *   npx tsx chapters/chapter12-evaluation/code/llm-judge.ts
 * 运行真实 LLM 评委（需要 .env）：
 *   npx tsx chapters/chapter12-evaluation/code/llm-judge.ts --llm
 */
import { fileURLToPath } from "node:url";
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { normalizeAnswer } from "./eval-harness.js";
import { formatPercent, formatTable, isDirectRun, renderBar, timestamp, truncate, writeJsonReport } from "./report.js";

// ---------------------------------------------------------------- 类型定义

/** 评委输入三元组：题目 + 参考答案 + 智能体回答 */
export interface JudgeInput {
  question: string;
  referenceAnswer: string;
  agentAnswer: string;
}

/** 1-5 分三维度评分 + 理由 */
export interface JudgeScores {
  /** 正确性：核心事实/数值是否与参考答案一致 */
  correctness: number;
  /** 完整性：是否覆盖参考答案要求的全部要点 */
  completeness: number;
  /** 清晰度：表达是否简洁、结构清晰 */
  clarity: number;
  /** 三维度平均分（1-5） */
  average: number;
  /** 评分理由 */
  comments: string;
}

export interface JudgeDetail extends JudgeInput {
  scores: JudgeScores;
}

export interface JudgeAggregate {
  total: number;
  /** 平均分 */
  avgScore: number;
  /** 及格率（平均分 >= 3.5） */
  passRate: number;
  /** 优秀率（平均分 >= 4.5） */
  excellentRate: number;
  dimensionAverages: { correctness: number; completeness: number; clarity: number };
  details: JudgeDetail[];
}

// ---------------------------------------------------------------- 评分工具函数

/** 数值钳制到 1-5 整数，非法值按 1 处理 */
function clampScore(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 1;
  return Math.min(5, Math.max(1, n));
}

function clampScores(raw: JudgeScores): JudgeScores {
  return {
    correctness: clampScore(raw.correctness),
    completeness: clampScore(raw.completeness),
    clarity: clampScore(raw.clarity),
    average: 0,
    comments: typeof raw.comments === "string" ? raw.comments : "",
  };
}

function avgOf(s: JudgeScores): number {
  return (s.correctness + s.completeness + s.clarity) / 3;
}

function aggregate(details: JudgeDetail[]): JudgeAggregate {
  const total = details.length;
  const dim = (key: "correctness" | "completeness" | "clarity") =>
    total === 0 ? 0 : details.reduce((s, d) => s + d.scores[key], 0) / total;
  return {
    total,
    avgScore: total === 0 ? 0 : details.reduce((s, d) => s + d.scores.average, 0) / total,
    passRate: total === 0 ? 0 : details.filter((d) => d.scores.average >= 3.5).length / total,
    excellentRate: total === 0 ? 0 : details.filter((d) => d.scores.average >= 4.5).length / total,
    dimensionAverages: {
      correctness: dim("correctness"),
      completeness: dim("completeness"),
      clarity: dim("clarity"),
    },
    details,
  };
}

// ---------------------------------------------------------------- LLM Judge

/**
 * LLM Judge 系统提示词设计要点：
 * 1. 角色锚定：只做评审，不做补充回答
 * 2. 量表锚点：每个维度给出 5/3/1 分的具体含义，减少评分方差
 * 3. 防偏置：显式禁止长度偏置、风格偏置、顺序偏置
 * 4. 强制 JSON 输出：便于结构化汇总（配合 chatJSON 自动解析）
 */
const JUDGE_SYSTEM_PROMPT = `你是一位严谨、公正的智能体答案评审专家。你的唯一任务是：将「智能体回答」与「参考答案」对比，给出 1-5 分的量化评分与简要理由。

【评分维度与量表锚点】
1. correctness（正确性）：智能体回答的核心事实与数值是否与参考答案一致
   5 = 完全一致（数值精确相等或语义等价）
   4 = 核心正确，仅有格式或精度等轻微瑕疵
   3 = 部分正确，但有关键遗漏或轻微错误
   2 = 大部分错误，仅与参考答案沾边
   1 = 完全错误或答非所问
2. completeness（完整性）：是否覆盖参考答案要求的全部要点（多问、多元素列表等）
   5 = 全部要点覆盖
   3 = 覆盖一半左右要点
   1 = 几乎未覆盖
3. clarity（清晰度）：表达是否简洁、准确、无冗余
   5 = 简洁清晰，可直接交付
   3 = 基本可读，但有冗余或含糊
   1 = 混乱难懂

【防偏置规则】
- 只依据参考答案判断事实正确性，不要引入你自己的知识偏好
- 不得因回答更长、更礼貌、语气更好而加分（长度与风格偏置）
- 不得因回答顺序不同、措辞不同而扣分（格式偏置）
- 不确定时宁可给中间分，并在理由中说明不确定的原因

【输出要求】
只输出一个 JSON 对象，不要输出任何其他文字：
{"correctness": 5, "completeness": 4, "clarity": 4, "comments": "评分理由，中文，80 字以内，逐维度简述"}`;

export interface LlmJudgeOptions {
  /** 评分温度，默认 0（评分任务要求稳定） */
  temperature?: number;
}

export class LlmJudge {
  private readonly llm: LlmClient;
  private readonly options: LlmJudgeOptions;

  constructor(llm: LlmClient, options: LlmJudgeOptions = {}) {
    this.llm = llm;
    this.options = options;
  }

  /** 对单个 (题目, 参考答案, 智能体回答) 三元组打分 */
  async judge(input: JudgeInput): Promise<JudgeScores> {
    const raw = await this.llm.chatJSON<JudgeScores>({
      messages: [
        { role: "system", content: JUDGE_SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            `【题目】${input.question}`,
            `【参考答案】${input.referenceAnswer}`,
            `【智能体回答】${input.agentAnswer}`,
          ].join("\n"),
        },
      ],
      temperature: this.options.temperature ?? 0,
    });
    const scores = clampScores(raw);
    return { ...scores, average: avgOf(scores) };
  }

  /** 批量打分：单个样本失败不中断整体流程（记 1 分并附错误原因） */
  async judgeBatch(inputs: JudgeInput[]): Promise<JudgeAggregate> {
    const details: JudgeDetail[] = [];
    for (const input of inputs) {
      try {
        details.push({ ...input, scores: await this.judge(input) });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        details.push({
          ...input,
          scores: {
            correctness: 1,
            completeness: 1,
            clarity: 1,
            average: 1,
            comments: `评分失败：${message}`,
          },
        });
      }
    }
    return aggregate(details);
  }
}

// ---------------------------------------------------------------- 规则版 Judge

/**
 * 基于规则的评委（无需 API key，可本地实跑）。
 * 用确定性启发式模拟 LLM Judge 的评分行为，演示完整评估流程：
 * - 正确性：归一化精确相等 → 5；回答包含参考答案 → 4；数值/关键词沾边 → 2；否则 1
 * - 完整性：列表类参考答案按元素覆盖率打分；单点答案跟随正确性
 * - 清晰度：长度启发式（与参考答案一致视为简洁）
 */
export class RuleBasedJudge {
  async judge(input: JudgeInput): Promise<JudgeScores> {
    const agent = normalizeAnswer(input.agentAnswer);
    const reference = normalizeAnswer(input.referenceAnswer);

    let correctness: number;
    let comments: string;
    if (agent === "") {
      correctness = 1;
      comments = "回答为空，完全无效";
    } else if (agent === reference) {
      correctness = 5;
      comments = "与参考答案归一化后完全一致";
    } else if (reference !== "" && agent.includes(reference)) {
      correctness = 4;
      comments = "回答包含参考答案的核心内容，但有额外信息";
    } else if (containsNumericAnswer(reference, agent)) {
      correctness = 4;
      comments = "核心数值与参考答案一致，格式或表述有差异";
    } else if (overlapRate(agent, reference) > 0) {
      correctness = 2;
      comments = "仅与参考答案沾边，核心内容错误";
    } else {
      correctness = 1;
      comments = "与参考答案无关";
    }

    const completeness = completenessScore(reference, agent, correctness);
    const clarity = clarityScore(input.agentAnswer, reference);

    const scores: JudgeScores = {
      correctness,
      completeness,
      clarity,
      average: avgOf({ correctness, completeness, clarity, average: 0, comments: "" }),
      comments: [
        comments,
        `完整性 ${completeness}（覆盖要点比例）`,
        `清晰度 ${clarity}（长度启发式）`,
      ].join("；"),
    };
    return scores;
  }

  /** 批量打分 */
  async judgeBatch(inputs: JudgeInput[]): Promise<JudgeAggregate> {
    const details: JudgeDetail[] = [];
    for (const input of inputs) {
      details.push({ ...input, scores: await this.judge(input) });
    }
    return aggregate(details);
  }
}

/** 参考答案中的核心数字是否出现在智能体回答中（如 "21" 出现在 "结果是 21 元"） */
function containsNumericAnswer(reference: string, agent: string): boolean {
  const numbers = reference.match(/-?\d+(?:\.\d+)?/g) ?? [];
  if (numbers.length === 0) return false;
  return numbers.some((n) => agent.includes(n));
}

/** 关键词重叠率：中文按字符、英文按单词，取 Jaccard 系数近似 */
function overlapRate(a: string, b: string): number {
  const tokens = (s: string): string[] =>
    /[一-鿿]/.test(s) ? [...s] : s.split(/\s+/);
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / Math.min(ta.size, tb.size);
}

/** 完整性：参考答案若是多元素列表，按元素覆盖率打分；单点答案跟随正确性 */
function completenessScore(reference: string, agent: string, correctness: number): number {
  const refParts = reference.split(",");
  if (refParts.length <= 1) return correctness;
  const covered = refParts.filter((p) => p !== "" && agent.includes(p)).length;
  const ratio = covered / refParts.length;
  if (ratio >= 1) return 5;
  if (ratio >= 0.5) return 3;
  if (ratio > 0) return 2;
  return 1;
}

/** 清晰度：长度启发式（教学用简化规则） */
function clarityScore(agent: string, reference: string): number {
  const raw = agent.trim();
  if (raw === "") return 1;
  if (normalizeAnswer(agent) === normalizeAnswer(reference)) return 5; // 与参考答案一致即简洁
  if (raw.length <= 4) return 2; // 过于简略
  if (raw.length <= 120) return 5; // 简洁
  return 3; // 冗余啰嗦
}

/** 评委联合类型：两种实现可互换 */
export type Judge = LlmJudge | RuleBasedJudge;

// ---------------------------------------------------------------- Win Rate（规则版）

export interface WinRatePair {
  question: string;
  referenceAnswer: string;
  /** 候选 A（如生成模型的答案） */
  candidateA: string;
  /** 候选 B（如基准模型 / 真题答案） */
  candidateB: string;
}

export type WinRateOutcome = "A" | "B" | "Tie";

export interface PairComparison {
  question: string;
  outcome: WinRateOutcome;
  reason: string;
}

export interface WinRateResult {
  total: number;
  wins: number;
  losses: number;
  ties: number;
  /** 胜率 = A 胜出次数 / 总对比数（理想值接近 50%） */
  winRate: number;
  lossRate: number;
  tieRate: number;
  comparisons: PairComparison[];
}

/**
 * 规则版 Win Rate：用 RuleBasedJudge 分别给候选 A、B 打分（对照同一参考答案），
 * 平均分差 >= 0.5 判高者胜，否则平局。理想情况生成答案胜率接近 50%。
 */
export async function ruleBasedWinRate(pairs: WinRatePair[]): Promise<WinRateResult> {
  const judge = new RuleBasedJudge();
  const comparisons: PairComparison[] = [];
  for (const pair of pairs) {
    const [sa, sb] = await Promise.all([
      judge.judge({
        question: pair.question,
        referenceAnswer: pair.referenceAnswer,
        agentAnswer: pair.candidateA,
      }),
      judge.judge({
        question: pair.question,
        referenceAnswer: pair.referenceAnswer,
        agentAnswer: pair.candidateB,
      }),
    ]);
    const diff = sa.average - sb.average;
    const outcome: WinRateOutcome = diff >= 0.5 ? "A" : diff <= -0.5 ? "B" : "Tie";
    comparisons.push({
      question: pair.question,
      outcome,
      reason: `候选 A 均分 ${sa.average.toFixed(2)} vs 候选 B 均分 ${sb.average.toFixed(2)}`,
    });
  }
  const total = comparisons.length;
  const wins = comparisons.filter((c) => c.outcome === "A").length;
  const losses = comparisons.filter((c) => c.outcome === "B").length;
  const ties = comparisons.filter((c) => c.outcome === "Tie").length;
  return {
    total,
    wins,
    losses,
    ties,
    winRate: total === 0 ? 0 : wins / total,
    lossRate: total === 0 ? 0 : losses / total,
    tieRate: total === 0 ? 0 : ties / total,
    comparisons,
  };
}

// ---------------------------------------------------------------- 报告输出

/** 终端打印 Judge 评估报告 */
export function printJudgeReport(result: JudgeAggregate, title: string): void {
  const lines: string[] = [
    "=".repeat(70),
    `${title} 评估报告（生成时间：${timestamp()}）`,
    "=".repeat(70),
    "",
    "【总体指标】",
    formatTable(
      ["指标", "数值"],
      [
        ["评估样本数", String(result.total)],
        ["平均分", result.avgScore.toFixed(2) + " / 5"],
        ["及格率(≥3.5)", formatPercent(result.passRate) + "  " + renderBar(result.passRate)],
        ["优秀率(≥4.5)", formatPercent(result.excellentRate) + "  " + renderBar(result.excellentRate)],
      ],
    ),
    "",
    "【维度平均分】",
    formatTable(
      ["正确性", "完整性", "清晰度"],
      [[
        result.dimensionAverages.correctness.toFixed(2),
        result.dimensionAverages.completeness.toFixed(2),
        result.dimensionAverages.clarity.toFixed(2),
      ]],
    ),
    "",
    "【样本明细】",
    formatTable(
      ["题目", "参考答案", "Agent 回答", "正确", "完整", "清晰", "均分", "理由"],
      result.details.map((d) => [
        truncate(d.question, 16),
        truncate(d.referenceAnswer, 10),
        truncate(d.agentAnswer, 10),
        String(d.scores.correctness),
        String(d.scores.completeness),
        String(d.scores.clarity),
        d.scores.average.toFixed(2),
        truncate(d.scores.comments, 24),
      ]),
    ),
    "",
  ];
  console.log(lines.join("\n"));
}

/** 终端打印 Win Rate 报告 */
export function printWinRateReport(result: WinRateResult): void {
  const lines: string[] = [
    "=".repeat(70),
    `Win Rate 对比评估报告（生成时间：${timestamp()}）`,
    "=".repeat(70),
    "",
    "【胜率统计】",
    formatTable(
      ["指标", "次数", "占比"],
      [
        ["候选 A 胜出", String(result.wins), formatPercent(result.winRate)],
        ["候选 B 胜出", String(result.losses), formatPercent(result.lossRate)],
        ["平局", String(result.ties), formatPercent(result.tieRate)],
      ],
    ),
    "",
    "【逐对对比】",
    formatTable(
      ["题目", "结果", "说明"],
      result.comparisons.map((c) => [
        truncate(c.question, 24),
        c.outcome === "A" ? "A 胜" : c.outcome === "B" ? "B 胜" : "平局",
        c.reason,
      ]),
    ),
    "",
  ];
  const verdict =
    result.winRate >= 0.45 && result.winRate <= 0.55
      ? "✅ 生成答案质量接近基准（胜率接近 50%）。"
      : result.winRate < 0.45
        ? "⚠️ 生成答案质量低于基准（胜率显著低于 50%），需要改进。"
        : "⚠️ 生成答案胜率异常偏高，需检查评估标准是否存在偏差。";
  lines.push(verdict, "");
  console.log(lines.join("\n"));
}

// ---------------------------------------------------------------- 演示

/** 演示样本：五种典型回答质量 */
const DEMO_SAMPLES: JudgeInput[] = [
  { question: "3 乘以 7 等于多少？", referenceAnswer: "21", agentAnswer: "21" },
  {
    question: "中国的首都是哪座城市？",
    referenceAnswer: "北京",
    agentAnswer: "中国的首都是北京，位于华北平原。",
  },
  { question: "太阳从哪个方向升起？", referenceAnswer: "东方", agentAnswer: "西方" },
  {
    question: "请列出太阳系中离太阳最近的三颗行星。",
    referenceAnswer: "水星,金星,地球",
    agentAnswer: "水星、金星",
  },
  { question: "一年有多少个月？", referenceAnswer: "12", agentAnswer: "" },
];

/** 演示用对比对：候选 A = 生成答案（质量参差），候选 B = 基准答案 */
const DEMO_PAIRS: WinRatePair[] = [
  { question: "3 乘以 7 等于多少？", referenceAnswer: "21", candidateA: "21", candidateB: "21" },
  {
    question: "中国的首都是哪座城市？",
    referenceAnswer: "北京",
    candidateA: "北京",
    candidateB: "中国的首都是北京，位于华北平原。",
  },
  { question: "太阳从哪个方向升起？", referenceAnswer: "东方", candidateA: "西方", candidateB: "东方" },
  {
    question: "请列出太阳系中离太阳最近的三颗行星。",
    referenceAnswer: "水星,金星,地球",
    candidateA: "水星、金星",
    candidateB: "水星,金星,地球",
  },
  { question: "一年有多少个月？", referenceAnswer: "12", candidateA: "", candidateB: "12" },
];

async function main() {
  const useLlm = process.argv.includes("--llm");

  let judgeResult: JudgeAggregate;
  let judgeTitle: string;
  if (useLlm) {
    loadEnvFile();
    const llm = new LlmClient(configFromEnv());
    judgeResult = await new LlmJudge(llm).judgeBatch(DEMO_SAMPLES);
    judgeTitle = "LLM Judge（真实模型）";
  } else {
    judgeResult = await new RuleBasedJudge().judgeBatch(DEMO_SAMPLES);
    judgeTitle = "LLM-as-Judge（RuleBasedJudge 规则版）";
  }
  printJudgeReport(judgeResult, judgeTitle);

  const winRate = await ruleBasedWinRate(DEMO_PAIRS);
  printWinRateReport(winRate);

  const reportPath = await writeJsonReport(
    { judge: judgeResult, winRate },
    fileURLToPath(new URL("./judge-results.json", import.meta.url)),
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
