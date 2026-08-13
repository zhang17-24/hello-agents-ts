/**
 * 第十二章：评测数据生成
 *
 * 一条评测数据的三要素：题目 + 参考答案 + 评判方式（如何判对错）。
 * 本章生成的数据可以直接转成评测集，交给 eval-harness.ts 的 EvalHarness 评测。
 *
 * - TemplateDataGenerator —— 本地模板生成器（确定性、可实跑、零依赖）
 * - LlmDataGenerator     —— 用 LlmClient 生成 AIME 风格数学题（需要 API key）
 *
 * 运行（无需 API key）：
 *   npx tsx chapters/chapter12-evaluation/code/data-generation.ts
 * 运行 LLM 生成器（需要 .env）：
 *   npx tsx chapters/chapter12-evaluation/code/data-generation.ts --llm
 */
import { fileURLToPath } from "node:url";
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { EvalHarness, buildPerfectMockAgent, printReport } from "./eval-harness.js";
import type { EvalDataset } from "./eval-harness.js";
import { formatTable, isDirectRun, timestamp, truncate, writeJsonReport } from "./report.js";

// ---------------------------------------------------------------- 数据类型

/** 生成的一条评测数据：题目 + 参考答案 + 解答 + 主题 */
export interface GeneratedEvalItem {
  id: string;
  problem: string;
  answer: string;
  solution: string;
  topic: string;
}

/** 把生成的数据转成评测集（问题 + 参考答案），可直接交给 EvalHarness */
export function toEvalDataset(items: GeneratedEvalItem[], categoryPrefix = ""): EvalDataset {
  return items.map((item) => ({
    id: item.id,
    question: item.problem,
    expectedAnswer: item.answer,
    category: categoryPrefix ? `${categoryPrefix}-${item.topic}` : item.topic,
  }));
}

// ---------------------------------------------------------------- 本地模板生成器

/** 可复现的伪随机数生成器（mulberry32）：同一 seed 生成完全相同的题目 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ProblemTemplate {
  topic: string;
  generate(rand: () => number): { problem: string; answer: number; solution: string };
}

/** [min, max] 闭区间随机整数 */
function intIn(rand: () => number, min: number, max: number): number {
  return min + Math.floor(rand() * (max - min + 1));
}

/**
 * 六类数学模板。关键约束（也是评测数据质量的保证）：
 * 答案必须是 0-999 的整数 —— 与 AIME 的答案规范一致，便于自动判分。
 */
function buildTemplates(): ProblemTemplate[] {
  return [
    {
      topic: "代数",
      generate(rand) {
        const x = intIn(rand, 1, 100);
        const b = intIn(rand, 1, 50);
        const c = 3 * x + b;
        return {
          problem: `解方程：3x + ${b} = ${c}，求 x 的值。`,
          answer: x,
          solution: `移项得 3x = ${c} - ${b} = ${c - b}，两边同除以 3 得 x = ${x}。`,
        };
      },
    },
    {
      topic: "算术",
      generate(rand) {
        const a1 = intIn(rand, 1, 10);
        const d = intIn(rand, 1, 5);
        const n = intIn(rand, 3, 12);
        const sum = (n * (2 * a1 + (n - 1) * d)) / 2;
        return {
          problem: `等差数列的首项为 ${a1}，公差为 ${d}，前 ${n} 项的和是多少？`,
          answer: sum,
          solution: `求和公式 S_n = n(2a_1 + (n-1)d) / 2 = ${n} × (2×${a1} + ${n - 1}×${d}) / 2 = ${sum}。`,
        };
      },
    },
    {
      topic: "几何",
      generate(rand) {
        const length = intIn(rand, 5, 35);
        const width = intIn(rand, 4, 25);
        const area = length * width;
        return {
          problem: `一个长方形的长为 ${length} 厘米，宽为 ${width} 厘米，它的面积是多少平方厘米？`,
          answer: area,
          solution: `长方形面积 = 长 × 宽 = ${length} × ${width} = ${area}（平方厘米）。`,
        };
      },
    },
    {
      topic: "组合",
      generate(rand) {
        const n = intIn(rand, 3, 44);
        const handshakes = (n * (n - 1)) / 2;
        return {
          problem: `${n} 个人参加聚会，每两个人之间握一次手，一共握了多少次手？`,
          answer: handshakes,
          solution: `两两组合数 C(${n}, 2) = ${n} × ${n - 1} ÷ 2 = ${handshakes}（次）。`,
        };
      },
    },
    {
      topic: "数论",
      generate(rand) {
        const divisor = intIn(rand, 5, 20);
        const quotient = intIn(rand, 5, 40);
        const remainder = intIn(rand, 1, divisor - 1);
        const dividend = divisor * quotient + remainder;
        return {
          problem: `一个数除以 ${divisor}，商是 ${quotient}，余数是 ${remainder}，这个数是多少？`,
          answer: dividend,
          solution: `被除数 = 除数 × 商 + 余数 = ${divisor} × ${quotient} + ${remainder} = ${dividend}。`,
        };
      },
    },
    {
      topic: "概率",
      generate(rand) {
        const k = intIn(rand, 3, 11);
        let count = 0;
        for (let a = 1; a <= 6; a++) {
          for (let b = 1; b <= 6; b++) {
            if (a + b <= k) count++;
          }
        }
        return {
          problem: `同时掷两枚均匀的六面骰子，点数之和不大于 ${k} 的情况有多少种？`,
          answer: count,
          solution: `枚举所有 6×6=36 种有序结果，点数之和 ≤ ${k} 的共有 ${count} 种。`,
        };
      },
    },
  ];
}

export interface TemplateDataGeneratorOptions {
  /** 随机种子：同一 seed 生成完全相同的题目（默认 42） */
  seed?: number;
}

/** 本地模板生成器：轮流使用六类模板，保证主题均衡、答案 0-999 整数 */
export class TemplateDataGenerator {
  private readonly options: TemplateDataGeneratorOptions;

  constructor(options: TemplateDataGeneratorOptions = {}) {
    this.options = options;
  }

  generateBatch(n: number): GeneratedEvalItem[] {
    const rand = mulberry32(this.options.seed ?? 42);
    const templates = buildTemplates();
    const items: GeneratedEvalItem[] = [];
    for (let i = 0; i < n; i++) {
      const template = templates[i % templates.length];
      if (!template) continue;
      const { problem, answer, solution } = template.generate(rand);
      items.push({
        id: `gen-${String(i + 1).padStart(2, "0")}`,
        problem,
        answer: String(answer),
        solution,
        topic: template.topic,
      });
    }
    return items;
  }
}

// ---------------------------------------------------------------- LLM 生成器

/** AIME 风格生成提示词（移植自原书 GENERATION_PROMPT，占位符在运行时替换） */
const GENERATION_PROMPT = `You are a professional mathematics competition problem designer, skilled in creating AIME (American Invitational Mathematics Examination) style problems.

【Reference Example】(For style reference only, please generate a completely different problem)
Problem: {example_problem}
Answer: {example_answer}

AIME Problem Characteristics:
1. Answer: An integer between 0 and 999
2. Topics: Algebra, Geometry, Number Theory, Combinatorics, Probability, etc.
3. Style: Requires multi-step reasoning, but no advanced theory
4. Difficulty: Medium to hard (similar to AIME problems 6-9)

Please generate a **completely different** AIME-style mathematics problem, including:
1. Problem statement (clear and complete, different from the reference)
2. Answer (an integer between 0 and 999, different from the reference)
3. Detailed solution (including all reasoning steps)
4. Topic classification (Algebra/Geometry/Number Theory/Combinatorics/Probability)

Please output in the following JSON format:
{"problem": "Problem statement in English", "answer": 123, "solution": "Detailed solution steps in English", "topic": "Algebra"}`;

export interface LlmDataGeneratorOptions {
  /** 两次生成之间的最小间隔（毫秒），避免触发 API 速率限制（默认 1000） */
  delayMs?: number;
  /** 风格参考样例（原书从 900+ 道 AIME 真题中随机选取） */
  referenceExamples?: Array<{ problem: string; answer: string }>;
}

/** 用 LLM 生成评测数据（需要 API key） */
export class LlmDataGenerator {
  private readonly llm: LlmClient;
  private readonly options: LlmDataGeneratorOptions;

  constructor(llm: LlmClient, options: LlmDataGeneratorOptions = {}) {
    this.llm = llm;
    this.options = options;
  }

  /** 生成一道题：校验答案是否为 0-999 整数，不合格自动重试（最多 3 次） */
  async generateOne(): Promise<GeneratedEvalItem> {
    const examples = this.options.referenceExamples ?? [];
    const example =
      examples.length > 0 ? examples[Math.floor(Math.random() * examples.length)] : undefined;
    const userPrompt = GENERATION_PROMPT.replace(
      "{example_problem}",
      example?.problem ??
        "Find the sum of all positive integers n such that n^2 + 19n + 92 is a perfect square.",
    ).replace("{example_answer}", example?.answer ?? "4");

    let lastError = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const raw = await this.llm.chatJSON<{
          problem?: string;
          answer?: unknown;
          solution?: string;
          topic?: string;
        }>({
          messages: [
            { role: "system", content: "You are a professional mathematics competition problem designer." },
            { role: "user", content: userPrompt },
          ],
          temperature: 0.7,
        });
        const answer = Number(raw.answer);
        if (!raw.problem || !Number.isInteger(answer) || answer < 0 || answer > 999) {
          throw new Error(`生成的答案不是 0-999 的整数：${String(raw.answer)}`);
        }
        return {
          id: `gen-${timestamp()}`,
          problem: raw.problem,
          answer: String(answer),
          solution: raw.solution ?? "",
          topic: raw.topic ?? "未知",
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    throw new Error(`生成失败（重试 3 次后仍失败）：${lastError}`);
  }

  /** 批量生成（带最小调用间隔） */
  async generateBatch(n: number): Promise<GeneratedEvalItem[]> {
    const items: GeneratedEvalItem[] = [];
    const delayMs = this.options.delayMs ?? 1000;
    for (let i = 0; i < n; i++) {
      const item = await this.generateOne();
      items.push({ ...item, id: `gen-${String(i + 1).padStart(2, "0")}` });
      if (i < n - 1 && delayMs > 0) await sleep(delayMs);
    }
    return items;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------- 演示

async function main() {
  const useLlm = process.argv.includes("--llm");
  const count = 6;

  let items: GeneratedEvalItem[];
  if (useLlm) {
    // LLM 模式：需要 .env 配置 API key
    loadEnvFile();
    const llm = new LlmClient(configFromEnv());
    items = await new LlmDataGenerator(llm, { delayMs: 1000 }).generateBatch(count);
  } else {
    // 本地模板模式：确定性生成，无需 API key
    items = new TemplateDataGenerator({ seed: 42 }).generateBatch(count);
  }

  console.log("=".repeat(70));
  console.log(`评测数据生成结果（${useLlm ? "LLM 生成" : "本地模板"}模式，共 ${items.length} 条）`);
  console.log("=".repeat(70));
  console.log("");
  console.log("【生成的数据】");
  console.log(
    formatTable(
      ["ID", "主题", "题目", "参考答案", "解答"],
      items.map((item) => [
        item.id,
        item.topic,
        truncate(item.problem, 26),
        item.answer,
        truncate(item.solution, 20),
      ]),
    ),
  );
  console.log("");

  // 演示完整链路：生成的数据 → 转评测集 → 交给 EvalHarness 评测
  const dataset = toEvalDataset(items);
  console.log("【流水线演示】toEvalDataset 转成评测集后，直接交给 EvalHarness 评测：");
  console.log("");
  const harness = new EvalHarness({ datasetName: "生成数据自检" });
  printReport(await harness.run(dataset, buildPerfectMockAgent(dataset, "参考答案回放")));

  const reportPath = await writeJsonReport(
    { items, dataset },
    fileURLToPath(new URL("./generated-data.json", import.meta.url)),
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
