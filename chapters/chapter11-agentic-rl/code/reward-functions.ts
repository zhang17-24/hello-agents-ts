/**
 * 第 11 章：奖励函数设计（对应原书 02_reward_functions.py 的 TS 移植）
 *
 * 原书在 HelloAgents 框架中提供三种内置奖励函数，用于 GRPO 训练时
 * 给模型生成的答案打分。这里用纯 TS 实现为纯函数（无副作用、可直接测试）：
 *
 *   1. accuracyReward      准确率奖励：答案正确 +1，错误 0
 *   2. lengthPenaltyReward 长度惩罚：正确前提下惩罚冗长，鼓励简洁
 *   3. stepReward          步骤奖励：正确前提下奖励清晰的推理步骤（思维链）
 *   4. combinedReward      组合奖励：r = r_acc − α·max(0, l−l_target) + β·s
 *
 * 奖励函数是 RL 的「指挥棒」：它定义什么是好行为。GRPO 用组内相对奖励
 * 训练，但组内奖励的绝对值来自这些函数。
 *
 * 运行：npx tsx chapters/chapter11-agentic-rl/code/reward-functions.ts
 */

// ─── 答案提取 ──────────────────────────────────────────────────────
// 模型输出是自由文本，必须先从里面抠出「最终答案」才能与标准答案比较。

/**
 * 从生成文本中提取最终答案（数字）。
 * 依次尝试三种方式（对应原书的提取策略）：
 *   1. `#### 72` 标记（GSM8K 标准格式）
 *   2. `Final Answer: 72` 标记
 *   3. 回退：文本中最后一个数字
 */
export function extractAnswer(text: string): number | null {
  const hashMatch = text.match(/####\s*(-?\d+(?:\.\d+)?)/);
  if (hashMatch) return Number(hashMatch[1]);

  const finalMatch = text.match(/Final\s+Answer\s*[:：]\s*(-?\d+(?:\.\d+)?)/i);
  if (finalMatch) return Number(finalMatch[1]);

  const numbers = text.match(/-?\d+(?:\.\d+)?/g);
  const last = numbers?.[numbers.length - 1];
  return last === undefined ? null : Number(last);
}

/**
 * 数值比较（带容差）：72.0 与 72 视为相同；3.14 与 3.14159 是否相同取决于容差。
 */
export function compareAnswers(pred: number, truth: number, tolerance = 1e-4): boolean {
  return Math.abs(pred - truth) <= tolerance;
}

// ─── 三种奖励函数 ──────────────────────────────────────────────────

export interface AccuracyOptions {
  /** 数值比较容差，默认 1e-4 */
  tolerance?: number;
}

/**
 * （1）准确率奖励：r_acc(a, a*) = 1 if a ≈ a* else 0
 * 最基础的二值奖励：答案正确得 1 分，错误得 0 分。
 * 缺点：奖励稀疏，无法区分「接近正确」和「完全错误」。
 */
export function accuracyReward(
  completion: string,
  groundTruth: string,
  options: AccuracyOptions = {},
): number {
  const pred = extractAnswer(completion);
  const truth = Number(groundTruth);
  if (pred === null || Number.isNaN(truth)) return 0;
  return compareAnswers(pred, truth, options.tolerance ?? 1e-4) ? 1 : 0;
}

export interface LengthPenaltyOptions {
  /** 目标长度（字符数），默认 200 */
  targetLength?: number;
  /** 惩罚系数，默认 0.001 */
  alpha?: number;
}

/**
 * （2）长度惩罚：r = r_acc − α · max(0, l − l_target)
 * 只在答案正确时应用惩罚——避免模型为了逃避惩罚而输出错误短答案。
 * 例：目标 200，实际 500，α=0.001 → 1 − 0.001×300 = 0.7
 */
export function lengthPenaltyReward(
  completion: string,
  groundTruth: string,
  options: LengthPenaltyOptions = {},
): number {
  const acc = accuracyReward(completion, groundTruth);
  if (acc === 0) return 0; // 答案错误：奖励 0（无论长短）

  const targetLength = options.targetLength ?? 200;
  const alpha = options.alpha ?? 0.001;
  return acc - alpha * Math.max(0, completion.length - targetLength);
}

/**
 * 统计推理步骤数：
 *   1. 优先数 "Step N:" / "第 N 步：" 标记（原书采用的方式）；
 *   2. 回退：非空行数 − 1（最后一行通常是最终答案，不算推理步骤）。
 */
export function countSteps(text: string): number {
  const markers = text.match(/Step\s*\d+\s*[:：]/gi);
  if (markers && markers.length > 0) return markers.length;
  const lines = text.split("\n").filter((line) => line.trim().length > 0).length;
  return Math.max(0, lines - 1);
}

export interface StepRewardOptions {
  /** 每个步骤的奖励，默认 0.1 */
  stepBonus?: number;
  /** 最多计步数，默认 10（防止刷步数） */
  maxSteps?: number;
}

/**
 * （3）步骤奖励：r = r_acc + β · s
 * 只在答案正确时给予步骤奖励，鼓励模型生成清晰可解释的思维链。
 * 例：正确答案 + 3 个步骤，β=0.1 → 1 + 0.3 = 1.3
 * 缺点：可能诱导模型堆砌冗余步骤，需要 maxSteps 封顶。
 */
export function stepReward(
  completion: string,
  groundTruth: string,
  options: StepRewardOptions = {},
): number {
  const acc = accuracyReward(completion, groundTruth);
  if (acc === 0) return 0; // 答案错误：不给步骤奖励

  const stepBonus = options.stepBonus ?? 0.1;
  const maxSteps = options.maxSteps ?? 10;
  return acc + stepBonus * Math.min(countSteps(completion), maxSteps);
}

// ─── 组合奖励 ──────────────────────────────────────────────────────

export interface CombinedRewardOptions extends LengthPenaltyOptions, StepRewardOptions {}

export interface CombinedRewardResult {
  /** 准确率部分（0 或 1） */
  accuracy: number;
  /** 长度惩罚部分（≤ 0） */
  lengthPenalty: number;
  /** 步骤奖励部分（≥ 0） */
  stepBonus: number;
  /** 总奖励 */
  total: number;
}

/**
 * （4）组合奖励：r = r_acc − α·max(0, l − l_target) + β·min(s, s_max)
 * 同时优化正确性、简洁性与可解释性。答案错误时所有部分为 0。
 */
export function combinedReward(
  completion: string,
  groundTruth: string,
  options: CombinedRewardOptions = {},
): CombinedRewardResult {
  const acc = accuracyReward(completion, groundTruth);
  if (acc === 0) {
    return { accuracy: 0, lengthPenalty: 0, stepBonus: 0, total: 0 };
  }

  const targetLength = options.targetLength ?? 200;
  const alpha = options.alpha ?? 0.001;
  const stepBonus = options.stepBonus ?? 0.1;
  const maxSteps = options.maxSteps ?? 10;

  const lengthPenalty = -alpha * Math.max(0, completion.length - targetLength);
  const stepBonusPart = stepBonus * Math.min(countSteps(completion), maxSteps);

  return {
    accuracy: acc,
    lengthPenalty,
    stepBonus: stepBonusPart,
    total: acc + lengthPenalty + stepBonusPart,
  };
}

// ─── 演示（对照原书 02_reward_functions.py 的输出）──────────────────

/** 构造指定长度、且以 "Final Answer: 72" 结尾的回答（教学演示用） */
function answerOfLength(target: number): string {
  const ending = "Final Answer: 72";
  if (target <= ending.length) return ending.slice(0, target);
  const filler = "Let me carefully explain my reasoning. ";
  let text = "";
  while (text.length + ending.length < target) text += filler;
  return (text + ending).slice(-target); // 保证以 Final Answer 结尾、长度精确
}

function demoAccuracy(): void {
  console.log("（1）准确率奖励  r_acc(a, a*) = 1 if a ≈ a* else 0");
  const cases: Array<[string, string]> = [
    ["Let me calculate: 48+24=72. Final Answer: 72", "72"],
    ["72.0", "72"], // 数值精度：72.0 与 72 视为相同
    ["Final Answer: 73", "72"],
    ["The answer is 72", "72"],
    ["2+2 equals four. #### 4", "4"],
  ];
  for (const [completion, truth] of cases) {
    console.log(`  预测: ${completion.padEnd(45)} 真实: ${truth}  奖励: ${accuracyReward(completion, truth).toFixed(1)}`);
  }
}

function demoLength(): void {
  console.log("\n（2）长度惩罚  r = r_acc − α·max(0, l − l_target)   (α=0.001, 目标 200)");
  const cases: Array<[number, string]> = [
    [50, "72"],
    [200, "72"],
    [500, "72"],
    [50, "73"], // 答案错误：无论长短奖励都是 0
  ];
  for (const [len, truth] of cases) {
    const completion = answerOfLength(len);
    console.log(
      `  预测: ${truth.padEnd(4)} 长度: ${len.toString().padEnd(4)} 真实: ${truth}  ` +
        `奖励: ${lengthPenaltyReward(completion, truth).toFixed(3)}`,
    );
  }
}

function demoStep(): void {
  console.log("\n（3）步骤奖励  r = r_acc + β·s   (β=0.1, 最多计 10 步)");
  const noStep = "Final Answer: 72";
  const twoSteps = "Step 1: 48/2=24\nStep 2: 48+24=72\nFinal Answer: 72";
  const fiveSteps =
    "Step 1: 理解问题\nStep 2: 计算 5 月数量\nStep 3: 48/2=24\n" +
    "Step 4: 计算总数\nStep 5: 48+24=72\nFinal Answer: 72";
  const wrongFiveSteps = fiveSteps.replace("Final Answer: 72", "Final Answer: 73");
  const cases: Array<[string, string, string]> = [
    ["72", noStep, "0 步"],
    ["72", twoSteps, "2 步"],
    ["72", fiveSteps, "5 步"],
    ["72", wrongFiveSteps, "5 步但答案错误"],
  ];
  for (const [truth, completion, desc] of cases) {
    console.log(
      `  预测: ${truth.padEnd(4)} ${desc.padEnd(14)} 真实: ${truth}  ` +
        `奖励: ${stepReward(completion, truth).toFixed(2)}`,
    );
  }
}

function demoCombined(): void {
  console.log("\n（4）组合奖励  r = r_acc − α·max(0, l−l_target) + β·s");
  const completion = answerOfLength(300).replace("Final Answer: 72", "Step 1: a\nStep 2: b\nStep 3: c\nFinal Answer: 72");
  const result = combinedReward(completion, "72");
  console.log(`  组合奖励: ${result.total.toFixed(3)}`);
  console.log(`    - 准确率: ${result.accuracy.toFixed(1)}`);
  console.log(`    - 长度惩罚: ${result.lengthPenalty.toFixed(3)}`);
  console.log(`    - 步骤奖励: +${result.stepBonus.toFixed(1)}`);
}

function main(): void {
  console.log("===== 奖励函数演示（对照原书 02_reward_functions.py）=====\n");
  demoAccuracy();
  demoLength();
  demoStep();
  demoCombined();
  console.log("\n提示：这些纯函数直接用于 GRPO 训练中的「奖励计算」步骤，");
  console.log("      单元测试见 code/reward-functions.test.ts（npx vitest run chapters/chapter11-agentic-rl）");
}

main();
