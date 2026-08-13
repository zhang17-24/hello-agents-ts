# 第十一章 Agentic-RL：智能体强化学习（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第十一章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter11/第十一章%20Agentic-RL.md)
> 本章代码：`code/`（npx tsx 直接运行，纯算法实现，不需要 API key）

前面的章节解决了「如何让智能体会做事」：ReAct 让模型边想边做，MCP/A2A 让智能体之间互相通信。本章回答下一个问题：**如何让智能体做得更好**——更强的推理、更会使用工具、能够自我改进。答案就是 Agentic RL：把 LLM 当作一个可学习的策略，放进「感知 → 决策 → 执行 → 反馈」的循环里，用强化学习优化它在多步任务上的表现。

**TS 版改编说明（重要）**：原书用 PyTorch + TRL + LoRA 对 Qwen3-0.6B 做 SFT/GRPO 训练（需要 GPU，耗时数十分钟到数小时）。TS 生态目前没有等价的 LLM 训练框架，因此本章的定位是：

1. **概念教程**：RLHF → PPO → GRPO 的原理、奖励函数设计、SFT 与 RL 的关系，如实讲解（含原书的流程图与代码要点）；
2. **纯 TS 实现 RL 核心算法**：用纯 TypeScript 实现策略梯度（REINFORCE），在多臂老虎机上亲手跑通「采样 → 奖励 → 策略更新」的完整循环——这是 GRPO 的内核思想；
3. **工程实践说明**：实践者通常用 Python 训练（TRL / unsloth / LLaMA-Factory），再导出 ONNX/GGUF 或部署成 OpenAI 兼容 API，TS 侧用本书的 `LlmClient` 消费。

## 11.1 RL 基础：状态、动作、奖励、策略、价值函数

强化学习解决**序贯决策**问题：智能体与环境交互，在「试错」中学习如何最大化长期收益。它用马尔可夫决策过程（MDP）形式化，五元组 `(S, A, P, R, γ)`：

| 概念 | 定义 | LLM 智能体场景的例子 |
|------|------|---------------------|
| 状态 `s` | 环境当前情况的描述 | 数学问题 + 已有的推理步骤和工具结果 |
| 动作 `a` | 智能体的决策 | 生成下一步推理 / 调用计算器 / 给出最终答案 |
| 奖励 `r` | 环境的标量反馈 | 答案正确 +1，错误 0 |
| 策略 `π(a\|s)` | 动作的概率分布，**智能体本身** | LLM 输出的 token 概率分布 |
| 价值函数 `V(s)`、`Q(s,a)` | 长期回报的期望 | 「按当前思路解下去，期望能得多少分」 |

长期目标不是单步奖励，而是**折扣累积回报**（return）：

```
G_t = r_t + γ·r_{t+1} + γ²·r_{t+2} + ...        (γ ∈ [0,1] 是折扣因子)
V(s) = E[G_t | s_t = s]                          (状态价值)
Q(s,a) = E[G_t | s_t = s, a_t = a]               (动作价值)
```

以原书 Janet 的鸭子问题为例（16 个蛋，吃掉 3 个、做蛋糕 4 个，其余每个 2 美元出售）：

- **智能体**：基于 LLM 的推理系统；**环境**：问题 + 验证系统；
- **状态**：问题描述和已有推理步骤；**动作**：生成下一步推理或最终答案；
- **奖励**：答案正确 +1，错误 0。

**为什么监督学习不够？** 三个局限：数据质量决定训练上限（只能模仿，难以超越）；缺乏探索（被动学习人类路径）；难以优化长期目标（无法精确优化多步推理的中间过程）。RL 让智能体自己生成多个候选答案、按正确性拿奖励，从而学会「哪些推理路径更优」——甚至发现比人类标注更好的解题方法。

**LLM 训练全景**：一个强 LLM 的诞生分两阶段。**预训练**在海量文本上做下一词预测：

```
L_pretrain = −Σ log P(x_t | x_1...x_{t−1}; θ)
```

**后训练**三步：SFT（监督微调，学会遵循指令格式）、奖励建模（用偏好对训练打分器）、RL 微调（用奖励优化生成质量）。本章的主角 GRPO 就属于第三步。

## 11.2 从 RLHF 到 PPO 再到 GRPO：价值网络为什么可以被替代

### 11.2.1 RLHF 与 PPO 的代价

经典 RLHF（InstructGPT，2022）需要四个模型协同：

| 模型 | 作用 |
|------|------|
| Policy Model（策略） | 被训练的 LLM |
| Reference Model（参考） | SFT 模型快照，防止策略跑偏 |
| Reward Model（奖励） | 用人类偏好数据训练的打分器 |
| **Value Model（价值）** | 估计期望回报，**PPO 的负担** |

PPO 用优势函数 `A(s,a) = Q(s,a) − V(s)` 更新策略，而 Q、V 必须由 Value Model 估计——这意味着要额外训练一个与策略同规模的网络，显存翻倍、工程复杂。PPO 的目标：

```
J_PPO = E[ min(ratio·A, clip(ratio, 1−ε, 1+ε)·A) ] − β·D_KL(πθ || πref)
```

### 11.2.2 GRPO：群体相对优势替代价值网络

GRPO（DeepSeekMath，2024）的核心洞察：**对同一个问题采样一组 G 个答案，组内均值就是天然的价值基线，不需要 Value Model**。对每个答案计算：

```
r̂_i = r_i − r̄_group        其中 r̄_group = (1/G) Σ r_i      （群体相对优势）
```

目标函数简化为：

```
J_GRPO = E[ (πθ / πref) · (r − r̄_group) ] − β·D_KL(πθ || πref)
```

为什么「组内均值」能替代价值网络？价值网络要估计的是 `E[R|s]`——「当前状态下能拿多少分」的**绝对值**，这很难学准。而 GRPO 的做法是：同一个问题的 G 个答案构成一个天然对照组，均值 `r̄` 就是「该问题在当前策略下的平均表现」。当 G 足够大，`r̄` 逼近的正是价值网络想估计的那个量——**但不需要任何额外训练**。减掉它，奖励就从绝对值变成相对值：比平均水平好 → 正优势（提高概率）；比平均水平差 → 负优势（降低概率）。这与 REINFORCE 的基线法（本章 11.8 会亲手实现）是同一思想。

GRPO 的三个优势：不需要 Value Model（省一半显存、少一个模型的训练与同步）；组内归一化降低奖励方差（训练更稳定）；KL 惩罚防止策略偏离 SFT 太远（防「奖励黑客」式崩塌）。

**原书的具体算例**（问题 "What is 48 + 24?"，G=4）：

```
rewards    = [1.0, 1.0, 0.0, 0.8]    # 正确 / 正确 / 错误 / 正确但冗长
r̄_group   = 0.7
相对优势    = [0.3, 0.3, −0.7, 0.1]  # 前两个答案概率 ↑，第三个概率 ↓
```

### 11.2.3 PPO vs GRPO 对比

| 维度 | PPO | GRPO |
|------|-----|------|
| 需要训练的模型 | 4 个（Policy/Ref/Value/Reward） | 2 个（Policy/Ref） |
| 优势估计 | Value Model 估计 A(s,a) | 组内均值 r − r̄ |
| 显存占用 | 高（多一个价值网络 + 优化器状态） | 低 |
| 训练稳定性 | 依赖价值网络收敛质量 | 组内归一化，更稳定 |

**KL 散度惩罚**：`D_KL = Σ_t log(πθ(a_t)/πref(a_t))`，防止策略为了刷奖励而偏离 SFT 学到的格式。系数 β（kl_coef）太小（0.01）→ 格式崩塌；太大（0.5）→ 学不动；常用 0.05–0.1。

## 11.3 奖励函数设计：正确性 / 长度 / 思维链步骤

奖励函数是 RL 的「指挥棒」——**它定义什么是好行为**。好的奖励：定义清楚的成功标准、有梯度信号（能区分好坏）、方差小、可组合。糟糕的奖励会导致**奖励黑客（reward hacking）**：模型找到刷高分的捷径却没真正完成任务（例如堆砌「Step 1: 复述问题」刷步骤分）。

数学推理任务（GSM8K 小学应用题数据集）是理想的 RL 任务：有客观正确答案、需要 2–8 步推理。数据有两种格式：**SFT 格式**（prompt + 完整解答，用于监督学习）与 **RL 格式**（prompt + 只含最终答案的 ground_truth，解题过程留给模型自己探索）。

原书提供三种内置奖励函数（对应 `02_reward_functions.py`），我们用纯 TS 实现为纯函数，代码在 `code/reward-functions.ts`：

**（1）准确率奖励（正确性）**

```
r_acc(a, a*) = 1  if a ≈ a*  else 0
```

关键工程细节是**答案提取与比较**：模型输出是自由文本，要依次尝试 `#### 72` 标记（GSM8K 标准格式）、`Final Answer: 72` 标记、回退为最后一个数字；比较时带数值容差（72.0 与 72 视为相同）。

```typescript
export function accuracyReward(completion: string, groundTruth: string, options: AccuracyOptions = {}): number {
  const pred = extractAnswer(completion);   // 提取最终答案
  const truth = Number(groundTruth);
  if (pred === null || Number.isNaN(truth)) return 0;
  return compareAnswers(pred, truth, options.tolerance ?? 1e-4) ? 1 : 0;
}
```

**（2）长度惩罚（简洁性）**

```
r = r_acc − α·max(0, l − l_target)        (α=0.001, 目标长度 200 字符)
```

**只在答案正确时惩罚**——避免模型为了逃避惩罚输出错误的短答案。目标 200、实际 500 时奖励为 `1 − 0.001×300 = 0.7`。

**（3）步骤奖励（思维链/格式）**

```
r = r_acc + β·s        (β=0.1，s 为检测到的推理步骤数，封顶 maxSteps=10)
```

**只在答案正确时给予**，鼓励模型生成带 `Step N:` 标记的清晰思维链（也叫「格式奖励」——它奖励的是结构化的可解释推理格式）。正确答案 + 3 步 → `1.3`。步骤检测优先数 `Step N:` 标记，无标记时回退为「非空行数 − 1」（最后一行通常是最终答案）。

**（4）组合奖励**：`r = r_acc − α·max(0, l − l_target) + β·s`，同时优化正确性、简洁性、可解释性。

运行演示（实际输出）：

```bash
npx tsx chapters/chapter11-agentic-rl/code/reward-functions.ts
```

```text
===== 奖励函数演示（对照原书 02_reward_functions.py）=====

（1）准确率奖励  r_acc(a, a*) = 1 if a ≈ a* else 0
  预测: Let me calculate: 48+24=72. Final Answer: 72  真实: 72  奖励: 1.0
  预测: 72.0                                          真实: 72  奖励: 1.0
  预测: Final Answer: 73                              真实: 72  奖励: 0.0
  预测: The answer is 72                              真实: 72  奖励: 1.0
  预测: 2+2 equals four. #### 4                       真实: 4  奖励: 1.0

（2）长度惩罚  r = r_acc − α·max(0, l − l_target)   (α=0.001, 目标 200)
  预测: 72   长度: 50   真实: 72  奖励: 1.000
  预测: 72   长度: 200  真实: 72  奖励: 1.000
  预测: 72   长度: 500  真实: 72  奖励: 0.700
  预测: 73   长度: 50   真实: 73  奖励: 0.000

（3）步骤奖励  r = r_acc + β·s   (β=0.1, 最多计 10 步)
  预测: 72   0 步            真实: 72  奖励: 1.00
  预测: 72   2 步            真实: 72  奖励: 1.20
  预测: 72   5 步            真实: 72  奖励: 1.50
  预测: 72   5 步但答案错误       真实: 72  奖励: 0.00

（4）组合奖励  r = r_acc − α·max(0, l−l_target) + β·s
  组合奖励: 1.170
    - 准确率: 1.0
    - 长度惩罚: -0.130
    - 步骤奖励: +0.3
```

单元测试（19 个断言，覆盖答案提取、容差比较、三种奖励、组合奖励、防刷步数封顶）：

```bash
npx vitest run chapters/chapter11-agentic-rl
# Test Files  1 passed (1)
#      Tests  19 passed (19)
```

## 11.4 SFT 与 RL 的关系：先模仿，再超越

**为什么不能跳过 SFT 直接 RL？** 预训练模型只会「预测下一个词」：不知道任务格式（不会用 "Step 1 / Final Answer" 标记）、输出自由散漫、推理混乱。这样的输出**无法提取答案 → 无法计算奖励 → RL 得不到有效训练信号**。原书的对比实验很直观：

```
预训练模型回答：I can help you with that. Let me think... But I'm not sure how
                to calculate half of 48. Maybe I should use a calculator?...
SFT 模型回答：  Step 1: Clips in May = 48 / 2 = 24
                Step 2: Total = 48 + 24 = 72
                Final Answer: 72
```

SFT 的作用：学习输出格式、学习推理模式、建立基线能力、**缩小探索空间**（RL 不需要从零摸索格式）。所以标准的 Agentic RL 流程是「预训练 → SFT → RL」：**SFT 是基础（模仿），RL 是提升（试错超越）；没有 SFT 的 RL 很难成功，没有 RL 的模型只能模仿训练数据**。

**LoRA（参数高效微调）**：微调时的参数变化可分解为低秩矩阵 `ΔW = BA`（B∈R^{d×r}，A∈R^{r×k}，r≪min(d,k)），只训练 B、A，原权重 W 冻结。d=k=4096、r=8 时参数量从 1678 万降到 6.6 万（256 倍）。关键超参：rank（4–64，默认 8）、alpha（缩放因子，常取 rank 的 2 倍）、target_modules（注意力层 q/k/v/o_proj）。**TS 生态无等价实现**——LoRA 依赖深度学习框架的自动微分，这里作为概念讲解；实践中它让消费级 GPU 也能训练 0.6B–7B 模型。

## 11.5 GRPO 训练流程：概念与代码要点

GRPO 训练循环（对应原书 `05_grpo_training.py`）五步：

1. **采样**：对每个问题，用当前策略生成 G 个答案（`num_generations`，典型 4–8），这 G 个答案构成一个「组」；
2. **奖励计算**：用 11.3 的奖励函数给每个答案打分；
3. **相对化**：组内均值 `r̄`，相对奖励 `r̂ = r − r̄`；
4. **策略更新**：用相对奖励做策略梯度上升，同时加 KL 惩罚防跑偏；
5. **重复**：直到完成所有轮次。

**Python 训练实践参考原书**（概念代码，TS 生态无等价训练框架）：

```python
# Python 训练实践参考原书（伪代码风格）
# —— 真实可运行版本见原书 code/chapter11/05_grpo_training.py 与 06_complete_pipeline.py

from hello_agents.tools import RLTrainingTool
rl_tool = RLTrainingTool()

# 第一步：SFT 训练（学习格式与基线能力）
sft_result = rl_tool.run({
    "action": "train", "algorithm": "sft",
    "model_name": "Qwen/Qwen3-0.6B",       # 基础模型
    "output_dir": "./models/sft_full",
    "max_samples": 1000, "num_epochs": 3, "batch_size": 4,
    "learning_rate": 5e-5,
    "use_lora": True, "lora_rank": 16, "lora_alpha": 32,
})

# 第二步：GRPO 训练（从 SFT 模型出发，试错优化推理策略）
grpo_result = rl_tool.run({
    "action": "train", "algorithm": "grpo",
    "model_name": "./models/sft_full",      # 从 SFT 模型开始
    "output_dir": "./models/grpo_full",
    "max_samples": 500, "num_epochs": 3, "batch_size": 2,
    "learning_rate": 1e-5,                  # GRPO 学习率比 SFT 小 10 倍
    "num_generations": 4,                   # 每个问题采样 4 个答案成组
    "kl_coef": 0.05,                        # KL 惩罚系数
    "reward_type": "combined",              # 组合奖励
    "use_lora": True, "lora_rank": 16, "lora_alpha": 32,
})

# 第三步：评估
eval_result = rl_tool.run({
    "action": "evaluate", "model_path": "./models/grpo_full",
    "max_samples": 200, "use_lora": True,
})
```

其内部训练循环（TRL 的 GRPOTrainer）抽象如下——**注意第 3 行：这就是 11.8 节将亲手实现的策略梯度，只是把「滑动平均基线」换成了「组内均值基线」**：

```python
# Python 训练实践参考原书（GRPO 单步更新核心，伪代码）
for batch in dataloader:
    completions = policy.generate(prompts, num_generations=G)     # 1. 采样成组
    rewards     = reward_fn(completions, ground_truth)            # 2. 奖励打分
    advantages  = (rewards - rewards.mean(dim=1, keepdim=True))   # 3. 群体相对优势
    advantages  = advantages / (advantages.std() + 1e-8)          #    组内标准化
    loss = -mean(ratio * advantages) + beta * kl(pi_theta, pi_ref)  # 4. 更新 + KL 惩罚
    optimizer.step(loss)
```

关键超参数：`learning_rate`（1e-6 ~ 1e-5，比 SFT 小，过大易策略坍塌）、`kl_coef`（0.05–0.1）、`num_generations`（4–8）、`temperature`（0.7–1.0 保持探索）。训练监控：平均奖励应上升、KL 应稳定在 0.01–0.1、准确率应提升；KL 爆炸（>0.5）说明策略跑偏，需降学习率或加大 kl_coef。

**端到端流程**（对应原书 `06_complete_pipeline.py` 的六阶段）：数据准备 → SFT 训练 → SFT 评估 → GRPO 训练 → GRPO 评估 → 部署。小模型 SFT 后 GSM8K 准确率约 40–50%，GRPO 后可到 60–70%。

**部署与 TS 的衔接**：Python 侧合并 LoRA 权重（`merge_and_unload`）后，导出 ONNX（onnxruntime-node 推理）或 GGUF（llama.cpp），或部署成 OpenAI 兼容服务（vLLM/Ollama）；TS 侧无需任何新知识——直接用全书一直在用的 `LlmClient` 消费即可，`.env` 改一行 baseUrl 就切换到你自己训练的模型。

## 11.6 模型评估与错误分析

评估指标体系（对应原书 11.5）：

- **准确性**：准确率（Accuracy）、Top-K 准确率（K 次采样至少一次正确——反映模型「潜力」）、数值误差（区分「接近正确」与「完全错误」）；
- **效率**：平均生成长度（更短 = 更低推理成本）、推理步骤数（2–5 步最佳）、推理时间；
- **质量**：格式正确率（含 Step/Final Answer 标记）、推理连贯性、可解释性。

**错误四分类**（用于定位改进方向）：计算错误（推理对、算错数）、推理错误（逻辑路径错）、理解错误（没读懂题）、格式错误（答案对、格式乱）。改进循环：训练 → 评估 → 错误分析 → 确定问题 → 重新训练。

## 11.7 Agentic RL 的最新进展

- **DeepSeek-R1（2025.1）**：R1-Zero 直接跳过 SFT 做纯 RL（规则可验证奖励），涌现出「aha moment」式的长思维链；R1 加入冷启动 SFT 数据后登顶开源推理榜单。GRPO 正是其训练算法；
- **GRPO 成为后训练标配**：Qwen3（混合思考/非思考模式）、Kimi k1.5/k2、GLM-4.5 等主流开源模型均用 GRPO 变体做 RL 后训练；
- **奖励设计前沿**：RLVR（用规则/测试用例等可验证信号替代奖励模型）、PRM（过程奖励模型，逐步打分替代只看最终答案）、各种奖励黑客防御；
- **Agentic RL 落地**：工具使用 RL（WebRL）、搜索增强 RL（DeepSeek 搜索智能体）、在浏览器/代码执行器等真实环境里训练；
- **算法迭代**：DAPO、Dr. GRPO、GSPO 等对 GRPO 的修正（消除熵崩塌、长度偏置等）。
- **TS 实践者的跟进方式**：R1/Qwen3 等都有公开 API，用 `LlmClient` 直接消费；本地推理走 ONNX Runtime / llama.cpp。

## 11.8 TS 动手（一）：策略梯度原理

现在切换到 TS，亲手实现 RL 的内核。设策略由参数 θ 决定（LLM 场景中 θ 就是模型权重），目标函数是期望回报：

```
J(θ) = E_τ∼πθ [ Σ_t γ^t r_t ]
```

**策略梯度定理**给出它的梯度：

```
∇θ J(θ) = E[ Σ_t ∇θ log πθ(a_t | s_t) · (G_t − b) ]
```

含义非常直观：**回报高于基线 b 的动作（G > b）提高概率，低于基线的降低概率**。`b` 是基线（baseline），减去它不改变期望（E[∇log π · b] = b·E[∇log π] = 0），但能大幅**降低方差**——这是 RL 训练稳定性的关键技巧。GRPO 的组内均值、本章老虎机的滑动平均，都是这个基线的不同取法。

**REINFORCE 算法** = 策略梯度 + 蒙特卡洛采样 + 基线：

```
1. 按当前策略采样一条轨迹，记录每个动作与回报
2. θ ← θ + α · Σ_t ∇θ log π(a_t) · (G_t − b)
3. 用新数据更新基线 b，重复
```

对 **softmax 策略** `π(a) = softmax(θ)_a`，梯度有漂亮的解析形式（对 log-softmax 求导即得）：

```
∇θ log π(a) = onehot(a) − π
```

对应 LLM：输出层 logits → softmax → 采样 token，∇log π 就是「实际选中的 token（one-hot）减去整个概率分布」。我们老虎机示例里的 `reinforceUpdate` 正是这一行。

**GRPO 与 REINFORCE 的呼应**：GRPO 的更新项 `(r − r̄_group) · ∇log π` 与 REINFORCE 的 `(R − b) · ∇log π` 同构——GRPO 用「同一问题的 G 个答案均值」做基线，REINFORCE 用「历史奖励滑动平均」做基线。**跑通下面的老虎机，你就理解了 GRPO 的训练内核。**

## 11.9 TS 动手（二）：bandit.ts —— 多臂老虎机上的 REINFORCE

多臂老虎机是最简 RL 环境：4 根臂各有固定中奖概率（智能体不可见），每步选一根臂拉一下，中奖得 1 分。没有状态转移，但「试错 → 反馈 → 调整选择概率」的循环与 LLM 强化学习完全同构：

| 老虎机 | LLM 强化学习 |
|--------|-------------|
| 拉一根臂 | 按策略采样生成一个答案 |
| 中奖 / 没中 | 奖励函数打分（11.3 的三种奖励） |
| softmax 参数 θ | 模型权重 |
| 滑动平均基线 b | GRPO 的组内均值 r̄ |

`code/bandit.ts` 完整实现（零依赖）。核心更新只有一行：

```typescript
/** REINFORCE 更新：θ ← θ + α·(R − b)·(onehot(a) − π) */
function reinforceUpdate(logits: number[], probs: number[], action: number,
                         reward: number, baseline: number, learningRate: number): number[] {
  return logits.map((theta, i) => {
    const onehot = i === action ? 1 : 0;
    const grad = onehot - (probs[i] ?? 0);  // ∇θ log π(a)_i
    return theta + learningRate * (reward - baseline) * grad;
  });
}
```

训练循环四步：采样（`sampleAction(softmax(logits))`）→ 交互（`env.pull(action)`）→ 更新（上式）→ 更新基线（`b ← 0.9b + 0.1R`）。运行（实际输出，每次运行数值略有差异）：

```bash
npx tsx chapters/chapter11-agentic-rl/code/bandit.ts
```

```text
===== 多臂老虎机 × REINFORCE 策略梯度 =====

环境：4 臂老虎机（伯努利奖励）
  真实中奖率: [0.15, 0.35, 0.55, 0.75]（智能体不可见）

【训练前】logits 全 0 → softmax 均匀分布（完全随机选择）:
  臂0: 25.0%  臂1: 25.0%  臂2: 25.0%  臂3: 25.0%

【训练中】采样 → 奖励 → 策略更新（每 500 步报告）:
  [1→500] 平均奖励: 0.516  臂概率: 12.1% 16.2% 25.0% 46.8%
  [501→1000] 平均奖励: 0.608  臂概率: 5.4% 8.0% 15.1% 71.6%
  [1001→1500] 平均奖励: 0.712  臂概率: 3.2% 4.5% 9.5% 82.8%
  [1501→2000] 平均奖励: 0.720  臂概率: 2.2% 3.0% 6.9% 87.9%
  [2001→2500] 平均奖励: 0.726  臂概率: 1.5% 2.1% 4.6% 91.8%
  [2501→3000] 平均奖励: 0.710  臂概率: 1.2% 1.7% 3.7% 93.4%
  [3001→3500] 平均奖励: 0.718  臂概率: 0.9% 1.4% 3.1% 94.7%
  [3501→4000] 平均奖励: 0.724  臂概率: 0.7% 1.1% 2.5% 95.8%

【训练后】策略已学会偏向高收益的臂:
  臂0: 0.7%（真实中奖率 0.15）
  臂1: 1.1%（真实中奖率 0.35）
  臂2: 2.5%（真实中奖率 0.55）
  臂3: 95.8%（真实中奖率 0.75）
  贪婪策略选择: 臂3，真实中奖率 0.75（最优臂是臂3，中奖率 0.75）
  最后 500 步平均奖励: 0.724（理论上限 0.75）
  基线（滑动平均奖励）: 0.797 ← 老虎机场景下 ≈ 价值函数 V 的估计

平均奖励收敛曲线（每 500 步一块）:
  0.516 | ███████████████░░░░░░░░░░░░░░░
  0.608 | ██████████████████░░░░░░░░░░░░
  0.712 | █████████████████████░░░░░░░░░
  0.720 | ██████████████████████░░░░░░░░
  0.726 | ██████████████████████░░░░░░░░
  0.710 | █████████████████████░░░░░░░░░
  0.718 | ██████████████████████░░░░░░░░
  0.724 | ██████████████████████░░░░░░░░

结论：没有任何监督信号，智能体仅凭「奖励反馈」就从随机策略
      收敛到把大部分概率放在最优臂上——这就是 RL 的试错学习。
```

**观察要点**：训练前四臂均匀（25%）；随着「中奖多 → 概率涨、中奖少 → 概率跌」的循环，臂 3 的概率从 46.8% 一路爬到 95.8%，平均奖励从 0.516 收敛到接近理论上限 0.75。注意**没有任何监督信号**——智能体不知道各臂的真实中奖率，完全是奖励反馈驱动的试错学习。基线最终值 0.797 ≈ 期望回报，正是价值函数 `V` 在这个无状态环境里的估计——这就是 GRPO 用组内均值想逼近的量。

**动手实验**：改 `winRates` 看策略是否总能找到最优臂；把 `LEARNING_RATE` 调到 0.4 看「学习率过大 → 策略震荡/过早坍塌」；去掉基线（把 `baseline` 固定为 0）对比方差影响。

## 11.10 TS 动手（三）：reward-functions.ts —— 奖励函数

`code/reward-functions.ts` 把原书三种奖励函数实现为纯函数（`extractAnswer` / `accuracyReward` / `lengthPenaltyReward` / `stepReward` / `combinedReward`），11.3 节已展示完整输出。测试（19 个断言）覆盖：答案提取的三种方式、容差比较、长度惩罚只在正确时生效、步骤奖励只在正确时给予、maxSteps 封顶防刷步数、组合奖励的分解值。

## 11.11 本章小结

- **RL 基础**：MDP 五元组（状态/动作/奖励/策略/价值函数），目标是最大化折扣累积回报；
- **PPO → GRPO**：GRPO 用「同题 G 答案的组内均值」替代价值网络估计优势——组内均值天然逼近价值网络想估计的期望回报，省掉一个模型、降方差、更稳定；
- **奖励函数**：正确性（提取 + 容差比较）、长度惩罚（只在正确时惩罚）、步骤奖励（只在正确时给予，鼓励思维链），可组合：`r = r_acc − α·max(0, l−l_target) + β·s`；
- **SFT 与 RL**：SFT 学格式建基线（模仿），RL 试错超越（探索）；没有 SFT 的 RL 很难成功；
- **TS 实践**：策略梯度 `θ ← θ + α·(R−b)·(onehot(a)−π)` 是 GRPO 的内核；REINFORCE 的滑动平均基线与 GRPO 的组内均值是同一思想；
- **工程现实**：LLM 训练留在 Python 生态（TRL/unsloth），TS 侧通过 ONNX/GGUF/OpenAI 兼容 API 消费训练产物。

## 习题

1. **概念**：为什么 GRPO 的组内相对奖励 `r − r̄` 能替代 PPO 的价值网络？当 `num_generations` 从 4 增加到 16，组内均值的估计会怎样变化？代价是什么？
2. **动手**：修改 `bandit.ts` 的 `winRates` 为 `[0.3, 0.31]`（两根臂几乎一样好），观察策略是否仍能区分它们；再把基线固定为 0 对比收敛稳定性。
3. **奖励设计**：为「代码生成助手」设计奖励函数——考虑代码正确性（能否通过测试用例，对应 RLVR）、可读性、效率三个维度，写出组合公式并说明为什么这样加权。
4. **奖励黑客**：举一个本章奖励函数被「黑客」的例子（提示：步骤奖励可能被怎么刷？长度惩罚可能诱导什么行为？），并设计防御机制。
5. **扩展**：把老虎机改成「上下文老虎机」——状态是当前步数（如前 100 步各臂中奖率未知、之后环境切换），思考策略梯度需要怎样修改才能学会「根据状态换臂」。

## 参考文献

[1] Schulman et al. Proximal Policy Optimization Algorithms. arXiv:1707.06347, 2017.
[2] Shao et al. DeepSeekMath: Pushing the Limits of Mathematical Reasoning in Open Language Models. arXiv:2402.03300, 2024.（GRPO 提出）
[3] Hu et al. LoRA: Low-Rank Adaptation of Large Language Models. arXiv:2106.09685, 2021.
[4] Cobbe et al. Training Verifiers to Solve Math Word Problems. arXiv:2110.14168, 2021.（GSM8K）
[5] Ouyang et al. Training language models to follow instructions with human feedback. NeurIPS 2022.（InstructGPT/RLHF）
[6] Lee et al. RLAIF: Scaling RL from Human Feedback with AI Feedback. arXiv:2309.00267, 2023.
[7] Wei et al. Chain-of-Thought Prompting Elicits Reasoning in Large Language Models. NeurIPS 2022.
[8] DeepSeek-AI. DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via Reinforcement Learning. arXiv:2501.12948, 2025.
[9] von Werra et al. TRL: Transformer Reinforcement Learning. github.com/huggingface/trl, 2020.
[10] Qwen Team. Qwen3 Technical Report. arXiv:2505.09388, 2025.

**下一章预告**：第十二章将构建智能体性能评估体系——用测试集、指标与基准，量化衡量一个智能体到底「有多好」。
