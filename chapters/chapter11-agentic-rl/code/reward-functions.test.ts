/**
 * 第 11 章：奖励函数测试（对应原书 02_reward_functions.py 中 test_reward_function /
 * test_answer_extraction / test_answer_comparison 的验证逻辑）
 *
 * 运行：npx vitest run chapters/chapter11-agentic-rl
 */
import { describe, it, expect } from "vitest";
import {
  extractAnswer,
  compareAnswers,
  accuracyReward,
  lengthPenaltyReward,
  stepReward,
  combinedReward,
  countSteps,
} from "./reward-functions.js";

describe("extractAnswer 答案提取", () => {
  it("提取 Final Answer 标记后的数字", () => {
    expect(extractAnswer("Let me calculate: 2+2=4. Final Answer: 4")).toBe(4);
    expect(extractAnswer("I think 2+2=5. Final Answer: 5")).toBe(5);
  });

  it("提取 #### 标记后的数字（GSM8K 格式）", () => {
    expect(extractAnswer("2+2 equals four. #### 4")).toBe(4);
  });

  it("无标记时回退为最后一个数字", () => {
    expect(extractAnswer("The answer is 4")).toBe(4);
    expect(extractAnswer("So the result is 2.5")).toBe(2.5);
  });

  it("文本中没有数字时返回 null", () => {
    expect(extractAnswer("I don't know the answer")).toBeNull();
  });

  it("支持负数和多位数字", () => {
    expect(extractAnswer("The temperature dropped to -5 degrees")).toBe(-5);
    expect(extractAnswer("Final Answer: 1234")).toBe(1234);
  });
});

describe("compareAnswers 数值比较", () => {
  it("容差内视为相同", () => {
    expect(compareAnswers(72.0, 72)).toBe(true);
    expect(compareAnswers(7, 7.0)).toBe(true);
    expect(compareAnswers(3.14, 3.141, 0.001)).toBe(true);
  });

  it("超出容差视为不同", () => {
    // |3.14 − 3.14159| = 0.00159 > 0.001
    expect(compareAnswers(3.14, 3.14159, 0.001)).toBe(false);
    expect(compareAnswers(2.5, 3.0)).toBe(false);
  });
});

describe("accuracyReward 准确率奖励", () => {
  it("答案正确得 1，错误得 0", () => {
    expect(accuracyReward("Final Answer: 72", "72")).toBe(1);
    expect(accuracyReward("Final Answer: 72.0", "72")).toBe(1); // 容差
    expect(accuracyReward("Final Answer: 73", "72")).toBe(0);
  });

  it("无法提取答案或真值非法时得 0", () => {
    expect(accuracyReward("no numbers here", "72")).toBe(0);
    expect(accuracyReward("Final Answer: 72", "not-a-number")).toBe(0);
  });
});

describe("lengthPenaltyReward 长度惩罚", () => {
  it("正确且不超过目标长度：满分", () => {
    const short = "Final Answer: 72"; // 长度 16 < 200
    expect(lengthPenaltyReward(short, "72")).toBeCloseTo(1.0, 5);
    const exact = "x".repeat(200 - "Final Answer: 72".length) + "Final Answer: 72";
    expect(lengthPenaltyReward(exact, "72")).toBeCloseTo(1.0, 5);
  });

  it("正确但超长：按超出部分惩罚", () => {
    const long = "x".repeat(500 - "Final Answer: 72".length) + "Final Answer: 72";
    // 1 − 0.001 × (500 − 200) = 0.7
    expect(lengthPenaltyReward(long, "72", { targetLength: 200, alpha: 0.001 })).toBeCloseTo(0.7, 5);
  });

  it("答案错误：无论长短都是 0（不因简短而奖励错误答案）", () => {
    expect(lengthPenaltyReward("Final Answer: 73", "72")).toBe(0);
    expect(lengthPenaltyReward("x".repeat(500), "72")).toBe(0);
  });
});

describe("stepReward 步骤奖励", () => {
  it("正确答案 + N 步 = 1 + β·N", () => {
    const threeSteps = "Step 1: a\nStep 2: b\nStep 3: c\nFinal Answer: 72";
    expect(stepReward(threeSteps, "72", { stepBonus: 0.1 })).toBeCloseTo(1.3, 5);
  });

  it("无步骤标记时回退为行数 − 1", () => {
    expect(stepReward("Final Answer: 72", "72")).toBeCloseTo(1.0, 5); // 单行 → 0 步
  });

  it("答案错误：不给步骤奖励", () => {
    const wrongFive = "Step 1: a\nStep 2: b\nStep 3: c\nStep 4: d\nStep 5: e\nFinal Answer: 73";
    expect(stepReward(wrongFive, "72")).toBe(0);
  });

  it("步骤数超过 maxSteps 时封顶（防刷步数）", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `Step ${i + 1}: x`).join("\n") + "\nFinal Answer: 72";
    expect(stepReward(twelve, "72", { stepBonus: 0.1, maxSteps: 10 })).toBeCloseTo(2.0, 5);
  });

  it("countSteps 统计 Step 标记数量", () => {
    expect(countSteps("Step 1: a\nStep 2: b\nFinal Answer: 72")).toBe(2);
    expect(countSteps("Final Answer: 72")).toBe(0);
  });
});

describe("combinedReward 组合奖励", () => {
  it("正确答案：r = 1 − α·超长 + β·步骤", () => {
    // 长度 300（超出目标 100），3 个步骤
    const completion =
      "x".repeat(300 - "Step 1: a\nStep 2: b\nStep 3: c\nFinal Answer: 72".length) +
      "Step 1: a\nStep 2: b\nStep 3: c\nFinal Answer: 72";
    const r = combinedReward(completion, "72", {
      targetLength: 200,
      alpha: 0.001,
      stepBonus: 0.1,
    });
    expect(r.accuracy).toBe(1);
    expect(r.lengthPenalty).toBeCloseTo(-0.1, 5); // −0.001 × 100
    expect(r.stepBonus).toBeCloseTo(0.3, 5); // 0.1 × 3
    expect(r.total).toBeCloseTo(1.2, 5);
  });

  it("答案错误：所有部分为 0", () => {
    const r = combinedReward("Step 1: a\nFinal Answer: 73", "72");
    expect(r).toEqual({ accuracy: 0, lengthPenalty: 0, stepBonus: 0, total: 0 });
  });
});
