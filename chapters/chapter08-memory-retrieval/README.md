# 第八章 记忆与检索（TypeScript 版）

> 原书章节：[datawhalechina/hello-agents 第八章](https://github.com/datawhalechina/hello-agents/blob/main/docs/chapter8/第八章%20记忆与检索.md)
> 本章代码：`code/`（npx tsx 直接运行，测试用 vitest）

前面的章节里，我们的智能体已经会思考、会规划、会用工具——但它**没有记忆**。每次调用都是独立的：它记不住你的名字，也查不到文档里的知识。本章为智能体补上两个核心能力：

1. **记忆系统（Memory System）**：记住对话中的人和事，把重要的短期信息沉淀为长期记忆；
2. **检索增强生成（RAG）**：从外部知识库检索相关内容，注入提示词后再生成，克服模型内置知识的局限。

## 8.1 从认知科学到智能体记忆

### 8.1.1 人类记忆的三种类型

认知心理学（Atkinson & Shiffrin, 1968）把人类记忆分为三个层次，智能体记忆系统的设计正是它的工程映射：

| 类型 | 持续时间 | 容量 | 在智能体中的对应 |
|------|---------|------|----------------|
| **感觉记忆（Sensory）** | 0.5–3 秒 | 巨大 | 单次输入原文（工具结果、原始消息） |
| **工作记忆（Working）** | 15–30 秒 | 7±2 项 | 当前会话上下文，有限容量 + TTL |
| **长期记忆（Long-term）** | 可达终生 | 几乎无限 | 持久化的用户画像、经验、领域知识 |

### 8.1.2 为什么智能体需要记忆与 RAG

基于 LLM 的智能体有两个根本局限：

**局限一：无状态导致的对话遗忘。** 模型每次调用都是独立计算，不会自动记住上一次对话。第七章的 `SimpleAgent` 只把历史暂存在当前实例里——重启即失忆，也不能检索、遗忘、整合。记忆系统解决「记住」的问题。

**局限二：内置知识的局限。** 模型知识来自训练数据：有截止时间（时效性差）、领域深度不足、事实可能出错（幻觉）、答案不可溯源。RAG 解决「知道」的问题：生成前先从外部知识库检索，把检索结果作为上下文交给模型。

## 8.2 工作记忆：有限容量 + 衰减 + 淘汰

工作记忆是记忆系统中最活跃的部分，负责当前会话的临时信息。设计要点（对应原书 `memory/types/working.py`）：

- **有限容量**：默认 50 条，超出后淘汰「优先级最低」的记忆（重要性最小，同分取最旧）；
- **TTL 自动清理**：默认 60 分钟，过期自动删除；
- **混合词法检索**：TF-IDF 词项权重相似度（0.7）+ 关键词匹配（0.3），再乘时间衰减与重要性权重。

评分公式（与原书一致）：

```
finalScore = baseRelevance × timeDecay × (0.8 + importance × 0.4)
timeDecay  = max(0.1, exp(-0.1 × ageHours / 24))    // 指数衰减，模拟遗忘曲线
```

`code/working-memory.ts` 是完整实现，纯本地可运行：

```typescript
import { WorkingMemory } from "./working-memory.js";

const wm = new WorkingMemory({ maxCapacity: 50, ttlMs: 60 * 60_000 });

wm.add("用户张三是一名 Python 开发者", 0.9);   // 添加：内容 + 重要性 0..1
wm.add("今天午饭吃了面", 0.2);                  // 琐碎信息，重要性低

const results = wm.retrieve("用户的职业", 3);  // 混合检索
// results[0].finalScore / vectorScore / keywordScore / timeDecay —— 评分明细可解释

wm.forget("importance_based", { threshold: 0.3 }); // 遗忘策略：重要性/时间/容量
```

运行并观察淘汰、检索排序、时间衰减与三种遗忘策略：

```bash
npx tsx chapters/chapter08-memory-retrieval/code/working-memory.ts
```

```
1. 容量管理：容量 3 条，加入第 4 条时淘汰重要性最低的
   被淘汰：琐碎：今天午饭吃了面（重要性 0.2）

2. 混合检索：TF-IDF(0.7) + 关键词(0.3) × 时间衰减 × 重要性权重
   查询: "Python编程"
  1. [0.6323] Python是一种高级编程语言，语法简洁清晰
     向量=0.3780 关键词=1.0000 时间衰减=1.0000 重要性=0.80

3. 时间衰减：两条内容相关度相同的记忆，较新的排前面
  1. [0.7290] 学习Transformer架构的基本原理      ← 时间衰减=1.0000
  2. [0.3329] 学习注意力机制的原理                ← 时间衰减=0.8187（48 小时前）

4. 遗忘策略
   importance_based（阈值 0.3）删除 2 条 → 剩余：高价值记忆 A、40分钟前的旧记忆 D
   time_based（超过 30 分钟）删除 1 条 → 剩余：高价值记忆 A
```

## 8.3 记忆整合：把重要信息沉淀为长期记忆

原书的 `consolidate` 是按重要性阈值做「类型转换」（working → episodic/semantic）。现代实践（Mem0 等）更进一步，`code/memory-consolidation.ts` 实现了 **Mem0 式整合**四步：

```
对话记录 ──①提取──▶ 重要事实 ──②过滤──▶ 达标事实 ──③去重/合并──▶ 长期记忆存储
              (LLM 提炼)      (重要性阈值)    (相似度比对)        (语义可检索)
```

- **① 提取**：`LlmFactExtractor` 用 `LlmClient.chatJSON` 让模型只输出结构化 JSON（偏好/个人信息/决定/知识），**需要 API key**；
- **② 过滤**：`consolidateFacts` 丢弃重要性低于阈值（默认 0.5）的事实；
- **③ 去重**：`LongTermMemoryStore.add` 用哈希嵌入做相似度比对——几乎相同 → 判重（只提升重要性）；高度相似 → 合并（保留更重要表述）；否则新增；
- **④ 沉淀**：事实进入长期存储，支持语义检索。

```typescript
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import {
  LlmFactExtractor, LongTermMemoryStore, consolidateFacts,
} from "./memory-consolidation.js";

loadEnvFile();
const llm = new LlmClient(configFromEnv());           // 需要 API key
const extractor = new LlmFactExtractor(llm);

const facts = await extractor.extract(conversation);  // ① LLM 提炼
const store = new LongTermMemoryStore();
const outcomes = consolidateFacts(facts, store, 0.5); // ②③④ 过滤+去重+沉淀
```

**本地 mock 模式**（无需 API key）：`FakeFactExtractor` 模拟 LLM 提炼结果，让「过滤 → 去重 → 存储」核心逻辑可以实跑验证——这正体现了把 LLM 依赖隔离在接口后面、核心逻辑可测试的工程习惯：

```bash
npx tsx chapters/chapter08-memory-retrieval/code/memory-consolidation.ts
```

```
整合过程：
   ✅新增 用户张三是一名 Python 开发者
   ✅新增 用户正在学习 TypeScript
   ✅新增 用户用 React 做前端开发
   ✅新增 用户公司下个月迁移到微服务架构
   ✅新增 用户下周三有 RAG 主题技术分享
   ⏭️跳过 用户周末喜欢爬山（重要性 0.40 低于阈值 0.5）
   ♻️判重 用户张三是一名 Python 开发者        ← 重复事实不新增，重要性提升到 0.95
   🔀合并 用户张三是一名 Python 开发者        ← 相似事实合并

   长期记忆共 5 条（检索 "Python 开发者" → 0.5774 命中职业信息）
```

配置 `.env` 后，同一个文件会自动追加「真实 LLM 模式」，用模型从示例对话中提炼事实。

## 8.4 RAG：检索增强生成

### 8.4.1 什么是 RAG

**检索**：从知识库查询相关内容；**增强**：把检索结果注入提示词；**生成**：模型基于资料作答。流程分两大阶段：

- **数据准备**：文档加载 → 文本切分 → 向量化 → 存入可检索索引；
- **查询生成**：提问 → 检索 topK → 注入 Prompt → LLM 生成答案。

RAG 经历了三代演进：朴素 RAG（TF-IDF/BM25 关键词检索）→ 高级 RAG（稠密向量语义检索 + 重排序）→ 模块化 RAG（混合检索、多查询扩展 MQE、假设文档嵌入 HyDE）。

### 8.4.2 文档加载与智能切分

原书用微软 MarkItDown 把 PDF/Word/图片等任意格式统一转成 Markdown；TS 版**只处理文本/Markdown**（零依赖约束，PDF 解析请自行引入工具后复用同样的切分逻辑）。切分分两步（`code/rag-pipeline.ts` 纯函数，对应原书 `_split_paragraphs_with_headings` / `_chunk_paragraphs`）：

1. **标题感知段落切分**：以 `# / ## / ###` 标题行与空行为边界切段，维护「标题路径」（如 `人工智能发展史 > 第二阶段 > 神经网络的回归`）供溯源；
2. **Token 预算分块**：按中英文混合估算（CJK 每字 1 token，其余按词）把段落合并成块，块间保留重叠以保持上下文连续。

```typescript
import { splitMarkdownByHeadings, chunkParagraphs } from "./rag-pipeline.js";

const paragraphs = splitMarkdownByHeadings(markdown);
// [{ content, headingPath: "人工智能发展史 > 引言", start, end }, ...]
const chunks = chunkParagraphs(paragraphs, 300, 60);
// 每块 ≤ 300 tokens，相邻块重叠 60 tokens
```

### 8.4.3 向量化与相似度检索

`code/vector-search.ts` 提供两种嵌入方案，统一实现 `TextEmbedder` 接口：

- **LocalHashEmbedder（零依赖教学版）**：词袋 + 哈希桶（hashing trick）——分词后每个词项哈希到固定维度的一个桶、按符号累加、L2 归一化。共享词项越多余弦相似度越高，用于演示「文本 → 向量 → 相似度 → topK」的检索原理；
- **RemoteEmbedder（生产版）**：调用 OpenAI 兼容的 `/embeddings` 端点（**需要 API key**，模型名由 `EMBED_MODEL` 环境变量指定，默认 `text-embedding-3-small`）。

原书提供百炼 API / 本地 sentence-transformers / TF-IDF 三种方案；TS 版用哈希嵌入做本地演示、OpenAI 兼容 API 做真实检索，同样的替换思路。

```typescript
import { LocalHashEmbedder, VectorIndex, cosineSimilarity } from "./vector-search.js";

const index = new VectorIndex(new LocalHashEmbedder(256));
await index.add("py", "Python是一种高级编程语言，语法简洁");
await index.add("ml", "机器学习是人工智能的重要分支");

const hits = await index.search("Python 编程", 2); // 余弦相似度 + topK
```

```bash
npx tsx chapters/chapter08-memory-retrieval/code/vector-search.ts
```

```
1. 嵌入演示：维度 = 256
   "机器学习" vs "机器学习是人工智能的分支" 相似度 = 0.5222
   "机器学习" vs "今天天气不错"             相似度 = 0.0000

2. 已建索引 3 条文档
   查询: "机器学习的类型有哪些"
     [0.3333] (ml) 机器学习是人工智能的重要分支，包括监督学习、无监督学习和强化学习三种类型...
     [0.0899] (rag) RAG（检索增强生成）是一种结合信息检索和文本生成的技术...
     [0.0000] (python) Python是一种高级编程语言...
```

### 8.4.4 完整 RAG 管线

`code/rag-pipeline.ts` 的 `RagPipeline` 把四步串起来（对应原书 `create_rag_pipeline`）：

```typescript
import { RagPipeline } from "./rag-pipeline.js";
import { LocalHashEmbedder } from "./vector-search.js";

const pipeline = new RagPipeline({
  embedder: new LocalHashEmbedder(256),  // 演示用；生产换 RemoteEmbedder
  llm,                                    // 可选：ask() 需要（.env 配置）
  chunkTokens: 300, overlapTokens: 60,
});

await pipeline.addDocument(markdown, "ai_history");     // 切分 → 向量化 → 索引
const hits = await pipeline.search("图灵测试是什么", 4); // 检索
const { answer, sources } = await pipeline.ask("图灵测试是什么"); // 增强生成（需要 key）
```

本地演示（切分 + 哈希嵌入检索 + 扩展检索合并，无需 key）：

```bash
npx tsx chapters/chapter08-memory-retrieval/code/rag-pipeline.ts
```

```
1. 文档加载与切分（chunkTokens=120, overlapTokens=30）
   标题感知切分 → 13 个段落，前 3 个：
     [人工智能发展史 > 引言] 人工智能（Artificial Intelligence, ...
     [人工智能发展史 > 第一阶段：符号主义时代（1950s-1980s） > 起源与发展] 1950年，阿兰·图灵...
   分块完成 → 5 个块（块间重叠 30 tokens 保持上下文连续）
   {"documents":1,"chunks":5}

2. 基础向量检索（本地哈希嵌入）
   查询: "图灵测试是什么"
     1. [0.1231] ai_history#0 （章节：人工智能发展史 > 第一阶段：… > 起源与发展）
        人工智能（Artificial Intelligence, AI）的发展历程可以追溯到20世纪50年代...
   查询: "反向传播算法"
     1. [0.2104] ai_history#1 （章节：…连接主义复兴 > 神经网络的回归）  ← 重叠使相关段落被相邻块覆盖
     2. [0.2050] ai_history#2 （章节：…深度学习革命 > 深度学习的兴起）
        1986年，Rumelhart等人重新发现了反向传播算法...
```

### 8.4.5 高级检索：MQE 与 HyDE

用户提问与文档表述常有「用词差异」，基础检索可能漏召回。原书实现两种互补策略：

- **MQE 多查询扩展**：让 LLM 生成 n 个语义等价的查询并行检索——`expandQueriesWithLlm`（需要 key）；
- **HyDE 假设文档嵌入**：让 LLM 先写一段「假设答案」，用答案去检索——答案与文档同为陈述句，语义空间更接近——`generateHypotheticalDocWithLlm`（需要 key）。

两种策略共用 `mergeExpandedSearch`（纯函数）：对多个查询分别检索 → 按 id 去重（保留最高分）→ 合并排序取 topK。「扩展-检索-合并」逻辑本身不需要 LLM，本地演示用手写扩展查询实跑验证（见上面运行输出的第 3 节）。

## 8.5 记忆与 RAG 结合：智能文档问答助手

原书 8.4 用 MemoryTool + RAGTool 构建了 Gradio 文档问答助手。核心设计在 TS 版中同样成立：

- **RAG 负责「文档知识」**：检索结果注入提示词生成答案，并附来源；
- **记忆负责「交互历史」**：问题写入工作记忆、问答事件写入长期记忆（原书的情景记忆），支持「我之前问过什么」；
- **智能路由**：询问知识库内容走 RAG；询问用户偏好/历史走记忆检索；两者结合时先检索记忆中的相关上下文，再检索文档。

用本章积木即可组装（伪代码）：

```typescript
const pipeline = new RagPipeline({ embedder, llm });
const store = new LongTermMemoryStore();
const wm = new WorkingMemory();

async function ask(question: string) {
  wm.add(`提问: ${question}`, 0.6);                    // 问题进入工作记忆
  const { answer, sources } = await pipeline.ask(question); // RAG 回答
  consolidateFacts([{ content: `用户询问过: ${question}`, importance: 0.7 }], store); // 沉淀
  return answer;
}
```

## 8.6 运行指南

```bash
# 类型检查（全仓库，本章代码 0 错误）
npx tsc --noEmit

# 本地示例（均无需 API key）
npx tsx chapters/chapter08-memory-retrieval/code/working-memory.ts       # 工作记忆
npx tsx chapters/chapter08-memory-retrieval/code/memory-consolidation.ts # 记忆整合（mock 模式 + 可选 LLM 模式）
npx tsx chapters/chapter08-memory-retrieval/code/vector-search.ts        # 向量检索
npx tsx chapters/chapter08-memory-retrieval/code/rag-pipeline.ts         # RAG 管线（本地部分 + 可选远端问答）

# 测试（18 个用例，无需 API key）
npx vitest run chapters/chapter08-memory-retrieval
```

**需要 API key 的部分**（在项目根目录 `.env` 配置，格式同第四章）：

| 文件 | 需要 key 的功能 | 环境变量 |
|------|----------------|---------|
| memory-consolidation.ts | 真实 LLM 提炼事实 | `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL` |
| rag-pipeline.ts | 远端问答 + MQE/HyDE | 同上 + 可选 `EMBED_MODEL`（嵌入模型，默认 text-embedding-3-small） |
| vector-search.ts | `RemoteEmbedder`（未在 main 中调用） | `EMBED_MODEL` |

> 注意：部分 OpenAI 兼容服务（如 DeepSeek）不提供 `/embeddings` 端点，使用 RAG 远端模式时请选用支持嵌入的服务商（如 OpenAI / Qwen DashScope 兼容端点）。

## 8.7 与原书的差异

| 原书（Python） | TS 版 | 原因 |
|---------------|-------|------|
| Qdrant / Neo4j / SQLite 存储 | 内存存储（`VectorIndex` / `LongTermMemoryStore`） | 零依赖约束；检索语义一致，换真实向量库时接口不变 |
| 百炼 API / sentence-transformers / TF-IDF 嵌入 | 哈希嵌入（本地）+ OpenAI 兼容 `/embeddings`（远端） | 同上；保留「本地演示 + 远端生产」的分层思路 |
| MarkItDown 多格式解析 | 只处理文本/Markdown | MarkItDown 无 JS 等价零依赖方案；切分逻辑完整可复用 |
| spaCy 中英文实体提取 | 未实现 | 实体/图谱属于语义记忆范围，本章聚焦工作记忆 + 整合 + RAG |
| consolidate 类型转换 | Mem0 式提炼-去重-沉淀 | 任务要求；README 8.3 说明了两种整合思想的关系 |
| Gradio Web 应用 | 未实现（给出组装伪代码） | 本项目以命令行教学示例为主 |

## 8.8 本章小结

- 智能体记忆三层：感觉记忆（原始输入）→ 工作记忆（有限容量 + TTL + 淘汰）→ 长期记忆（整合沉淀）；
- 工作记忆评分 = 相关性 × 指数时间衰减 × 重要性权重，遗忘有重要性/时间/容量三种策略；
- 记忆整合（Mem0 式）= LLM 提炼 → 重要性过滤 → 相似度去重/合并 → 长期沉淀；把 LLM 隔离在接口后，核心逻辑可本地测试；
- RAG 五步：加载 → 标题感知切分 → 向量化 → 余弦 topK → 注入提示词增强生成；
- MQE/HyDE 解决查询-文档用词差异，「扩展-检索-合并」逻辑与 LLM 解耦；
- 记忆管「对话历史」，RAG 管「外部知识」，两者组合才是完整的智能问答助手。

**思考题**：① 如何设计一个「智能遗忘」策略，综合重要性、访问频率与时间衰减加权评分？② 哈希嵌入与真实嵌入的检索质量差距在哪？用同一个知识库对比两种 embedder 的 topK 命中率。③ 把本章 `LongTermMemoryStore` 的去重阈值调低/调高，观察判重与合并行为如何变化——这对应生产环境中的哪个权衡？
