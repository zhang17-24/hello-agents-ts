/**
 * 第 15 章 赛博小镇：记忆系统（三层架构）
 *
 * 融合了原书的两层记忆（WorkingMemory 短期 + EpisodicMemory 长期，
 * 见 MEMORY_SYSTEM_GUIDE.md）与 Generative Agents 论文的"记忆流"思想，
 * 在 TS 版中实现为三层：
 *
 *   感知记忆（观察流） → 工作记忆（短期） → 长期记忆（沉淀 + 检索）
 *
 * 关键设计（对应原书 MemoryConfig）：
 *   - workingCapacity=10 / longTermCapacity=100 / importanceThreshold=0.3
 *   - decayFactor=0.95（时间衰减）
 *   - 检索评分 = 0.4×时间新近度 + 0.3×重要性 + 0.3×相关度（论文公式的简化版）
 *
 * 原书长期记忆用 Qdrant 向量数据库做语义检索，TS 版零依赖：
 * 用"词袋向量 + 余弦相似度 + 关键词重合"近似语义相似度。
 *
 * 本文件为纯逻辑实现（不调用 LLM、不依赖核心库），可直接本地实跑。
 */
import type { Memory, MemoryMeta, MemoryType, SimTime } from "./types.js";

/** 检索时过滤的高频停用词（避免被"的/了/我"等词主导相似度） */
const STOPWORDS = new Set([
  "的", "了", "我", "你", "他", "她", "它", "我们", "你们", "他们",
  "是", "在", "和", "与", "就", "都", "也", "很", "还", "要", "有",
  "说", "一个", "这个", "那个", "什么", "怎么", "为什么", "吗", "呢",
  "啊", "吧", "对", "不", "没", "到", "去", "来", "着", "过", "被",
  "把", "让", "给", "跟", "从", "向", "这", "那",
]);

/**
 * 零依赖中文分词：
 * - 拉丁字母/数字连续串作为一个词；
 * - 中文连续段生成字符二元组（bigram），单个汉字单独成词；
 * - 过滤停用词。
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9]+/g)) {
    const w = m[0];
    if (w.length > 1 && !STOPWORDS.has(w)) tokens.push(w);
  }
  for (const m of lower.matchAll(/[一-鿿]+/g)) {
    const seg = m[0];
    if (seg.length === 1) {
      if (!STOPWORDS.has(seg)) tokens.push(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) {
        const bigram = seg.slice(i, i + 2);
        // 二元组里的字全是停用词时跳过（如"了我"）
        if (![...bigram].every((c) => STOPWORDS.has(c))) tokens.push(bigram);
      }
    }
  }
  return tokens;
}

/** 词袋向量（词 → 词频）。这就是零依赖版的"向量"：TF 向量 */
export type BowVector = Map<string, number>;

export function textToVector(text: string): BowVector {
  const vec: BowVector = new Map();
  for (const t of tokenize(text)) {
    vec.set(t, (vec.get(t) ?? 0) + 1);
  }
  return vec;
}

/** 余弦相似度（0-1），衡量两个词袋向量的语义接近程度 */
export function cosineSimilarity(a: BowVector, b: BowVector): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  for (const [term, count] of a) {
    normA += count * count;
    dot += count * (b.get(term) ?? 0);
  }
  let normB = 0;
  for (const count of b.values()) normB += count * count;
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/** 关键词重合度（0-1）：查询词中有多少比例出现在内容里 */
export function keywordOverlap(query: string, content: string): number {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return 0;
  const contentTokens = new Set(tokenize(content));
  let hit = 0;
  for (const t of qTokens) {
    if (contentTokens.has(t)) hit++;
  }
  return hit / qTokens.length;
}

/**
 * 重要性启发式估计（0-1）。
 * 论文用 LLM 给每条观察打 1-10 分；TS 版用关键词规则近似：
 * 出现"计划/承诺/喜好"类关键词、包含数字、内容较长都会提高重要性。
 */
const IMPORTANT_HINTS = [
  "决定", "打算", "计划", "约定", "答应", "承诺", "喜欢", "讨厌",
  "秘密", "重要", "必须", "明天", "下次", "周末", "约会", "邀请", "帮忙",
];

export function estimateImportance(content: string): number {
  let score = 0.2;
  for (const hint of IMPORTANT_HINTS) {
    if (content.includes(hint)) score += 0.2;
  }
  if (/\d/.test(content)) score += 0.1; // 涉及数字（时间/数量）的信息更有价值
  if (content.length > 30) score += 0.1; // 内容越具体越重要
  return Math.min(1, score);
}

/** 时间衰减：ageSteps=0 时为 1（最新），随步数指数衰减（原书 decay_factor=0.95） */
export function recencyScore(ageSteps: number, decayFactor = 0.95): number {
  return Math.pow(decayFactor, Math.max(0, ageSteps));
}

/** 两个模拟时间相差多少个时间步（later - earlier，可为负） */
export function stepsBetween(later: SimTime, earlier: SimTime, slotsPerDay: number): number {
  return (later.day - earlier.day) * slotsPerDay + (later.slotIndex - earlier.slotIndex);
}

/** 检索评分权重（论文：recency + importance + relevance） */
export interface RetrievalWeights {
  recency: number;
  importance: number;
  relevance: number;
}

export const DEFAULT_WEIGHTS: RetrievalWeights = { recency: 0.4, importance: 0.3, relevance: 0.3 };

/**
 * 单条记忆的检索评分：
 *   score = w_r×时间衰减 + w_i×重要性 + w_rel×(0.5×余弦相似度 + 0.5×关键词重合)
 */
export function memoryScore(
  item: Memory,
  query: string,
  now: SimTime,
  opts: { weights?: Partial<RetrievalWeights>; decayFactor?: number; slotsPerDay?: number } = {},
): number {
  const weights: RetrievalWeights = { ...DEFAULT_WEIGHTS, ...opts.weights };
  const decayFactor = opts.decayFactor ?? 0.95;
  const slotsPerDay = opts.slotsPerDay ?? 6;
  const age = stepsBetween(now, item.time, slotsPerDay);
  const recency = recencyScore(age, decayFactor);
  const relevance =
    0.5 * cosineSimilarity(textToVector(query), textToVector(item.content)) +
    0.5 * keywordOverlap(query, item.content);
  return (
    weights.recency * recency +
    weights.importance * item.importance +
    weights.relevance * relevance
  );
}

export interface MemoryStoreOptions {
  /** 工作记忆容量（原书 10 条） */
  workingCapacity?: number;
  /** 工作记忆存活时间步（原书 TTL 120 分钟，模拟中 ≈ 2 天 = 12 步） */
  workingTtlSteps?: number;
  /** 长期记忆容量（原书 100 条） */
  longTermCapacity?: number;
  /** 沉淀阈值：重要性达到该值的观察才会进入长期记忆（原书 0.3） */
  importanceThreshold?: number;
  /** 时间衰减系数（原书 0.95） */
  decayFactor?: number;
  /** 每天几个时段（用于计算时间步差） */
  slotsPerDay?: number;
  /** 感知记忆保留时长（未达沉淀阈值的观察保留多久后丢弃） */
  perceptualRetentionSteps?: number;
}

/**
 * 三层记忆存储。
 * 每个居民（Agent）持有一个独立实例——记忆隔离，居民之间互不干扰。
 */
export class MemoryStore {
  readonly perceptual: Memory[] = []; // 感知记忆：观察流
  readonly working: Memory[] = []; // 工作记忆：短期
  readonly longTerm: Memory[] = []; // 长期记忆：沉淀后的重要记忆

  private nextId = 1;
  private lastTime: SimTime | null = null;
  private readonly workingCapacity: number;
  private readonly workingTtlSteps: number;
  private readonly longTermCapacity: number;
  private readonly importanceThreshold: number;
  private readonly decayFactor: number;
  private readonly slotsPerDay: number;
  private readonly perceptualRetentionSteps: number;
  private readonly maxPerceptual = 500;

  constructor(options: MemoryStoreOptions = {}) {
    this.workingCapacity = options.workingCapacity ?? 10;
    this.workingTtlSteps = options.workingTtlSteps ?? 12;
    this.longTermCapacity = options.longTermCapacity ?? 100;
    this.importanceThreshold = options.importanceThreshold ?? 0.3;
    this.decayFactor = options.decayFactor ?? 0.95;
    this.slotsPerDay = options.slotsPerDay ?? 6;
    this.perceptualRetentionSteps = options.perceptualRetentionSteps ?? this.slotsPerDay;
  }

  private create(type: MemoryType, content: string, time: SimTime, meta: MemoryMeta, importance?: number): Memory {
    return {
      id: this.nextId++,
      type,
      content,
      importance: importance ?? estimateImportance(content),
      time,
      meta,
    };
  }

  /** 写入感知记忆（观察流）。重要性不传时自动估计 */
  perceive(content: string, meta: MemoryMeta = {}, time?: SimTime, importance?: number): Memory {
    const t = time ?? this.lastTime ?? { day: 1, slotIndex: 0 };
    this.lastTime = t;
    const item = this.create("perceptual", content, t, meta, importance);
    this.perceptual.push(item);
    if (this.perceptual.length > this.maxPerceptual) this.perceptual.shift();
    return item;
  }

  /** 写入工作记忆。容量满时最旧的被挤出；被挤出的若是重要记忆，直接沉淀到长期 */
  addWorking(content: string, meta: MemoryMeta = {}, time?: SimTime, importance?: number): Memory {
    const t = time ?? this.lastTime ?? { day: 1, slotIndex: 0 };
    this.lastTime = t;
    const item = this.create("working", content, t, meta, importance);
    this.working.push(item);
    while (this.working.length > this.workingCapacity) {
      const evicted = this.working.shift();
      if (evicted && evicted.importance >= this.importanceThreshold) {
        this.pushLongTerm(evicted, t);
      }
    }
    return item;
  }

  /** 直接写入长期记忆 */
  addLongTerm(content: string, meta: MemoryMeta = {}, time?: SimTime, importance?: number): Memory {
    const t = time ?? this.lastTime ?? { day: 1, slotIndex: 0 };
    this.lastTime = t;
    return this.pushLongTerm(this.create("longterm", content, t, meta, importance), t);
  }

  /** 长期记忆入库；超出容量时淘汰"重要性×时间衰减"最低的一条 */
  private pushLongTerm(item: Memory, now: SimTime): Memory {
    this.longTerm.push(item);
    while (this.longTerm.length > this.longTermCapacity) {
      let worstIdx = 0;
      let worstScore = Infinity;
      this.longTerm.forEach((m, i) => {
        const score =
          m.importance * recencyScore(stepsBetween(now, m.time, this.slotsPerDay), this.decayFactor);
        if (score < worstScore) {
          worstScore = score;
          worstIdx = i;
        }
      });
      this.longTerm.splice(worstIdx, 1);
    }
    return item;
  }

  /**
   * 记忆沉淀（每个模拟天结束时调用）：
   * 1. 感知记忆中重要性达标的观察 → 移入长期记忆；
   *    未达标且超过保留时长的观察被遗忘（丢弃）；
   * 2. 工作记忆中超过 TTL 的条目被清理，其中重要的 → 移入长期记忆；
   * 3. 长期记忆超容量时淘汰综合评分最低的条目。
   */
  consolidate(now: SimTime): { moved: number; evicted: number; forgotten: number } {
    this.lastTime = now;
    let moved = 0;
    let evicted = 0;
    let forgotten = 0;

    // 1. 感知记忆 → 长期记忆（或遗忘）
    const keptPerceptual: Memory[] = [];
    for (const m of this.perceptual) {
      const age = stepsBetween(now, m.time, this.slotsPerDay);
      if (m.importance >= this.importanceThreshold) {
        this.pushLongTerm({ ...m, type: "longterm" }, now);
        moved++;
      } else if (age > this.perceptualRetentionSteps) {
        forgotten++;
      } else {
        keptPerceptual.push(m);
      }
    }
    this.perceptual.splice(0, this.perceptual.length, ...keptPerceptual);

    // 2. 工作记忆过期清理（重要的沉淀）
    const keptWorking: Memory[] = [];
    for (const m of this.working) {
      const age = stepsBetween(now, m.time, this.slotsPerDay);
      if (age > this.workingTtlSteps) {
        if (m.importance >= this.importanceThreshold) {
          this.pushLongTerm({ ...m, type: "longterm" }, now);
          moved++;
        } else {
          forgotten++;
        }
      } else {
        keptWorking.push(m);
      }
    }
    this.working.splice(0, this.working.length, ...keptWorking);

    // 3. 长期记忆超容量淘汰（pushLongTerm 内已保证，这里再兜底一次）
    while (this.longTerm.length > this.longTermCapacity) {
      let worstIdx = 0;
      let worstScore = Infinity;
      this.longTerm.forEach((m, i) => {
        const score =
          m.importance * recencyScore(stepsBetween(now, m.time, this.slotsPerDay), this.decayFactor);
        if (score < worstScore) {
          worstScore = score;
          worstIdx = i;
        }
      });
      this.longTerm.splice(worstIdx, 1);
      evicted++;
    }

    return { moved, evicted, forgotten };
  }

  /**
   * 检索 topK 条最相关记忆（默认工作 + 长期；可选包含感知记忆）。
   * 与调用方无关的"当前时间"取最近一次写入的时间。
   */
  retrieve(
    query: string,
    k = 3,
    opts: { now?: SimTime; includePerceptual?: boolean } = {},
  ): Memory[] {
    const now = opts.now ?? this.lastTime ?? { day: 1, slotIndex: 0 };
    const candidates = opts.includePerceptual
      ? [...this.perceptual, ...this.working, ...this.longTerm]
      : [...this.working, ...this.longTerm];
    return candidates
      .map((m) => ({
        memory: m,
        score: memoryScore(m, query, now, {
          decayFactor: this.decayFactor,
          slotsPerDay: this.slotsPerDay,
        }),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
      .map((x) => x.memory);
  }

  /** 各层记忆数量统计 */
  stats(): { perceptual: number; working: number; longTerm: number } {
    return {
      perceptual: this.perceptual.length,
      working: this.working.length,
      longTerm: this.longTerm.length,
    };
  }
}
