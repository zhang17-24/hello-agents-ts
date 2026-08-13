/**
 * 第 11 章：多臂老虎机 × 策略梯度（REINFORCE）—— 纯 TS 强化学习核心循环
 *
 * 原书用 PyTorch + TRL 做 SFT/GRPO 训练（需要 GPU）。TS 生态没有等价训练框架，
 * 本章的动手部分是：用纯 TypeScript 实现策略梯度（REINFORCE）算法，
 * 在多臂老虎机这个最小 RL 环境上跑通强化学习的核心循环：
 *
 *     采样（按策略选动作）→ 奖励（与环境交互）→ 策略更新（梯度上升）
 *
 * 老虎机没有状态转移（每步决策独立），但「试错 → 反馈 → 调整选择概率」的循环
 * 与 LLM 强化学习完全同构——老虎机的「臂」对应 LLM 的「候选输出」，
 * 中奖概率对应奖励函数打的分，softmax 策略参数对应模型权重。
 *
 * 运行：npx tsx chapters/chapter11-agentic-rl/code/bandit.ts
 */

// ─── 环境：多臂老虎机 ──────────────────────────────────────────────
// 每根臂有固定的中奖概率（智能体不可见）。拉一次臂得到 1（中奖）或 0（没中）。

class BanditEnvironment {
  private readonly winRates: number[];

  constructor(winRates: number[]) {
    this.winRates = winRates;
  }

  get armCount(): number {
    return this.winRates.length;
  }

  /** 拉第 arm 根臂：返回 1（中奖）或 0（没中） */
  pull(arm: number): number {
    return Math.random() < (this.winRates[arm] ?? 0) ? 1 : 0;
  }

  /** 真实中奖率（仅用于训练后打印对照，训练中智能体不可见） */
  trueWinRate(arm: number): number {
    return this.winRates[arm] ?? 0;
  }

  /** 最优臂（真实中奖率最高的臂），仅用于训练后对照 */
  optimalArm(): number {
    let best = 0;
    for (let i = 1; i < this.winRates.length; i++) {
      if ((this.winRates[i] ?? 0) > (this.winRates[best] ?? 0)) best = i;
    }
    return best;
  }
}

// ─── 策略：softmax 参数化 ──────────────────────────────────────────
// 策略 π(a) = softmax(θ)_a：θ 是可学习参数（logits），
// 对应 LLM 输出层的 logits——LLM 生成下一个 token 用的正是 softmax 采样。

function softmax(logits: number[]): number[] {
  const max = Math.max(...logits); // 减去最大值防止 exp 溢出
  const exps = logits.map((z) => Math.exp(z - max));
  const sum = exps.reduce((s, x) => s + x, 0);
  return exps.map((e) => e / sum);
}

/** 按概率分布采样一个动作（臂的索引） */
function sampleAction(probs: number[]): number {
  const r = Math.random();
  let cum = 0;
  for (let i = 0; i < probs.length; i++) {
    cum += probs[i] ?? 0;
    if (r < cum) return i;
  }
  return probs.length - 1;
}

// ─── REINFORCE 策略梯度 ────────────────────────────────────────────
// 策略梯度定理：∇θ J(θ) = E[ ∇θ log π(a) · (R − b) ]
// 对 softmax 策略，∇θ log π(a) = onehot(a) − π（解析形式，推导见 README 11.8）。
// 更新规则：θ ← θ + α · (R − b) · (onehot(a) − π)
//   R  本次奖励；b 基线（滑动平均奖励），减基线的目的是降方差——
//   这正是 GRPO「群体相对优势 r − r̄」的同款思想，只是 GRPO 用组内均值做基线。

function reinforceUpdate(
  logits: number[],
  probs: number[],
  action: number,
  reward: number,
  baseline: number,
  learningRate: number,
): number[] {
  return logits.map((theta, i) => {
    const onehot = i === action ? 1 : 0;
    const grad = onehot - (probs[i] ?? 0); // ∇θ log π(a)_i
    return theta + learningRate * (reward - baseline) * grad;
  });
}

// ─── 训练与演示 ────────────────────────────────────────────────────

const EPISODES = 4000; // 总交互步数
const REPORT_EVERY = 500; // 每 500 步报告一次
const LEARNING_RATE = 0.02; // 学习率（调大收敛更快，调小学习曲线更平缓）
const BAR_WIDTH = 30; // ASCII 曲线条宽

function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

/** ASCII 条形图：value ∈ [0, 1] */
function renderBar(value: number, maxWidth: number = BAR_WIDTH): string {
  const filled = Math.round(value * maxWidth);
  return "█".repeat(filled) + "░".repeat(maxWidth - filled);
}

function main(): void {
  console.log("===== 多臂老虎机 × REINFORCE 策略梯度 =====\n");

  // 4 臂老虎机：真实中奖率 [0.15, 0.35, 0.55, 0.75]，最优臂是臂 3
  const env = new BanditEnvironment([0.15, 0.35, 0.55, 0.75]);

  console.log(`环境：${env.armCount} 臂老虎机（伯努利奖励）`);
  console.log(
    `  真实中奖率: [${env.trueWinRate(0)}, ${env.trueWinRate(1)}, ` +
      `${env.trueWinRate(2)}, ${env.trueWinRate(3)}]（智能体不可见）`,
  );

  // 策略参数初始化为 0 → 均匀策略：每臂 25%
  let logits = Array<number>(env.armCount).fill(0);
  const initialProbs = softmax(logits);

  console.log("\n【训练前】logits 全 0 → softmax 均匀分布（完全随机选择）:");
  console.log(
    `  臂0: ${pct(initialProbs[0] ?? 0)}  臂1: ${pct(initialProbs[1] ?? 0)}  ` +
      `臂2: ${pct(initialProbs[2] ?? 0)}  臂3: ${pct(initialProbs[3] ?? 0)}`,
  );

  let baseline = 0.5; // 基线初始化为 0.5（中奖概率的先验估计）
  const recentRewards: number[] = []; // 最近 500 步奖励，用于滑动平均
  const blockAverages: number[] = []; // 每 500 步一块的平均奖励，画收敛曲线

  console.log("\n【训练中】采样 → 奖励 → 策略更新（每 500 步报告）:");
  for (let step = 0; step < EPISODES; step++) {
    // 1. 采样：按当前策略选一根臂
    const probs = softmax(logits);
    const action = sampleAction(probs);

    // 2. 交互：拉臂获得奖励
    const reward = env.pull(action);

    // 3. 更新：REINFORCE 策略梯度（带基线）
    logits = reinforceUpdate(logits, probs, action, reward, baseline, LEARNING_RATE);

    // 4. 更新基线（滑动平均，越到后期越平滑）
    baseline = 0.9 * baseline + 0.1 * reward;

    recentRewards.push(reward);
    if (recentRewards.length > REPORT_EVERY) recentRewards.shift();

    if ((step + 1) % REPORT_EVERY === 0) {
      const avg = recentRewards.reduce((s, r) => s + r, 0) / recentRewards.length;
      blockAverages.push(avg);
      const p = softmax(logits);
      console.log(
        `  [${step + 1 - REPORT_EVERY + 1}→${step + 1}] 平均奖励: ${avg.toFixed(3)}  ` +
          `臂概率: ${pct(p[0] ?? 0)} ${pct(p[1] ?? 0)} ${pct(p[2] ?? 0)} ${pct(p[3] ?? 0)}`,
      );
    }
  }

  const finalProbs = softmax(logits);
  const greedyArm = ((): number => {
    let best = 0;
    for (let i = 1; i < finalProbs.length; i++) {
      if ((finalProbs[i] ?? 0) > (finalProbs[best] ?? 0)) best = i;
    }
    return best;
  })();
  const finalAvg = recentRewards.reduce((s, r) => s + r, 0) / recentRewards.length;

  console.log("\n【训练后】策略已学会偏向高收益的臂:");
  for (let i = 0; i < env.armCount; i++) {
    console.log(`  臂${i}: ${pct(finalProbs[i] ?? 0)}（真实中奖率 ${env.trueWinRate(i)}）`);
  }
  console.log(
    `  贪婪策略选择: 臂${greedyArm}，真实中奖率 ${env.trueWinRate(greedyArm)}` +
      `（最优臂是臂${env.optimalArm()}，中奖率 ${env.trueWinRate(env.optimalArm())}）`,
  );
  console.log(`  最后 500 步平均奖励: ${finalAvg.toFixed(3)}（理论上限 ${env.trueWinRate(env.optimalArm())}）`);
  console.log(`  基线（滑动平均奖励）: ${baseline.toFixed(3)} ← 老虎机场景下 ≈ 价值函数 V 的估计`);

  console.log("\n平均奖励收敛曲线（每 500 步一块）:");
  for (const avg of blockAverages) {
    console.log(`  ${avg.toFixed(3)} | ${renderBar(avg)}`);
  }

  console.log("\n结论：没有任何监督信号，智能体仅凭「奖励反馈」就从随机策略");
  console.log("      收敛到把大部分概率放在最优臂上——这就是 RL 的试错学习。");
  console.log("      （每次运行数值略有差异：采样过程是随机的。）");
}

main();
