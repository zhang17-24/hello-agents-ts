/**
 * 第 8 章：向量检索实现（对应原书 embedding.py 与 Qdrant 向量检索的核心逻辑）
 *
 * 两种嵌入方案：
 *   1. LocalHashEmbedder —— 零依赖教学版：词袋 + 哈希桶（hashing trick）把文本映射为
 *      固定维度向量，再用余弦相似度近似语义匹配。不需要任何 API，本地可直接运行，
 *      用来演示「文本 → 向量 → 相似度 → topK」的检索原理；
 *   2. RemoteEmbedder —— 调用 OpenAI 兼容的 /embeddings 端点（需要 API key），
 *      与核心库 LlmClient 一样基于原生 fetch。生产检索请用它（或任意向量数据库）。
 *
 * 原书使用 DashScope 百炼 API / 本地 sentence-transformers / TF-IDF 兜底；
 * TS 版用哈希嵌入做本地演示，用 OpenAI 兼容 API 做真实检索，README 有差异说明。
 *
 * 运行（无需 API key）：npx tsx chapters/chapter08-memory-retrieval/code/vector-search.ts
 */
import { hashString, tokenize } from "./text-utils.js";

/** 统一嵌入接口：RAG 管线只依赖这个接口，本地/远程实现可自由替换 */
export interface TextEmbedder {
  embed(texts: string[]): Promise<number[][]>;
}

/** L2 归一化（原地修改并返回） */
export function l2Normalize(vec: Float64Array): Float64Array {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) {
    sum += vec[i]! ** 2;
  }
  const norm = Math.sqrt(sum);
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) {
      vec[i] = vec[i]! / norm;
    }
  }
  return vec;
}

/** 余弦相似度：两向量夹角的余弦，范围 [-1, 1]，1 表示方向完全一致 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) {
    throw new Error(`向量维度不一致：${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    na += (a[i] ?? 0) ** 2;
    nb += (b[i] ?? 0) ** 2;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * 本地哈希嵌入（hashing trick）：
 *   1. 分词（中文二元组 + 英文单词）；
 *   2. 每个词项哈希到 [0, dim) 的一个桶，按哈希最高位决定 +1 或 -1；
 *   3. L2 归一化。
 * 共享词项越多，向量方向越接近，余弦相似度越高——这就是「词袋检索」的向量化版本。
 */
export class LocalHashEmbedder implements TextEmbedder {
  readonly dim: number;

  constructor(dim = 256) {
    if (!Number.isInteger(dim) || dim <= 0) {
      throw new Error(`维度必须是正整数，收到：${dim}`);
    }
    this.dim = dim;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => Array.from(this.embedSync(t)));
  }

  /** 同步版本（教学演示与去重场景更方便） */
  embedSync(text: string): Float64Array {
    const vec = new Float64Array(this.dim);
    for (const term of tokenize(text)) {
      const h = hashString(term);
      const bucket = h % this.dim;
      const sign = (h >>> 31) === 1 ? -1 : 1; // 用最高位作符号，减少碰撞抵消
      vec[bucket] = (vec[bucket] ?? 0) + sign;
    }
    return l2Normalize(vec);
  }
}

/** 远端嵌入配置（OpenAI 兼容 /embeddings 端点） */
export interface RemoteEmbedderConfig {
  /** API 地址，如 https://api.openai.com/v1 */
  baseUrl: string;
  apiKey: string;
  /** 嵌入模型名，如 text-embedding-3-small（由 EMBED_MODEL 环境变量指定） */
  model: string;
}

/** 远端嵌入：调用 OpenAI 兼容 /embeddings 端点（需要 API key） */
export class RemoteEmbedder implements TextEmbedder {
  private readonly config: RemoteEmbedderConfig;

  constructor(config: RemoteEmbedderConfig) {
    this.config = { ...config, baseUrl: config.baseUrl.replace(/\/+$/, "") };
  }

  async embed(texts: string[]): Promise<number[][]> {
    const { baseUrl, apiKey, model } = this.config;
    const res = await fetch(`${baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: texts }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => "")).slice(0, 300);
      throw new Error(`Embeddings API 错误 [${res.status}]：${body}`);
    }
    const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    const vectors = (data.data ?? []).map((d) => d.embedding ?? []);
    if (vectors.length !== texts.length) {
      throw new Error(`Embeddings API 返回数量不符：期望 ${texts.length}，实际 ${vectors.length}`);
    }
    return vectors;
  }
}

/** 向量索引中的一条记录 */
export interface VectorEntry {
  id: string;
  text: string;
  metadata?: Record<string, string | number>;
  vector: Float64Array;
}

/** 一次检索命中 */
export interface VectorHit {
  id: string;
  text: string;
  metadata?: Record<string, string | number>;
  /** 与查询的余弦相似度 */
  score: number;
}

/**
 * 内存向量索引：暴力余弦检索 + topK。
 * 对应原书的 Qdrant 向量存储——教学版不做倒排/量化优化，
 * 但「add → 向量化 → 相似度排序 → topK」的检索语义完全一致。
 */
export class VectorIndex {
  private entries: VectorEntry[] = [];
  private readonly embedder: TextEmbedder;

  constructor(embedder: TextEmbedder) {
    this.embedder = embedder;
  }

  async add(id: string, text: string, metadata?: Record<string, string | number>): Promise<void> {
    const [vec] = await this.embedder.embed([text]);
    if (!vec) {
      throw new Error("嵌入返回为空");
    }
    this.entries.push({ id, text, metadata, vector: Float64Array.from(vec) });
  }

  /** 检索：查询向量与全部条目逐一计算余弦相似度，降序取 topK */
  async search(query: string, topK = 5): Promise<VectorHit[]> {
    const [qvec] = await this.embedder.embed([query]);
    if (!qvec) return [];
    const scored: VectorHit[] = this.entries.map((e) => ({
      id: e.id,
      text: e.text,
      metadata: e.metadata,
      score: cosineSimilarity(qvec, e.vector),
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(0, topK));
  }

  size(): number {
    return this.entries.length;
  }

  all(): readonly VectorEntry[] {
    return this.entries;
  }
}

/** 本地演示（无需 API key） */
async function main(): Promise<void> {
  console.log("🧭 向量检索演示（本地哈希嵌入，零依赖）");
  console.log("=".repeat(60));

  // 迷你知识库：三条关于 AI 的短文档
  const docs = [
    {
      id: "python",
      text: "Python是一种高级编程语言，语法简洁清晰，由Guido van Rossum于1991年发布。",
    },
    {
      id: "ml",
      text: "机器学习是人工智能的重要分支，包括监督学习、无监督学习和强化学习三种类型。",
    },
    {
      id: "rag",
      text: "RAG（检索增强生成）是一种结合信息检索和文本生成的技术，通过检索外部知识库来增强大语言模型的回答。",
    },
  ];

  const embedder = new LocalHashEmbedder(256);
  console.log(`\n1. 嵌入演示：维度 = ${embedder.dim}`);
  const [v1] = await embedder.embed(["机器学习"]);
  const [v2] = await embedder.embed(["机器学习是人工智能的分支"]);
  const [v3] = await embedder.embed(["今天天气不错"]);
  console.log(`   "机器学习" vs "机器学习是人工智能的分支" 相似度 = ${cosineSimilarity(v1!, v2!).toFixed(4)}`);
  console.log(`   "机器学习" vs "今天天气不错"             相似度 = ${cosineSimilarity(v1!, v3!).toFixed(4)}`);
  console.log("   → 语义相近的文本相似度高，无关文本相似度低（甚至为 0）");

  // 建索引
  const index = new VectorIndex(embedder);
  for (const doc of docs) {
    await index.add(doc.id, doc.text, { source: "chapter8-demo" });
  }
  console.log(`\n2. 已建索引 ${index.size()} 条文档`);

  // 检索
  const queries = ["Python编程语言的历史", "机器学习的类型有哪些", "什么是检索增强生成"];
  for (const q of queries) {
    console.log(`\n   查询: "${q}"`);
    const hits = await index.search(q, 3);
    for (const h of hits) {
      console.log(`     [${h.score.toFixed(4)}] (${h.id}) ${h.text.slice(0, 40)}...`);
    }
  }

  // 对比：RemoteEmbedder 的使用方式（需要 .env，这里只打印用法）
  console.log("\n3. 远端嵌入（需要 API key，本演示未调用）：");
  console.log("   const remote = new RemoteEmbedder({ baseUrl, apiKey, model: process.env.EMBED_MODEL ?? 'text-embedding-3-small' });");
  console.log("   const vectors = await remote.embed(['文本一', '文本二']);  // 返回真实稠密向量");
  console.log("\n✅ 向量检索演示完成");
}

// 直接运行时执行演示
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
