# 第二章 智能体发展史（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第二章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter2/第二章%20智能体发展史.md)
> 本章代码：`code/eliza.ts`（npx tsx 直接运行，纯本地规则实现，不需要 API key）

现代智能体（LLM + 工具 + 记忆 + 规划）并非凭空出现。**每一个新范式的出现，都是为了解决上一代范式的核心「痛点」；而新方案在带来能力飞跃的同时，又埋下了下一代范式的伏笔。** 本章沿着这条「问题驱动」的脉络回溯：从图灵测试与三大学派之争，到符号主义的黄金时代与危机，亲手复刻历史上第一个聊天机器人 ELIZA，再经历分布式智能、行为主义与 BDI、联结主义与强化学习，最终抵达 LLM 时代的智能体。

## 2.1 智能体概念的起源：图灵测试与三大学派

### 2.1.1 图灵测试：智能的行为主义定义

1950 年，阿兰·图灵（Alan Turing）在论文《Computing Machinery and Intelligence》开篇就问：「机器能思考吗？」——并立即指出这是一个糟糕的问题。他提出了可操作的替代方案：**模仿游戏（Imitation Game）**，即后来的图灵测试——如果一位人类裁判通过文字对话无法区分对方是人是机器，就应当承认这台机器具有智能。

图灵测试的意义在于它回避了「智能的本质是什么」这一哲学难题，把智能定义为**可观察的外部行为**：不管内部是符号推理、神经网络还是查表，只要行为上像人，就是智能。这一思想为智能体研究立下了第一块基石——今天我们评测 LLM（让模型答题、判断质量）本质上仍是图灵测试的延续；而 2.5 节的行为主义学派，正是这一思想的直接继承者。

### 2.1.2 达特茅斯会议与 AI 的诞生

1956 年，麦卡锡（McCarthy）、明斯基（Minsky）、西蒙（Simon）、纽厄尔（Newell）等人在达特茅斯学院召开暑期研讨会，正式提出「Artificial Intelligence」一词，标志人工智能作为独立学科的诞生。会议上「智能可以被形式化符号体系捕捉」的信念占据主导，符号主义由此成为第一个主流范式。

### 2.1.3 三大学派：对「智能从何而来」的三种回答

此后大半个世纪，AI 研究被三大学派轮流主导：

| 学派 | 核心思想 | 智能来源 | 代表成果 | 主导时期 |
|------|---------|---------|---------|---------|
| 符号主义（Symbolicism） | 智能 = 对符号的操作与逻辑推理 | 人工编码的知识库与规则 | 专家系统、SHRDLU、深蓝 | 1950s–1980s |
| 联结主义（Connectionism） | 智能 = 神经网络中的连接权重 | 从数据中学习 | 深度学习、GPT、AlphaGo | 1980s–至今 |
| 行为主义（Behaviorism） | 智能 = 与环境的交互与试错 | 从交互反馈中学习 | 强化学习、反应式机器人 | 1990s–至今 |

三派对应「智能是什么」「智能如何获得」「智能如何产生」三种根本回答。本章的顺序是：2.2 符号主义（含专家系统与 SHRDLU）→ 2.3 ELIZA 实践 → 2.4 心智社会（分布式智能）→ 2.5 行为主义与 BDI → 2.6 学习范式（联结主义、强化学习、预训练）→ 2.7 LLM 时代的三派融合。

## 2.2 符号主义：用知识与推理构建智能

### 2.2.1 物理符号系统假说（PSSH）

符号主义的理论基石是纽厄尔与西蒙 1976 年提出的**物理符号系统假说（Physical Symbol System Hypothesis）**，包含两个论断：

1. **充分性论断**：任何物理符号系统都具备产生通用智能行为的充分手段；
2. **必要性论断**：任何能展现通用智能行为的系统，本质上必然是一个物理符号系统。

一句话概括：**智能的本质就是符号的计算与处理。** 它把「心智是什么」的哲学问题转化为「如何在计算机上表示知识并设计推理算法」的工程问题，整个符号主义时代——从专家系统到自动规划——都在这一假说指引下展开。

### 2.2.2 专家系统：知识库 + 推理机

符号主义最成功的落地成果是**专家系统（Expert System）**：把领域专家的知识编码为程序，让机器在特定领域给出媲美专家的结论。其架构清晰体现了「知识与推理分离」的设计思想：

- **知识库（Knowledge Base）**：存放领域知识。最常用的表示是**产生式规则**（IF-THEN）：`IF 发烧 AND 咳嗽 THEN 可能呼吸道感染`。复杂系统可含成百上千条规则；
- **推理机（Inference Engine）**：通用程序，根据用户事实在知识库中匹配规则、推导新结论。两种工作方式：
  - **正向链（Forward Chaining）**：从事实出发触发规则，数据驱动；
  - **反向链（Backward Chaining）**：从假设目标出发反推所需证据，目标驱动。

**MYCIN**（斯坦福大学，1970s）是最著名的案例：辅助诊断细菌性血液感染并推荐抗生素。它通过问答收集症状，知识库含约 600 条规则，推理机以反向链工作，并创新性地引入**置信因子（Certainty Factor, CF）**（-1 到 1 之间的数值）表达不确定性。评估中 MYCIN 的诊断水平超过了非专业医生、达到人类专家水准——强有力地证明了 PSSH 在垂直领域的可行性。

### 2.2.3 SHRDLU：积木世界里的综合智能体

威诺格拉德（Terry Winograd）1968–1970 年的 SHRDLU 在「广度」上更进一步：在模拟的「积木世界」里通过自然语言与人类交互，并首次把多个 AI 模块集成到统一系统：

- **自然语言理解**：处理指代消解（`the one you are holding`）、上下文问答（先说 `Grasp the pyramid.` 再问 `What does the box contain?`）；
- **规划与行动**：自主规划动作序列（先移开挡路的绿积木，再放蓝积木）；
- **记忆与问答**：回答世界状态、行为历史甚至动机问题（`Why did you pick up the red block?` → `BECAUSE YOU ASKED ME TO.`）。

SHRDLU 的「感知—思考—行动」闭环，奠定了现代智能体研究的基本结构。但它也暴露了符号主义的软肋：一切能力严格局限于规则完备的封闭微观世界。

### 2.2.4 符号主义的根本挑战

走向开放真实世界时，符号主义遇到四道难题：

- **知识获取瓶颈**：知识要靠专家与知识工程师手工访谈、提炼、编码，昂贵且无法规模化；专家的内隐知识（直觉）难以写成 IF-THEN 规则；
- **常识问题**：人类依赖海量常识背景（「水是湿的」「绳子只能拉不能推」），符号系统除非显式编码否则一无所知。Cyc 项目数十年手工编码常识，成果仍非常有限；
- **框架问题**：动态世界中执行一个动作后，如何高效判断「什么没有变」？显式声明所有不变状态在计算上不可行；
- **脆弱性（Brittleness）**：完全依赖预设规则，遇到规则之外的任何微小变化就可能整体失灵。

下一节我们亲手实现一个基于规则的系统，直观感受这套方法的能力边界。

## 2.3 实践：用 TypeScript 复刻 ELIZA

### 2.3.1 ELIZA 的设计思想

**ELIZA** 是 MIT 的约瑟夫·魏泽鲍姆（Joseph Weizenbaum）1966 年发布的程序，历史上第一个「聊天机器人」。它其实是一个可执行不同「脚本」的框架，最著名的脚本 **DOCTOR** 模仿一位罗杰斯学派的非指导性心理治疗师。

ELIZA 的策略极其巧妙：**从不正面回答或提供信息**，而是识别关键词、套用转换规则，把用户的陈述变成一个开放式反问：

```
用户：我为我的男朋友感到难过
ELIZA：你为什么会为你的男朋友感到难过？
```

魏泽鲍姆的本意是反讽——他想证明机器可以在**完全不理解对话内容**的情况下，仅靠句式转换就营造出「智能」与「共情」的假象。出乎意料的是，许多使用者（包括他自己的秘书）都对 ELIZA 产生了情感依赖，深信它理解自己。这正是著名的「ELIZA 效应」的由来。

### 2.3.2 模式匹配与文本替换：算法四步

ELIZA 把「理解自然语言」简化为一个模式匹配游戏，流程如下：

1. **关键词识别与排序**：规则库为每个关键词（`mother`、`dreamed`、`depressed`…）设定优先级，输入命中多个关键词时取优先级最高者；
2. **分解规则**：用带通配符 `(.*)` 的分解规则捕获句子其余部分。如输入 `My mother is afraid of me` 匹配 `.* mother .*`；
3. **重组规则**：从该规则关联的一组回应模板中（随机）选一条生成回应，可引用捕获内容；
4. **代词转换**：重组前把捕获内容做第一/第二人称转换（`I` → `you`、`my` → `your`），维持对话连贯性。

伪代码：

```
FUNCTION generate_response(user_input):
    best_rule = FIND_BEST_RULE(user_input)      // 1. 按优先级找第一条命中的规则
    IF best_rule is NULL: RETURN generic_response()
    captured = DECOMPOSE(user_input, best_rule.pattern)   // 2. 捕获其余部分
    swapped  = TRANSFORM_PRONOUNS(captured)                // 3. 代词转换
    RETURN REASSEMBLE(best_rule.templates, swapped)        // 4. 随机选模板填充
```

### 2.3.3 TypeScript 实现

`code/eliza.ts` 是对原书 `ELIZA.py` 的完整 TS 移植，零运行时依赖。与 Python 版的对应关系：

| Python（原书） | TypeScript（本章） | 说明 |
|---------------|-------------------|------|
| `rules` 字典（插入顺序即优先级） | `rules: readonly Rule[]` | 数组顺序即优先级，`{0}` 占位符填充捕获内容 |
| `re.search(pattern, text, re.IGNORECASE)` | `rule.pattern.exec(text)` + `i` 标志 | 内置 RegExp，同样支持子串匹配 |
| `pronoun_swap` 字典 + `split()` | `pronounSwap: Record<string, string>` + `split(/\s+/)` | 词级第一/第二人称转换 |
| `random.choice(responses)` | `pick(responses, rand)` | 随机源可注入；演示模式用 mulberry32 固定种子，输出可复现 |
| `input()` 主循环 | `node:readline` 聊天循环 | 输入 `quit` / `exit` / `bye` 退出 |

核心代码：

```typescript
const rules: readonly Rule[] = [
  { pattern: /I need (.*)/i,
    responses: ["Why do you need {0}?",
                "Would it really help you to get {0}?",
                "Are you sure you need {0}?"] },
  { pattern: /Why don't you (.*)\?/i, responses: [/* ... */] },
  { pattern: /Why can't I (.*)\?/i,  responses: [/* ... */] },
  { pattern: /I am (.*)/i,           responses: [/* ... */] },
  { pattern: /.* mother .*/i,        responses: [/* ... */] },
  { pattern: /.* father .*/i,        responses: [/* ... */] },
  { pattern: /.*/,                   responses: [/* 兜底规则 */] },
];

function respond(userInput: string, rand: () => number = Math.random): string {
  for (const rule of rules) {
    const match = rule.pattern.exec(userInput);
    if (match !== null) {
      const captured = swapPronouns(match[1] ?? "");   // 代词转换
      return pick(rule.responses, rand).replace("{0}", () => captured);
    }
  }
  return "Please tell me more.";  // 不可达：/.*/ 兜底
}
```

`swapPronouns` 先把短语小写、按空白切词，再逐词查表转换（`i → you`、`my → your`、`am → are`、`i'd → you would`…），未命中的词原样保留。

### 2.3.4 运行验证

```bash
npx tsc --noEmit                                         # 类型检查，0 错误
npx tsx chapters/chapter02-history/code/eliza.ts --demo  # 演示剧本（固定随机种子 42，输出可复现）
```

演示输出（`--demo` 模式实际运行结果）：

```
Therapist: Hello! How can I help you today?
You: I am feeling sad today
Therapist: How long have you been feeling sad today?
You: I need some help with my project
Therapist: Would it really help you to get some help with your project?
You: Why don't you understand me?
Therapist: Do you really want me to understand you?
You: Why can't I sleep at night?
Therapist: I don't know -- why can't you sleep at night?
You: My mother is not happy with my work
Therapist: Tell me more about your mother.
You: My father always criticizes me
Therapist: How did your father make you feel?
You: It is a nice day today
Therapist: Please tell me more.
You: bye
Therapist: Goodbye. It was nice talking to you.
```

逐行对照四条规则都能看到：`I am (.*)` 捕获 `feeling sad today`；`I need (.*)` 捕获后 `my → your` 代词转换生效；`Why don't you (.*)` 的 `me → you` 转换生效；`mother` / `father` 关键词规则直接触发；最后一句命中 `.*` 兜底。

想实时对话，直接运行交互模式：

```bash
npx tsx chapters/chapter02-history/code/eliza.ts   # 输入 quit / exit / bye 退出
```

### 2.3.5 ELIZA 效应与规则方法的根本局限

亲手跑过 ELIZA，就能直观验证 2.2.4 节的理论批判：

- **缺乏语义理解**：面对 `I am not happy`，它照样匹配 `I am (.*)` 生成 `How long have you been not happy?`——它不懂否定词 `not` 的作用；
- **无上下文记忆**：系统**无状态**，每轮回应只基于当前单句，无法进行连贯多轮对话；
- **规则扩展爆炸**：规则越多，冲突与优先级管理越复杂，最终难以维护。

然而正是这样一个「什么都不懂」的程序，让当年的用户深信它理解自己——**ELIZA 效应**源于巧妙的对话策略（被动提问、开放式模板）与人类天生的情感投射。它揭示了符号主义的核心矛盾：看似智能的表现完全依赖预设规则，而真实语言的无限可能性注定让穷举式规则不可扩展——系统没有真正的理解，只是在执行符号操作。

## 2.4 心智社会：分布式智能的萌芽

面对单一集中推理引擎的僵化，马文·明斯基（Marvin Minsky）在 1986 年《心智社会》（The Society of Mind）中提出革命性命题：

> "What magical trick makes us intelligent? The trick is that there is no trick. The power of intelligence stems from our vast diversity, not from any single, perfect principle."

**智能不是来自某个完美的中心原则，而是来自大量简单、多样、甚至彼此冲突的单元之间的协作。**

在明斯基的框架中，**智能体（Agent）** 是极其简单、专门化的心智过程，自身「无心」——如负责识别线条的 `LINE-FINDER`、负责抓握的 `GRASP`。简单智能体组织成**机构（Agency）**：搭积木的 `BUILD` 机构由 `SEE`、`FIND`、`GET`、`PUT` 等下层智能体组成，它们通过去中心化的激活与抑制信号相互影响。以「搭积木塔」为例：`BUILD-TOWER` 只负责激活 `BUILDER`；`BUILDER` 只含一个「没搭完就激活 `ADD-BLOCK`」的循环；`ADD-BLOCK` 再依次激活 `FIND-BLOCK`、`GET-BLOCK`、`PUT-ON-TOP`……**没有任何一个智能体拥有全局规划**——`GRASP` 不知道什么是塔，`BUILDER` 不知道如何控制手臂——但大量简单交互却**涌现（Emergence）**出看似高度智能的「搭塔」行为。

心智社会理论为**分布式人工智能（DAI）**与**多智能体系统（MAS）**提供了概念基础，直接启发了三个研究方向：

- **去中心化控制**：不存在中央控制器，协调机制与任务分配成为核心课题；
- **涌现式计算**：复杂解从简单局部交互中自发产生（蚁群算法、粒子群优化）；
- **智能体的社会性**：交互协议（契约网）、通信语言（ACL）、协商策略、信任模型与组织结构。

## 2.5 行为主义与 BDI 智能体

### 2.5.1 行为主义：智能是交互的产物

与符号主义「先建世界模型、再逻辑推理」的自上而下路线相反，**行为主义（Behaviorism）** 走自下而上的路线：智能不需要内部表示，直接体现在智能体与环境的**刺激—反应**耦合中。罗德尼·布鲁克斯（Rodney Brooks）在《Intelligence without Representation》（1986/1991）中提出**包容架构（Subsumption Architecture）**：由「躲避障碍」「漫游」「探索」等简单行为层叠加出机器人智能，六足机器人 Genghis 就是范例——每层行为独立感知、独立反应，没有中央规划。

行为主义的核心主张直接呼应图灵测试：**判断智能看行为，不看内部机制。** 它的现代化身是**强化学习（RL）**——同样是「在交互与试错中学习」，只是把手工设计的刺激—反应规则换成了从奖励信号中自动学出的策略（详见 2.6.2）。

### 2.5.2 BDI 智能体：意图驱动的理性决策

纯反应式智能体没有「目标」「承诺」的概念，难以胜任需要长期规划的任务。为此，哲学家布拉特曼（Michael Bratman）1987 年在《Intention, Plans, and Practical Reason》中提出人类实践推理的**BDI 模型**（Belief–Desire–Intention，信念—愿望—意图），1991 年由 Rao 与 Georgeff 形式化为一阶逻辑系统，成为符号主义与行为主义融合的代表性工程架构，也是经典多智能体框架（如 JADE、Jason、JACK）的理论基石。

三个核心心智状态：

| 状态 | 含义 | 例子 |
|------|------|------|
| **信念 Belief** | 智能体对世界的认知（可错、需随感知更新） | 「北京在下雨」 |
| **愿望 Desire** | 智能体想达成的目标（可相互冲突、不要求可实现） | 「想去公园」「想不淋雨」 |
| **意图 Intention** | 智能体已**承诺**执行的行动计划（从愿望中筛选、投入资源、直至完成或放弃） | 「带伞坐地铁去公园」 |

BDI 智能体的**实用推理循环（Practical Reasoning Cycle）**：感知环境 → 更新信念 → 生成可选愿望 → 过滤出可行目标 → 选择意图 → 执行行动 → 观察结果，如此往复。BDI 的意义在于把「目标驱动 + 理性决策」变成了可工程化、可验证的智能体架构。

对照现代 LLM 智能体（2.7 节），BDI 思想依然清晰可见：**记忆模块 ≈ Belief（对环境的动态认知）、规划模块的目标分解 ≈ Desire→Intention 的筛选与承诺、工具调用 ≈ 意图的执行**。可以说，LLM 智能体的「规划 + 记忆 + 行动」闭环，正是 BDI 循环在深度学习时代的重新实现。

## 2.6 学习范式的演进：从联结主义到 LLM

2.2–2.4 节共同指向一个问题：**如果智能无法被完全设计，它能否被学习出来？** 这开启了 AI 的「学习」时代。

### 2.6.1 联结主义与深度学习

**联结主义（Connectionism）** 是对符号主义的直接回应，灵感来自大脑神经网络：知识不是存在知识库里的符号规则，而是**分布式地存储在大量简单处理单元（人工神经元）的连接权重中**；每个神经元只做加权求和 + 激活函数这样简单的计算；「智能」来自学习过程——用反向传播算法根据误差迭代调整权重。联结主义改变了智能体的本质：从「被动执行规则的推理机」变成「能从经验自我优化的适应性系统」。

20 世纪 80 年代联结主义重新兴起（Rumelhart & McClelland 的 PDP 是标志），但受算力与数据所限沉寂多年；2012 年深度学习在 ImageNet 上取得突破后，CNN、Transformer 相继成为主流，联结主义最终反超符号主义，为智能体带来了直接从图像、声音、文本等原始数据中「感知世界」的能力。

### 2.6.2 强化学习：在与环境的试错中学习

联结主义解决「感知」（这张图里有什么？），**强化学习（Reinforcement Learning, RL）** 解决「决策」（这种情况下该做什么？）。RL 不从静态标注数据学习，而是在与环境的**试错交互**中最大化长期收益。核心要素：

- **智能体（Agent）**：学习者和决策者；
- **环境（Environment）**：智能体交互的外部世界；
- **状态（State, S）**：环境在某一时刻的描述，决策依据；
- **行动（Action, A）**：当前状态下可执行的操作；
- **奖励（Reward, R）**：环境对行动的标量反馈，评价好坏。

循环：观察状态 Sₜ → 依策略 π 选行动 Aₜ → 环境转移到 Sₜ₊₁ 并给出奖励 Rₜ₊₁ → 智能体更新策略。学习目标不是单步奖励，而是**累积回报（Return）**——有时要牺牲眼前利益换取长远胜利（围棋的「弃子」）。

经典案例 **AlphaGo**：通过数百万局自我对弈，赢了 +1、输了 -1，完全不依赖人类棋谱，自主学出何时落子最可能导向胜利。这是行为主义「试错学习」的巅峰之作。

### 2.6.3 预训练：知识获取瓶颈的新答案

RL 智能体需要海量任务专属交互，学习之初缺乏先验知识。**预训练（Pre-training）** 范式在 NLP 领域给出了答案：

1. **预训练阶段**：在互联网级海量文本上以**自监督学习**（最典型目标：预测下一个词）训练超大神经网络，学到的不是某个任务，而是语言规律、语法、事实知识与上下文逻辑；
2. **微调阶段**：针对下游任务，用少量标注数据微调即可适配。

当模型规模跨越某个阈值后，还出现了未被直接训练的**涌现能力（Emergent Abilities）**：**上下文学习（In-context Learning，零样本/少样本直接完成新任务）** 与**思维链（Chain-of-Thought）推理**。LLM 由此从「语言模型」进化为兼具海量知识库与通用推理引擎双重角色的组件——符号主义时代最棘手的知识获取瓶颈，被「从数据中压缩出世界知识」的联结主义路线解决了。

## 2.7 LLM 时代的智能体：三大学派的融合

### 2.7.1 核心架构：感知—思考—行动闭环

LLM 驱动的智能体通过多模块协同的迭代闭环完成任务：

1. **感知（Perception）**：感知模块从外部环境接收原始输入（用户指令、API 返回、状态变化），形成观察（Observation）；
2. **思考（Thought）**：规划模块通过反思与自我批判把宏观目标**分解为可执行步骤**；LLM 结合记忆模块整合历史信息，推理决策出下一步操作——通常表现为**工具调用（Tool Call）**；
3. **行动（Action）**：执行模块解析工具调用，从工具箱选择工具（代码执行器、搜索引擎、API…）与环境交互；
4. **观察与循环**：工具结果 + 新环境状态构成新一轮观察，LLM 更新记忆，启动下一轮循环。

### 2.7.2 三大学派的融合

历史在此刻闭环。三大思想流派在 LLM 智能体中以前所未有的方式深度融合：

- **联结主义**提供了大脑——LLM 本身是深度神经网络，靠预训练压缩世界知识；
- **符号主义**提供了骨架——工具调用的结构化 JSON、规划的任务分解、规则的显式约束，都是符号操作在新时代的形态；
- **行为主义**提供了循环——与环境的交互、工具结果的反馈、从失败中重试，正是刺激—反应的现代化身。

现代智能体是**神经—符号—行为**的混合系统：用学习得来的神经网络执行符号推理，用交互反馈闭环逼近目标。

### 2.7.3 智能体发展关键节点时间线

| 年份 | 事件 | 意义 |
|------|------|------|
| 1950 | 图灵提出模仿游戏 | 智能的行为主义定义，智能体研究的起点 |
| 1956 | 达特茅斯会议 | AI 学科诞生，符号主义成为主流 |
| 1966 | Weizenbaum 发布 ELIZA | 第一个聊天机器人，规则方法的典范与警示 |
| 1968–70 | Winograd 的 SHRDLU | 「感知—思考—行动」闭环的雏形 |
| 1970s | MYCIN 等专家系统 | 符号主义在垂直领域的巅峰（含置信因子） |
| 1976 | Newell & Simon 提出 PSSH | 符号主义的理论基石 |
| 1986 | Minsky《心智社会》/ PDP 出版 | 分布式智能思想；联结主义复兴 |
| 1987/1991 | Bratman / Rao & Georgeff 的 BDI | 意图驱动的智能体架构，MAS 理论基石 |
| 1997 | 深蓝击败卡斯帕罗夫 | 符号主义 + 暴力搜索的极限展示 |
| 2012 | 深度学习在 ImageNet 突破 | 联结主义反超 |
| 2016 | AlphaGo 击败李世石 | 深度学习 + 强化学习，行为主义的巅峰 |
| 2017 | Transformer 提出 | 现代 LLM 的骨架 |
| 2020s | GPT 系列与 LLM 智能体 | 三大学派融合，智能体进入「学习 + 推理 + 交互」时代 |

## 2.8 本章小结

- **起源**：图灵测试把「智能」定义为可观察行为，为智能体研究奠基；此后符号主义、联结主义、行为主义三大学派轮流主导；
- **符号主义**：PSSH 宣告「智能 = 符号计算」，专家系统（MYCIN）与 SHRDLU 是其巅峰，但知识获取瓶颈、常识缺失、框架问题与脆弱性让它止步于封闭世界；
- **ELIZA**：亲手实现的规则聊天机器人证明——没有语义理解也能营造「共情」假象（ELIZA 效应），也证明穷举式规则在开放域注定不可扩展；
- **心智社会**：明斯基指出智能源于大量简单智能体的协作涌现，为多智能体系统奠定哲学基础；
- **行为主义与 BDI**：智能可以来自交互（反应式、强化学习），BDI 用信念—愿望—意图把目标驱动的理性决策工程化；
- **学习范式**：联结主义让智能从数据中生长，强化学习让智能从试错中生长，预训练让智能从海量文本中压缩出世界知识，一举解决知识获取瓶颈；
- **现代智能体**：LLM 智能体的「感知—思考—行动」闭环，是符号主义推理、联结主义学习、行为主义交互三派思想的历史性融合。

**下一章预告**：既然现代智能体的核心是大型语言模型，第三章将深入 LLM 底层——语言模型、词向量、BPE 分词与 Transformer 架构。

## 习题

> 提示：部分习题无标准答案，旨在建立「以史为鉴」的技术洞察力。

1. **ELIZA 扩展实践**（动手题）：基于 `code/eliza.ts`：
   - 添加 3–5 条新规则，处理工作、学习、爱好等场景；
   - 实现简单的「上下文记忆」：记住用户提到的姓名、职业等信息，在后续回应中引用；
   - 对比扩展后的 ELIZA 与现代 LLM（如 ChatGPT），列举至少 3 个维度的本质差异；
   - 为什么基于规则的方法在开放域会遇到「组合爆炸」？能否用数学方式说明？

2. **图灵测试的当代意义**：现代 LLM 的评测（考试题、聊天评分）在多大程度上延续了图灵测试的思想？如果一个系统「看起来智能」但内部只是查表，它算智能吗？结合 ELIZA 效应谈谈你的看法。

3. **BDI 与现代智能体**：BDI 的信念、愿望、意图分别对应 LLM 智能体的哪些模块（参考 2.7.1 的架构）？BDI 要求意图的「承诺」（commitment），而 LLM 智能体经常在规划中途改变目标——这种差异带来什么工程后果？

4. **三学派视角的设计题**：设计一个「智能代码审查助手」，自动审查 Pull Request（概括逻辑、检查质量、发现 BUG、提出建议）：
   - 1980 年代（符号主义时代）你会如何实现？会遇到什么困难？
   - 2015 年（深度学习、无 LLM）你会如何实现？
   - 现在（LLM + 智能体）你会如何设计架构？应包含哪些模块？
   - 对比三个方案，说明智能体技术演进如何让这个任务从「几乎不可能」变为「可行」。

## 参考文献

[1] TURING A M. Computing machinery and intelligence[J]. Mind, 1950, 59(236): 433-460.

[2] NEWELL A, SIMON H A. Computer science as empirical inquiry: symbols and search[J]. Communications of the ACM, 1976, 19(3): 113-126.

[3] WEIZENBAUM J. ELIZA: a computer program for the study of natural language communication between man and machine[J]. Communications of the ACM, 1966, 9(1): 36-45.

[4] WINOGRAD T. Understanding natural language[M]. New York: Academic Press, 1972.

[5] BUCHANAN B G, SHORTLIFFE E H, ed. Rule-based expert systems: the MYCIN experiments of the Stanford Heuristic Programming Project[M]. Reading, Mass.: Addison-Wesley, 1984.

[6] LENAT D B, GUHA R V. Cyc: a midterm report[J]. AI magazine, 1990, 11(3): 32.

[7] MCCARTHY J, HAYES P J. Some philosophical problems from the standpoint of artificial intelligence[C]//Machine intelligence 4. Edinburgh: Edinburgh University Press, 1969: 463-502.

[8] MINSKY M. The society of mind[M]. New York: Simon & Schuster, 1986.

[9] BROOKS R A. Intelligence without representation[J]. Artificial intelligence, 1991, 47(1-3): 139-159.

[10] BRATMAN M E. Intention, plans, and practical reason[M]. Cambridge, MA: Harvard University Press, 1987.

[11] RAO A S, GEORGEFF M P. Modeling rational agents within a BDI-architecture[C]//Proceedings of the 2nd International Conference on Principles of Knowledge Representation and Reasoning. 1991: 473-484.

[12] RUMELHART D E, MCCLELLAND J L, PDP RESEARCH GROUP. Parallel distributed processing: explorations in the microstructure of cognition[M]. Cambridge, MA: MIT Press, 1986.

[13] SILVER D, HUANG A, MADDISON C J, ed. Mastering the game of Go with deep neural networks and tree search[J]. Nature, 2016, 529(7587): 484-489.
