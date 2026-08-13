# 第十五章 构建赛博小镇（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第十五章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter15/第十五章%20构建赛博小镇.md)
> 本章代码：`code/`（npx tsx 直接运行，mock 模式无需 API Key）

原书这一章把智能体技术与游戏引擎结合，构建了一个「赛博小镇」：玩家在像素风办公室里自由移动，与 NPC 自然对话，NPC 有自己的记忆、性格，并会因互动改变对玩家的好感度。原书采用 **Godot 游戏引擎 + FastAPI 后端 + HelloAgents 框架** 的分层架构。

TS 版做了两个关键改编：

1. **不移植 Godot 前端**（游戏引擎与 TS 教学无关），改为**终端文本模式**演示——小镇居民按时间步自主生活：制定计划、行动、感知、对话、记忆沉淀、关系变化；
2. 在移植原书「记忆系统 + 好感度系统 + 批量对话生成」的基础上，按任务要求引入 **Generative Agents（斯坦福 AI 小镇论文）的核心思想**——感知、记忆流、检索、规划，把原书的 3 个 NPC 扩展为 **5 位居民的真正多智能体模拟**。

本章你将学到：

- Generative Agents 论文如何让 NPC「活」起来：感知 → 记忆流 → 检索 → 规划 → 行动；
- **记忆系统三层架构**：感知记忆（观察流）→ 工作记忆（短期）→ 长期记忆（重要记忆沉淀 + 检索）；
- 零依赖的语义检索：中文分词 + 词袋向量 + 余弦相似度，替代原书的 Qdrant 向量数据库；
- **好感度系统**：五级划分、LLM/规则两种情感分析、好感度注入提示词改变对话语气；
- **批量模拟调度**：每天 6 个时间步，每日计划、批量背景台词（一次 LLM 调用生成全员）、居民两两对话。

## 15.1 Generative Agents：会「活」的智能体小镇

2023 年斯坦福大学的论文 *Generative Agents: Interactive Simulacra of Human Behavior* 提出了「生成式智能体」：25 个智能体生活在一个像素小镇里，自主起床、做饭、上班、社交、开派对。论文的核心是一个循环：

```
感知（perceive）→ 记忆流（memory stream）→ 检索（retrieve）→ 反思（reflect）→ 规划（plan）→ 行动（act）
```

- **记忆流**：智能体感知到的一切（看到、听到、做过）都作为一条「观察」存入记忆流，带时间戳；
- **检索**：做决策时从记忆流中检索相关记忆，评分公式 = **新近度（recency）+ 重要性（importance）+ 相关度（relevance）** 的加权和；
- **反思**：定期把低层观察抽象成高层见解（如「张三最近在追求小王」），再写回记忆流；
- **规划**：每天早上生成当天计划，再分解为具体行动。

原书赛博小镇的 NPC 系统（对话、两层记忆、好感度）本质上就是这个循环的一个子集。TS 版把它们整合为完整的时间步模拟：**每天开始生成计划 → 每个时段批量背景台词 → 居民行动 → 居民对话（检索记忆 + 好感度语气）→ 夜晚记忆沉淀**。

### 原书架构 vs TS 版对照

| 原书 | TS 版 | 说明 |
|------|-------|------|
| Godot 4.5 游戏前端 | 终端文本输出（`main.ts`） | 不移植游戏引擎，用日志演示同等逻辑 |
| FastAPI 后端（HTTP API） | 本地模拟引擎（`town.ts`） | 无 HTTP 层，直接跑多天模拟 |
| HelloAgents 框架 SimpleAgent | 项目核心库 `LlmClient` | 见第一/四章 |
| WorkingMemory + EpisodicMemory | 三层 MemoryStore | 融合论文「记忆流」，增加感知记忆层 |
| Qdrant 向量数据库检索 | TF 向量 + 余弦相似度（纯 TS） | 零依赖近似语义检索 |
| SQLite 持久化 | 内存数组 | 教学演示无需持久化 |
| 3 个 NPC（张三/李四/王五） | 5 位居民（+赵六/小兰） | 扩展后好感度矩阵、居民互动更丰富 |
| LLM 分析好感度（Analyzer Agent） | `chatJSON` 结构化输出 / 规则版 | 规则版可离线实跑 |
| 实时日志文件 | `TownEvent` 事件流 | 事件驱动渲染 |

## 15.2 快速运行

### 15.2.1 mock 模式（无需 API Key，强烈推荐先跑这个）

```bash
# 在仓库根目录
MOCK_LLM=1 npx tsx chapters/chapter15-cyber-town/code/main.ts --days 2

# 换随机种子看不同的小镇生活（默认 42）
MOCK_LLM=1 npx tsx chapters/chapter15-cyber-town/code/main.ts --days 3 --seed 7
```

没有 `.env` 时也会自动进入 mock 模式。输出节选：

```
==========================================================
 赛博小镇 · 文本模式多智能体模拟（TypeScript 版）
==========================================================
 模式：mock（内置脚本回复，无需 API Key）
 居民：张三(Python工程师)、李四(产品经理)、王五(UI设计师)、赵六(测试工程师)、小兰(前端工程师)
 时间：每天 6 个时段（08:00 早晨 / 10:00 上午 / 12:00 午餐 / 15:00 下午 / 18:00 傍晚 / 20:00 夜晚）

━━━ 第 1 天 ━━━
  [计划] 张三：08:00 到公司，列今天要修的 bug 清单 | 10:00 写多智能体框架的核心模块 | ...
【午餐 12:00】午餐时间，大家在休息放松，聊聊天或者看看手机
  [行动] 张三：和李四对接口需求
  [对话] 王五 ↔ 张三（回复前检索记忆 0 条）
    王五：中午吃什么？
    张三：（礼貌而疏远）楼下新开的面馆还不错，可以去试试。
【夜晚 20:00】夜晚时分，办公室安静下来，偶尔还有人在加班
  [对话] 李四 ↔ 赵六（回复前检索记忆 3 条）
    李四：要不要一起点个夜宵？
    赵六：（礼貌而疏远）中午一起？我知道有家馆子分量足。
  [好感] zhao_liu→li_si +2（友好问候），当前 12/100（陌生）
  [沉淀] 张三 新增长期记忆 5 条，共 5 条
  ── 第 1 天结束 ──
  [好感度矩阵] 张三 → 李四：10/100（陌生，互动 0 次） ...
```

注意几个细节：

- **（礼貌而疏远）** 是「陌生」好感度等级的语气前缀——好感度真的在影响对话；
- 「回复前检索记忆 3 条」——每次回复前都从记忆中检索了相关内容；
- 第 2 天以后会出现「说起来，我记得「听到王五说：……」」——居民在**引用几天前的长期记忆**；
- 每晚的「[沉淀]」把重要观察写入长期记忆，好感度矩阵逐日变化。

### 15.2.2 真实 LLM 模式（需要 .env 配置）

在仓库根目录创建 `.env`（参考第一章）：

```bash
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_API_KEY=sk-your-key-here
OPENAI_MODEL=deepseek-chat
```

```bash
npx tsx chapters/chapter15-cyber-town/code/main.ts --days 2
```

真实模式下：每日计划由 LLM 批量生成、背景台词一次调用生成全员（移植原书 batch_generator）、居民对话用各自角色提示词 + 好感度 + 记忆上下文实时生成。LLM 调用失败会自动退回脚本台词，模拟不会中断。

## 15.3 数据结构（types.ts）

```typescript
/** 好感度五级划分（原书 15.3.1） */
export type AffinityLevel = "陌生" | "熟悉" | "友好" | "亲密" | "挚友";

/** 记忆三层架构 */
export type MemoryType = "perceptual" | "working" | "longterm";

/** 模拟时间：第几天 + 当天第几个时段 */
export interface SimTime { day: number; slotIndex: number; }

/** 一条记忆：带时间戳与重要性，供检索评分 */
export interface Memory {
  id: number;
  type: MemoryType;
  content: string;
  importance: number;   // 0-1，越高越可能沉淀为长期记忆
  time: SimTime;        // 记忆发生时的模拟时间
  meta: MemoryMeta;     // speaker / kind / partner
}

/** 居民（Agent）的角色配置，对应原书 NPC_ROLES */
export interface ResidentConfig {
  id: string; name: string; role: string;
  location: string; activity: string;
  personality: string; expertise: string; style: string; hobbies: string;
}
```

原书 `NPC_ROLES` 中每位 NPC 的 title/location/activity/personality/expertise/style/hobbies 原样保留在 `DEFAULT_RESIDENTS`（`town.ts`）里；TS 版额外补充了 `Memory`（时间戳/重要性）、`PlanItem`（论文的每日计划）、`TownEvent`（事件流）等类型。

## 15.4 记忆系统：三层架构（memory.ts）

原书用 `WorkingMemory`（最近 10 条、2 小时过期）和 `EpisodicMemory`（SQLite + Qdrant 向量检索）两层记忆。TS 版融合论文的「记忆流」，实现为三层：

```
感知记忆（perceptual）──观察流：看到、听到、做过的一切，原始记录
        │  重要性 ≥ 阈值（默认 0.3，对应原书 importance_threshold）
        ▼
工作记忆（working）──────短期：容量 10 条（原书 working_memory_capacity）
        │  超过 TTL（默认 12 个时间步 ≈ 2 天）后清理，重要的沉淀
        ▼
长期记忆（longterm）─────持久：容量 100 条（原书 max_capacity），超容量淘汰
```

**检索评分**（论文公式的简化版，`memoryScore`）：

```
score = 0.4 × 新近度(decayFactor^ageSteps) + 0.3 × 重要性 + 0.3 × 相关度
```

其中 `decayFactor = 0.95` 对应原书 `decay_factor`；相关度 = `0.5 × 余弦相似度 + 0.5 × 关键词重合`。

**零依赖的「向量」检索**：原书用 Qdrant 做 embedding 语义检索，TS 版用词袋（TF）向量近似——中文按字符二元组分词（`tokenize`），每个词一个维度，两段文本的接近程度用余弦相似度度量：

```typescript
import { MemoryStore, tokenize, textToVector, cosineSimilarity } from "./memory.js";

tokenize("Python 框架");                  // ["python", "框架"]
const a = textToVector("我在研究多智能体框架");
cosineSimilarity(a, textToVector("我在研究多智能体框架")); // 1.0
cosineSimilarity(a, textToVector("今天中午吃了麻辣烫"));   // 0（无共同词）
```

**重要性**：论文用 LLM 给每条观察打 1-10 分；TS 版用关键词启发式近似（`estimateImportance`）——出现「决定/计划/约定/喜欢/明天」等词、含数字、内容较长都会加分。真实模式下也可以把这一步换成 `chatJSON` 让模型打分。

完整使用示例：

```typescript
import { MemoryStore } from "./memory.js";
import type { SimTime } from "./types.js";

const store = new MemoryStore({ slotsPerDay: 6 });   // 全部阈值使用原书默认值
store.perceive("我在工位区写代码", {}, { day: 1, slotIndex: 0 });
store.perceive("我决定明天和李四讨论接口方案", {}, { day: 1, slotIndex: 1 }); // 重要性高

// 一天结束时沉淀：重要观察 → 长期记忆，过期的丢弃
const { moved, evicted, forgotten } = store.consolidate({ day: 1, slotIndex: 5 });

// 检索 topK：更新、更重要、更相关的记忆排前面
const top = store.retrieve("接口方案讨论", 3, { now: { day: 2, slotIndex: 0 } });
```

记忆按居民隔离——每位居民一个独立的 `MemoryStore`，居民之间互不干扰（对应原书「记忆隔离」设计）。

## 15.5 好感度系统（affinity.ts）

原书 `relationship_manager.py` 的核心：量化 NPC 与玩家的关系，让回复随关系变化。TS 版把「NPC → 玩家」泛化为**任意两位居民之间的有向好感度**。

**五级划分**（原书 15.3.1）：

| 等级 | 分数 | 对话语气 |
|------|------|----------|
| 陌生 | 0-20 | 冷淡疏离，不太愿意多说，回答简短 |
| 熟悉 | 21-40 | 礼貌但略显生疏，回答简洁 |
| 友好 | 41-60 | 礼貌友善，正常交流，保持专业 |
| 亲密 | 61-80 | 友好热情，愿意多聊，会主动关心对方 |
| 挚友 | 81-100 | 非常热情友好，像老朋友一样亲切 |

**情感分析**决定每次对话后好感度变化多少。原书用一个 Analyzer Agent 输出 JSON `{should_change, change_amount, reason, sentiment}`；TS 版提供两种实现（`SentimentAnalyzer` 接口）：

```typescript
// 规则版（mock 模式 / 纯逻辑测试）：关键词判定，永远可用
ruleBasedSentiment("谢谢你，帮了大忙！", "不客气");
// → { change: 5, sentiment: "positive", reason: "赞美/感谢" }
ruleBasedSentiment("你这个设计太蠢了", "抱歉，我会改进的");
// → { change: -6, sentiment: "negative", reason: "态度不友好" }

// LLM 版（真实模式）：移植原书 analyzer 提示词，chatJSON 结构化输出
import { createLlmSentimentAnalyzer } from "./affinity.js";
const analyzer = createLlmSentimentAnalyzer(llm);  // 解析失败自动退回规则版
```

`AffinityManager.updateAffinity(judgeId, speakerId, speakerMessage, judgeReply)` 更新 judge 对 speaker 的好感（基于 speaker 的话——与原书「NPC 对玩家的好感基于玩家消息」一致），分数夹取在 0-100，并返回旧/新等级、变化原因、累计互动次数。

**好感度影响对话**（原书 15.3.3）：回复前把好感度上下文注入提示词——`buildAffinityContext` 生成「你与张三的关系：陌生（好感度 10/100）。对话风格：冷淡疏离……」；mock 模式则直接在台词前加语气前缀（（礼貌而疏远）/（微笑着）/（拍着对方肩膀，老朋友般）……），让关系变化肉眼可见。

## 15.6 对话系统

### 15.6.1 单次对话流程（移植 agents.py 的 chat()）

`town.ts` 的 `generateReply` + `conductConversation` 完整复刻原书 NPC 对话流程：

```
1. 检索相关记忆（topK=3，工作 + 长期）
2. 构建好感度上下文（等级 + 语气）
3. 生成回复：LLM 用「角色系统提示词（buildSystemPrompt，移植 create_system_prompt）
   + 好感度上下文 + 记忆上下文 + 当前对话」；mock 用脚本台词库
4. 更新好感度（listener 对 speaker）
5. 双方把对话写入工作记忆（重要性 0.5，与原书一致）
```

### 15.6.2 批量对话生成（移植 batch_generator.py）

原书发现「多个 NPC 并发调用 LLM 成本高、延迟大」，于是把多个 NPC 的台词合并成**一次 LLM 调用**批量生成（「预制菜」思路）。TS 版 `buildBatchPrompt` 原样移植其提示词结构（场景 + NPC 信息 + JSON 输出格式 + 示例），用 `chatJSON` 解析：

```typescript
const dialogues = await llm.chatJSON<Record<string, string>>({
  messages: [
    { role: "system", content: "你是一个游戏NPC对话生成器,擅长创作自然真实的办公室对话。" },
    { role: "user", content: buildBatchPrompt(residents, slot.context) },
  ],
});
```

每日计划同样批量生成（一次调用返回所有居民的 `{time, activity}` 列表）。批量生成失败时退回 mock 预设台词（对应原书 `preset_dialogues` 兜底），模拟永不中断。

## 15.7 小镇模拟引擎（town.ts）

`Town` 类按时间步推进模拟（每天 6 个时段，对应原书 batch_generator 的时间推断：清晨/上午/午餐/下午/傍晚/夜晚）：

```typescript
import { Town } from "./town.js";

const town = new Town({ llm, seed: 42 });   // llm 为 null 即 mock 模式
await town.runDays(3, render);               // render 渲染 TownEvent 事件流
```

每个时间步（`stepSlot`）依次执行：

1. **批量背景台词**：一次调用（或 mock 预设）生成全员当前时段的台词；
2. **感知**：每位居民随机听到另一位居民的话，写入感知记忆；
3. **行动**：按每日计划执行当前时段活动（如「和李四对接口需求」），写入感知记忆；
4. **对话**：上午/午餐/傍晚各安排一对居民聊天（夜晚 50% 概率），话题按时段从话题池抽取（「中午吃什么？」「接口文档定稿了吗？」……）；
5. **沉淀**：夜晚收尾时 `consolidate()` 把重要记忆写入长期记忆。

每天结束输出**好感度矩阵**（20 个有向关系）与**记忆概况**（感知/工作/长期条数 + 最新沉淀的代表记忆）。

其他设计：

- **可复现**：内置 mulberry32 伪随机数生成器，`--seed` 固定后每次运行结果一致；
- **mock 模式**：`MOCK_LLM=1` 或缺少 `.env` 时，全部对话/计划/背景台词来自内置脚本（按角色 × 话题关键词匹配的台词库 + 好感度语气前缀 + 长期记忆引用），完整跑多天模拟零 API 调用；
- **容错**：真实模式下任何 LLM 调用失败都会退回 mock 台词，保证模拟流程不中断。

## 15.8 测试

```bash
npx vitest run chapters/chapter15-cyber-town
```

`code/memory-affinity.test.ts`（19 个用例，全部纯逻辑，无需 API Key）覆盖：

- **记忆检索**：分词/余弦相似度/关键词重合、topK 按关键词返回相关记忆、重要性可压过时间新近度（论文评分公式）、感知记忆沉淀阈值、工作记忆容量与 TTL、长期记忆容量淘汰；
- **好感度**：规则情感分析三态、五级划分与语气、更新/夹取上下限/等级跃迁/互动计数、按方向与对象隔离、LLM 版分析器（mock fetch 验证 JSON 解析与失败回退）。

## 15.9 与原书的差异

| 项目 | 原书 | 本章 TS 版 |
|------|------|-----------|
| 游戏引擎 | Godot 4.5（场景/玩家/NPC/对话 UI） | 不移植，终端文本模式演示 |
| 后端 | FastAPI HTTP 服务 | 本地 `Town` 模拟引擎，直接跑 N 天 |
| 智能体 | HelloAgents 框架 SimpleAgent | 项目核心库 `LlmClient`（原生 fetch） |
| 记忆 | 两层（工作 + 情景），Qdrant 向量检索 | 三层（感知 + 工作 + 长期），TF 向量余弦检索 |
| 存储 | SQLite + Qdrant 持久化 | 内存数组（教学演示） |
| NPC | 张三/李四/王五 | 原 3 人 + 扩展赵六（测试）、小兰（前端）共 5 位居民 |
| 好感度分析 | 仅 LLM Analyzer Agent | LLM 版（chatJSON）+ 规则版（可离线）双实现 |
| 对话对象 | 玩家 ↔ NPC | 居民 ↔ 居民（有向好感度矩阵） |
| 模拟 | 后台每 5 分钟更新背景对话 | 时间步推进（每天 6 时段）+ 每日计划（论文） |
| 情感分析微调 | 无 | 回复中的道歉/开心会对好感度 ±1（TS 扩展） |

## 15.10 本章小结与扩展方向

- **记忆是智能体的根基**：三层记忆（感知流 → 工作 → 长期）+「新近度 × 重要性 × 相关度」检索评分，让居民能引用几天前的对话；
- **好感度让关系可见**：五级划分、情感分析自动调分、语气注入提示词，从「（礼貌而疏远）」到「（老朋友般）」；
- **批量生成是成本优化的关键**：一次调用生成全员台词（原书 batch_generator 思想），失败自动兜底；
- **时间步调度**把多个智能体组织成「活着的小镇」：计划 → 行动 → 观察 → 对话 → 沉淀。

原书 15.7.2 的扩展方向同样适用于 TS 版：任务系统（好感度达标后触发）、情感系统（情绪影响回复）、动态事件（生日派对）、更大的世界（多个场景）。此外论文还有两个本章未实现、适合作为练习的机制：**反思（reflect）**——每天结束用 LLM 把低层观察抽象成高层见解写回记忆流；**检索时的对话对象过滤**——检索时优先返回与当前对话对象相关的记忆。感兴趣可以试着给 `MemoryStore` 和 `Town` 加上。

**下一章预告**：第十六章将进入毕业设计——用单智能体与多智能体构造通用智能体，把你前面 15 章学到的所有能力整合起来。
