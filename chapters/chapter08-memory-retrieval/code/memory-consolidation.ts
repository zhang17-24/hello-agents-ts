/**
 * 第 8 章：记忆整合（对应原书 06_Memory_Consolidation_Demo.py，采用 Mem0 式整合流程）
 *
 * 整合（consolidation）把「当前对话」中的短期信息提炼为长期记忆，流程：
 *   1. 提取（extract）  ：LLM 从对话中提炼值得长期保存的事实（偏好/个人信息/决定/知识）；
 *   2. 过滤（filter）   ：重要性低于阈值的事实丢弃（对应原书 importance_threshold）；
 *   3. 去重（dedup）    ：与长期记忆中已有事实做相似度比对——几乎相同则跳过，
 *                         高度相似则合并（保留更重要者，提升重要性）；
 *   4. 沉淀（store）    ：新事实写入长期记忆存储。
 *
 * 运行模式：
 *   - 本地 mock 模式（无需 API key，默认）：用 FakeFactExtractor 演示
 *     提取→过滤→去重→存储的完整核心逻辑，可实跑；
 *   - 真实 LLM 模式（需要 .env）：用 LlmFactExtractor + LlmClient 从真实对话提炼。
 *
 * 运行：npx tsx chapters/chapter08-memory-retrieval/code/memory-consolidation.ts
 */
import { LlmClient, configFromEnv, loadEnvFile } from "../../../src/index.js";
import { clamp01 } from "./text-utils.js";
import { LocalHashEmbedder, cosineSimilarity } from "./vector-search.js";

/** 从对话中提炼出的一条事实（LLM 结构化输出的字段） */
export interface ExtractedFact {
  content: string;
  /** 重要性 0..1 */
  importance: number;
  /** 分类：user_preference | personal_info | knowledge | decision 等 */
  category?: string;
}

/** 长期记忆存储中的一条事实 */
export interface StoredFact extends ExtractedFact {
  id: string;
  createdAt: number;
}

/** 添加结果状态 */
export type AddStatus = "added" | "duplicate" | "merged";

/**
 * 长期记忆存储：内存实现 + 哈希嵌入相似度去重。
 * 原书用 SQLite + Qdrant + Neo4j 持久化；TS 教学版用内存存储演示
 * 「去重/合并/检索」的核心逻辑，换真实向量数据库时接口不变。
 */
export class LongTermMemoryStore {
  private entries: Array<{ fact: StoredFact; vector: Float64Array }> = [];
  private readonly embedder: LocalHashEmbedder;
  private readonly dedupThreshold: number;
  private readonly dupThreshold: number;
  private seq = 1;

  constructor(options: { dedupThreshold?: number; dupThreshold?: number; dim?: number } = {}) {
    this.dedupThreshold = options.dedupThreshold ?? 0.8; // 达到则视为同一事实（合并/去重）
    this.dupThreshold = options.dupThreshold ?? 0.97; // 几乎完全相同才直接判重
    this.embedder = new LocalHashEmbedder(options.dim ?? 256);
  }

  /**
   * 添加事实（Mem0 式 add/update）：
   *   - 与已有事实最相似度 >= dupThreshold  → 判重：只提升重要性，不新增；
   *   - >= dedupThreshold（但 < dupThreshold）→ 合并：保留更重要表述，重要性取大；
   *   - 否则新增。
   */
  add(fact: ExtractedFact): { status: AddStatus; fact: StoredFact } {
    const vector = this.embedder.embedSync(fact.content);

    let best: { index: number; sim: number } | null = null;
    for (let i = 0; i < this.entries.length; i++) {
      const sim = cosineSimilarity(vector, this.entries[i]!.vector);
      if (!best || sim > best.sim) {
        best = { index: i, sim };
      }
    }

    if (best && best.sim >= this.dedupThreshold) {
      const entry = this.entries[best.index]!;
      if (best.sim >= this.dupThreshold) {
        // 判重：内容几乎一致，提升重要性即可
        entry.fact.importance = Math.max(entry.fact.importance, fact.importance);
        return { status: "duplicate", fact: entry.fact };
      }
      // 合并：保留更重要的表述，重要性取大，时间戳刷新
      const keepContent =
        fact.importance > entry.fact.importance ? fact.content : entry.fact.content;
      entry.fact.content = keepContent;
      entry.fact.importance = Math.max(entry.fact.importance, fact.importance);
      entry.fact.category = fact.category ?? entry.fact.category;
      entry.fact.createdAt = Date.now();
      entry.vector = this.embedder.embedSync(entry.fact.content);
      return { status: "merged", fact: entry.fact };
    }

    const stored: StoredFact = {
      content: fact.content,
      importance: clamp01(fact.importance),
      category: fact.category,
      id: `ltm_${(this.seq++).toString(36)}`,
      createdAt: Date.now(),
    };
    this.entries.push({ fact: stored, vector });
    return { status: "added", fact: stored };
  }

  /** 语义检索：余弦相似度排序（生产可换向量数据库） */
  search(query: string, limit = 5): Array<{ fact: StoredFact; score: number }> {
    const qvec = this.embedder.embedSync(query);
    return this.entries
      .map((e) => ({ fact: e.fact, score: cosineSimilarity(qvec, e.vector) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, limit));
  }

  size(): number {
    return this.entries.length;
  }

  all(): readonly StoredFact[] {
    return this.entries.map((e) => e.fact);
  }
}

/** 事实提取器接口：本地 mock 与真实 LLM 实现互换 */
export interface FactExtractor {
  extract(conversation: string): Promise<ExtractedFact[]>;
}

/**
 * LLM 事实提取器（Mem0 式提示词，需要 API key）：
 * 用 chatJSON 让模型只输出结构化 JSON，避免正则解析自由文本。
 */
export class LlmFactExtractor implements FactExtractor {
  private readonly llm: LlmClient;
  private readonly minImportance: number;

  constructor(llm: LlmClient, minImportance = 0.5) {
    this.llm = llm;
    this.minImportance = minImportance;
  }

  async extract(conversation: string): Promise<ExtractedFact[]> {
    const systemPrompt = [
      "你是记忆整合器（Mem0 式）。从对话中提炼值得沉淀到长期记忆的重要事实。",
      "只提取：用户偏好、个人信息、重要决定、可复用的领域知识。忽略寒暄与琐碎内容。",
      "只输出 JSON，格式：",
      '{"facts":[{"content":"事实描述","importance":0.0到1.0的数字,"category":"user_preference|personal_info|knowledge|decision"}]}',
    ].join("\n");

    const res = await this.llm.chatJSON<{
      facts?: Array<{ content?: string; importance?: number; category?: string }>;
    }>({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: `对话内容：\n${conversation}` },
      ],
      temperature: 0.1,
    });

    const facts: ExtractedFact[] = [];
    for (const f of res.facts ?? []) {
      const content = f.content?.trim();
      if (!content) continue;
      facts.push({
        content,
        importance: clamp01(f.importance ?? 0.5),
        category: f.category,
      });
    }
    // 提取阶段先按重要性粗筛一次，避免琐碎事实进入后续流程
    return facts.filter((f) => f.importance >= this.minImportance);
  }
}

/**
 * 本地 mock 提取器（教学演示与测试用）：
 * 返回预先准备好的「事实清单」，模拟 LLM 提炼结果，
 * 让整合核心逻辑（过滤/去重/存储）无需 API key 即可实跑验证。
 */
export class FakeFactExtractor implements FactExtractor {
  private readonly facts: ExtractedFact[];

  constructor(facts: ExtractedFact[]) {
    this.facts = facts;
  }

  async extract(_conversation: string): Promise<ExtractedFact[]> {
    return this.facts;
  }
}

/** 单条事实的整合结果 */
export interface ConsolidationOutcome {
  fact: ExtractedFact;
  status: AddStatus | "skipped";
  reason?: string;
}

/**
 * 整合核心（纯函数，可独立测试）：
 * 重要性过滤 + 去重/合并 + 沉淀到长期记忆存储。
 * 对应原书 consolidate（working → episodic 阈值转换）的 Mem0 式实现：
 * 原书按重要性阈值做「类型转换」，Mem0 更进一步——先让 LLM 提炼，
 * 再做相似度去重，最后才沉淀。
 */
export function consolidateFacts(
  facts: ExtractedFact[],
  store: LongTermMemoryStore,
  minImportance = 0.5,
): ConsolidationOutcome[] {
  return facts.map((fact) => {
    if (fact.importance < minImportance) {
      return {
        fact,
        status: "skipped",
        reason: `重要性 ${fact.importance.toFixed(2)} 低于阈值 ${minImportance}`,
      };
    }
    const res = store.add(fact);
    return { fact: res.fact, status: res.status };
  });
}

/** 示例对话（演示用） */
const SAMPLE_CONVERSATION = [
  "用户：你好！我是张三，一名 Python 开发者，目前正在学习 TypeScript。",
  "助手：你好张三！TypeScript 的类型系统对 Python 开发者很友好。",
  "用户：我平时用 React 做前端，周末喜欢爬山。对了，我们公司下个月要迁移到微服务架构。",
  "助手：微服务迁移是个大工程，建议先从无状态服务开始拆分。",
  "用户：好的。另外我下周三有个技术分享，主题是 RAG 检索增强生成。",
].join("\n");

/** 模拟 LLM 从上述对话中提炼出的事实（含低重要性与重复项，用于演示过滤与去重） */
const FAKE_FACTS: ExtractedFact[] = [
  { content: "用户张三是一名 Python 开发者", importance: 0.9, category: "personal_info" },
  { content: "用户正在学习 TypeScript", importance: 0.7, category: "personal_info" },
  { content: "用户用 React 做前端开发", importance: 0.8, category: "user_preference" },
  { content: "用户公司下个月迁移到微服务架构", importance: 0.85, category: "decision" },
  { content: "用户下周三有 RAG 主题技术分享", importance: 0.6, category: "decision" },
  { content: "用户周末喜欢爬山", importance: 0.4, category: "user_preference" },
  // 与第 1 条几乎相同 → 判重
  { content: "用户张三是一名 Python 开发者", importance: 0.95, category: "personal_info" },
  // 与第 1 条高度相似 → 合并（补充了「后端方向」）
  { content: "用户张三是一名 Python 开发者（后端方向）", importance: 0.75, category: "personal_info" },
];

function printStore(store: LongTermMemoryStore): void {
  console.log(`   长期记忆共 ${store.size()} 条：`);
  for (const f of store.all()) {
    console.log(`     [${f.category ?? "-"}] (${f.importance.toFixed(2)}) ${f.content}`);
  }
}

/** 本地 mock 演示：整合核心逻辑（提取→过滤→去重→存储），无需 API key */
async function runLocalDemo(): Promise<void> {
  console.log("\n--- 本地 mock 模式（无需 API key）---");
  console.log("模拟 LLM 提炼结果（含 1 条低重要性、1 条重复、1 条相似）\n");

  const extractor = new FakeFactExtractor(FAKE_FACTS);
  const facts = await extractor.extract(SAMPLE_CONVERSATION);

  const store = new LongTermMemoryStore();
  console.log("整合过程：");
  const outcomes = consolidateFacts(facts, store, 0.5);
  for (const o of outcomes) {
    const tag = { added: "✅新增", duplicate: "♻️判重", merged: "🔀合并", skipped: "⏭️跳过" }[o.status];
    const reason = o.reason ? `（${o.reason}）` : "";
    console.log(`   ${tag} ${o.fact.content}${reason}`);
  }

  console.log();
  printStore(store);

  console.log("\n   检索测试：");
  for (const q of ["Python 开发者", "微服务架构"]) {
    const hits = store.search(q, 2);
    console.log(`   查询 "${q}"：`);
    for (const h of hits) {
      console.log(`     [${h.score.toFixed(4)}] ${h.fact.content}`);
    }
  }
}

/** 真实 LLM 模式：需要 .env 配置（OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL） */
async function runLlmDemo(): Promise<void> {
  console.log("\n--- 真实 LLM 模式 ---");
  try {
    loadEnvFile();
    const llm = new LlmClient(configFromEnv());
    const extractor = new LlmFactExtractor(llm);
    const store = new LongTermMemoryStore();

    console.log("对话内容：\n" + SAMPLE_CONVERSATION + "\n");
    const facts = await extractor.extract(SAMPLE_CONVERSATION);
    console.log("LLM 提炼出的事实：");
    for (const f of facts) {
      console.log(`   [${f.category ?? "-"}] (${f.importance.toFixed(2)}) ${f.content}`);
    }

    const outcomes = consolidateFacts(facts, store);
    console.log(`\n整合结果：新增 ${outcomes.filter((o) => o.status === "added").length} 条，` +
      `判重 ${outcomes.filter((o) => o.status === "duplicate").length} 条，` +
      `合并 ${outcomes.filter((o) => o.status === "merged").length} 条，` +
      `跳过 ${outcomes.filter((o) => o.status === "skipped").length} 条`);
    printStore(store);
  } catch (err) {
    console.log("   ⚠️ 未配置 API key 或调用失败，跳过真实 LLM 演示。");
    console.log("   请在项目根目录 .env 中配置 OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL 后重试。");
    console.log(`   错误信息：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main(): Promise<void> {
  console.log("🔄 记忆整合演示（Mem0 式：提炼 → 过滤 → 去重 → 沉淀）");
  console.log("=".repeat(60));
  await runLocalDemo();
  await runLlmDemo();
  console.log("\n✅ 记忆整合演示完成");
}

// 直接运行时执行演示
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
