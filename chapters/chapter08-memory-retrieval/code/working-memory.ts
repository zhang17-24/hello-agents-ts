/**
 * 第 8 章：工作记忆实现（对应原书 memory/types/working.py 与 03_WorkingMemory_Implementation.py）
 *
 * 核心机制（与原书一致）：
 *   - 有限容量：默认 50 条，超出后淘汰「优先级最低」的记忆（重要性最小，同分取最旧）；
 *   - TTL 自动清理：默认 60 分钟，过期记忆自动删除；
 *   - 混合词法检索：TF-IDF 词项权重相似度（0.7）+ 关键词匹配（0.3），
 *     再乘时间衰减与重要性权重。
 *
 * 评分公式（对应原书）：
 *   finalScore = baseRelevance × timeDecay × (0.8 + importance × 0.4)
 *   timeDecay  = max(0.1, exp(-0.1 × ageHours / 24))   —— 指数衰减，模拟遗忘曲线
 *
 * 纯本地可运行：npx tsx chapters/chapter08-memory-retrieval/code/working-memory.ts
 */
import { clamp01, tokenize } from "./text-utils.js";
import { cosineSimilarity } from "./vector-search.js";

/** 一条工作记忆 */
export interface MemoryItem {
  id: string;
  content: string;
  /** 重要性 0..1，越大越不容易被淘汰 */
  importance: number;
  /** 创建时间（epoch 毫秒） */
  createdAt: number;
}

export interface WorkingMemoryOptions {
  /** 容量上限，默认 50（对应原书 working_memory_capacity） */
  maxCapacity?: number;
  /** 存活时间（毫秒），默认 60 分钟（对应原书 working_memory_ttl） */
  ttlMs?: number;
  /** 可注入时钟，便于测试时间衰减与 TTL */
  now?: () => number;
}

/** 检索结果：带评分明细，便于教学观察每个因子如何影响排序 */
export interface ScoredMemory {
  item: MemoryItem;
  finalScore: number;
  /** TF-IDF 词项权重余弦相似度（0..1） */
  vectorScore: number;
  /** 关键词命中率（0..1） */
  keywordScore: number;
  /** 指数时间衰减因子 */
  timeDecay: number;
}

export type ForgetStrategy = "importance_based" | "time_based" | "capacity_based";

let nextId = 1;
function genId(): string {
  return `wm_${Date.now().toString(36)}_${(nextId++).toString(36)}`;
}

export class WorkingMemory {
  private items: MemoryItem[] = [];
  private readonly maxCapacity: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: WorkingMemoryOptions = {}) {
    this.maxCapacity = options.maxCapacity ?? 50;
    this.ttlMs = options.ttlMs ?? 60 * 60_000;
    this.now = options.now ?? Date.now;
  }

  /** 添加一条工作记忆：先过期清理，容量满则淘汰最低优先级（对应原书 add） */
  add(content: string, importance: number, createdAtMs?: number): MemoryItem {
    this.expire();
    if (this.items.length >= this.maxCapacity) {
      this.evictLowestPriority();
    }
    const item: MemoryItem = {
      id: genId(),
      content,
      importance: clamp01(importance),
      createdAt: createdAtMs ?? this.now(),
    };
    this.items.push(item);
    return item;
  }

  /** TTL 自动清理：删除超过存活期的记忆，返回删除条数 */
  expire(): number {
    const before = this.items.length;
    const cutoff = this.now() - this.ttlMs;
    this.items = this.items.filter((m) => m.createdAt >= cutoff);
    return before - this.items.length;
  }

  /** 容量淘汰：移除优先级最低的记忆（重要性最小，同分取最旧），返回被淘汰项 */
  evictLowestPriority(): MemoryItem | undefined {
    if (this.items.length === 0) return undefined;
    let worst = 0;
    for (let i = 1; i < this.items.length; i++) {
      const cur = this.items[i]!;
      const w = this.items[worst]!;
      if (
        cur.importance < w.importance ||
        (cur.importance === w.importance && cur.createdAt < w.createdAt)
      ) {
        worst = i;
      }
    }
    return this.items.splice(worst, 1)[0];
  }

  /**
   * 混合词法检索（对应原书 retrieve）：
   *   1. TF-IDF 词项权重余弦相似度（把记忆库当语料，查查询与每条记忆的词项向量相似度）；
   *   2. 关键词命中率（查询词项在内容中的命中比例）；
   *   3. 综合：vectorScore>0 时 0.7/0.3 加权，否则退化为关键词得分；
   *   4. 最终得分 = 相关性 × 时间衰减 × 重要性权重。
   */
  retrieve(query: string, limit = 5): ScoredMemory[] {
    this.expire();
    const queryTerms = tokenize(query);
    if (queryTerms.length === 0 || this.items.length === 0) return [];

    // 词表 = 查询 + 全部记忆的词项并集；df = 包含某词项的记忆数
    const df = new Map<string, number>();
    for (const item of this.items) {
      for (const t of new Set(tokenize(item.content))) {
        df.set(t, (df.get(t) ?? 0) + 1);
      }
    }
    const n = this.items.length;
    const idf = (term: string): number => Math.log((n + 1) / ((df.get(term) ?? 0) + 1)) + 1;

    // 公共词表 = 查询 + 全部记忆的词项并集（保证查询向量与记忆向量维度对齐）
    const vocab = [
      ...new Set([...queryTerms, ...this.items.flatMap((it) => tokenize(it.content))]),
    ].sort();

    const qVec = tfidfVector(queryTerms, vocab, idf);
    const now = this.now();

    const scored: ScoredMemory[] = [];
    for (const item of this.items) {
      const terms = tokenize(item.content);
      const vec = tfidfVector(terms, vocab, idf);
      const vectorScore = cosineSimilarity(qVec, vec);

      const matched = queryTerms.filter((t) => item.content.toLowerCase().includes(t)).length;
      const keywordScore = matched / queryTerms.length;
      const baseRelevance = vectorScore > 0 ? vectorScore * 0.7 + keywordScore * 0.3 : keywordScore;

      const ageHours = Math.max(0, now - item.createdAt) / 3_600_000;
      const timeDecay = Math.max(0.1, Math.exp((-0.1 * ageHours) / 24));
      const importanceWeight = 0.8 + item.importance * 0.4;

      const finalScore = baseRelevance * timeDecay * importanceWeight;
      if (finalScore > 0) {
        scored.push({ item, finalScore, vectorScore, keywordScore, timeDecay });
      }
    }

    scored.sort((a, b) => b.finalScore - a.finalScore);
    return scored.slice(0, Math.max(0, limit));
  }

  /**
   * 遗忘策略（对应原书 forget 的三种策略）：
   *   - importance_based { threshold }：删除重要性低于阈值的记忆；
   *   - time_based { maxAgeMinutes }：删除超过指定分钟数的记忆；
   *   - capacity_based { limit }：条数超过 limit 时淘汰最低优先级，直到达标。
   * 返回删除条数。
   */
  forget(
    strategy: ForgetStrategy,
    options: { threshold?: number; maxAgeMinutes?: number; limit?: number } = {},
  ): number {
    this.expire();
    const before = this.items.length;

    if (strategy === "importance_based") {
      const threshold = options.threshold ?? 0.1;
      this.items = this.items.filter((m) => m.importance >= threshold);
    } else if (strategy === "time_based") {
      const maxAgeMs = (options.maxAgeMinutes ?? 30) * 60_000;
      const cutoff = this.now() - maxAgeMs;
      this.items = this.items.filter((m) => m.createdAt >= cutoff);
    } else {
      const limit = options.limit ?? this.maxCapacity;
      while (this.items.length > limit) {
        this.evictLowestPriority();
      }
    }

    return before - this.items.length;
  }

  size(): number {
    return this.items.length;
  }

  clear(): void {
    this.items = [];
  }

  all(): readonly MemoryItem[] {
    return this.items;
  }
}

/** TF-IDF 词项向量：tf（词项出现次数）× idf，按公共词表对齐，L2 归一化 */
function tfidfVector(
  terms: string[],
  vocab: string[],
  idf: (term: string) => number,
): Float64Array {
  const counts = new Map<string, number>();
  for (const t of terms) {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const vec = new Float64Array(vocab.length);
  for (let i = 0; i < vocab.length; i++) {
    const term = vocab[i]!;
    vec[i] = (counts.get(term) ?? 0) * idf(term);
  }
  return l2(vec);
}

function l2(vec: Float64Array): Float64Array {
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

/** 格式化一条检索结果（演示用） */
export function formatScored(s: ScoredMemory, index: number): string {
  return (
    `  ${index}. [${s.finalScore.toFixed(4)}] ${s.item.content.slice(0, 45)}` +
    `\n     向量=${s.vectorScore.toFixed(4)} 关键词=${s.keywordScore.toFixed(4)} 时间衰减=${s.timeDecay.toFixed(4)} 重要性=${s.item.importance.toFixed(2)}`
  );
}

/** 本地演示（无需 API key） */
async function main(): Promise<void> {
  console.log("🧠 工作记忆演示（有限容量 + TTL + 混合检索 + 遗忘策略）");
  console.log("=".repeat(60));

  // ---- 1. 容量管理与淘汰 ----
  console.log("\n1. 容量管理：容量 3 条，加入第 4 条时淘汰重要性最低的");
  const wm = new WorkingMemory({ maxCapacity: 3, ttlMs: 60 * 60_000 });
  wm.add("重要：项目下周一上线", 0.9);
  wm.add("一般：整理会议纪要", 0.5);
  wm.add("琐碎：今天午饭吃了面", 0.2);
  console.log(`   加入前 ${wm.size()} 条：${wm.all().map((m) => `[${m.importance}]${m.content}`).join(" | ")}`);
  const evicted = wm.evictLowestPriority();
  console.log(`   被淘汰：${evicted?.content}（重要性 ${evicted?.importance}）`);
  wm.add("新信息：客户反馈了 bug", 0.6);
  console.log(`   加入后 ${wm.size()} 条：${wm.all().map((m) => `[${m.importance}]${m.content}`).join(" | ")}`);

  // ---- 2. 混合检索 ----
  console.log("\n2. 混合检索：TF-IDF(0.7) + 关键词(0.3) × 时间衰减 × 重要性权重");
  const wm2 = new WorkingMemory({ ttlMs: 24 * 60 * 60_000 });
  const seeds = [
    { content: "Python是一种高级编程语言，语法简洁清晰", importance: 0.8 },
    { content: "机器学习是人工智能的重要分支，包括监督学习和无监督学习", importance: 0.9 },
    { content: "数据结构包括数组、链表、栈、队列等基本结构", importance: 0.7 },
    { content: "算法复杂度分析使用大O记号来描述时间和空间复杂度", importance: 0.8 },
  ];
  for (const s of seeds) wm2.add(s.content, s.importance);
  for (const q of ["Python编程", "机器学习的类型"]) {
    console.log(`\n   查询: "${q}"`);
    const results = wm2.retrieve(q, 2);
    for (let i = 0; i < results.length; i++) {
      console.log(formatScored(results[i]!, i + 1));
    }
  }

  // ---- 3. 时间衰减 ----
  console.log("\n3. 时间衰减：两条内容相关度相同的记忆，较新的排前面");
  let clock = Date.now();
  const wm3 = new WorkingMemory({ ttlMs: 7 * 24 * 60 * 60_000, now: () => clock });
  wm3.add("学习Transformer架构的基本原理", 0.7);
  clock -= 48 * 60 * 60_000; // 时钟回拨 48 小时
  wm3.add("学习注意力机制的原理", 0.7);
  clock += 48 * 60 * 60_000; // 恢复
  const decayed = wm3.retrieve("学习 Transformer 原理", 2);
  for (let i = 0; i < decayed.length; i++) {
    console.log(formatScored(decayed[i]!, i + 1));
  }

  // ---- 4. 遗忘策略 ----
  console.log("\n4. 遗忘策略");
  const wm4 = new WorkingMemory({ maxCapacity: 10, now: () => clock });
  wm4.add("高价值记忆 A", 0.9);
  wm4.add("低价值记忆 B", 0.15);
  wm4.add("低价值记忆 C", 0.1);
  clock -= 40 * 60_000; // 时钟回拨 40 分钟
  wm4.add("40分钟前的旧记忆 D", 0.8);
  clock += 40 * 60_000;
  const removed = wm4.forget("importance_based", { threshold: 0.3 });
  console.log(`   importance_based（阈值 0.3）删除 ${removed} 条 → 剩余：${wm4.all().map((m) => m.content).join("、")}`);
  const removed2 = wm4.forget("time_based", { maxAgeMinutes: 30 });
  console.log(`   time_based（超过 30 分钟）删除 ${removed2} 条 → 剩余：${wm4.all().map((m) => m.content).join("、")}`);

  console.log("\n✅ 工作记忆演示完成");
}

// 直接运行时执行演示
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("运行失败：", err);
    process.exit(1);
  });
}
